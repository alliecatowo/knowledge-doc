import { declarations, documentPage, markdownProseLines, policyDigest, publicationNavigation, type Policy, type Snapshot } from '@doc-maintain/engine'
import { containsControl, eligibleLine, suspicious, type ReaderTask } from '@doc-maintain/engine/reader-review'
import { boundedBlob, pinnedDocumentationTree, type DocumentationEntry } from './documentation'
import { evidenceGraph, readerProse } from './editor-retrieval'
import { ghRepoPath, repositoryClient, type Git } from './github'
import { reviewFileKind, type Excerpt, type ReviewContext } from './hosted-model'
import { headSha } from './snapshot'
import { denied, Fault, invalid, stale, type Bindings, type Repository, type Run } from './types'

const utf8 = new TextEncoder()
const oid = /^[a-f0-9]{40}$/
type Page = ReturnType<typeof documentPage>
type File = {path:string; blobId:string; text:string; kind:Excerpt['kind']; lines:(string | null)[]; prose:Set<number>; page?:Page}

// Mask front matter and HTML comments without shifting any Git line numbers.
function visibleLines(text:string, kind:Excerpt['kind']) {
  const lines = text.split('\n')
  let metadata = kind === 'documentation' && /^(?:---|\+\+\+)\s*$/.test(lines[0]), comment = false
  const toml = lines[0]?.trim() === '+++'
  return lines.map((raw,i) => {
    const line = raw.trimEnd()
    if (metadata) {
      if (i > 0 && (toml ? line === '+++' : /^(?:---|\.\.\.)$/.test(line))) metadata = false
      return null
    }
    if (kind === 'documentation' && (comment || line.includes('<!--'))) {
      // HTML accepts both --> and --!>. Drop the entire boundary line to
      // preserve exact quotations and keep an unclosed comment masked to EOF.
      for (const match of line.matchAll(/<!--|--!?>/g)) comment = match[0] === '<!--'
      return null
    }
    return suspicious(line) || containsControl(line,true) || line.length > 240 ? null : line
  })
}

