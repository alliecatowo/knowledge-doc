import { evidenceGraph, indexEvidence, type EvidenceEdge, type IndexCache } from './editor-retrieval'
import { editWithEvidence } from './hosted-agent'
import {
  declarations, selectedSourceLanguage, inScope,
  replaceGuideProse, reservedWritePath,
  safePath,
  secretOrVendor,
  type Policy,
  type Snapshot,
} from '@doc-maintain/engine'
import { eligibleLine, suspicious, containsControl, readerPrompt, parseReaderOutput, needsCorroboration, qualifyReaderFindings, type Excerpt, type ReaderTask, type HostedFinding } from '@doc-maintain/engine/reader-review'
export { readerTasks, type ReaderTask, type HostedFinding, type Excerpt } from '@doc-maintain/engine/reader-review'
import { Fault, invalid } from './types'

export const hostedModels = [
  {
    id: 'llama',
    label: 'Llama 3.3 70B',
    model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    paid: false,
    units: 1,
  },
  { id: 'gemma', label: 'Gemma 4 26B', model: '@cf/google/gemma-4-26b-a4b-it', paid: true, units: 1 },
] as const
export type HostedModel = (typeof hostedModels)[number]
export const hostedDisclosure =
  'Cloudflare Workers AI receives the file paths and committed lines shown here for editorial review. If you select repository indexing, its BGE embedding model also receives these passages. The private index can be reused for this assessment until it expires within 24 hours. This read-only review uses one included monthly credit. Suggestions can be incorrect. The service retains the cited lines and suggestions with the assessment for up to 24 hours.'
