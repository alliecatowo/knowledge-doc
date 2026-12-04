import { useState } from 'react'
import {
  ArrowUpRight,
  CreditCard,
  Download,
  LockKeyhole,
  ShieldCheck,
  SlidersHorizontal,
  Wallet,
} from 'lucide-react'
import {
  api,
  date,
  human,
  safeExternal,
  useResource,
  wsPath,
  type Catalog,
  type List,
  type Model,
} from '../lib/api'
import { Badge, Dialog, Empty, Fault, Loading, useAction } from '../components/common'
import { Button } from '../components/ui/button'
import { planTitle } from './Landing'
import { Team } from './Team'
import { navigate } from '../lib/nav'

export function Billing({
  workspace,
  returnState,
}: {
  workspace: Model<'Workspace'>
  returnState: string | null
}) {
  const base = wsPath(workspace.id),
    bill = useResource<Model<'Billing'>>(base + '/billing', returnState === 'return' ? 5000 : 0),
    catalog = useResource<Catalog>('/api/v1/catalog'),
    act = useAction()
  if (bill.error) return <Fault error={bill.error} retry={bill.refresh} />
  if (!bill.data) return <Loading>Loading subscription…</Loading>
  const account = bill.data
  const portal = () =>
    act.execute(async () => {
      const r = await api<Model<'Redirect'>>(base + '/billing/portal', { method: 'POST', body: {} })
      location.assign(safeExternal(r.url, ['billing.stripe.com']))
    })
  return (
    <>
      {returnState === 'cancel' && (
        <p role="status" className="notice">
          Checkout was canceled. Your current subscription is shown below.
        </p>
      )}
      {returnState === 'return' && (
        <p role="status" className="notice">
          Your subscription updates here after Stripe confirms any changes.
        </p>
      )}
      <div className="panel section-body">
        <span className="eyebrow">
          <CreditCard size={15} />
          Current subscription
        </span>
        <div className="title-line">
          <h2>{planTitle(account.plan_id)} plan</h2>
          <Badge value={account.status} />
        </div>
        {account.renews_at && <p>Current billing period ends {date(account.renews_at)}.</p>}
        {['past_due', 'grace', 'paused'].includes(account.status) && (
          <p>Review your invoices and payment method in the customer portal to restore billing.</p>
        )}
        {account.source === 'stripe' && (
          <Button variant="outline" disabled={act.pending} onClick={() => void portal()}>
            Manage subscription and invoices <ArrowUpRight size={16} />
          </Button>
        )}
      </div>
      {catalog.error ? (
        <Fault error={catalog.error} retry={catalog.refresh} />
      ) : !catalog.data ? (
        <Loading>Loading plans…</Loading>
      ) : (
        <>
          <h2 className="sub-heading">Workspace plans</h2>
          <p className="help">
            {catalog.data.checkout_enabled
              ? catalog.data.mode === 'test'
                ? 'Test mode. Use Stripe sandbox payment details.'
                : 'Monthly subscriptions renew until canceled. Manage cancellation in the customer portal.'
              : 'Paid checkout is closed. Planned monthly prices are shown below.'}
          </p>
          <div className="billing-plans">
            {catalog.data.plans.map((p) => (
              <div key={p.plan_id} className="panel price">
                <h3>{planTitle(p.plan_id)}</h3>
                <p className="amount">
                  ${p.monthly_cents / 100}
                  <small>/mo</small>
                </p>
                <p>
                  {p.active_repositories} active {p.active_repositories === 1 ? 'repository' : 'repositories'}
                </p>
                {p.plan_id === account.plan_id ? (
                  <span className="badge">Current plan</span>
                ) : p.plan_id !== 'free' && (account.source === 'none' || account.status === 'canceled') ? (
                  <Button
                    disabled={!catalog.data?.checkout_enabled || act.pending}
                    variant="outline"
                    size="small"
                    onClick={() =>
                      void act.execute(async () => {
                        const res = await api<Model<'Redirect'>>(base + '/billing/checkout', {
                          method: 'POST',
                          body: { plan_id: p.plan_id, interval: 'monthly' },
                        })
                        location.assign(safeExternal(res.url, ['checkout.stripe.com']))
                      })
                    }
                  >
                    {catalog.data?.checkout_enabled ? 'Choose ' + planTitle(p.plan_id) : 'Checkout closed'}
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
          <p className="help">
            Repository allowances apply to active maintenance. Model-provider spend and hosted analysis usage
            are tracked separately.
          </p>
        </>
      )}
      {act.feedback}
    </>
  )
}
export function Usage({ workspace }: { workspace: Model<'Workspace'> }) {
  const base = wsPath(workspace.id),
    used = useResource<Model<'Usage'>>(base + '/usage'),
    budget = useResource<Model<'Budget'>>(base + '/budget'),
    act = useAction()
  const [limit, setLimit] = useState('')
  const dollars = (n: number) =>
    new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 }).format(
      n / 1000000,
    )
  return (
    <>
      {used.error ? (
        <Fault error={used.error} retry={used.refresh} />
      ) : !used.data ? (
        <Loading>Loading usage…</Loading>
      ) : (
        <div className="panel section-body">
          <span className="eyebrow">
            <Wallet size={15} />
            Current period
          </span>
          <h2>Workspace usage</h2>
          <p>
            {date(used.data.period_start)} – {date(used.data.period_end)}
          </p>
          <dl className="facts">
            {[
              ['Active repositories', used.data.active_repositories],
              ['Hosted analysis units used', used.data.analysis_units_used],
              [
                'Model-provider spend' + (used.data.provider_cost_is_estimate ? ' (estimated)' : ''),
                dollars(used.data.provider_cost_micro_usd),
              ],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {budget.error ? (
        <Fault error={budget.error} retry={budget.refresh} />
      ) : budget.data ? (
        <div className="panel section-body">
          <span className="eyebrow">
            <SlidersHorizontal size={15} />
            Spending cap
          </span>
          <h2>{dollars(budget.data.limit_micro_usd)} limit</h2>
          <p>
            {dollars(budget.data.settled_micro_usd)} settled · {dollars(budget.data.reserved_micro_usd)}{' '}
            reserved · {budget.data.analysis_units_remaining} hosted units remaining
          </p>
          {['owner', 'admin'].includes(workspace.role) && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void act.execute(async () => {
                  await api(base + '/budget', {
                    method: 'PATCH',
                    revision: budget.data!.revision,
                    body: { limit_micro_usd: Math.round(Number(limit) * 1000000) },
                  })
                  setLimit('')
                  budget.refresh()
                  return 'Budget limit updated.'
                })
              }}
            >
              <label className="field">
                New hard spending cap (USD)
                <input
                  required
                  type="number"
                  min="0"
                  step="0.01"
                  value={limit}
                  onChange={(e) => setLimit(e.target.value)}
                />
              </label>
              <Button disabled={act.pending || !limit}>Save cap</Button>
            </form>
          )}
          {act.feedback}
        </div>
      ) : null}
    </>
  )
}
const jobPoll = (job: Model<'AsyncJob'>) => (['running', 'queued'].includes(job.status) ? 3000 : 0)
function Privacy({ workspace }: { workspace: Model<'Workspace'> }) {
  const base = wsPath(workspace.id),
    act = useAction(),
    [job, setJob] = useState<Model<'AsyncJob'>>(),
    [deleting, setDeleting] = useState(false),
    [confirm, setConfirm] = useState('')
  const result = useResource<Model<'AsyncJob'>>(
    job ? base + '/jobs/' + encodeURIComponent(job.id) : null,
    jobPoll,
  )
  const current = result.data || job
  const [includeSource, setIncludeSource] = useState(false)
  if (workspace.role !== 'owner')
    return (
      <div className="panel section-body">
        <h2>Workspace data</h2>
        <p>
          Your workspace owner can request an export or deletion. Review the public data handling summary for
          retention and processing details.
        </p>
        <a className="text-link" href="/data-handling.html">
          Read data handling
        </a>
      </div>
    )
  return (
    <>
      <div className="panel section-body">
        <span className="eyebrow">
          <LockKeyhole size={15} />
          Privacy and data
        </span>
        <h2>Export your workspace</h2>
        <p>
          Download workspace metadata. You can opt in to include accessible repository details and their
          latest assessments. Download links expire after one hour.
        </p>
        <label className="check-field">
          <input
            type="checkbox"
            checked={includeSource}
            onChange={(e) => setIncludeSource(e.target.checked)}
          />
          Include repository details and assessment evidence
        </label>
        <Button
          variant="outline"
          disabled={act.pending || current?.status === 'queued' || current?.status === 'running'}
          onClick={() =>
            void act.execute(async () => {
              const j = await api<Model<'AsyncJob'>>(base + '/exports', {
                method: 'POST',
                body: { include_source_artifacts: includeSource },
              })
              setJob(j)
              return 'Export requested.'
            })
          }
        >
          <Download size={16} />
          Request export
        </Button>
        {result.error && <Fault error={result.error} retry={result.refresh} />}
        {current && (
          <div className="list-row">
            <span>
              Export <Badge value={current.status} />
            </span>
            {current.status === 'succeeded' && (
              <a
                className="text-link"
                href={base + '/exports/' + encodeURIComponent(current.id) + '/download'}
                download
              >
                Download export
              </a>
            )}
          </div>
        )}
        {act.feedback}
      </div>
      {workspace.role === 'owner' && (
        <div className="panel section-body">
          <h2>Delete workspace</h2>
          <p>
            Request removal of hosted workspace data. GitHub repository files and existing pull requests
            remain under your control. Deletion requests cancellation of the workspace’s Stripe subscription.
            You can remove the GitHub App separately in GitHub.
          </p>
          <Button variant="danger" onClick={() => setDeleting(true)}>
            Delete workspace
          </Button>
        </div>
      )}
      {deleting && (
        <Dialog
          open={true}
          title="Request workspace deletion?"
          description="This permanently removes hosted workspace data. Export anything you need first."
          onOpenChange={setDeleting}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void act.execute(async () => {
                await api(base + '/deletion', {
                  method: 'POST',
                  body: { confirm_workspace_id: workspace.id },
                })
                setDeleting(false)
                navigate('/workspace')
                return 'Deletion requested.'
              })
            }}
          >
            <label className="field">
              Type {workspace.display_name} to confirm
              <input autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </label>
            <Button variant="danger" disabled={confirm !== workspace.display_name || act.pending}>
              Confirm deletion
            </Button>
          </form>
          {act.feedback}
        </Dialog>
      )}
    </>
  )
}
export function Settings({ workspace }: { workspace: Model<'Workspace'> }) {
  const admin = ['owner', 'admin'].includes(workspace.role),
    [tab, setTab] = useState('Privacy and data')
  return (
    <>
      <nav className="tabs" aria-label="Settings sections">
        {['Privacy and data', ...(admin ? ['Members', 'Providers'] : [])].map((t) => (
          <button key={t} onClick={() => setTab(t)} aria-current={t === tab ? 'page' : undefined}>
            {t}
          </button>
        ))}
      </nav>
      {tab === 'Privacy and data' ? (
        <Privacy workspace={workspace} />
      ) : tab === 'Members' ? (
        <Team workspace={workspace} />
      ) : (
        <div className="panel section-body">
          <span className="eyebrow">
            <ShieldCheck size={15} />
            Model processing
          </span>
          <h2>Deterministic analysis</h2>
          <p>
            The hosted checks run without submitting repository content to a model provider. Semantic analysis
            and bring-your-own-key processing are unavailable on this deployment.
          </p>
        </div>
      )}
    </>
  )
}
export function Activity({ workspace }: { workspace: Model<'Workspace'> }) {
  const audit = useResource<List<Model<'AuditEvent'>>>(wsPath(workspace.id) + '/audit', 60000)
  if (audit.error) return <Fault error={audit.error} retry={audit.refresh} />
  if (!audit.data) return <Loading>Loading activity…</Loading>
  return (
    <section className="panel">
      <div className="panel-caption">Workspace audit history</div>
      {audit.data.data.length ? (
        audit.data.data.map((e) => (
          <div className="list-row" key={e.id}>
            <span>
              <strong>{e.summary}</strong>
              <small>
                {human(e.action)} · {date(e.at)}
              </small>
            </span>
          </div>
        ))
      ) : (
        <Empty title="No recorded events">
          Workspace activity appears after an authorized action occurs.
        </Empty>
      )}
    </section>
  )
}
