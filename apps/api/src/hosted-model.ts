import { evidenceGraph, indexEvidence, type EvidenceEdge, type IndexCache } from './editor-retrieval'
import { editWithEvidence, InvalidReviewOutput } from './hosted-agent'
import { pageNavigationEdges } from './hosted-navigation'
export { InvalidReviewOutput } from './hosted-agent'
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
import { invalid } from './types'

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
  const [qualified] = qualifyReaderFindings([retained])
  if (!qualified) return null
  const {corroborating_quote: _internal, ...finding} = qualified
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
export function reviewFileKind(path: string, policy: Policy): Excerpt['kind'] | undefined {
  if (!safePath(path) || path.length > 190 || secretOrVendor(path) || suspicious(path) || reservedWritePath(path,policy)) return
  const format = /\.mdx$/i.test(path) ? 'mdx' : 'markdown'
  if (/\.mdx?$/i.test(path) && inScope(path,policy.docs) && (!policy.docs.formats || policy.docs.formats.includes(format))) return 'documentation'
  if (/\.(?:[cm]?[jt]sx?|py|graphql|gql|json|ya?ml)$/i.test(path) && inScope(path,policy.source) && selectedSourceLanguage(path,policy)) return 'source'
}

export function hostedContext(head: Snapshot, base: Snapshot, policy: Policy, indexed = false): ReviewContext {
  const previous = new Map(base.files.map((file) => [file.path, file]))
  type Candidate = { ref: Excerpt; changed: boolean; words: Set<string>; score: number }
  const candidates: Record<Excerpt['kind'], Candidate[]> = { documentation: [], source: [] }
  const probes = new Map<string, Candidate>()
  const documentPools: Candidate[][] = []
  let hasPotentialLinks = false
  for (const file of head.files) {
    if (!file.blobId || !/^[a-f0-9]{40}$/.test(file.blobId)) continue
    const kind = reviewFileKind(file.path, policy)
    if (!kind) continue
    const doc = kind === 'documentation', src = kind === 'source'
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
    if (doc) {
      // Candidate discovery precedes ranking: a link late in a long guide should
      // not disappear behind 30 earlier snippets containing inline code. Only
      // the parsed evidence graph below can establish an actual relationship.
      const possibleLinks = local.filter(row => row.ref.excerpt.split('\n',1)[0].includes('['))
      if (possibleLinks.length) hasPotentialLinks = true
      const sections = local.filter(row => /^#{1,6}\s/.test(row.ref.excerpt) ||
        (row.ref.line > 1 && /^#{1,6}\s/.test(lines[row.ref.line - 2])))
      const endOfMetadata = lines[0]?.trim() === '---' ? lines.findIndex((line,i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(line)) : -1
      const openings = local.filter(row => row.ref.line > endOfMetadata + 1).slice(0,3)
      const probeRows = [...new Set([...possibleLinks.slice(0,32), ...sections.slice(0,32), ...openings])]
        .sort((a,b) => b.score - a.score || a.ref.line - b.ref.line)
      for (const row of probeRows) probes.set('p' + probes.size, row)
      local.sort((a,b) => b.score - a.score)
      documentPools.push([...new Set([...local.slice(0,30), ...probeRows])])
    } else {
      local.sort((a, b) => b.score - a.score)
      candidates.source.push(...local.slice(0, 30))
    }
  }
  const probeRefs = [...probes].map(([id,row]) => ({...row.ref,id}))
  const pairs = (hasPotentialLinks ? evidenceGraph(head,probeRefs,policy) : []).filter(edge => edge.relation === 'links')
    .map(edge => ({from:probes.get(edge.from)!,to:probes.get(edge.to)!}))
  // Prefer a link across guides and changed instructions, then the cheaper
  // pair. Reserving at most two passages per file leaves room for other findings.
  const costs = new Map([...probes.values()].map(row => [row, utf8.encode(row.ref.path + row.ref.excerpt).length]))
  const cost = (row: Candidate) => costs.get(row)!
  const priority = (pair: typeof pairs[number]) =>
    Number(pair.from.ref.path !== pair.to.ref.path) * 4 + Number(pair.from.changed) * 2 + Number(pair.to.changed)
  pairs.sort((a,b) => priority(b) - priority(a) || cost(a.from) + cost(a.to) - cost(b.from) - cost(b.to))
  const reserved = new Set<Candidate>()
  const perFile = new Map<string,Candidate[]>()
  const endLine = (row: Candidate) => row.ref.line + row.ref.excerpt.split('\n').length
  const overlaps = (a: Candidate, b: Candidate) => a.ref.line < endLine(b) && b.ref.line < endLine(a)
  let reservedBytes = 0
  for (const {from,to} of pairs) {
    if (from.ref.path === to.ref.path && overlaps(from,to)) continue
    const pending = [from,to].filter(row => !reserved.has(row))
    const size = pending.reduce((sum,row) => sum + cost(row), 0)
    if (!pending.length || (!indexed && (reserved.size + pending.length > 4 || reservedBytes + size > 1350))) continue
    const fits = pending.every(row => {
      const prior = perFile.get(row.ref.path) ?? []
      const additions = pending.filter(other => other.ref.path === row.ref.path).length
      return prior.length + additions <= 2 && !prior.some(other => overlaps(row,other))
    })
    if (!fits) continue
    for (const row of pending) {
      perFile.set(row.ref.path,[...(perFile.get(row.ref.path) ?? []),row])
      reserved.add(row)
    }
    reservedBytes += size
  }
  for (const pool of documentPools) {
    for (const row of pool) if (reserved.has(row)) row.score += 50
    pool.sort((a,b) => b.score - a.score)
    candidates.documentation.push(...pool.slice(0,30))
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
  return { excerpts, limitations, graph: evidenceGraph(head, excerpts, policy) }
}
export function hostedPrompt(excerpts: Excerpt[], readerTask: ReaderTask = 'guide', graph?: EvidenceEdge[], pagePath?: string) {
  return readerPrompt(excerpts, readerTask, invalid, graph?.map(({from,to,relation})=>({from,to,relation})), pagePath)
}
export function parseHostedOutput(text: string, excerpts: Excerpt[], task: ReaderTask = 'guide', draft = false, pagePath?: string) {
  return parseReaderOutput(text, excerpts, () => new InvalidReviewOutput(), false, task, draft, pagePath)
}
export async function runHostedReview(
  binding: Ai,
  model: HostedModel,
  excerpts: Excerpt[],
  readerTask: ReaderTask = 'guide',
  onBeforeModelCall?: () => Promise<void>,
  evidence?: { graph: EvidenceEdge[]; pagePath?: string; index?: { cache?: IndexCache; authorize?: () => Promise<void> } },
) {
  const pagePath = evidence?.pagePath
  const target = pagePath === undefined ? undefined : excerpts.find(ref => ref.kind === 'documentation' && ref.path === pagePath)
  if (pagePath !== undefined && !target) throw invalid('The selected page has no approved passages.')
  const refs = new Map(excerpts.map(ref => [ref.id,ref]))
  const graph = evidence?.graph ?? []
  const outgoing = target ? pageNavigationEdges(excerpts, graph, target.path) : []
  const contextGraph = target && readerTask === 'navigation' ? outgoing : graph
  const retrieval = evidence?.index && onBeforeModelCall
    ? await indexEvidence(binding, excerpts, graph, readerTask, evidence.index.authorize ?? onBeforeModelCall, evidence.index.cache, onBeforeModelCall)
    : undefined
  let selected = retrieval?.initial ?? excerpts
  if (retrieval && target) {
    const primary = selected.find(ref => ref.path === pagePath) ?? target
    const firstLink = outgoing[0]
    const required = firstLink ? [refs.get(firstLink.from)!, refs.get(firstLink.to)!, primary] : [primary]
    selected = [...new Set([...required, ...selected])].slice(0,5)
  } else if (retrieval && !selected.some(ref => ref.kind === 'documentation')) {
    selected = [excerpts.find(ref => ref.kind === 'documentation')!, ...selected]
  }
  const {system, prompt} = hostedPrompt(selected, readerTask, contextGraph, pagePath)
  const result = await editWithEvidence(binding, model, system, prompt, excerpts, onBeforeModelCall, retrieval, async (text, supplied) => {
    try {
      const findings = await parseHostedOutput(text, supplied, readerTask, true, pagePath)
      return readerTask === 'navigation' ? findings : findings.filter(needsCorroboration)
    } catch (error) { if (error instanceof InvalidReviewOutput) return null; throw error }
  }, contextGraph)
  if (result.navigationReview) return {findings:result.navigationReview.findings,navigation_coverage:result.navigationReview.coverage}
  const findings = await parseHostedOutput(result.text, result.supplied, readerTask, true, pagePath)
  const selectedFindings = findings.filter(finding=>!result.omitted.has(finding.id))
  const qualified = qualifyReaderFindings(selectedFindings, result.verified, result.corrections, result.conflicts)
  if ((selectedFindings.length && !qualified.length) || (readerTask==='navigation' && qualified.some(finding=>finding.kind==='supported_edit'))) throw new InvalidReviewOutput()
  return {findings:qualified}
}

export async function runHostedModel(...args:Parameters<typeof runHostedReview>) {
  return (await runHostedReview(...args)).findings
}
