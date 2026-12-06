import { ArrowRight, ArrowUpRight, BookOpen, FolderGit2 } from 'lucide-react'
import { Badge, Empty, Fault, Loading } from '../components/common'
import { useResource, wsPath, type Model } from '../lib/api'
import { Button } from '../components/ui/button'
import { siteReaderUrl } from '../lib/site-reader'
import './site.css'
import { Link, useRoute } from '../lib/nav'

const formats: Record<Model<'DocumentationSource'>['format'], string> = {
  vitepress: 'VitePress',
  zola: 'Zola',
  sphinx: 'Possible Sphinx site',
  mkdocs: 'MkDocs',
  docusaurus: 'Docusaurus',
  wiki: 'Wiki-style Markdown',
  markdown: 'Markdown guides',
}

export function DocumentationSources({ workspace }: { workspace: Model<'Workspace'> }) {
  const cursor = useRoute().searchParams.get('cursor')
  const listing = useResource<Model<'WorkspaceDocumentationSources'>>(wsPath(workspace.id) + '/documentation-sources' +
    (cursor ? '?' + new URLSearchParams({ cursor }) : ''), 60000)
  const admin = ['owner', 'admin'].includes(workspace.role)
  const address = (view: string, rest: Record<string, string> = {}) =>
    '/workspace?' + new URLSearchParams({ workspace: workspace.id, view, ...rest })
  if (listing.error) return <Fault error={listing.error} retry={listing.refresh} />
  if (!listing.data) return <Loading>Checking repository sites…</Loading>
  const { data, next_cursor: next } = listing.data
  return <section aria-label="Repository sites">
    {data.length ? <div className="publication-directory">{data.map(repo => {
      const revision = repo.revision, site = repo.hosted_site
      const repository = (tab: string, rest?: Record<string, string>) =>
        address('repos', { repo: repo.repository_id, tab, ...rest })
      const open = site?.state === 'published' && siteReaderUrl(site.id)
      return <section key={repo.repository_id} className="publication-repository" aria-labelledby={'site-'+repo.repository_id}>
        <div className="publication-heading">
          <div><h2 id={'site-'+repo.repository_id}><Link href={repository('overview')}>{repo.full_name}</Link></h2>
            <p className="directory-site-state">{site ? (site.visibility==='public' ? 'Public site' : 'Private site') +
              (site.state==='refresh_pending' ? ' · Refresh pending' : ' · Published') :
              site===null ? 'No hosted site' : 'Site status unavailable'}</p>
          </div>
          <div className="directory-site-actions">
            {open && <Button asChild size="small"><a href={open} target="_blank" rel="noreferrer">Open site <ArrowUpRight size={14} aria-hidden/></a></Button>}
            {site && <Link className="text-link" href={repository('site')}>{repo.can_deploy_site ? 'Manage site' : 'Site details'}</Link>}
            {site===null && repo.can_deploy_site && <Button asChild size="small" variant="outline"><Link href={repository('site')}>Create a site</Link></Button>}
            {site===undefined && <Link className="text-link" href={repository('site')}>Check site status</Link>}
          </div>
        </div>
        <details className="directory-source-details"><summary>Repository sources <code>{repo.branch}</code></summary>
        {!revision ? (
          <p className="help">Documentation could not be checked. <Link className="text-link" href={repository('map')}>Open documentation map</Link></p>
        ) : <>
          {repo.sources.length ? <ul className="publication-sources">
            {repo.sources.map(source => <li key={source.format + '/' + source.path}>
              <BookOpen size={17} aria-hidden />
              <div>
                <strong>{formats[source.format]}</strong>
                {source.path && <code>{source.path}</code>}
                <small>{source.page_count ? source.page_count + (source.page_count === 1 ? ' Markdown page' : ' Markdown pages') : 'No in-scope Markdown pages'}</small>
              </div>
              {source.first_page && <Link href={repository('map', { page: source.first_page, revision })} className="text-link">
                Browse pages <ArrowRight size={14} aria-hidden />
              </Link>}
            </li>)}
          </ul> : <p className="help">No site configuration or in-scope Markdown pages detected.</p>}
          {repo.limited && <p className="help">Only the first 24 detected sources are shown. <Link className="text-link" href={repository('map')}>Open documentation map</Link></p>}
        </>}
          <div className="publication-state">{repo.assessment ? <Link href={repository('runs')} title="Latest repository assessment"><Badge value={repo.assessment}/></Link>
            : <Link href={repository('runs')}>No assessment yet</Link>}</div>
        </details>
      </section>
    })}</div> : !cursor && !next ? <Empty title="No connected repositories"
      action={admin && <Link className="text-link" href={address('connect')}><FolderGit2 size={16} aria-hidden /> Choose a repository</Link>}>
      Connect the repository that contains your guides, site or wiki pages.
    </Empty> : <p>No accessible repositories on this page.</p>}
    {(cursor || next) && <nav className="publication-pagination" aria-label="Sites pagination">
      {cursor && <Link className="text-link" href={address('sites')}>First page</Link>}
      {next && <Link className="text-link" href={address('sites', { cursor: next })}>Next page <ArrowRight size={14} aria-hidden /></Link>}
    </nav>}
    <p className="help publication-help"><a className="text-link" href="/docs/publishing">Publishing guide</a></p>
  </section>
}
