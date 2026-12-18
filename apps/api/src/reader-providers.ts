import type { EvidenceEdge } from './editor-retrieval'
import type { Hono } from 'hono'
import { requireRepo } from './access'
import { hostedPrompt, parseHostedOutput, type Excerpt, type ReaderTask } from './hosted-model'
import { nativeConfigured, seal, unseal } from './inference-profile'
import {
  audit,
  digest,
  id,
  invalid,
  revision,
  sql,
  stale,
  unavailable,
  type Bindings,
  type Repository,
  type Service,
} from './types'

export const nativeModels = [
  {
    id: 'openai',
    label: 'OpenAI',
    model: 'gpt-5.4-mini-2026-03-17',
    input: 0.75,
    output: 4.5,
    prefix: 'sk-proj-',
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    model: 'claude-haiku-4-5-20251001',
    input: 1,
    output: 5,
    prefix: 'sk-ant-',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    model: 'gemini-3.5-flash-lite',
    input: 0.3,
    output: 2.5,
    prefix: 'AIza',
  },
] as const
export type NativeModel = (typeof nativeModels)[number]
const maxInput = 10240,
  maxOutput = 1000
export const costFor = (m: NativeModel, input: number, output: number) =>
  Math.ceil(m.input * input + m.output * output)
export const nativeMax = (m: NativeModel) => costFor(m, maxInput, maxOutput)
export const nativeDisclosure = (m: NativeModel) =>
  `${m.label} receives the displayed file paths and committed excerpts to count tokens and review the reader task. Your commercial project pays its API rate for ${m.model}. Its retention settings apply. No tools, external URLs or fallback models are requested. Suggestions are retained with the assessment for up to 24 hours.`
export const nativeDisclosureHash = (m: NativeModel) =>
  digest(JSON.stringify([nativeDisclosure(m), m.model, m.input, m.output, maxInput, maxOutput]))
export function nativeModel(value: string | undefined) {
  const model = nativeModels.find((m) => m.id === value)
  if (!model) throw invalid('Select an available API provider.')
  return model
}
export function requireNative(env: Bindings) {
  if (!nativeConfigured(env)) throw unavailable('Provider key review is unavailable on this deployment.')
}
type Credential = { id: string; revision: number; label: string; envelope: string }
export const readerCredential = (env: Bindings, r: Repository, m: NativeModel) =>
  sql(
    env.DB,
    'SELECT id,label,revision,envelope FROM reader_credential WHERE workspace_id=? AND repository_id=? AND provider=? AND generation=?',
    r.workspace_id,
    r.id,
    m.id,
    r.generation,
  ).first<Credential>()
