import { useEffect, useReducer, useState } from 'react'
import { ArrowUpRight, BookOpen, Search } from 'lucide-react'
import { api, date, human, type Model } from '../lib/api'
import { Link } from '../lib/nav'
import { Badge, Empty, Fault, Loading } from '../components/common'
import './review.css'

type Page = Model<'WorkspaceInbox'>
type Item = Model<'InboxFinding'>

export function evidenceLink(repository:string, sha:string, path:string, locator:string) {
  const encode = encodeURIComponent
  return 'https://github.com/' + repository.split('/').map(encode).join('/') + '/blob/' + encode(sha) +
    '/' + path.split('/').map(encode).join('/') + (/^L\d+(?:-L\d+)?$/.test(locator) ? '#' + locator : '')
}

export function FindingsInbox({path, repository = false, repoLink}: {path:string; repository?:boolean; repoLink:(id:string, tab:string)=>string}) {
  const [page, setPage] = useState<{path:string; data:Item[]; repositories:Page['repositories']; done:boolean}>()
  const [problem, setProblem] = useState<Error>(), [attempt, refresh] = useReducer(n=>n+1, 0)
  const [origin, setOrigin] = useState('all'), [query, setQuery] = useState('')
  useEffect(() => {
    let current:AbortController | undefined
    async function read() {
      current?.abort()
      const controller = new AbortController()
      current = controller
      let cursor:string|null=null
      const seen = new Set<string>(), data:Item[] = [], repositories:Page['repositories'] = []
      setPage(undefined)
      setProblem(undefined)
      try {
        do {
          const batch:Page = await api<Page>(path+(cursor ? '?cursor='+encodeURIComponent(cursor) : ''), {signal:controller.signal})
          if (controller.signal.aborted) return
          data.push(...batch.data)
          repositories.push(...batch.repositories)
          cursor=batch.next_cursor
          if (cursor && seen.has(cursor)) throw new Error('The list changed during loading. Refresh the inbox.')
          if (cursor) seen.add(cursor)
          setPage({path, data:[...data], repositories:[...repositories], done:!cursor})
        } while(cursor)
      } catch(e) {
        if (!controller.signal.aborted) {setPage(undefined);setProblem(e instanceof Error ? e : new Error('Could not load findings.'))}
      }
    }
    void read()
    const visible = () => {if(!document.hidden) void read()}
    document.addEventListener('visibilitychange', visible)
    return () => {current?.abort();document.removeEventListener('visibilitychange', visible)}
  }, [path,attempt])
  if (problem) return <Fault error={problem} retry={refresh}/>
  if (!page || page.path !== path) return <Loading>Loading findings…</Loading>
  const items = page.data.filter(f => (origin === 'all' || (origin==='ai'?f.origin!=='deterministic':f.origin === origin)) &&
    (f.summary+' '+f.repository_name+' '+f.evidence.map(e=>e.path).join(' ')).toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a,b)=>b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id))
  const waiting = page.repositories.filter(r=>r.incomplete || !['pass','warn','fail'].includes(r.assessment))
  return <section className={repository ? "findings-inbox review-page" : "findings-inbox"} aria-label="Documentation findings">
    {repository && <header className="review-heading"><h2>Findings</h2></header>}
    <div className="inbox-filters">
      <fieldset className="inbox-source">
        <legend>Source</legend>
        <div>{[['all','All'], ['deterministic','Repository checks'], ['ai','AI reviews']].map(([value,label]) =>
          <label key={value}><input type="radio" name="finding-source" value={value} checked={origin === value}
            onChange={() => setOrigin(value)}/><span>{label}</span></label>
        )}</div>
      </fieldset>
      <label><span><Search size={14} aria-hidden /> Search findings</span>
        <input value={query} onChange={event => setQuery(event.target.value)} placeholder={repository ? 'Finding or file' : 'Finding, repository or file'}/>
      </label>
      <button className="text-link" onClick={refresh}>Refresh findings</button>
    </div>
    {(items.length > 0 || !page.done) && <p className="help" role="status">{items.length} {items.length === 1 ? 'finding' : 'findings'}{!repository && <> across {page.repositories.length} {page.repositories.length === 1 ? 'repository' : 'repositories'}</>}{!page.done && ' · Loading more…'}</p>}
    {items.length > 0 && <ul className="findings-list">{items.map(f => {
      const deterministic = f.origin === 'deterministic'
      const details = repoLink(f.repository_id, deterministic ? 'findings' : 'ai') +
        (deterministic ? '&finding=' + encodeURIComponent(f.id) + '&run=' + encodeURIComponent(f.run_id) : f.review_id ? '&review=' + encodeURIComponent(f.review_id) + '#finding-' + encodeURIComponent(f.id) : '')
      return <li key={f.repository_id+'/'+(f.review_id ?? f.run_id)+'/'+f.origin+'/'+f.id}>
        <details className="finding-disclosure">
          <summary>
            <div>
              <strong>{f.summary}</strong>
              <small>{!repository && f.repository_name + ' · '}{deterministic ? 'Repository check' : f.origin === 'hosted_ai' ? 'Included AI' : 'Your provider'}{!deterministic && f.evidence[0]?.path && <> · <span>{f.evidence[0].path}</span></>}</small>
            </div>
            <div className="inbox-meta">
              {f.severity && <Badge value={f.severity} />}
              <time dateTime={f.created_at}>{date(f.created_at)}</time>
            </div>
          </summary>
          <div className="finding-disclosure-detail">
            <p>{f.detail}</p>
            {f.evidence.length > 0 && <ul className="inbox-evidence" aria-label="Evidence at revision">{f.evidence.map((e,i) =>
              <li key={i}><a href={evidenceLink(f.repository_name,e.commit_sha,e.path,e.locator)} target="_blank" rel="noreferrer">
                <BookOpen size={14} aria-hidden />{e.path} · {e.locator}<ArrowUpRight size={13} aria-hidden />
              </a></li>)}</ul>}
            <Link className="text-link" href={details}>{deterministic ? 'Review finding' : 'Open AI review'}</Link>
          </div>
        </details>
      </li>
    })}</ul>}
    {!items.length && page.done && <Empty title={page.data.length ? 'No findings match your filter' : 'No current findings'}>
      {page.data.length ? 'Change the source or search terms to see more findings.' : 'Completed checks and AI reviews appear here when they find an issue.'}
    </Empty>}
    {repository && waiting.length > 0 && <Link className="text-link" href={repoLink(waiting[0].id,'runs')}>View assessment coverage</Link>}
    {!repository && waiting.length>0 && <details className="inbox-coverage"><summary>Coverage and pending assessments ({waiting.length})</summary>
      <ul>{waiting.map(r=><li key={r.id}><Link href={repoLink(r.id,'runs')}>{r.full_name}</Link> · {human(r.assessment)}{r.incomplete && ' · Part of the configured scope was unavailable.'}</li>)}</ul></details>}
  </section>
}
