import { useState } from 'react'
import {
  ArrowUpRight,
  Download,
  SlidersHorizontal,
  Wallet,
} from 'lucide-react'
import {
  api,
  date,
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
import { ProviderKeys } from './Provider'
import { Team } from './Team'
import { Link, navigate, useRoute } from '../lib/nav'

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
  const currentPlan = catalog.data?.plans.find((plan) => plan.plan_id === account.plan_id)
  const checkoutAvailable =
    catalog.data?.checkout_enabled && (account.source === 'none' || account.status === 'canceled')
  const portal = () =>
    act.execute(async () => {
      const r = await api<Model<'Redirect'>>(base + '/billing/portal', { method: 'POST', body: {} })
      location.assign(safeExternal(r.url, ['billing.stripe.com']))
    })
  const checkout = (planId: string) =>
    act.execute(async () => {
      const res = await api<Model<'Redirect'>>(base + '/billing/checkout', {
        method: 'POST',
        body: { plan_id: planId, interval: 'monthly' },
      })
      location.assign(safeExternal(res.url, ['checkout.stripe.com']))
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
      <section className="max-w-3xl border-b border-[var(--line)] pb-5" aria-labelledby="current-plan">
        <div className="title-line">
          <h2 id="current-plan" className="text-2xl font-semibold tracking-tight">{planTitle(account.plan_id)} plan</h2>
          {account.status !== 'free' && <Badge value={account.status} />}
        </div>
        {currentPlan && (
          <p className="mt-2 text-[var(--muted)]">
            This plan covers {currentPlan.active_repositories} active{' '}
            {currentPlan.active_repositories === 1 ? 'repository' : 'repositories'}.
          </p>
        )}
        {account.renews_at && <p>Current billing period ends {date(account.renews_at)}.</p>}
        {['past_due', 'grace', 'paused'].includes(account.status) && (
          <p>Review your invoices and payment method in the customer portal to restore billing.</p>
        )}
        {account.source === 'stripe' && (
          <Button variant="outline" disabled={act.pending} onClick={() => void portal()}>
            Manage subscription and invoices <ArrowUpRight size={16} />
          </Button>
        )}
      </section>
      {catalog.error ? (
        <Fault error={catalog.error} retry={catalog.refresh} />
      ) : !catalog.data ? (
        <Loading>Loading plans…</Loading>
      ) : (
        <>
          <h2 id="plan-comparison" className="sub-heading">
            Compare plans
          </h2>
          <p className="help">
            {catalog.data.checkout_enabled
              ? catalog.data.mode === 'test'
                ? 'Sandbox checkout accepts Stripe test payment details. No money changes hands.'
                : 'Plans renew monthly. You can change or cancel your subscription in the Stripe customer portal.'
              : 'Paid plans are unavailable. Prices below show the planned monthly rates.'}
          </p>
          <table className="my-4 w-full max-w-3xl border-collapse text-left text-sm" aria-labelledby="plan-comparison">
            <thead>
              <tr className="border-y border-[var(--line)] text-[var(--muted)]">
                <th scope="col" className="py-3 pr-2 font-medium">Plan</th>
                <th scope="col" className="px-2 font-medium">Monthly price (USD)</th>
                <th scope="col" className="pl-2 text-right font-medium">Active repositories</th>
              </tr>
            </thead>
            <tbody>
              {catalog.data.plans.map((p) => (
                <tr key={p.plan_id} className="border-b border-[var(--line)]">
                  <th scope="row" aria-label={planTitle(p.plan_id)} className="py-3 pr-2 font-semibold">
                    {planTitle(p.plan_id)}
                    {checkoutAvailable && p.plan_id !== account.plan_id && p.plan_id !== 'free' && (
                      <div className="mt-2">
                        <Button
                          disabled={act.pending}
                          variant="outline"
                          size="small"
                          onClick={() => void checkout(p.plan_id)}
                        >
                          Choose {planTitle(p.plan_id)}
                        </Button>
                      </div>
                    )}
                  </th>
                  <td className="px-2 tabular-nums">${p.monthly_cents / 100}</td>
                  <td className="pl-2 text-right tabular-nums">{p.active_repositories}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="help">
            Usage shows hosted analysis units and model-provider costs separately from the subscription.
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
  const uncertain=useResource<List<{id:string;state:string;created_at:string}>>(budget.data?.reserved_micro_usd?base+'/inference/usage':null)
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
          {uncertain.error && <Fault error={uncertain.error} retry={uncertain.refresh}/>}
          {uncertain.data?.data.map(entry=><p key={entry.id} className="notice">OpenAI review {entry.id.slice(0,12)} · {entry.state==='uncertain'?'Provider outcome unknown; the maximum remains reserved pending reconciliation.':'Dispatch recorded; awaiting provider confirmation.'}</p>)}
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
        <p>Ask a workspace owner to export or delete this workspace.</p>
        <a className="text-link" href="/data-handling.html">
          How repository data is handled
        </a>
      </div>
    )
  return (
    <>
      <div className="panel section-body">
        <h2>Export your workspace</h2>
        <p>
          Download the workspace’s metadata. You can include details and recent assessments from repositories
          you can access. The download link is valid for one hour.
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
        <p className="help">
          <a className="text-link" href="/data-handling.html">How repository data is handled</a>
        </p>
      </div>
      {workspace.role === 'owner' && (
        <div className="panel section-body">
          <h2>Delete workspace</h2>
          <p>
            Deleting this workspace removes access immediately and schedules its data for deletion. It also
            requests cancellation of the workspace’s Stripe subscription. GitHub keeps the repositories and
            pull requests. You can uninstall the app in GitHub.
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
  const admin = ['owner', 'admin'].includes(workspace.role)
  const route = useRoute()
  const sections = [
    { id: 'privacy', label: 'Privacy and data' },
    ...(admin ? [{ id: 'members', label: 'Members' }, { id: 'providers', label: 'Providers' }] : []),
  ]
  const section = sections.find(item => item.id === route.searchParams.get('section')) ?? sections[0]
  return (
    <>
      <nav className="repository-tabs" aria-label="Settings sections">
        {sections.map(item => (
          <Link key={item.id} href={'/workspace?' + new URLSearchParams({ workspace: workspace.id, view: 'settings', section: item.id })}
            aria-current={item.id === section.id ? 'page' : undefined}>{item.label}</Link>
        ))}
      </nav>
      {section.id === 'privacy' ? (
        <Privacy workspace={workspace} />
      ) : section.id === 'members' ? (
        <Team workspace={workspace} />
      ) : (
        <>
          <section className="settings-local-provider">
            <h2>Repository review providers</h2>
            <p>Open a repository and choose <strong>Review → AI review</strong> to use included Cloudflare credits or connect an OpenAI, Anthropic or Gemini project key for that repository.</p>
            <Link className="text-link" href={'/workspace?workspace='+workspace.id+'&view=overview'}>Open workspace repositories</Link>
          </section>
          <section className="settings-local-provider">
            <h2>Local Codex</h2>
            <p>Use your eligible ChatGPT plan from the Knowledge Doc CLI.</p>
            <a className="text-link" href="/docs/codex">Set up device sign-in <ArrowUpRight size={14} /></a>
          </section>
          <ProviderKeys workspace={workspace}/>
        </>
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
              <strong>{eventSummary(e)}</strong>
              <small><time dateTime={e.at}>{date(e.at)}</time></small>
            </span>
          </div>
        ))
      ) : (
        <Empty title="No activity yet">
          Changes to spending caps, provider keys, and processing permissions appear here.
        </Empty>
      )}
    </section>
  )
}

const eventLabels: Record<string, string> = {
  'workspace.created': 'Workspace created',
  'budget.updated': 'Spending cap updated',
  'credential.created': 'Provider key added',
  'credential.rotated': 'Provider key replaced',
  'credential.revoked': 'Provider key revoked',
  'processing_consent.approved': 'Provider processing approved',
  'processing_consent.revoked': 'Provider processing permission revoked',
}

function eventSummary(event: Model<'AuditEvent'>) {
  if (event.summary && event.summary !== event.action) return event.summary
  return eventLabels[event.action] ?? event.action.replace(/[._]/g, ' ').replace(/^./, (letter) => letter.toUpperCase())
}