// The model cites a passage. Take maintainers directly to the line containing its
// exact quote. The writer still checks the complete document against GitHub.
export function presentFinding(retained: HostedFinding) {
  const [{corroborating_quote: _internal, ...finding}] = qualifyReaderFindings([retained])
  const { documentation, original, replacement } = finding
  const lines = documentation.excerpt.split('\n')
  const offset = original ? lines.findIndex(line => line.includes(original)) : -1
  const passage = offset < 0 ? documentation : {...documentation, line: documentation.line + offset, excerpt: lines[offset]!}
  const canPreparePatch = Boolean(finding.kind === 'supported_edit' && original && replacement &&
    /\.md$/i.test(documentation.path) &&
    replaceGuideProse(documentation.excerpt, 1, documentation.excerpt, original, replacement))
  return {...finding, documentation: passage, can_prepare_patch: canPreparePatch}
}
export type ReviewContext = { excerpts: Excerpt[]; limitations: string[]; graph?: EvidenceEdge[] }
const utf8 = new TextEncoder()
function tokens(text: string) {
  return new Set(
    (text.toLowerCase().match(/[a-z][a-z0-9_-]{3,50}/g) ?? []).filter(
      (word) =>
        ![
          'const',
          'this',
          'function',
          'from',
          'return',
          'true',
          'false',
          'string',
          'number',
          'export',
          'default',
          'with',
          'that',
          'async',
          'public',
          'import',
        ].includes(word),
    ),
  )
}
export function hostedContext(head: Snapshot, base: Snapshot, policy: Policy, indexed = false): ReviewContext {
  const previous = new Map(base.files.map((file) => [file.path, file]))
  type Candidate = { ref: Excerpt; changed: boolean; words: Set<string>; score: number }
  const candidates: Record<Excerpt['kind'], Candidate[]> = { documentation: [], source: [] }
  for (const file of head.files) {
    if (
      !file.blobId ||
      !/^[a-f0-9]{40}$/.test(file.blobId) ||
      !safePath(file.path) ||
      file.path.length > 190 ||
      secretOrVendor(file.path) ||
      suspicious(file.path) ||
      reservedWritePath(file.path, policy)
    )
      continue
    const format = /\.mdx$/i.test(file.path) ? 'mdx' : 'markdown'
    const doc = inScope(file.path, policy.docs) && /\.mdx?$/i.test(file.path) && (!policy.docs.formats || policy.docs.formats.includes(format))
    const src =
      inScope(file.path, policy.source) && /\.(?:[cm]?[jt]sx?|py|graphql|gql|json|ya?ml)$/i.test(file.path)
    if (!doc && (!src || !selectedSourceLanguage(file.path, policy))) continue
    const kind = doc ? 'documentation' : 'source'
    const old = previous.get(file.path)
    const oldLines = old?.blobId !== file.blobId ? new Set(old?.text.split('\n') ?? []) : null
    const local: Candidate[] = []
    const declarationLines = indexed && src ? new Set(declarations(file).symbols.map(symbol => file.text.slice(0,symbol.start).split('\n').length)) : new Set<number>()
    const lines = file.text.split('\n')
    for (let i = 0; i < Math.min(1200, lines.length); i++) {
      const first = lines[i].trimEnd()
      if (!eligibleLine(first) || (!indexed && /^\s*import\s/.test(first)) || /^\s*(?:\*?\s*Copyright\b|<!--|\/\/\s*@generated)/i.test(first))
        continue
      let excerpt = first
      // Preserve a guide instruction with its immediate explanation/command and real line number.
      if (doc || (indexed && !/^\s*import\s/.test(first))) {
        for (let j = i + 1; j < Math.min(lines.length, i + 5); j++) {
          const line = lines[j].trimEnd()
          if (
            line.length > 240 ||
            suspicious(line) ||
            containsControl(line, true) ||
            excerpt.length + line.length > 480 ||
            /^#{1,6} /.test(line)
          )
            break
          excerpt += '\n' + line
        }
        excerpt = excerpt.trimEnd()
      }
      const words = tokens(excerpt)
      if (!words.size) continue
      const changed = !!oldLines && !oldLines.has(first)
      const score =
        (declarationLines.has(i+1) ? 25 : 0) + (changed ? 12 : 0) +
        (doc
          ? excerpt.includes('`')
            ? 4
            : 0
          : /\b(?:export|function|class|def|throw|return|const)\b/.test(excerpt)
            ? 4
            : 0)
      local.push({
        ref: { id: '', kind, path: file.path, line: i + 1, excerpt, blob_id: file.blobId },
        words,
        changed,
        score,
      })
    }
    local.sort((a, b) => b.score - a.score)
    candidates[kind].push(...local.slice(0, 30))
  }
  if (indexed) {
    const refs: Excerpt[] = []
    for (const kind of ['documentation','source'] as const) {
      const occupied = new Map<string, Set<number>>()
      for (const {ref} of candidates[kind]) {
        const taken = occupied.get(ref.path) ?? new Set<number>()
        if (taken.size >= 32 || refs.filter(other => other.path === ref.path).length >= 8) continue
        const lines = ref.excerpt.split('\n').map((_, i) => ref.line+i)
        if (lines.some(line => taken.has(line))) continue
        lines.forEach(line => taken.add(line))
        occupied.set(ref.path, taken)
        refs.push({...ref, id:(kind === 'documentation' ? 'd' : 's')+(refs.length+1)})
      }
    }
    const paths = new Set(refs.map(ref => ref.path))
    return {excerpts:refs, graph:evidenceGraph(head,refs,policy), limitations:[
      `Index coverage: ${refs.length} passages from ${paths.size} of ${head.files.length} fetched files. Up to 8 non-overlapping passages per eligible file, selected from its first 1,200 lines.`,
      ...(head.limitations?.map(l=>l.reason) ?? []),
    ]}
  }
  for (const [kind, rows] of Object.entries(candidates)) {
    const others = candidates[kind === 'source' ? 'documentation' : 'source']
    const overlap = new Set(others.flatMap((row) => [...row.words]))
    for (const row of rows)
      row.score += Math.min(8, [...row.words].filter((word) => overlap.has(word)).length * 2)
    rows.sort(
      (a, b) =>
        b.score - a.score ||
        (a.ref.path < b.ref.path ? -1 : a.ref.path > b.ref.path ? 1 : a.ref.line - b.ref.line),
    )
  }
  const excerpts: Excerpt[] = []
  for (const kind of ['documentation', 'source'] as const) {
    let count = 0,
      bytes = 0
    const occupied = new Map<string, Set<number>>()
    for (const row of candidates[kind]) {
      const lines = row.ref.excerpt.split('\n').map((_, i) => row.ref.line + i)
      const taken = occupied.get(row.ref.path) ?? new Set<number>()
      if (lines.some((line) => taken.has(line))) continue
      const size = utf8.encode(row.ref.path + row.ref.excerpt).length
      if (bytes + size > 2700) continue
      bytes += size
      for (const line of lines) taken.add(line)
      occupied.set(row.ref.path, taken)
      const ref = { ...row.ref, id: (kind === 'source' ? 's' : 'd') + ++count }
      excerpts.push(ref)
      if (count >= 10) break
    }
  }
  const limitations = ['The review covers only the selected lines.']
  if (head.limitations?.length || base.limitations?.length)
    limitations.push('The assessment read a partial repository snapshot.')
  if (!excerpts.some((e) => e.kind === 'documentation'))
    limitations.push('No eligible guide excerpts were available.')
  return { excerpts, limitations }
}
export function hostedPrompt(excerpts: Excerpt[], readerTask: ReaderTask = 'guide') {
  return readerPrompt(excerpts, readerTask, invalid)
}
export class InvalidReviewOutput extends Fault {
  constructor() { super(503, 'INVALID_MODEL_OUTPUT', 'The model could not substantiate its suggestions against the approved passages.') }
}
export function parseHostedOutput(text: string, excerpts: Excerpt[], task: ReaderTask = 'guide', draft = false) {
  return parseReaderOutput(text, excerpts, () => new InvalidReviewOutput(), false, task, draft)
}
export async function runHostedModel(
  binding: Ai,
  model: HostedModel,
  excerpts: Excerpt[],
  readerTask: ReaderTask = 'guide',
  onBeforeModelCall?: () => Promise<void>,
  graph?: EvidenceEdge[],
  cache?: IndexCache,
  authorizeRetrieval?: () => Promise<void>,
) {
  const retrieval = graph && onBeforeModelCall ? await indexEvidence(binding, excerpts, graph, readerTask, authorizeRetrieval ?? onBeforeModelCall, cache, onBeforeModelCall) : undefined
  const selected = retrieval && retrieval.initial.some(p => p.kind === 'documentation') ? retrieval.initial :
    retrieval ? [excerpts.find(e => e.kind === 'documentation')!, ...retrieval.initial] : excerpts
  const {system, prompt} = hostedPrompt(selected, readerTask)
  const result = await editWithEvidence(binding, model, system, prompt, excerpts, onBeforeModelCall, retrieval, async (text, supplied) => {
    try {
      const findings = await parseHostedOutput(text, supplied, readerTask, true)
      return findings.filter(needsCorroboration)
    } catch (error) { if (error instanceof InvalidReviewOutput) return null; throw error }
  })
  const findings = await parseHostedOutput(result.text, result.supplied, readerTask, true)
  return qualifyReaderFindings(findings.filter(finding => !result.offTask.has(finding.id)), result.verified, result.corrections)
}
