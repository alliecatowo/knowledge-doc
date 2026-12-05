import * as Drawer from '@radix-ui/react-dialog'
import { useEffect, useRef, useState } from 'react'
import {
  Activity as ActivityIcon,
  ArrowRight,
  BookMarked,
  BookOpen,
  ChevronRight,
  CircleDot,
  CreditCard,
  FolderGit2,
  GitBranch,
  LayoutDashboard,
  LogOut,
  Menu,
  Plus,
  Search, Sparkles,
  Settings2,
  Wallet,
  X,
} from 'lucide-react'
import { ThemeSelect } from '../components/ThemeSelect'
import { Button } from '../components/ui/button'
import { Badge, Dialog, Empty, Fault, GitHub, Loading, Logo, useAction } from '../components/common'
import { api, RequestError, useResource, wsPath, type List, type Model } from '../lib/api'
import { closeAfterNavigation, Link, navigate, noteDialogOpen, usePageTitle, useRoute } from '../lib/nav'
import { Connection, CreateWorkspace, SignIn } from './Connect'
import { Activity, Billing, Settings, Usage } from './Settings'
import { Invitations } from './Team'
import { PublishedSites } from './PublishedSites'
import { FindingsInbox } from './FindingsInbox'
import { Repository } from './Repository'

const sections = [
  { id: 'overview', label: 'Overview', Icon: LayoutDashboard },
  { id: 'repos', label: 'Repositories', Icon: FolderGit2 },
  { id:'sites', label:'Documentation sites', Icon:BookOpen },
  { id: 'findings', label: 'Findings', Icon: CircleDot },
  { id: 'activity', label: 'Activity', Icon: ActivityIcon },
  { id: 'usage', label: 'Usage', Icon: Wallet },
  { id: 'billing', label: 'Billing', Icon: CreditCard },
  { id: 'settings', label: 'Settings', Icon: Settings2 },
]
function links(id: string, view: string, repo = '', tab = 'overview') {
  const q = new URLSearchParams({ workspace: id, view })
  if (repo) {
    q.set('repo', repo)
    q.set('tab', tab)
  }
  return '/workspace?' + q
}
export function Workspace() {
  const route = useRoute(),
    me = useResource<Model<'User'>>('/api/v1/me'),
    list = useResource<List<Model<'Workspace'>>>(me.data ? '/api/v1/workspaces' : null, 30000)
  const wanted = route.searchParams.get('workspace')
  const workspace = wanted ? list.data?.data.find((w) => w.id === wanted) : list.data?.data[0]
  const unavailable = list.error || (list.data?.data.length && !workspace && route.searchParams.get('view') !== 'new')
  usePageTitle(unavailable ? 'Workspace unavailable' : null)
  if (me.error)
    return (
      <SignIn
        error={me.error instanceof RequestError && me.error.status === 401 ? undefined : me.error}
        retry={me.refresh}
      />
    )
  if (!me.data)
    return (
      <main id="main" className="shell loading-page">
        <Logo />
        <Loading>Checking sign-in…</Loading>
      </main>
    )
  if (list.error)
    return (
      <main id="main" className="shell loading-page">
        <Logo />
        <Fault error={list.error} retry={list.refresh} />
      </main>
    )
  if (!list.data)
    return (
      <main id="main" className="shell loading-page">
        <Logo />
        <Loading>Loading your workspaces…</Loading>
      </main>
    )
  if (!list.data.data.length || route.searchParams.get('view') === 'new')
    return (
      <main id="main" className="auth-page">
        <div className="auth-top">
          <Logo />
        </div>
        <div className="auth-card">
          <CreateWorkspace
            onDone={(id) => {
              list.refresh()
              navigate(links(id, 'connect'))
            }}
          />
        </div>
      </main>
    )
  if (!workspace)
    return (
      <main id="main" className="shell loading-page">
        <Empty title="Workspace unavailable">
          Your account cannot access this workspace.{' '}
          <Link href="/workspace" className="text-link">
            Choose another workspace
          </Link>
        </Empty>
      </main>
    )
  return (
    <WorkspaceShell
      key={workspace.id}
      user={me.data}
      workspace={workspace}
      workspaces={list.data.data}
      reload={list.refresh}
    />
  )
}
function WorkspaceShell({
  user,
  workspace: w,
  workspaces,
  reload,
}: {
  reload: () => void
  user: Model<'User'>
  workspace: Model<'Workspace'>
  workspaces: Model<'Workspace'>[]
}) {
  const q = useRoute().searchParams,
    view = q.get('billing') ? 'billing' : q.get('view') || (w.role === 'billing' ? 'billing' : 'overview'),
    repoId = q.get('repo') || '',
    tab = q.get('tab') || 'overview'
  const allowed = sections.filter((s) =>
    w.role === 'billing'
      ? ['billing', 'usage'].includes(s.id)
      : s.id === 'billing'
        ? w.role === 'owner'
        : ['activity', 'usage'].includes(s.id)
          ? ['owner', 'admin'].includes(w.role)
          : true,
  )
  const canInstall = w.role === 'owner' || w.role === 'admin'
  const list = useResource<List<Model<'Repository'>>>(
    w.role === 'billing' ? null : wsPath(w.id) + '/repos',
    60000,
  )
  const [open, setOpen] = useState(false),
    [menu, setMenu] = useState(false),
    [query, setQuery] = useState(''),
    [filter, setFilter] = useState(''),
    [repoStatus, setRepoStatus] = useState('all'),
    action = useAction()
  const go = (v: string, r = '', t = 'overview') => links(w.id, v, r, t)
  useEffect(() => {
    function handle(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen((p) => !p)
      }
    }
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  }, [])
  useEffect(() => {
    setMenu(false)
    setOpen(false)
    setQuery('')
    setFilter('')
    setRepoStatus('all')
  }, [view, repoId, tab])
  const overviewBudget=useResource<Model<'Budget'>>(canInstall&&['overview','connect'].includes(view)?wsPath(w.id)+'/budget':null)
  const [reviewRepo,setReviewRepo]=useState('')
  const startingRepo=list.data?.data.find(r=>r.id===reviewRepo)??list.data?.data[0]
  const listedRepo = list.data?.data.find((r) => r.id === repoId)
  const explicitRepo = useResource<Model<'Repository'>>(repoId && list.data && !listedRepo && w.role !== 'billing' ? wsPath(w.id)+'/repos/'+encodeURIComponent(repoId) : null)
  const repo = listedRepo ?? explicitRepo.data
  const title =
    sections.find((s) => s.id === view)?.label || (view === 'connect' ? 'Connect GitHub' : 'Workspace')
  function repositoryRows() {
    if (list.error) return <Fault error={list.error} retry={list.refresh} />
    if (!list.data) return <Loading>Loading repositories…</Loading>
    if (!list.data.data.length)
      return (
        <Empty
          title="Connect your first repository"
          action={
            canInstall ? (
              <Button asChild>
                <Link href={go('connect')}>
                  <GitHub size={16} />
                  Choose repositories
                </Link>
              </Button>
            ) : undefined
          }
        >
          Select a repository to preview its documentation assessment. An owner can connect your workspace to
          GitHub. For guides and wiki pages from connected repositories, <Link href={go('sites')} className="text-link">open Documentation sites</Link>.
        </Empty>
      )
    const rows = list.data.data.filter(
      (r) =>
        (repoStatus === 'all' || r.status === repoStatus) &&
        r.full_name.toLowerCase().includes(filter.toLowerCase()),
    )
    return (
      <>
        {rows.length ? (
          rows.map((r) => (
            <Link
              key={r.id}
              className="item-button repo-row"
              href={go('repos', r.id, 'overview')}
            >
              <span className="item-icon">
                <BookMarked size={20} />
              </span>
              <span className="grow">
                <strong>{r.full_name}</strong>
                <small>{r.visibility}</small>
              </span>
              <span className="repo-branch">
                <GitBranch size={14} />
                {r.default_branch}
              </span>
              <Badge value={r.status} />
              <ChevronRight size={15} />
            </Link>
          ))
        ) : (
          <Empty
            title="No matching repositories"
            action={
              <Button
                size="small"
                variant="outline"
                onClick={() => {
                  setRepoStatus('all')
                  setFilter('')
                }}
              >
                Clear filters
              </Button>
            }
          >
            Try another name or maintenance state.
          </Empty>
        )}
      </>
    )
  }
  const canView = allowed.some((s) => s.id === view) || (view === 'connect' && canInstall)
  const drawerPage = useRef<number | null>(null)
  const commandInput = useRef<HTMLInputElement>(null)
  const heading = view === 'overview' ? 'Workspace overview' : title
  const detailView = repoId && view === 'repos'
  usePageTitle(!canView ? 'Access restricted' : detailView ? (list.error || (list.data && !repo) ? 'Repository unavailable' : null) : heading)
  const sidebarContent = (
    <>
      <div className="sidebar-brand">
        <Logo />
        <button className="mobile-menu icon" aria-label="Close navigation" onClick={() => setMenu(false)}>
          <X size={18} />
        </button>
      </div>
      <label className="workspace-switch">
        <span>Workspace</span>
        <select
          aria-label="Current workspace"
          value={w.id}
          onChange={(e) =>
            navigate(
              e.target.value === 'new'
                ? '/workspace?view=new'
                : links(
                    e.target.value,
                    workspaces.find((x) => x.id === e.target.value)?.role === 'billing'
                      ? 'billing'
                      : 'overview',
                  ),
            )
          }
        >
          {workspaces.map((item) => (
            <option key={item.id} value={item.id}>
              {item.display_name}
            </option>
          ))}
          <option value="new">Create workspace…</option>
        </select>
      </label>
      <nav aria-label="Workspace navigation">
        {allowed.map(({ id, label, Icon }) => (
          <Link key={id} aria-current={id === view ? 'page' : undefined} href={go(id)} onClick={() => setMenu(false)}>
            <Icon size={17} />
            {label}
          </Link>
        ))}
      </nav>
      <div className="sidebar-foot">
        <Link href="/pricing">
          <BookOpen size={16} />
          Plans and pricing
        </Link>
        <button
          disabled={action.pending}
          onClick={() =>
            void action.execute(async () => {
              await api('/api/auth/sign-out', { method: 'POST', body: {} })
              location.replace('/')
            })
          }
        >
          <LogOut size={16} />
          Sign out
        </button>
        <small>
          {user.display_name} · {w.role}
        </small>
        {action.feedback}
      </div>
    </>
  )
  return (
    <Drawer.Root open={menu} onOpenChange={setMenu}>
      <div className="workspace-shell">
        <aside className="sidebar">{sidebarContent}</aside>
        <Drawer.Portal>
          <Drawer.Overlay className="scrim" />
          <Drawer.Content className="sidebar visible mobile-drawer" aria-describedby={undefined}
            onOpenAutoFocus={() => { drawerPage.current = noteDialogOpen() }}
            onCloseAutoFocus={event => { closeAfterNavigation(event, drawerPage.current) }}>
            <Drawer.Title className="sr-only">Workspace navigation</Drawer.Title>
            {sidebarContent}
          </Drawer.Content>
        </Drawer.Portal>
        <div className="workspace-body">
          <header className="workspace-top">
            <Drawer.Trigger asChild>
              <button className="mobile-menu icon" aria-label="Open navigation">
                <Menu size={19} />
              </button>
            </Drawer.Trigger>
            <span>
              <GitBranch size={15} />
              {w.display_name}
            </span>
            <ChevronRight size={13} />
            <span>{title}</span>
            <button
              className="palette-button"
              onClick={() => setOpen(true)}
              aria-label="Search workspace"
              aria-keyshortcuts="Control+K Meta+K"
              title="Search workspace (⌘K or Ctrl+K)"
            >
              <Search size={15} />
              <span>Search</span>
            </button>
            <ThemeSelect />
          </header>
          <main id="main" className="workspace-main">
            {!canView ? (
              <Empty title="Access restricted">Choose a section available for your workspace role.</Empty>
            ) : repoId && view === 'repos' ? (
              list.error ? (
                <Fault error={list.error} retry={list.refresh} />
              ) : !list.data || (!repo && !explicitRepo.error) ? (
                <Loading />
              ) : repo ? (
                <Repository
                  key={repo.id}
                  workspace={w}
                  repo={repo}
                  tab={tab}
                  href={(t) => go('repos', repo.id, t)}
                  back={go('repos')}
                />
              ) : (
                <Empty title="Repository unavailable">
                  Check your repository grants and GitHub installation access.
                </Empty>
              )
            ) : (
              <>
                <div className="page-heading">
                  <div>
                    <h1>{heading}</h1>
                  </div>
                  {canInstall && ['overview', 'repos'].includes(view) && (
                    <Button asChild>
                      <Link href={go('connect')}>
                        <Plus size={16} />
                        Connect repository
                      </Link>
                    </Button>
                  )}
                </div>
                {view === 'connect' ? (
                  <Connection
                    workspace={w}
                    selected={(id) => {
                      list.refresh()
                      navigate(go('repos', id,'ai'))
                    }}
                  />
                ) : view === 'billing' ? (
                  <Billing workspace={w} returnState={q.get('billing')} />
                ) : view === 'sites' ? (
                  <PublishedSites workspace={w} />
                ) : view === 'findings' ? (
                  <FindingsInbox workspace={w.id} repoLink={(id,t)=>go('repos',id,t)} />
                ) : view === 'activity' ? (
                  <Activity workspace={w} />
                ) : view === 'usage' ? (
                  <Usage workspace={w} />
                ) : view === 'settings' ? (
                  <Settings workspace={w} />
                ) : (
                  <>
                    {view==='overview' && canInstall && <section className="panel section-body">
                      <h2>Review your guides with AI</h2>
                      <p>Choose a reader task and preview the exact guide excerpts before spending an included credit.</p>
                      {overviewBudget.data && <strong>{overviewBudget.data.analysis_units_remaining} included credits available</strong>}
                      {!!list.data?.data.length && list.data.data.length>1 && <label className="field">Guide repository<select value={startingRepo?.id} onChange={e=>setReviewRepo(e.target.value)}>{list.data.data.map(r=><option key={r.id} value={r.id}>{r.full_name}</option>)}</select></label>}
                      <div className="button-row"><Button asChild><Link href={startingRepo?go('repos',startingRepo.id,'ai'):go('connect')}><Sparkles size={15}/>{startingRepo?'Start an AI guide review':'Connect a repository for AI review'}</Link></Button></div>
                    </section>}
                    {view === 'overview' && (
                      <Invitations
                        accepted={(id) => {
                          reload()
                          navigate(links(id, 'overview'))
                        }}
                      />
                    )}
                    <section className="panel">
                      <div className="panel-caption">
                        <FolderGit2 size={17} />
                        Your repositories
                        <label className="repo-search">
                          <Search size={14} />
                          <input
                            aria-label="Filter repositories"
                            placeholder="Filter repositories"
                            value={filter}
                            onChange={(e) => setFilter(e.target.value)}
                          />
                        </label>
                      </div>
                      {list.data && list.data.data.length > 0 && (
                        <div className="repo-tools">
                          <label>
                            Maintenance state{' '}
                            <select
                              aria-label="Filter by maintenance state"
                              value={repoStatus}
                              onChange={(e) => setRepoStatus(e.target.value)}
                            >
                              <option value="all">All states</option>
                              {Array.from(new Set(list.data.data.map((r) => r.status)))
                                .sort()
                                .map((state) => (
                                  <option key={state} value={state}>
                                    {state}
                                  </option>
                                ))}
                            </select>
                          </label>
                        </div>
                      )}
                      {repositoryRows()}
                    </section>
                    {view === 'overview' && canInstall && (
                      <section className="overview-activity">
                        <h2>Recent activity</h2>
                        <Activity workspace={w} />
                      </section>
                    )}
                  </>
                )}
              </>
            )}
          </main>
        </div>
        {open && (
          <Dialog
            initialFocus={commandInput}
            open
            onOpenChange={setOpen}
            title="Search workspace"
            description="Find a repository or jump to a workspace section."
          >
            <label className="field">
              <span className="sr-only">Search commands</span>
              <input
                ref={commandInput}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search commands or repositories…"
              />
            </label>
            <div className="commands">
              {allowed
                .filter((s) => s.label.toLowerCase().includes(query.toLowerCase()))
                .map((s) => (
                  <Link key={s.id} href={go(s.id)} onClick={() => setOpen(false)}>
                    <s.Icon size={16} />
                    {s.label}
                    <ArrowRight size={14} />
                  </Link>
                ))}
              {list.data?.data
                .filter((r) => r.full_name.toLowerCase().includes(query.toLowerCase()))
                .map((r) => (
                  <Link key={r.id} href={go('repos', r.id)} onClick={() => setOpen(false)}>
                    <BookMarked size={16} />
                    {r.full_name}
                    <ArrowRight size={14} />
                  </Link>
                ))}
            </div>
          </Dialog>
        )}
      </div>
    </Drawer.Root>
  )
}
