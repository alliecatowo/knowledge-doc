import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, Copy } from 'lucide-react'
import { Button } from '../components/ui/button'
import { Empty, Fault, GitHub, Loading, Logo, useAction } from '../components/common'
import { api, signInWithGitHub, safeExternal, useResource, wsPath, type AvailableRepo, type List, type Model } from '../lib/api'
import { Link, navigate, usePageTitle, useRoute } from '../lib/nav'

export function installationHint(value: string | null) {
  return value && /^[1-9][0-9]{0,19}$/.test(value) ? value : null
}

function reviewDestination(params: URLSearchParams) {
  const workspace = params.get('workspace'), repo = params.get('repo'), review = params.get('review')
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
  if (params.get('view') !== 'repos' || params.get('tab') !== 'ai' ||
      !workspace || !uuid.test(workspace) || !repo || !uuid.test(repo)) return
  const destination = new URLSearchParams({workspace, view:'repos', repo, tab:'ai'})
  if (review && uuid.test(review)) destination.set('review', review)
  else if (params.get('action') === 'new') destination.set('action', 'new')
  return destination
}

export function SignIn({ error, retry }: { error?: Error; retry?: () => void }) {
  usePageTitle('Sign in with GitHub')
  const action = useAction()
  const route = useRoute()
  const hint = installationHint(route.searchParams.get('installation'))
  const continueSetup = hint && route.searchParams.get('view') === 'connect'
  return (
    <main id="main" className="auth-page signin-page">
      <div className="auth-top">
        <Logo />
      </div>
      <div className="auth-card">
        <div className="signin-context">
          <GitHub size={26} />
          <h1>Sign in with GitHub</h1>
          <p>Open your workspace to review documentation changes across the repositories you maintain.</p>
        </div>
        {error && <Fault error={error} retry={retry} />}
        <Button
          disabled={action.pending}
          onClick={() => void action.execute(() => signInWithGitHub(continueSetup
            ? new URLSearchParams({ view: 'connect', installation: hint })
            : reviewDestination(route.searchParams)))}
        >
          <GitHub />
          {action.pending ? 'Connecting…' : 'Continue with GitHub'}
          <ArrowRight size={16} />
        </Button>
        {action.feedback}
        <section className="signin-permissions">
          <h2>When you connect a repository</h2>
          <p>
            You select repositories on GitHub. The app receives content access across each one. Your first
            assessment only reads files.
          </p>
          <p>
            You can authorize a proposal after reviewing the evidence. Recurring maintenance needs its own
            approval.
          </p>
        </section>
        <Link className="back" href="/">
          <ArrowLeft size={14} />
          Back to home
        </Link>
      </div>
    </main>
  )
}
export function CreateWorkspace({ onDone }: { onDone: (id: string) => void }) {
  usePageTitle('Create a workspace')
  const [name, setName] = useState('')
  const action = useAction()
  return (
    <div className="panel section-body">
      <h1>Create a workspace</h1>
      <p>A workspace keeps your repositories, settings and billing together.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void action.execute(async () => {
            const w = await api<Model<'Workspace'>>('/api/v1/workspaces', {
              method: 'POST',
              body: { display_name: name.trim() },
            })
            onDone(w.id)
          })
        }}
      >
        <label className="field">
          Workspace name
          <input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <Button disabled={!name.trim() || action.pending}>Create workspace</Button>
      </form>
      {action.feedback}
    </div>
  )
}
const pendingKey = 'repository-installation-flow'
type PendingFlow = { workspace: string; flow: string; url: string }
function readPending(): PendingFlow | undefined {
  try {
    return JSON.parse(sessionStorage.getItem(pendingKey) || 'null') || undefined
  } catch {
    return undefined
  }
}
export function ConnectCallback() {
  const q = new URLSearchParams(location.search),
    pending = readPending(),
    flow = q.get('state'),
    installation = q.get('installation_id'),
    waiting = q.get('setup_action') === 'request'
  const [error, setError] = useState<Error>(),
    [retry, setRetry] = useState(0),
    [copied, setCopied] = useState(false)
  const w = pending?.workspace
  const external = !waiting && !q.has('state') ? installationHint(installation) : null
  useEffect(() => {
    if (waiting || !w || !flow || !installation || pending?.flow !== flow) return
    let active = true
    void api(wsPath(w) + '/installations', {
      method: 'POST',
      idempotency: flow,
      body: { flow_id: flow, github_installation_id: installation },
    })
      .then(() => {
        if (!active) return
        sessionStorage.removeItem(pendingKey)
        navigate('/workspace?workspace=' + encodeURIComponent(w) + '&view=connect', true)
      })
      .catch((e) => {
        if (active) setError(e)
      })
    return () => {
      active = false
    }
  }, [w, flow, installation, pending?.flow, waiting, retry])
  return (
    <main id="main" className="auth-page">
      <div className="auth-top">
        <Logo />
      </div>
      <div className="auth-card">
        <div className="block-icon">
          <GitHub />
        </div>
        <h1>{waiting ? 'Waiting for your GitHub administrator' : 'Connect the installation'}</h1>
        {waiting ? (
          <>
            <p>
              Your organization must approve the GitHub App. Return to the workspace once access is granted.
            </p>
            {pending && (
              <Button
                variant="outline"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(pending.url.split('?')[0])
                    .then(() => setCopied(true))
                    .catch(() => setError(new Error('Copy the installation URL from your GitHub settings.')))
                }}
              >
                <Copy size={16} />
                {copied ? 'Copied request link' : 'Copy installation link'}
              </Button>
            )}
          </>
        ) : external ? (
          <p>Sign in and choose a workspace to connect this GitHub App installation. Knowledge Doc verifies your GitHub access before connecting it.</p>
        ) : !w || !flow || !installation || pending?.flow !== flow ? (
          <p>
            This browser has no matching installation request. Start a fresh connection from the workspace you
            administer.
          </p>
        ) : error ? (
          <Fault
            error={error}
            retry={() => {
              setError(undefined)
              setRetry((r) => r + 1)
            }}
          />
        ) : (
          <Loading>Verifying installation access…</Loading>
        )}
        {waiting && error && <Fault error={error} />}
        <Button asChild variant="outline">
          <Link href={external ? '/workspace?' + new URLSearchParams({ view: 'connect', installation: external }) : '/workspace'}>
            {external ? 'Continue setup' : 'Return to workspace'}
          </Link>
        </Button>
      </div>
    </main>
  )
}
export function Connection({
  workspace,
  selected,
}: {
  workspace: Model<'Workspace'>
  selected: (repo: Model<'Repository'>) => void
}) {
  const base = wsPath(workspace.id),
    bindings = useResource<List<Model<'Installation'>>>(base + '/installations'),
    action = useAction()
  const hint = installationHint(useRoute().searchParams.get('installation'))
  const [installation, setInstallation] = useState(''),
    [cursors, setCursors] = useState<string[]>(['1'])
  const active = bindings.data?.data.filter((x) => x.status === 'active') || []
  const id =
    active.find((x) => x.github_installation_id === installation)?.github_installation_id ||
    active[0]?.github_installation_id
  const repos = useResource<List<AvailableRepo>>(
    id
      ? base +
          '/installations/' +
          encodeURIComponent(id) +
          '/repositories?cursor=' +
          encodeURIComponent(cursors.at(-1)!)
      : null,
  )
  async function connectExisting(installationId: string) {
    const flow = await api<Model<'InstallationFlow'>>(base + '/installation-flows', { method: 'POST', body: {} })
    await api(base + '/installations', {
      method: 'POST',
      idempotency: flow.flow_id,
      body: { flow_id: flow.flow_id, github_installation_id: installationId },
    })
    const params = new URLSearchParams({ workspace: workspace.id, view: 'connect' })
    setInstallation(installationId)
    setCursors(['1'])
    bindings.refresh()
    navigate('/workspace?' + params, true)
    return 'GitHub App installation connected.'
  }
  return (
    <>
      <div className="panel section-body">
        <span className="eyebrow">
          <GitHub size={16} />
          GitHub App
        </span>
        <h2>Connect your documentation repository</h2>
        <p>
          Select the GitHub repository where your team maintains its guides or wiki. The first assessment reads
          the repository and prepares passages for your review. You approve the passages before the agent receives them.
        </p>
        {hint && <div className="button-row">
          <Button disabled={action.pending} onClick={() => void action.execute(() => connectExisting(hint))}>
            Connect this GitHub App installation <ArrowRight size={15} />
          </Button>
          <Link className="text-link" href={'/workspace?' + new URLSearchParams({ workspace: workspace.id, view: 'connect' })}>
            Choose a different installation
          </Link>
        </div>}
        {!hint && <Button
          disabled={action.pending}
          onClick={() =>
            void action.execute(async () => {
              const f = await api<Model<'InstallationFlow'>>(base + '/installation-flows', {
                method: 'POST',
                body: {},
              })
              const url = safeExternal(f.url, ['github.com'])
              sessionStorage.setItem(
                pendingKey,
                JSON.stringify({ workspace: workspace.id, flow: f.flow_id, url }),
              )
              location.assign(url)
            })
          }
        >
          <GitHub />
          Install on GitHub <ArrowRight size={15} />
        </Button>}
        {action.feedback}
      </div>
      {bindings.error ? (
        <Fault error={bindings.error} retry={bindings.refresh} />
      ) : !bindings.data ? (
        <Loading>Checking installations…</Loading>
      ) : active.length > 0 ? (
        <section className="panel section-body">
          <h2>Select an installed repository</h2>
          <label className="field">
            GitHub account
            <select
              value={id}
              onChange={(e) => {
                setInstallation(e.target.value)
                setCursors(['1'])
              }}
            >
              {active.map((i) => (
                <option key={i.github_installation_id} value={i.github_installation_id}>
                  {i.account_name}
                </option>
              ))}
            </select>
          </label>
          {repos.error ? (
            <Fault error={repos.error} retry={repos.refresh} />
          ) : !repos.data ? (
            <Loading>Reading repository choices…</Loading>
          ) : repos.data.data.length ? (
            repos.data.data.map((r) => (
              <div key={r.github_repo_id} className="list-row">
                <span>
                  <strong>{r.full_name}</strong>
                  <small>
                    {r.visibility} · {r.default_branch}
                  </small>
                </span>
                <Button
                  variant="outline"
                  size="small"
                  aria-label={'Select ' + r.full_name}
                  disabled={action.pending}
                  onClick={() =>
                    void action.execute(async () => {
                      const result = await api<Model<'Repository'>>(base + '/repos', {
                        method: 'POST',
                        body: { github_installation_id: id, github_repo_id: r.github_repo_id },
                      })
                      selected(result)
                    })
                  }
                >
                  <Check size={15} />
                  Select
                </Button>
              </div>
            ))
          ) : (
            <Empty title="No available repositories">
              Update repository selection in your GitHub App installation.
            </Empty>
          )}
          {repos.data && (
            <div className="button-row">
              {cursors.length > 1 && (
                <Button size="small" variant="outline" onClick={() => setCursors((cs) => cs.slice(0, -1))}>
                  Previous page
                </Button>
              )}
              {repos.data.next_cursor && (
                <Button
                  size="small"
                  variant="outline"
                  onClick={() => setCursors((cs) => [...cs, repos.data!.next_cursor!])}
                >
                  Next page
                </Button>
              )}
            </div>
          )}
        </section>
      ) : null}
    </>
  )
}
