import { before, after, test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { Hono } from 'hono'
import { symmetricEncrypt } from 'better-auth/crypto'
import { registerInference, runAdvisory } from '../src/inference'
import { approvedSnippets } from '../src/inference-provider'
import {
  categories,
  configured,
  disclosureHash,
  maxCost,
  model,
  profile,
  rateCard,
  seal,
  unseal,
} from '../src/inference-profile'
import { readBudget, setSpendLimit } from '../src/metering'
import { Fault, sql, type Bindings, type Service } from '../src/types'

const workspace = crypto.randomUUID(),
  owner = crypto.randomUUID(),
  repo = crypto.randomUUID(),
  runId = crypto.randomUUID(),
  viewer = crypto.randomUUID()
const fakeKey = 'sk-proj-' + crypto.randomUUID().replaceAll('-', ''),
  fakeLabel = 'Project key'
const fixture = JSON.parse(
  readFileSync(new URL('../../../fixtures/drift/report.json', import.meta.url), 'utf8'),
)
const source = fixture.findings[0],
  canonical = fixture.report.head_sha
const original = globalThis.fetch
let mf: Miniflare, env: Bindings
let modelCalls = 0,
  gitAllowed = true,
  modelFail = false,
  revokeAtCount: undefined | (() => Promise<void>)
const app = new Hono<Service>()
app.use('*', async (c, next) => {
  c.set('actor', { id: c.req.header('test-actor') || owner, name: 'Synthetic' })
  return next()
})
app.onError((e, c) =>
  c.json(
    {
      code: e instanceof Fault ? e.code : 'ERROR',
      message: e instanceof Fault ? e.message : 'Unexpected error',
    },
    e instanceof Fault ? e.status : 500,
  ),
)
registerInference(app)
const base = 'https://service.invalid/api/v1/workspaces/' + workspace
const send = (
  p: string,
  method = 'GET',
  body?: unknown,
  rev?: number,
  actor = owner,
  key = crypto.randomUUID(),
) =>
  app.request(
    base + p,
    {
      method,
      headers: {
        'content-type': 'application/json',
        'test-actor': actor,
        'Idempotency-Key': key,
        ...(rev === undefined ? {} : { 'If-Match': String(rev) }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  )
before(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {fetch(){return new Response()}}',
      compatibilityDate: '2026-11-04',
      d1Databases: ['DB'],
      r2Buckets: ['ARTIFACTS'],
      cf: false,
    }),
  )
  const db = await mf.getD1Database('DB')
  env = {
    DB: db,
    ARTIFACTS: await mf.getR2Bucket('ARTIFACTS'),
    APP_ORIGIN: 'https://service.invalid',
    AUTH_SECRET: crypto.randomUUID() + crypto.randomUUID(),
    GITHUB_CLIENT_ID: 'fixture-client',
    GITHUB_CLIENT_SECRET: 'fixture-secret',
    GITHUB_APP_ID: '42',
    GITHUB_APP_PRIVATE_KEY: generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs1', format: 'pem' })
      .toString(),
    BYOK_ENABLED: 'true',
    BYOK_PROFILE: profile,
    BYOK_RATE_CARD: rateCard,
    BYOK_DISCLOSURE_DIGEST: await disclosureHash(),
    BYOK_KEYRING: JSON.stringify({ active: 'v1', keys: { v1: btoa('a'.repeat(32)) } }),
  } as unknown as Bindings
  const dir = new URL('../migrations/', import.meta.url)
  for (const name of readdirSync(dir)
    .filter((n) => n.endsWith('.sql'))
    .sort())
    for (const statement of readFileSync(new URL(name, dir), 'utf8')
      .replace(/^--.*$/gm, '')
      .split(';')
      .map((x) => x.trim())
      .filter(Boolean))
      await db.prepare(statement).run()
  const token = await symmetricEncrypt({ key: env.AUTH_SECRET!, data: 'fixture-user-token' })
  const policy = fixture.report.policy_digest
  await db.batch([
    sql(
      env.DB,
      "INSERT INTO user(id,name,email,createdAt,updatedAt) VALUES(?,'Owner','one@example.invalid',0,0),(?,'Viewer','two@example.invalid',0,0)",
      owner,
      viewer,
    ),
    sql(
      env.DB,
      "INSERT INTO account(id,accountId,providerId,userId,accessToken,createdAt,updatedAt) VALUES(?,'7','github',?,?,0,0)",
      crypto.randomUUID(),
      owner,
      token,
    ),
    sql(env.DB, "INSERT INTO workspace(id,display_name) VALUES(?,'Synthetic')", workspace),
    sql(
      env.DB,
      "INSERT INTO membership(workspace_id,user_id,role) VALUES(?,?,'owner'),(?,?,'viewer')",
      workspace,
      owner,
      workspace,
      viewer,
    ),
    sql(env.DB, "INSERT INTO installation VALUES ('2',?,'7','fixture','active')", workspace),
    sql(
      env.DB,
      "INSERT INTO repository(id,workspace_id,github_repo_id,installation_id,full_name,visibility,default_branch,source_sha,policy_digest) VALUES(?,?,'3','2','fixture/guide','private','main',?,?)",
      repo,
      workspace,
      canonical,
      policy,
    ),
    sql(
      env.DB,
      "INSERT INTO repo_grant(workspace_id,repository_id,user_id,role) VALUES(?,?,?,'admin')",
      workspace,
      repo,
      owner,
    ),
    sql(
      env.DB,
      `INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,mode,status,created_at,artifact_key,expires_at) VALUES(?,?,?,?,'synthetic','fixture','check','succeeded',?,'fixture.json',?)`,
      runId,
      workspace,
      repo,
      owner,
      new Date().toISOString(),
      Date.now() + 600000,
    ),
  ])
  await env.ARTIFACTS.put('fixture.json', JSON.stringify({ ...fixture, policy: { schema_version: '1' } }))
  globalThis.fetch = async (input, options) => {
    const req = new Request(input, options),
      url = new URL(req.url)
    if (url.origin === 'https://api.github.com') {
      if (!gitAllowed) return Response.json({ error: 'denied' }, { status: 403 })
      if (url.pathname === '/repositories/3')
        return Response.json({
          id: 3,
          full_name: 'fixture/guide',
          visibility: 'private',
          default_branch: 'main',
          disabled: false,
          archived: false,
          owner: { id: 7 },
          permissions: { pull: true, push: true, admin: true },
        })
      if (url.pathname === '/repos/fixture/guide/installation')
        return Response.json({ id: 2, app_id: 42, account: { id: 7 }, permissions: { contents: 'read' } })
      if (url.pathname === '/app/installations/2/access_tokens')
        return Response.json({
          token: 'synthetic-installation',
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          permissions: { contents: 'read' },
        })
      if (url.pathname === '/repos/fixture/guide/git/ref/heads/main')
        return Response.json({ object: { sha: canonical } })
    }
    // No provider or GitHub request in this suite may fall through to a network implementation.
    assert.equal(url.origin, 'https://api.openai.com')
    const payload = await req.json()
    assert.ok(req.headers.get('authorization')?.startsWith('Bearer sk-proj-'))
    assert.equal(payload.model, model)
    assert.ok(!JSON.stringify(payload).includes('src/client.ts'))
    assert.ok(!JSON.stringify(payload).includes('fixture/guide'))
    if (url.pathname === '/v1/responses/input_tokens') {
      if (revokeAtCount) {
        const cb = revokeAtCount
        revokeAtCount = undefined
        await cb()
      }
      return Response.json({ input_tokens: 80 })
    }
    assert.equal(url.pathname, '/v1/responses')
    assert.equal(payload.store, false)
    assert.equal(payload.tools, undefined)
    modelCalls++
    if (modelFail) throw Error('unfiltered-provider-message-with-private-material')
    return Response.json({
      model,
      status: 'completed',
      usage: { input_tokens: 80, output_tokens: 10 },
      output: [
        { type: 'message', content: [{ type: 'output_text', text: '{"decision":"review_reference"}' }] },
      ],
    })
  }
})
after(async () => {
  globalThis.fetch = original
  await mf.dispose()
})

