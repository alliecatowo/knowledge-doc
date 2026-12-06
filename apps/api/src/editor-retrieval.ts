import {eligibleLine} from '@doc-maintain/engine/reader-review'
import {
  namedImports,
  declarations,
  markdownFacts,
  markdownProseLines,
  documentPage,
  publicationNavigation,
  inScope,
  reservedWritePath,
  relativeTarget,
  selectedSourceLanguage,
  type Snapshot,
  type Policy,
} from '@doc-maintain/engine'
import type { PassageRelationship } from '@doc-maintain/engine/reader-review'
import type { Excerpt, ReaderTask } from './hosted-model'
import { unavailable } from './types'

// Assessments can start inside a fence. Reject standalone commands, regexes,
// key/value data and bare link lists before using the text to rank a new file.
export function readerProse(line:string | null) {
  if (!line || !eligibleLine(line) || /^\s*(?:[#{}|<>/$]|:::|["'][^"']+["']\s*:|[\w.-]+\s*[:=]\s*["'`{[])/.test(line)) return false
  const prose = line.replace(/`+[^`]*`+/g,' ').replace(/!?\[[^\]]*\]\([^)]*\)/g,' ').replace(/https?:\/\/\S+/g,' ')
  return (prose.match(/[\p{L}]{2,}/gu) ?? []).length >= 3 && /[\p{L}][,;:.!?]?\s+[\p{L}]/u.test(prose)
}

export type EvidenceEdge = PassageRelationship & {link?: {line:number; label:string; anchored:boolean; href?:string}}
export function evidenceGraph(head: Snapshot, refs: Excerpt[], policy: Policy): EvidenceEdge[] {
  const symbols = new Map<string, Excerpt[]>()
  const edges: EvidenceEdge[] = []
  const files = new Map(head.files.map((file) => [file.path, file]))
  const groups = new Map<string, Excerpt[]>()
  for (const ref of refs) {
    if (ref.blob_id !== files.get(ref.path)?.blobId || reservedWritePath(ref.path, policy) ||
        !inScope(ref.path, ref.kind === 'source' ? policy.source : policy.docs)) continue
    groups.set(ref.path, [...(groups.get(ref.path) ?? []), ref])
  }
  // Resolve against the actual publication tree; only approved documentation
  // passages may become either end of a navigation edge.
  const nav = publicationNavigation(head.paths ?? [...files.keys()], {
    allowed: path => groups.get(path)?.[0].kind === 'documentation',
    complete: head.pathsComplete === undefined ? !head.limitations?.length : head.pathsComplete && !!head.paths,
    opaquePaths: head.opaquePaths,
  })
  const bodies = new Map<string,Set<number>>()
  const pages = new Map<string, ReturnType<typeof documentPage>>()
  for (const [path, rows] of groups) {
    const file = files.get(path)
    if (file && rows[0].kind === 'documentation') pages.set(path, documentPage(path, file.text, nav))
  }
  const lineAt = (text: string, at: number) => text.slice(0, at).split('\n').length
  for (const [path, rows] of groups) {
    const file = files.get(path)
    if (!file || rows[0].kind !== 'source' || !selectedSourceLanguage(path, policy)) continue
    for (const symbol of declarations(file).symbols) {
      const line = lineAt(file.text, symbol.start)
      const ref = rows.find(
        (row) =>
          row.line <= line &&
          row.line + row.excerpt.split('\n').length > line &&
          row.excerpt.includes(symbol.name),
      )
      if (ref) symbols.set(symbol.name, [...(symbols.get(symbol.name) ?? []), ref])
    }
  }
  for (const [path, rows] of groups) {
    const file = files.get(path)
    if (file && rows[0].kind === 'source') {
      for (const imported of namedImports(file)) {
        const pathStem = relativeTarget(path, imported.module)
        if (!pathStem) continue
        const stems = [pathStem, pathStem.replace(/\.[cm]?js$/, '')]
        const targetPaths = new Set([
          pathStem,
          ...stems.flatMap((stem) =>
            ['.ts', '.js', '.mts', '.mjs', '.cts', '.cjs', '/index.ts', '/index.js'].map((ext) => stem + ext),
          ),
        ])
        const matches = symbols.get(imported.name)?.filter((ref) => targetPaths.has(ref.path))
        const line = lineAt(file.text, imported.start)
        const from = rows.find(
          (ref) =>
            ref.line <= line &&
            ref.line + ref.excerpt.split('\n').length > line &&
            ref.excerpt.includes(imported.name),
        )
        if (from && matches?.length === 1)
          edges.push({ from: from.id, to: matches[0].id, relation: 'imports' })
      }
    }
    if (!file || rows[0].kind !== 'documentation') continue
    const facts = markdownFacts(file)
    if (!facts.staticMdx) continue
    for (const span of facts.code) {
      const targets = symbols.get(span.value.replace(/\(\)$/, ''))
      if (targets?.length !== 1) continue
      const line = lineAt(file.text, span.start)
      const from = rows.find((row) => row.line <= line && row.line + row.excerpt.split('\n').length > line)
      if (from && from.id !== targets[0].id && from.excerpt.includes(span.value) &&
          !edges.some(edge => edge.from === from.id && edge.to === targets[0].id))
        edges.push({from: from.id, to: targets[0].id, relation: 'documents'})
    }

    const lines = file.text.split('\n')
    for (const link of pages.get(path)!.links) {
      if (link.status !== 'page' || !link.path) continue
      const targetPage = pages.get(link.path)
      if (!targetPage || targetPage.dynamic) continue
      // A reference-style link may not spell its destination on the link line.
      // Require the actual authored line to be in the approved source excerpt.
      const from = rows.find(row => {
        const approved = row.excerpt.split('\n')[link.line - row.line]
        return approved !== undefined && approved.trimEnd() === lines[link.line - 1]?.trimEnd()
      })
      if (!from) continue
      let candidates = groups.get(link.path)!
      if (link.anchor) {
        const index = targetPage.headings.findIndex(heading => heading.anchor === link.anchor)
        if (index < 0) continue
        const start = targetPage.headings[index].line
        const end = targetPage.headings[index + 1]?.line ?? (targetPage.truncated ? start + 1 : Infinity)
        candidates = candidates.filter(row =>
          row.line >= start && row.line + row.excerpt.split('\n').length <= end)
        if (candidates.length>1) {
          if (!bodies.has(link.path)) bodies.set(link.path,markdownProseLines(files.get(link.path)!.text))
          const body = bodies.get(link.path)!
          const substantive = candidates.filter(row=>row.excerpt.split('\n').some((line,i)=>body.has(row.line+i-1) && readerProse(line)))
          if (substantive.length) candidates=substantive
        }
      }
      const to = candidates.reduce<Excerpt | undefined>((first, row) => !first || row.line < first.line ? row : first, undefined)
      // The full-page parser can see the publication format and reference definitions
      // outside this excerpt. Pass only the label visible in the approved link line.
      if (to && to.id !== from.id && lines[link.line-1]?.includes(link.label))
        edges.push({from:from.id,to:to.id,relation:'links',link:{line:link.line,label:link.label,anchored:!!link.anchor,
          ...(lines[link.line-1].includes(link.target) ? {href:link.target} : {})}})
    }
  }
  return edges
}

const tasks: Record<ReaderTask, string> = {
  guide: 'Understand the guide instructions and their implementation.',
  setup: 'Install, configure, and start the project for the first time.',
  usage: 'Use the public API, commands, and examples.',
  troubleshooting: 'Diagnose errors and recover from common failures.',
  navigation: 'Find related guide pages and follow documentation links.',
}
export type EditorRetrieval = {
  initial: Excerpt[]
  semantic: (id: string) => Promise<Excerpt[]>
  neighbors: (id: string) => Promise<Excerpt[]>
}
export type IndexCache = { bucket: R2Bucket; key: string; identity: string; expires: number }
const dimension = 768
const model = '@cf/baai/bge-base-en-v1.5'
async function embed(binding: Ai, input: string[], authorize: () => Promise<void>) {
  const output: Float32Array[] = []
  for (let i = 0; i < input.length; i += 16) {
    await authorize()
    const text = input.slice(i, i + 16)
    const result = await binding.run(model, { text })
    if (!('data' in result) || !Array.isArray(result.data) || result.data.length !== text.length)
      throw unavailable('The embedding provider returned an incomplete index.')
    for (const vector of result.data) {
      if (!Array.isArray(vector) || vector.length !== dimension || !vector.every(Number.isFinite))
        throw unavailable('The embedding provider returned an invalid vector.')
      const norm = Math.hypot(...vector)
      if (!norm || !Number.isFinite(norm))
        throw unavailable('The embedding provider returned an empty vector.')
      output.push(Float32Array.from(vector, (n) => n / norm))
    }
  }
  return output
}
async function storedVectors(cache: IndexCache, count: number) {
  const obj = await cache.bucket.get(cache.key)
  if (
    !obj ||
    obj.customMetadata?.identity !== cache.identity ||
    obj.customMetadata?.expires !== String(cache.expires) ||
    cache.expires <= Date.now() ||
    obj.size !== count * dimension * 4
  )
    return
  const buffer = await obj.arrayBuffer()
  return Array.from({ length: count }, (_, i) => new Float32Array(buffer, i * dimension * 4, dimension))
}
export async function indexEvidence(
  binding: Ai,
  refs: Excerpt[],
  edges: EvidenceEdge[],
  task: ReaderTask,
  authorize: () => Promise<void>,
  cache?: IndexCache,
  beforeEmbedding = authorize,
): Promise<EditorRetrieval> {
  await authorize()
  if (!refs.length || refs.length > 144) throw unavailable('Invalid repository index size.')
  const taskList = Object.keys(tasks) as ReaderTask[]
  const query = taskList.indexOf(task)
  const offset = taskList.length
  let vectors: Float32Array[] | undefined = cache && (await storedVectors(cache, refs.length + offset))
  if (!vectors) {
    vectors = await embed(
      binding,
      [...Object.values(tasks), ...refs.map((ref) => ref.path + '\n' + ref.excerpt)],
      beforeEmbedding,
    )
    if (cache) {
      await authorize()
      if (cache.expires <= Date.now()) throw unavailable('The assessment has expired.')
      const packed = new Float32Array(vectors.length * dimension)
      vectors.forEach((vec, i) => packed.set(vec, i * dimension))
      await cache.bucket.put(cache.key, packed, {
        customMetadata: { identity: cache.identity, expires: String(cache.expires) },
      })
      try {
        await authorize()
      } catch (error) {
        await cache.bucket.delete(cache.key)
        throw error
      }
    }
  }
  const corpus = vectors
  function rank(query: number, exclude?: string) {
    return refs
      .map((ref, i) => ({
        ref,
        score: corpus[i + offset].reduce((sum, n, j) => sum + n * corpus[query][j], 0),
      }))
      .filter((item) => item.ref.id !== exclude)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map((item) => item.ref)
  }
  await authorize()
  return {
    initial: rank(query),
    async semantic(id) {
      await authorize()
      const i = refs.findIndex((ref) => ref.id === id)
      return i < 0 ? [] : rank(i + offset, id)
    },
    async neighbors(id) {
      await authorize()
      const ids = new Set(edges.flatMap((e) => (e.from === id ? [e.to] : e.to === id ? [e.from] : [])))
      return refs.filter((ref) => ids.has(ref.id)).slice(0, 8)
    },
  }
}
