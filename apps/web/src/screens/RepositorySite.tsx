import { useRef, useState } from 'react'
import { ArrowUpRight, BookOpen, GitBranch, Globe, LockKeyhole } from 'lucide-react'
import { Dialog, Fault, Loading, useAction } from '../components/common'
import { Button } from '../components/ui/button'
import { api, date, RequestError, useResource, type Model } from '../lib/api'
import {siteReaderUrl} from '../lib/site-reader'
import './site.css'

type Status = Model<'ManagedSiteStatus'>
type Props = {base:string; repository:string; branch:string; admin:boolean; owner:boolean; active:boolean; publicRepo:boolean}
type Confirmation = 'public' | 'unpublish'

export function RepositorySite(props:Props) {
  const [version, setVersion] = useState(0)
  return <SitePanel key={props.base + '/' + version} {...props} reload={() => setVersion(v=>v+1)}/>
}

function PublicConfirmation({endpoint,extending,close,published,refresh}:{
  endpoint:string; extending:boolean; close:()=>void; published:()=>void; refresh:()=>void
}) {
  const cancel = useRef<HTMLButtonElement>(null)
  const preview = useResource<Model<'ManagedSitePreview'>>(endpoint+'/preview')
  const action = useAction()
  const data = preview.data
  const stale = action.error instanceof RequestError && action.error.code==='STALE_REVISION'
  return <Dialog open title={extending ? 'Publish newly eligible pages?' : 'Make this site public?'}
    description="Anyone can read these pages without signing in. Future changes to these pages will also be public. Newly added paths require your approval."
    initialFocus={cancel} onOpenChange={visible=>{if(!visible && !action.pending)close()}}>
    {preview.error ? <Fault error={preview.error} retry={refresh}/> : !data ? <Loading>Checking the pages to publish…</Loading> :
      <div className="site-public-preview"><p>Publication revision <code>{data.head_sha}</code></p>
        <strong>Pages to publish</strong><ul>{data.paths.map(path=><li key={path}>{path}</li>)}</ul>
        {!!data.source_paths?.length && <><strong>Repository sources for the generated pages</strong><ul>{data.source_paths.map(path=><li key={path}>{path}</li>)}</ul></>}
        {!data.paths.length && <p>No eligible pages are available.</p>}
      </div>}
    {action.feedback}
    <div className="button-row"><button ref={cancel} className="button button-outline" disabled={action.pending} onClick={close}>Cancel</button>
      {stale ? <Button onClick={refresh}>Reload publication preview</Button> :
        <Button disabled={action.pending || !data?.paths.length || !data.plan_digest} onClick={()=>void action.execute(async()=>{
          if (!data) return
          await api(endpoint,{method:'POST',body:{visibility:'public',public_consent:true,expected_head:data.head_sha,plan_digest:data.plan_digest}})
          published()
        })}>{action.pending ? 'Publishing…' : 'Publish publicly'}</Button>}
    </div>
  </Dialog>
}