test('fixed profile and envelope ciphertext bind the tenant, credential and wrapping key', async () => {
  assert.equal(await configured({ ...env, BYOK_RATE_CARD: 'unknown' }), false)
  const payload = await seal(env, workspace, 'credential', fakeKey)
  assert.ok(!payload.includes(fakeKey))
  assert.equal(await unseal(env, workspace, 'credential', payload), fakeKey)
  await assert.rejects(() => unseal(env, 'other', 'credential', payload))
  await assert.rejects(() => unseal(env, workspace, 'other', payload))
  assert.throws(() =>
    approvedSnippets({
      ...source,
      evidence: [
        { ...source.evidence[0], excerpt: 'Declared signature: `danger("sensitive")`.' },
        ...source.evidence.slice(1),
      ],
    }),
  )
})
test('credential, consent, GitHub authority, current cost caps and logical retries protect source transmission', async () => {
  const rr = '/repos/' + repo,
    review = { run_id: runId, finding_id: source.id, max_cost_micro_usd: maxCost }
  const policy = {
    provider: 'openai',
    profile_ref: profile,
    data_policy_digest: await disclosureHash(),
    approved_data_categories: categories,
    execution_mode: 'byok',
    consent: true,
  }
  const body = {
    provider: 'openai',
    secret: fakeKey,
    label: fakeLabel,
    permitted_repo_ids: [repo],
    commercial_data_policy_attested: true,
  }
  assert.equal((await send('/credentials', 'POST', body, undefined, viewer)).status, 404)
  const added = await send('/credentials', 'POST', body)
  assert.equal(added.status, 201, await added.clone().text())
  const keyInfo = (await added.json()) as { id: string }
  assert.ok(!JSON.stringify(keyInfo).includes(fakeKey))
  const keyUrl = '/credentials/' + keyInfo.id
  assert.equal((await send(rr + '/inference/reviews', 'POST', review)).status, 403)
  assert.equal((await send(keyUrl + '/test', 'POST', { max_cost_micro_usd: maxCost })).status, 429)
  await setSpendLimit(env, workspace, maxCost * 10, 0)
  assert.equal((await send(keyUrl + '/test', 'POST', { max_cost_micro_usd: maxCost })).status, 200)
  assert.equal(modelCalls, 1)
  const approved = await send(rr + '/processing-consents', 'POST', policy)
  assert.equal(approved.status, 201, await approved.clone().text())
  assert.equal((await send(rr + '/inference/reviews', 'POST', review)).status, 422)
  assert.equal(modelCalls, 1)
  const allow = {
    enabled: true,
    profile_ref: profile,
    credential_ref: 'workspace-default',
    max_cost_usd_per_run: 0.02,
    max_units_per_run: 2,
  }
  await env.ARTIFACTS.put(
    'fixture.json',
    JSON.stringify({ ...fixture, policy: { schema_version: '1', inference: allow } }),
  )
  gitAllowed = false
  assert.equal((await send(rr + '/inference/reviews', 'POST', review)).status, 404)
  gitAllowed = true
  const requests = await Promise.all([1, 2].map(() => send(rr + '/inference/reviews', 'POST', review)))
  assert.ok(
    requests.some((r) => r.status === 200),
    await Promise.all(requests.map((r) => r.clone().text())).then((x) => x.join(',')),
  )
  assert.equal(modelCalls, 2)
  assert.equal((await send(rr + '/inference/reviews', 'POST', review)).status, 200)
  assert.equal(modelCalls, 2)
  assert.equal((await readBudget(env, workspace)).units_used, 0)
  const rot = await send(
    keyUrl + '/rotate',
    'POST',
    { secret: fakeKey + 'new', commercial_data_policy_attested: true },
    0,
  )
  assert.equal(rot.status, 200)
  assert.equal((await send(rr + '/inference/reviews', 'POST', review)).status, 403)
  assert.equal((await send(keyUrl + '/test', 'POST', { max_cost_micro_usd: maxCost })).status, 200)
  await send(rr + '/processing-consents', 'POST', policy)
  revokeAtCount = async () => {
    assert.equal((await send(keyUrl, 'DELETE', undefined, 1)).status, 204)
  }
  const before = modelCalls
  assert.equal((await send(rr + '/inference/reviews', 'POST', review)).status, 403)
  assert.equal(modelCalls, before)
  assert.equal(
    await env.DB.prepare('SELECT envelope FROM inference_credential WHERE id=?')
      .bind(keyInfo.id)
      .first('envelope'),
    null,
  )
})
test('uncertain generation retains its reservation, redacts provider text and cannot trigger another generation', async () => {
  await setSpendLimit(env, workspace, maxCost * 20, 1)
  modelFail = true
  const effect = 'uncertain-fixture',
    sendReview = () =>
      runAdvisory(env, workspace, effect, maxCost, async () => fakeKey, approvedSnippets(source))
  const before = modelCalls
  await assert.rejects(
    sendReview,
    (e) => e instanceof Fault && e.message.includes('uncertain') && !e.message.includes('private-material'),
  )
  await assert.rejects(sendReview, (e) => e instanceof Fault && e.status === 409)
  assert.equal(modelCalls, before + 1)
  assert.equal((await readBudget(env, workspace)).budget.reserved_micro_usd, maxCost)
  modelFail = false
})
