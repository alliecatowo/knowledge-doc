import { ArrowRight, BookOpen, FolderGit2 } from 'lucide-react'
import { Badge, Empty, Fault, Loading } from '../components/common'
import { useResource, wsPath, type Model } from '../lib/api'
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
    (cursor ? '?' + new URLSearchParams({ cursor }) : ''))
  const admin = ['owner', 'admin'].includes(workspace.role)
  const address = (view: string, rest: Record<string, string> = {}) =>
    '/workspace?' + new URLSearchParams({ workspace: workspace.id, view, ...rest })
  if (listing.error) return <Fault error={listing.error} retry={listing.refresh} />
  if (!listing.data) return <Loading>Checking documentation sources…</Loading>
  const { data, next_cursor: next } = listing.data
  return <section aria-label="Documentation sources">
    <p className="page-description">Browse the committed pages and site configuration in your connected repositories.</p>
    {data.length ? <div className="publication-directory">{data.map(repo => {
      const revision = repo.revision
      const repository = (tab: string, rest?: Record<string, string>) =>
        address('repos', { repo: repo.repository_id, tab, ...rest })
      return <section key={repo.repository_id} className="publication-repository">
        <div className="publication-heading">
          <h2><Link href={repository('overview')}>{repo.full_name}</Link></h2>
          <div className="publication-state">
            <code>{repo.branch}</code>
            {repo.assessment ? <Link href={repository('runs')} title="Latest repository assessment"><Badge value={repo.assessment} /></Link>
              : <Link href={repository('runs')}>No assessment yet</Link>}
          </div>
        </div>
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
          {repo.can_prepare_site && <Link className="text-link publication-create" href={repository('authoring')}>
            Prepare a site proposal <ArrowRight size={14} aria-hidden />
          </Link>}
        </>}
      </section>
    })}</div> : !cursor && !next ? <Empty title="No connected documentation sources"
      action={admin && <Link className="text-link" href={address('connect')}><FolderGit2 size={16} aria-hidden /> Choose a repository</Link>}>
      Connect the repository that contains your guides, site or wiki pages.
    </Empty> : <p>No accessible repositories on this page.</p>}
    {(cursor || next) && <nav className="publication-pagination" aria-label="Documentation source pages">
      {cursor && <Link className="text-link" href={address('sites')}>First page</Link>}
      {next && <Link className="text-link" href={address('sites', { cursor: next })}>Next page <ArrowRight size={14} aria-hidden /></Link>}
    </nav>}
    <p className="help publication-help"><a className="text-link" href="/docs/publications">Manage documentation sources</a> · <a className="text-link" href="/docs/publishing">Publishing guide</a></p>
  </section>
}