function SitePanel({base, repository, branch, admin, owner, active, publicRepo, reload}:Props & {reload:()=>void}) {
  const endpoint = base + '/site'
  const status = useResource<Status>(endpoint, 30000)
  const action = useAction()
  const [confirmation, setConfirmation] = useState<Confirmation>()
  const [previewVersion, setPreviewVersion] = useState(0)
  const cancel = useRef<HTMLButtonElement>(null)
  const site = status.data?.site
  const visibility = site?.visibility
  const publicAccess = visibility === 'public'
  const open = site && siteReaderUrl(site.id,site.url)
  const published = site?.state === 'published' && active
  const mayPublish = admin && active
  const mayPublishPublic = mayPublish && owner && publicRepo

  function deployPrivate() {
    void action.execute(async () => {
      try {
        await api<Status>(endpoint, {method:'POST',body:{visibility:'private'}})
        reload()
      } catch (error) {
        status.refresh()
        throw error
      }
    })
  }

  return <section className="repository-site" aria-labelledby="repository-site-title">
    <header><h2 id="repository-site-title">Documentation site</h2></header>
    {status.error ? <Fault error={status.error} retry={status.refresh}/> : !status.data ? <Loading>Checking deployment…</Loading> : !site ?
      <div className="site-launch">
        <BookOpen size={26} strokeWidth={1.5} aria-hidden/>
        <h3>Publish a private site</h3>
        <p>Publish existing guides from <strong>{repository}</strong>. If there are no guides, we can generate a starter handbook from package scripts or API declarations. Only workspace members with access to this repository can read it.</p>
        {mayPublish ? <><Button disabled={action.pending} onClick={deployPrivate}>{action.pending ? 'Deploying…' : 'Create and deploy'}</Button>
          <small>Up to 16 pages. Included on Free.</small></> : <p className="help">{admin ? 'Resume this repository to deploy its site.' : 'A repository administrator can deploy this site.'}</p>}
        {action.feedback}
      </div> : <>
        <div className="site-deployment">
          <div className="site-deployment-heading"><div>
            <p className="site-visibility">{publicAccess ? <Globe size={15} aria-hidden/> : <LockKeyhole size={15} aria-hidden/>}
              {publicAccess ? 'Public site' : 'Private site'}</p>
            <h3>{!active ? 'Repository paused' : published ? 'Published' : 'Refresh pending'}</h3>
          </div>
          {open && published && <Button asChild><a href={open} target="_blank" rel="noreferrer">Open site <ArrowUpRight size={16} aria-hidden/></a></Button>}</div>
          {!open && <p role="alert">The service returned an invalid site address.</p>}
          {mayPublish && !publicAccess && site.state==='refresh_pending' &&
            <Button variant="outline" disabled={action.pending} onClick={deployPrivate}>Refresh private site</Button>}
          <dl className="site-facts">
            <div><dt>Branch</dt><dd><GitBranch size={14} aria-hidden/>{branch}</dd></div>
            <div><dt>Published commit</dt><dd><code>{site.head_sha.slice(0,12)}</code></dd></div>
            <div><dt>Pages</dt><dd>{site.page_count}</dd></div>
            <div><dt>Last published</dt><dd><time dateTime={site.published_at}>{date(site.published_at)}</time></dd></div>
          </dl>
          <p className="help">{site.state === 'refresh_pending' ? 'The site is temporarily unavailable while its published pages are refreshed.' :
            publicAccess ? 'Default-branch changes refresh the approved pages. New pages require separate publication.' : 'Changes to the default branch refresh this site automatically.'}</p>
        </div>
        <section className="site-access"><div><h3>Reader access</h3>
          <p>{publicAccess ? 'Anyone with the link can read published pages without signing in.' : 'Readers must sign in with workspace and repository access.'}</p></div>
          <div className="button-row">
            {mayPublishPublic && <Button variant="outline" disabled={action.pending} onClick={()=>setConfirmation('public')}>{publicAccess ? 'Publish new pages…' : 'Make public'}</Button>}
            {mayPublish && publicAccess && <Button variant="outline" disabled={action.pending} onClick={deployPrivate}>Make private</Button>}
          </div>
        </section>
        {admin && <div className="site-unpublish"><Button variant="ghost" disabled={action.pending} onClick={()=>setConfirmation('unpublish')}>Unpublish site</Button></div>}
        {!confirmation && action.feedback}
        {confirmation==='public' && mayPublishPublic && <PublicConfirmation key={previewVersion} endpoint={endpoint} extending={publicAccess} refresh={()=>setPreviewVersion(v=>v+1)}
          close={()=>setConfirmation(undefined)} published={reload}/>}
        {confirmation==='unpublish' && admin && <Dialog open title="Unpublish this site?"
          description="Readers will lose access to this site. Your documentation files remain in the repository."
          initialFocus={cancel} onOpenChange={visible=>{if(!visible && !action.pending)setConfirmation(undefined)}}>
          <div className="button-row"><button ref={cancel} className="button button-outline" disabled={action.pending} onClick={()=>setConfirmation(undefined)}>Cancel</button>
            <Button variant="danger" disabled={action.pending} onClick={()=>void action.execute(async()=>{
                await api(endpoint,{method:'DELETE'}); reload()
              })}>Unpublish site</Button>
          </div>{action.feedback}
        </Dialog>}
      </>}
  </section>
}