const aad = (r: Repository, m: NativeModel) => 'reader/' + r.id + '/' + m.id
const metadata = (key: Credential) => ({ id: key.id, revision: key.revision, label: key.label })
export async function readerKey(
  env: Bindings,
  r: Repository,
  m: NativeModel,
  expectedId: string,
  expectedRevision: number,
) {
  requireNative(env)
  const credential = await readerCredential(env, r, m)
  if (!credential || credential.id !== expectedId || credential.revision !== expectedRevision) throw stale()
  return unseal(env, r.workspace_id, credential.id, credential.envelope, aad(r, m))
}
const root = '/api/v1/workspaces/:workspaceId/repos/:repoId/inference/providers'
export function registerReaderCredentials(app: Hono<Service>) {
  app.get(root, async (c) => {
    const r = await requireRepo(c, 'admin')
    return c.json({
      providers: await Promise.all(
        nativeModels.map(async (m) => {
          const k = await readerCredential(c.env, r, m)
          return {
            id: m.id,
            label: m.label,
            model: m.model,
            enabled: nativeConfigured(c.env),
            disclosure: nativeDisclosure(m),
            disclosure_digest: await nativeDisclosureHash(m),
            max_cost_micro_usd: nativeMax(m),
            credential: k ? metadata(k) : null,
          }
        }),
      ),
    })
  })
  app.put(root + '/:provider/credential', async (c) => {
    const r = await requireRepo(c, 'admin'),
      m = nativeModel(c.req.param('provider')),
      b = await c.req.json<any>().catch(() => null)
    requireNative(c.env)
    if (
      !c.env.APP_ORIGIN?.startsWith('https://') ||
      new URL(c.req.url).origin !== c.env.APP_ORIGIN ||
      !b ||
      Object.keys(b).length !== 3 ||
      b.commercial_data_policy_attested !== true ||
      typeof b.secret !== 'string' ||
      !(b.secret.startsWith(m.prefix) || (m.id === 'openai' && b.secret.startsWith('sk-svcacct-'))) ||
      !/^[a-zA-Z0-9_-]{20,512}$/.test(b.secret) ||
      typeof b.label !== 'string' ||
      !/^[A-Za-z0-9 ._-]{1,40}$/.test(b.label) ||
      /(?:sk-|AIza|[a-zA-Z0-9]{18})/.test(b.label)
    )
      throw invalid('Use a commercial project API key and a short non-secret label over HTTPS.')
    const old = await readerCredential(c.env, r, m)
    revision(c, old?.revision ?? 0)
    // Credential validation contacts only the provider metadata endpoint; never include repository context here.
    await verifyNativeKey(m, b.secret)
    if ((await requireRepo(c, 'admin')).generation !== r.generation) throw stale()
    const kid = old?.id ?? id(),
      crypt = await seal(c.env, r.workspace_id, kid, b.secret, aad(r, m))
    const row = old
      ? await sql(
          c.env.DB,
          `UPDATE reader_credential SET label=?,envelope=?,revision=revision+1 WHERE workspace_id=? AND repository_id=? AND provider=? AND id=? AND revision=? AND generation=?
          AND EXISTS(SELECT 1 FROM repository r WHERE r.id=reader_credential.repository_id AND r.workspace_id=reader_credential.workspace_id AND r.generation=reader_credential.generation)
          RETURNING id,revision,label`,
          b.label,
          crypt,
          r.workspace_id,
          r.id,
          m.id,
          kid,
          old.revision,
          r.generation,
        ).first<Credential>()
      : await sql(
          c.env.DB,
          `INSERT INTO reader_credential(id,workspace_id,repository_id,provider,label,envelope,generation)
           SELECT ?,r.workspace_id,r.id,?,?,?,r.generation FROM repository r WHERE r.workspace_id=? AND r.id=? AND r.generation=?
           ON CONFLICT(workspace_id,repository_id,provider) DO UPDATE SET id=excluded.id,label=excluded.label,envelope=excluded.envelope,
             revision=1,generation=excluded.generation WHERE reader_credential.generation!=excluded.generation RETURNING id,label,revision`,
          kid, m.id, b.label, crypt, r.workspace_id, r.id, r.generation,
        ).first<Credential>()
    if (!row) throw stale()
    await audit(c.env.DB, r.workspace_id, c.get('actor').id, 'reader_credential.saved', kid).run()
    return c.json(metadata(row), old ? 200 : 201)
  })
  app.delete(root + '/:provider/credential', async (c) => {
    const r = await requireRepo(c, 'admin'),
      m = nativeModel(c.req.param('provider')),
      old = await readerCredential(c.env, r, m)
    if (!old) throw stale()
    revision(c, old.revision)
    const removed = await sql(
      c.env.DB,
      'DELETE FROM reader_credential WHERE id=? AND workspace_id=? AND repository_id=? AND revision=?',
      old.id,
      r.workspace_id,
      r.id,
      old.revision,
    ).run()
    if (!removed.meta.changes) throw stale()
    await audit(c.env.DB, r.workspace_id, c.get('actor').id, 'reader_credential.removed', old.id).run()
    return c.body(null, 204)
  })
}
function endpoint(m: NativeModel, action: 'check' | 'count' | 'generate') {
  if (m.id === 'openai')
    return (
      'https://api.openai.com/v1/' +
      { check: 'models/' + m.model, count: 'responses/input_tokens', generate: 'responses' }[action]
    )
  if (m.id === 'anthropic')
    return (
      'https://api.anthropic.com/v1/' +
      { check: 'models/' + m.model, count: 'messages/count_tokens', generate: 'messages' }[action]
    )
  return (
    'https://generativelanguage.googleapis.com/v1beta/models/' +
    m.model +
    { check: '', count: ':countTokens', generate: ':generateContent' }[action]
  )
}
async function call(m: NativeModel, action: 'check' | 'count' | 'generate', secret: string, data?: unknown) {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (m.id === 'openai') headers.set('Authorization', 'Bearer ' + secret)
  if (m.id === 'anthropic') {
    headers.set('x-api-key', secret)
    headers.set('anthropic-version', '2023-06-01')
  }
  if (m.id === 'gemini') headers.set('x-goog-api-key', secret)
  const response = await fetch(endpoint(m, action), {
    method: data ? 'POST' : 'GET',
    headers,
    ...(data ? { body: JSON.stringify(data) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(45000),
  }).catch(() => {
    throw unavailable('The selected provider could not confirm the request.')
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw unavailable(
      'The provider rejected the request. Check the project key, model access and available balance.',
    )
  }
  const reader = response.body?.getReader()
  if (!reader) throw unavailable('The provider returned no usable response.')
  let length = 0
  const chunks: Uint8Array[] = []
  for (;;) {
    const part = await reader.read()
    if (part.done) break
    length += part.value.byteLength
    if (length > 64000) {
      await reader.cancel()
      throw unavailable('The provider response was too large.')
    }
    chunks.push(part.value)
  }
  const bytes = new Uint8Array(length)
  let pos = 0
  for (const chunk of chunks) {
    bytes.set(chunk, pos)
    pos += chunk.length
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  } catch {
    throw unavailable('The provider response could not be read.')
  }
}
export async function verifyNativeKey(m: NativeModel, key: string) {
  const data = await call(m, 'check', key)
  if ((m.id === 'gemini' ? data?.name : data?.id) !== (m.id === 'gemini' ? 'models/' + m.model : m.model))
    throw unavailable('This project could not verify the configured model.')
}
export async function nativeGeneration(
  m: NativeModel,
  excerpts: Excerpt[],
  task: ReaderTask,
  recheck: () => Promise<string>,
  dispatched: () => void,
  graph?: EvidenceEdge[],
  pagePath?: string,
) {
  const { system, prompt } = hostedPrompt(excerpts, task, graph, pagePath)
  const anthropic = { model: m.model, system, messages: [{ role: 'user', content: prompt }] }
  const gemini = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
  }
  const openai = { model: m.model, instructions: system, input: prompt }
  const countInput =
    m.id === 'openai'
      ? openai
      : m.id === 'anthropic'
        ? anthropic
        : { generateContentRequest: { model: 'models/' + m.model, ...gemini } }
  const count = await call(m, 'count', await recheck(), countInput)
  const tokens = m.id === 'gemini' ? count?.totalTokens : count?.input_tokens
  if (!Number.isSafeInteger(tokens) || tokens < 1 || tokens > maxInput)
    throw invalid('The provider token count is outside the approved input limit.')
  const generation =
    m.id === 'openai'
      ? {
          ...openai,
          max_output_tokens: maxOutput,
          store: false,
          reasoning: { effort: 'none' },
          text: { format: { type: 'json_object' } },
        }
      : m.id === 'anthropic'
        ? { ...anthropic, max_tokens: maxOutput, temperature: 0 }
        : {
            ...gemini,
            generationConfig: {
              maxOutputTokens: maxOutput,
              temperature: 0,
              responseMimeType: 'application/json',
            },
          }
  const secret = await recheck()
  dispatched()
  const response = await call(m, 'generate', secret, generation)
  const actualModel = m.id === 'gemini' ? response?.modelVersion : response?.model
  const completed =
    m.id === 'openai'
      ? response?.status === 'completed'
      : m.id === 'anthropic'
        ? response?.stop_reason === 'end_turn'
        : response?.candidates?.[0]?.finishReason === 'STOP'
  if (actualModel !== m.model || !completed)
    throw unavailable('The provider did not confirm completion by the approved model.')
  const source =
    m.id === 'openai'
      ? response?.output
          ?.filter((i: { type: string }) => i.type === 'message')
          .flatMap((i: { content: unknown[] }) => i.content)
          .find((i: { type: string }) => i.type === 'output_text')?.text
      : m.id === 'anthropic'
        ? response?.content?.find((i: { type: string }) => i.type === 'text')?.text
        : response?.candidates?.[0]?.content?.parts
            ?.filter((p: { thought?: boolean }) => !p.thought)
            .map((p: { text: string }) => p.text)
            .join('')
  const input = m.id === 'gemini' ? response?.usageMetadata?.promptTokenCount : response?.usage?.input_tokens
  const output =
    m.id === 'gemini'
      ? (response?.usageMetadata?.candidatesTokenCount ?? 0) +
        (response?.usageMetadata?.thoughtsTokenCount ?? 0)
      : response?.usage?.output_tokens
  if (
    !Number.isSafeInteger(input) ||
    input < 1 ||
    input > maxInput ||
    !Number.isSafeInteger(output) ||
    output < 1 ||
    output > maxOutput
  )
    throw unavailable('The provider did not confirm bounded usage.')
  return { findings: await parseHostedOutput(source, excerpts, task, false, pagePath), cost: costFor(m, input, output) }
}
export const nativeReviewRoute = root + '/:provider/reviews'
