import { useEffect, useState } from 'react'
import { ArrowUpRight, BookOpen, ChevronRight, Folder } from 'lucide-react'
import { Fault, Loading, Empty } from '../components/common'
import { RequestError, useResource, type Model } from '../lib/api'
import { Link, useRoute } from '../lib/nav'
import { evidenceLink } from './FindingsInbox'

interface Directory {folders:Map<string,Directory>; pages:string[]}
function directories(paths:string[]) {
  const root:Directory={folders:new Map(),pages:[]}
  for(const path of paths) {
    const parts=path.split('/');let current=root
    for(const folder of parts.slice(0,-1)){
      if(!current.folders.has(folder))current.folders.set(folder,{folders:new Map(),pages:[]})
      current=current.folders.get(folder)!
    }
    current.pages.push(path)
  }
  return root
}
function DirectoryTree({tree,selected,href,prefix='',filtering=false}:{tree:Directory;filtering?:boolean;selected?:string;href:(path:string)=>string;prefix?:string}) {
  return <ul className="directory-tree">
    {tree.pages.map(path=><li key={path}><Link aria-current={path===selected?'page':undefined} href={href(path)}>
      <BookOpen size={16} aria-hidden /><span>{path.split('/').at(-1)}</span></Link></li>)}
    {[...tree.folders].map(([label,folder])=><li key={label}><details open={filtering || selected?.startsWith(prefix+label+'/') || undefined}>
      <summary><ChevronRight className="directory-disclosure" size={15} aria-hidden /><Folder size={16} aria-hidden /><span>{label}</span></summary><DirectoryTree tree={folder} selected={selected} href={href} filtering={filtering} prefix={prefix+label+'/'}/></details></li>)}
  </ul>
}
export function DocumentationMap({base,repository,tabLink,reviewLink,siteLink}:{base:string;repository:string;tabLink:string;reviewLink?:string;siteLink:string}) {
  const route=useRoute(),target=route.searchParams.get('page'),rev=route.searchParams.get('revision'),anchor=route.searchParams.get('heading')
  const q=new URLSearchParams();if(target)q.set('page',target);if(rev)q.set('revision',rev)
  const map=useResource<Model<'DocumentationMap'>>(base+'/documentation'+(q.size?'?'+q:''))
  const [search, setSearch]=useState('')
  const selected=map.data?.selected
  useEffect(()=>{if(anchor && selected && selected.headings.some(h=>h.anchor===anchor)){
    const id=requestAnimationFrame(()=>document.getElementById('doc-heading-'+anchor)?.scrollIntoView({block:'center'}));return ()=>cancelAnimationFrame(id)
  }},[anchor,selected])
  const stalePage = target && rev && map.error instanceof RequestError && map.error.code === 'STALE_REVISION'
  if(map.error)return <section className="panel section-body"><h2>Documentation map</h2><Fault error={map.error} retry={stalePage ? undefined : map.refresh}/><Link className="text-link" href={stalePage ? tabLink+'&page='+encodeURIComponent(target!) : tabLink}>{stalePage ? 'Open this page at its current revision' : 'Open the current default branch'}</Link></section>
  if(!map.data)return <Loading>Reading the committed documentation tree…</Loading>
  const m=map.data
  if(!selected)return <Empty title="No Markdown pages in scope" action={<Link className="text-link" href={siteLink}>Documentation site</Link>}>
    You can create a starter site from the repository, or include existing guides in its documentation policy.
  </Empty>
  const pageLink=(path:string,fragment?:string|null)=>tabLink+'&page='+encodeURIComponent(path)+'&revision='+m.revision+(fragment?'&heading='+encodeURIComponent(fragment):'')
  const paths=m.pages.filter(p=>p.toLowerCase().includes(search.toLowerCase()))
  return <section className="documentation-view" aria-label="Repository documentation">
    {m.limited && <p className="notice">The outline lists the first 2,000 pages. Follow a resolved page link to open another page at this revision.</p>}
    <div className="documentation-columns">
      <nav aria-label="Documentation pages" className="page-index">
        <div className="documentation-index-heading"><h2>Pages</h2><span>{m.total_pages}</span></div>
        <label className="field"><span className="sr-only">Find a page</span>
          <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Find a page"/>
        </label>
        {paths.length ? <DirectoryTree tree={directories(paths)} filtering={!!search} selected={selected.path} href={pageLink}/> : <p>No matching pages.</p>}
      </nav>
      <article className="page-outline">
        <header className="documentation-page-heading">
          <p className="mono">{selected.path}</p>
          <h2>{selected.title}</h2>
          <div>
            <span className="help">Revision <code>{m.revision.slice(0,12)}</code></span>
            {reviewLink && !selected.dynamic && !selected.limitation && <Link className="text-link" href={reviewLink + '&' + new URLSearchParams({page_path:selected.path,page_revision:m.revision})}>Review this page</Link>}
            <a className="text-link" href={evidenceLink(repository,m.revision,selected.path,'')} target="_blank" rel="noreferrer">
              Read on GitHub <ArrowUpRight size={14} />
            </a>
          </div>
        </header>
        {selected.limitation && <p className="notice">{selected.limitation}</p>}
        {selected.dynamic && <p className="notice">The outline covers static Markdown. Dynamic MDX content has not been rendered.</p>}
        {selected.truncated && !selected.limitation && <p className="notice">This outline reached its heading or link limit.</p>}
        <h3>Page outline</h3>
        {selected.headings.length ? <ol className="outline-list">{selected.headings.map((h,i) => <li id={'doc-heading-'+h.anchor} key={i}
          style={{ paddingInlineStart: Math.min(h.level-1,4)*10 }}>
          <a href={evidenceLink(repository,m.revision,selected.path,'L'+h.line)} target="_blank" rel="noreferrer">{h.title}</a>
          <small>Line {h.line}</small>
        </li>)}</ol> : <p>No static headings available.</p>}
        {anchor && !selected.headings.some(h=>h.anchor===anchor) && <p className="notice">The linked heading #{anchor} was not found in the static outline.</p>}
        <h3>Links from this page</h3>
        {selected.links.length ? <ul className="outline-links">{selected.links.map((l,i) => <li key={i}>
          {l.status==='page' && l.path ? <Link href={pageLink(l.path,l.anchor)}>{l.label||l.target}</Link>
            : l.status==='asset' && l.path ? <a href={evidenceLink(repository,m.revision,l.path,'')} target="_blank" rel="noreferrer">{l.label||l.target}</a>
            : <span>{l.label||l.target}</span>}
          <small>{l.status==='page'?'Guide page':l.status==='asset'?'Repository file':l.status==='missing'?'Unresolved in repository':l.status==='external'?'External link': 'Unverified target'} · Line {l.line}</small>
        </li>)}</ul> : <p>No static Markdown links available.</p>}
      </article>
    </div>
  </section>
}