function eligibleStart(line:string | null) {
  return line !== null && eligibleLine(line) && !/^\s*(?:`{3}|~{3}|\/\/\s*@generated|\*?\s*Copyright\b)/i.test(line)
}

// Compare short passages rather than whole-page vocabularies. General entities
// such as "repository" can corroborate a specific term but cannot select a page alone.
const commonWords = new Set(('the and with from this that these those when where which what while into then than only must also each your they you can may ' +
  'use using used page guide guides documentation step steps setup open choose before after first more about select once read see to for add').split(' '))
const generalEntities = new Set(['repository','workspace','project','account','service','setting','configuration','build','doc','file','command','code','example','test','script','directory','work','run','local','change','development','version','task','option','format','tool','step','output'])
function terms(line:string) {
  // A path or link URL is not prose corroboration.
  const prose = line.replace(/\]\([^)]*\)/g,']').toLowerCase()
  return new Set((prose.match(/[\p{L}\p{N}][\p{L}\p{N}_-]{2,63}/gu) ?? [])
    .filter(word => !commonWords.has(word)).map(word => word.replace(/ies$/,'y').replace(/(?<=[^s])s$/,'')))
}

const taskHeadings: Record<ReaderTask, RegExp | null> = {
  guide:null, setup:/\b(?:install\w*|set[ -]?up|getting started|prerequisites?|onboarding|quick[ -]?start)\b/i,
  usage:/\b(?:us(?:e|age)|configur\w*|examples?|running|workflow)\b/i,
  troubleshooting:/\b(?:troubleshoot\w*|failure\w*|errors?|diagnos\w*|debug\w*|recover\w*|fix(?:es)?)\b/i,
  navigation:/\b(?:navigation|routing|links?|destinations?|contents)\b/i,
}

export async function focusedPageContext(
  env:Bindings, repo:Repository, run:Run, policy:Policy, pagePath:string, indexed:boolean, authorizedGit?:Git, assessment?:ReviewContext, readerTask: ReaderTask = 'guide',
): Promise<ReviewContext> {
  const sha = repo.source_sha
  if (!sha || !oid.test(sha) || (run.expected_head && run.expected_head !== sha) ||
      run.workspace_id !== repo.workspace_id || run.repository_id !== repo.id || run.generation !== repo.generation ||
      run.mode !== 'check' || !['succeeded','incomplete'].includes(run.status) || (run.expires_at ?? 0) <= Date.now() ||
      repo.policy_digest !== await policyDigest(policy)) throw stale()
  if (policy.enabled === false || policy.inference?.enabled === false ||
      (indexed && policy.inference?.repository_index === false)) throw denied()
  if (reviewFileKind(pagePath,policy) !== 'documentation') throw denied()
  const git = authorizedGit ?? await repositoryClient(env,repo.installation_id,repo.github_repo_id)
  if (!authorizedGit && await headSha(git,repo.full_name,repo.default_branch) !== sha) throw stale()
  const root = ghRepoPath(repo.full_name) + '/git'
  const {tree} = await pinnedDocumentationTree(git,root,sha)
  if (tree.length > 50_000 || tree.reduce((size,e) => size + e.path.length,0) > 2_000_000)
    throw new Fault(422,'ANALYSIS_INCOMPLETE','The repository tree exceeds the page review inventory limit.')
  const isRegular = (e:DocumentationEntry) => e.type === 'blob' && ['100644','100755'].includes(e.mode) && oid.test(e.sha)
  const regular = new Map(tree.filter(isRegular).map(e => [e.path,e]))
  const opaque = tree.filter(e => e.type !== 'tree' && !isRegular(e)).map(e => e.path)
  const paths = [...regular.keys()]
  const nav = publicationNavigation(paths,{allowed:p => !!reviewFileKind(p,policy),opaquePaths:opaque,complete:true})
  if (nav.resolve(pagePath,'#').status !== 'page') throw denied()

  const maxFiles = Math.min(4, policy.limits?.max_candidate_files ?? 4)
  const maxFile = Math.min(65_536, policy.limits?.max_file_bytes ?? 65_536)
  const maxBytes = Math.min(196_608, policy.limits?.max_fetched_bytes ?? 196_608)
  const maxPassages = indexed ? 24 : 10, passageBytes = indexed ? 8_000 : 3_000
  const files = new Map<string,File>(), attempted = new Set<string>()
  let bytes = 0
  async function getFile(path:string): Promise<File | undefined> {
    const cached = files.get(path)
    if (cached) return cached
    const entry = regular.get(path), kind = reviewFileKind(path,policy)
    if (!entry || !kind || attempted.has(path) || attempted.size >= maxFiles ||
        !Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > maxFile || bytes + entry.size > maxBytes) return
    attempted.add(path)
    bytes += entry.size
    let text:string
    try { text = await boundedBlob(git,root,entry,maxFile) }
    catch (error) {
      if (path !== pagePath && error instanceof Fault && error.code === 'UNSUPPORTED_SCOPE') return
      throw error
    }
    const page = kind === 'documentation' ? documentPage(path,text,nav) : undefined
    if (page?.dynamic) return
    const file = {path,text,blobId:entry.sha,lines:visibleLines(text,kind),prose:page ? markdownProseLines(text) : new Set<number>(),kind,page}
    files.set(path,file)
    return file
  }

  const selected = await getFile(pagePath)
  if (!selected?.page) throw invalid('This page exceeds the review limits or requires a dynamic renderer.')
  const excerpts:Excerpt[] = []
  const occupied = new Map<string,Set<number>>()
  let usedBytes = 0
  function add(file:File, start:number, end = file.lines.length) {
    const used = occupied.get(file.path) ?? new Set<number>()
    if (used.has(start)) return true
    if (excerpts.length >= maxPassages) return false
    const first = file.lines[start]
    if (first == null || !eligibleStart(first)) return false
    let excerpt = first, stop = start + 1
    for (; stop < Math.min(start+5,end); stop++) {
      const next = file.lines[stop]
      if (next == null || used.has(stop) || /^#{1,6}\s/.test(next) || excerpt.length + next.length + 1 > 480) break
      excerpt += '\n'+next
    }
    excerpt = excerpt.trimEnd()
    let cost = utf8.encode(file.path + excerpt).length
    if (usedBytes + cost > passageBytes) {
      excerpt = first
      cost = utf8.encode(file.path + excerpt).length
      if (usedBytes + cost > passageBytes) return false
    }
    usedBytes += cost
    for (let line=start;line<start+excerpt.split('\n').length;line++) used.add(line)
    occupied.set(file.path,used)
    excerpts.push({id:(file.kind === 'source' ? 's' : 'd')+(excerpts.length+1),kind:file.kind,path:file.path,
      line:start+1,excerpt,blob_id:file.blobId})
    return true
  }
  let first = selected.lines.findIndex((line,i) => selected.prose.has(i) && readerProse(line))
  if (first < 0) first = (selected.page.links.find(link=>eligibleStart(selected.lines[link.line-1]))?.line ?? 0)-1
  if (first < 0 || !add(selected,first)) throw invalid('The selected page has no reviewable guide passage.')

  const seen = new Set<string>()
  for (const link of selected.page.links) {
    if (!link.path || (link.status !== 'page' && link.status !== 'asset') || !reviewFileKind(link.path,policy) ||
        !selected.lines[link.line-1] || !eligibleLine(selected.lines[link.line-1]!)) continue
    const key = JSON.stringify([link.path,link.anchor])
    if (seen.has(key)) continue
    seen.add(key)
    if (excerpts.length >= maxPassages || !add(selected,link.line-1)) continue
    const target = await getFile(link.path)
    if (!target) continue
    if (target.page) {
      const headings = target.page.headings
      const section = link.anchor ? headings.findIndex(h => h.anchor === link.anchor) : -1
      if (link.anchor && section < 0) continue
      const start = section < 0 ? 0 : headings[section].line-1
      const end = section < 0 ? target.lines.length : (headings[section+1]?.line ?? (target.page.truncated ? start+2 : target.lines.length+1))-1
      // For an anchor the downstream verifier receives only this exact excerpt.
      // A heading may be separated from the first usable sentence by long or
      // redacted lines. Search to the section boundary before giving up.
      let supplied = false
      for (let i=start;i<end;i++) {
        if (target.prose.has(i) && readerProse(target.lines[i]) && add(target,i,end)) {supplied=true;break}
      }
      if (!supplied && section<0) for (let i=start;i<end;i++) if (add(target,i,end)) break
    } else {
      // Source is read only for an explicit link on the selected page. Prefer a
      // named declaration that the guide actually mentions, with its pinned line.
      const symbols = declarations(target).symbols
      const declaration = symbols.find(s => selected.text.includes('`'+s.name+'`') || link.label === s.name)
      if (declaration) add(target,target.text.slice(0,declaration.start).split('\n').length-1)
      else {
        const start = target.lines.findIndex(line => !!line && eligibleLine(line))
        if (start >= 0) add(target,start)
      }
    }
  }
  // Retry against the same assessment candidate list. No repository-wide search
  // or embedding request is needed to find related passages for this preview.
  const guideLines = selected.lines.flatMap((line, i) =>
    line && selected.prose.has(i) && readerProse(line) ? [{line:i, terms:terms(line), text:line}] : []).slice(0,160)
  const related: {ref:Excerpt; targetLine:number; supportLine:number; score:number; symbol?:string}[] = []
  for (const ref of (assessment?.excerpts ?? []).slice(0,144)) {
    if (files.has(ref.path) || reviewFileKind(ref.path,policy) !== ref.kind || regular.get(ref.path)?.sha !== ref.blob_id ||
        !Number.isSafeInteger(ref.line) || ref.line < 1 || ref.excerpt.length > 480 ||
        nav.resolve(ref.path,'#').status !== 'page') continue
    const prior = ref.excerpt.split('\n'), priorProse = ref.kind==='documentation' ? markdownProseLines(ref.excerpt) : undefined
    let best:typeof related[number] | undefined
    for (let n=0;n<prior.length;n++) {
      const line = prior[n]
      if (!eligibleStart(line) || (priorProse && (!priorProse.has(n) || !readerProse(line)))) continue
      const words = terms(line)
      const identifier = ref.kind==='source' ? new Set(line.match(/[A-Za-z_$][\w$]*/g)) : undefined
      for (const guide of guideLines) {
        if (ref.kind === 'source') {
          const symbol = [...guide.text.matchAll(/`([A-Za-z_$][\w$]*)(?:\(\))?`/g)]
            .map(match => match[1]).find(name => identifier?.has(name))
          if (symbol && !best) best={ref,targetLine:guide.line,supportLine:n,score:20,symbol}
          continue
        }
        const shared = [...guide.terms].filter(word => words.has(word))
        const specific = shared.filter(word => !generalEntities.has(word))
        const score = 2*specific.length+shared.length
        // Two incidental terms on unrelated long paragraphs are weak evidence.
        const coverage = shared.length / Math.min(guide.terms.size,words.size)
        if (specific.length && shared.length>=2 && coverage>=0.35 && score>(best?.score ?? 0)) best={ref,targetLine:guide.line,supportLine:n,score}
      }
    }
    if (best) related.push(best)
  }
  related.sort((a,b) => b.score-a.score || a.targetLine-b.targetLine || a.ref.path.localeCompare(b.ref.path) ||
    (a.ref.line+a.supportLine)-(b.ref.line+b.supportLine))
  const addedRelated = new Set<string>()
  for (const match of related) {
    if (addedRelated.size>=2 || excerpts.length>=maxPassages || usedBytes>=passageBytes) break
    if (addedRelated.has(match.ref.path)) continue
    const target = await getFile(match.ref.path)
    if (!target) continue
    const refLines = match.ref.excerpt.split('\n'), start = match.ref.line-1
    if (!refLines.every((line,i) => target.lines[start+i] === line) || (target.page && !target.prose.has(start+match.supportLine))) continue
    if (match.symbol && !declarations(target).symbols.some(symbol => symbol.name===match.symbol &&
        target.text.slice(0,symbol.start).split('\n').length === match.ref.line+match.supportLine)) continue
    if (add(selected,match.targetLine) && add(target,start+match.supportLine,start+refLines.length)) addedRelated.add(target.path)
  }
  const headings = selected.page.headings
  const sections = headings.flatMap((heading,index) => {
    const start=heading.line, end=(headings[index+1]?.line ?? selected.lines.length+1)-1
    let firstBody = -1
    for (let line=start; line<end; line++) {
      if (!selected.prose.has(line) || !readerProse(selected.lines[line])) continue
      if (occupied.get(pagePath)?.has(line)) return []
      if (firstBody<0) firstBody=line
    }
    return firstBody<0 ? [] : [{start:firstBody,end,priority:!!taskHeadings[readerTask]?.test(heading.title)}]
  })
  for (const priority of [true,false]) {
    const group = sections.filter(section=>section.priority===priority)
    const count = Math.min(group.length,maxPassages-excerpts.length)
    for (let i=0;i<count;i++) {
      const section = group[count===1 ? group.length-1 : Math.round(i*(group.length-1)/(count-1))]
      add(selected,section.start,section.end)
    }
  }
  for (const line of selected.prose) {
    if (excerpts.length>=maxPassages) break
    if (readerProse(selected.lines[line])) add(selected,line)
  }
  const head:Snapshot = {origin:'commit',sha,paths,pathsComplete:true,opaquePaths:opaque,files:[...files.values()]}
  return {excerpts,graph:evidenceGraph(head,excerpts,policy),limitations:[
    ...(addedRelated.size ? [`Related supporting passages from this assessment are included from ${[...addedRelated].join(', ')}.`] : []),
    `This review covers ${excerpts.length} passages from the selected page, eligible direct links and matching assessment evidence. It can read up to ${maxFiles} files and include up to ${maxPassages} passages. Other pages and unselected lines are outside this review.`,
  ]}
}
