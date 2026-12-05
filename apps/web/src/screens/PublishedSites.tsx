import { BookOpen, FolderGit2, ArrowUpRight } from 'lucide-react'
import { Empty, Fault, Loading } from '../components/common'
import { useResource, wsPath, type Model, type List } from '../lib/api'
import { Link } from '../lib/nav'

export function PublishedSites({ workspace }: { workspace: Model<'Workspace'> }) {
  const repos = useResource<List<Model<'Repository'>>>(wsPath(workspace.id) + '/repos')
  const admin = ['owner','admin'].includes(workspace.role)
  const address = (view: string, rest: Record<string,string> = {}) =>
    '/workspace?' + new URLSearchParams({ workspace: workspace.id, view, ...rest })
  if (repos.error) return <Fault error={repos.error} retry={repos.refresh} />
  if (!repos.data) return <Loading>Loading documentation sources…</Loading>
  return <section aria-label="Repository publications">
    <p className="page-description">Open the Markdown behind your documentation site or team wiki. Browse a page, its headings, and the other guides it links to.</p>
    {repos.data.data.length ? <div className="panel">
      {repos.data.data.map(repo => <div className="repo-row item-button" key={repo.id}>
        <span className="item-icon"><BookOpen size={20} aria-hidden /></span>
        <div className="grow"><strong>{repo.full_name}</strong><small>{repo.default_branch} · {repo.visibility}</small></div>
        <Link className="text-link" href={address('repos',{repo:repo.id,tab:'map'})}>Browse pages <ArrowUpRight size={14} aria-hidden /></Link>
        {admin && <Link className="text-link" href={address('repos',{repo:repo.id,tab:'authoring'})}>Start a site</Link>}
      </div>)}
    </div> : <Empty title="Connect the repository that holds your documentation"
      action={admin && <Link className="text-link" href={address('connect')}><FolderGit2 size={16} aria-hidden /> Choose a repository</Link>}>
      Select the repository for a VitePress site, a Zola site, or Markdown wiki pages. It can live separately from the application it documents.
    </Empty>}
    <p><a className="text-link" href="/docs/publications">Working with documentation sites</a></p>
  </section>
}
