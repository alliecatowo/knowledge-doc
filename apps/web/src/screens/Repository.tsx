import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  FileCode2,
  FileText,
  GitBranch,
  GitPullRequest,
  Pause,
  Play,
  Sparkles,
} from 'lucide-react'
import { api, date, human, useResource, wsPath, type List, type Model } from '../lib/api'
import { Badge, Dialog, Empty, Fault, Loading, useAction } from '../components/common'
import { Button } from '../components/ui/button'
import { Link, navigate, usePageTitle, useRoute } from '../lib/nav'
import { DocumentationMap } from './DocumentationMap'
import { PolicyOutline } from './PolicyOutline'
import { HostedAIReview } from './HostedAIReview'
import { taskNames } from './review-labels'
import { ReviewSettings } from './ReviewSettings'
import { NewReview } from './NewReview'
import { RepoConsent, FindingAdvisory } from './Provider'
import { RepositoryAccess } from './Team'
import { Authoring, PolicyEditor, PublicationReadiness } from './Authoring'
import { Diff } from '../components/Diff'

type Models = Model<'Repository'>
type F = Model<'Finding'>
type P = Model<'Proposal'>
type Run = Model<'Run'>
const enc = encodeURIComponent
const runPoll = (r: List<Run>) =>
  r.data.some((run) => ['queued', 'running'].includes(run.status)) ? 5000 : 60000
function EvidenceItem({
  base,
  id,
  run,
  repository,
}: {
  base: string
  id: string
  run: string
  repository: string
}) {
  const ev = useResource<Model<'Evidence'>>(base + '/evidence/' + enc(id) + '?run_id=' + enc(run))
  if (ev.error) return <Fault error={ev.error} retry={ev.refresh} />
  if (!ev.data) return <Loading>Loading evidence…</Loading>
  const locator = ev.data.locator.match(/^L\d+(?:-L\d+)?$/)?.[0]
  const source =
    'https://github.com/' +
    repository.split('/').map(enc).join('/') +
    '/blob/' +
    enc(ev.data.commit_sha) +
    '/' +
    ev.data.path.split('/').map(enc).join('/') +
    (locator ? '#' + locator : '')
  return (
    <div className="evidence-entry">
      <div className="meta">
        <span>
          <FileCode2 size={16} />
          {ev.data.path}
        </span>
      </div>
      <small className="mono">
        Commit {ev.data.commit_sha} · {ev.data.locator}
      </small>
      <pre className="snippet">{ev.data.excerpt}</pre>
      <a className="text-link" href={source} target="_blank" rel="noreferrer">
        View source at this revision <ArrowRight size={13} />
      </a>
    </div>
  )
}
function FindingDetail({
  admin, base,
  id,
  onDone,
  writable,
  repository,
  run,
}: {
  base: string
  id: string
  onDone: () => void
  writable: boolean
  repository: string
  run: string
  admin:boolean
}) {
  const f = useResource<F>(base + '/findings/' + enc(id) + '?run_id=' + enc(run)),
    [reason, setReason] = useState(''),
    [operation, setOperation] = useState<'dismiss' | 'snooze' | 'reopen'>('dismiss'),
    act = useAction()
  if (f.error) return <Fault error={f.error} retry={f.refresh} />
  if (!f.data) return <Loading>Reading finding…</Loading>
  const finding = f.data
  return (
    <>
      <div className="tags">
        <Badge value={finding.status} />
        <span>{human(finding.doc_kind)}</span>
        <span>{finding.source_mode}</span>
      </div>
      <h3>{finding.summary}</h3>
      <p>{finding.confidence_basis}</p>
      <dl className="facts">
        <div>
          <dt>Reader impact</dt>
          <dd>{finding.severity}</dd>
        </div>
        <div>
          <dt>Policy importance</dt>
          <dd>{finding.importance}</dd>
        </div>
      </dl>
      <h3>Evidence at revision</h3>
      {finding.evidence_ids.map((e) => (
        <EvidenceItem base={base} id={e} run={finding.run_id} repository={repository} key={e} />
      ))}
      {admin && finding.rule_id==='api.signature' && <FindingAdvisory base={base} run={finding.run_id} finding={finding.id}/>}
      {writable && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void act.execute(async () => {
              await api(base + '/findings/' + enc(id) + '/actions?run_id=' + enc(run), {
                method: 'POST',
                body: {
                  action: operation,
                  reason: reason.trim(),
                  ...(operation === 'snooze'
                    ? { expires_at: new Date(Date.now() + 7 * 86400000).toISOString() }
                    : {}),
                },
                revision: finding.revision,
              })
              onDone()
              return 'Finding updated.'
            })
          }}
        >
          <label className="field">
            Review decision
            <select value={operation} onChange={(e) => setOperation(e.target.value as typeof operation)}>
              <option value="dismiss">Dismiss</option>
              <option value="snooze">Snooze for seven days</option>
              <option value="reopen">Reopen</option>
            </select>
          </label>
          <label className="field">
            Reason
            <input
              required
              minLength={3}
              maxLength={1000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <Button variant="outline" disabled={act.pending || reason.trim().length < 3}>
            Save decision
          </Button>
        </form>
      )}
      {act.feedback}
    </>
  )
}
function ProposalDetail({
  base,
  id,
  changed,
  writable,
  admin,
}: {
  base: string
  id: string
  changed: () => void
  writable: boolean
  admin: boolean
}) {
  const detail = useResource<P>(base + '/proposals/' + enc(id))
  const patch = useResource<string>(base + '/proposals/' + enc(id) + '/patch')
  const action = useAction()
  if (detail.error) return <Fault error={detail.error} retry={detail.refresh} />
  if (!detail.data) return <Loading>Loading proposal…</Loading>
  const p = detail.data
  const canDecide = p.mode === 'maintenance' ? writable : admin
  async function decide(op: 'approve' | 'reject' | 'publish') {
    const body =
      op === 'publish'
        ? {
            proposal_digest: p.proposal_digest,
            expected_head_sha: p.expected_head_sha,
            policy_digest: p.policy_digest,
          }
        : { action: op, proposal_digest: p.proposal_digest, expected_head_sha: p.expected_head_sha }
    await api(base + '/proposals/' + enc(id) + (op === 'publish' ? '/publish' : '/decisions'), {
      method: 'POST',
      body,
      revision: p.revision,
    })
    detail.refresh()
    changed()
    return op === 'publish'
      ? 'Publication requested. Refresh to see the pull request.'
      : 'Decision recorded for this revision.'
  }
  return (
    <>
      <Badge value={p.status} />
      <h3>{p.summary}</h3>
      <p>
        {human(p.mode)} · {p.file_count} changed {p.file_count === 1 ? 'file' : 'files'}
      </p>
      <small className="mono">Expected head {p.expected_head_sha}</small>
      {patch.error ? (
        <Fault error={patch.error} retry={patch.refresh} />
      ) : patch.data === undefined ? (
        <Loading>Loading patch…</Loading>
      ) : (
        <Diff patch={patch.data} />
      )}
      <div className="button-row">
        {p.github_pull_request_url?.startsWith('https://github.com/') && (
          <Button asChild>
            <a href={p.github_pull_request_url}>
              View pull request <ArrowRight size={15} />
            </a>
          </Button>
        )}
        {canDecide && patch.data && p.status === 'validated' && (
          <>
            <Button disabled={action.pending} onClick={() => void action.execute(() => decide('approve'))}>
              <Check size={16} />
              Approve this patch
            </Button>
            <Button
              variant="outline"
              disabled={action.pending}
              onClick={() => void action.execute(() => decide('reject'))}
            >
              Reject patch
            </Button>
          </>
        )}
        {canDecide && patch.data && p.status === 'approved' && (
          <Button disabled={action.pending} onClick={() => void action.execute(() => decide('publish'))}>
            <GitPullRequest size={16} />
            Open pull request
          </Button>
        )}
      </div>
      {action.feedback}
      {admin && p.mode === 'bootstrap' && <PublicationReadiness base={base} proposal={p} />}
    </>
  )
}
function Report({ base, id }: { base: string; id: string }) {
  const r = useResource<Model<'EvaluationReport'>>(base + '/runs/' + enc(id) + '/report')
  if (r.error) return <Fault error={r.error} retry={r.refresh} />
  if (!r.data) return <Loading>Reading assessment…</Loading>
  const report = r.data
  return (
    <>
      <div className="tags">
        <Badge value={report.status} />
        <span>Engine {report.engine_version}</span>
      </div>
      <h3>{report.completed ? 'Evaluated scope' : 'Partially evaluated scope'}</h3>
      {report.coverage && (
        <>
          <p>
            {report.coverage.required_scopes_completed} of {report.coverage.required_scopes_total} required
            scopes evaluated.
          </p>
          {report.coverage.limitations.map((l, i) => (
            <div className="notice" key={i}>
              {l.scope} · {l.reason}
            </div>
          ))}
        </>
      )}
      <small className="mono">Commit {report.head_sha || 'unavailable'}</small>
      {report.checks.map((c) => (
        <div className="list-row" key={c.id}>
          <span>{c.id}</span>
          <Badge value={c.status} />
        </div>
      ))}
    </>
  )
}
export function Repository({
  workspace,
  repo,
  tab,
  href,
  back,
}: {
  workspace: Model<'Workspace'>
  repo: Models
  tab: string
  href: (tab: string) => string
  back: string
}) {
  const base = wsPath(workspace.id) + '/repos/' + enc(repo.id)
  const runs = useResource<List<Run>>(base + '/runs', runPoll)
  const finding = useResource<List<F>>(
    tab === 'findings' ? base + '/findings' : null,
    60000,
  )
  const proposals = useResource<List<P>>(
    tab === 'proposals' ? base + '/proposals' : null,
    60000,
  )
  const reviews = useResource<Model<'HostedReviewHistory'>>(tab === 'overview' ? base + '/inference/hosted/history?limit=1' : null)
  const lastReview = reviews.data?.data[0]
  const activation = useResource<Model<'Activation'>>(base + '/activation')
  const policy = useResource<Model<'EffectivePolicy'>>(tab === 'policy' ? base + '/policy' : null)
  const [detail, setDetail] = useState<{ kind: 'finding' | 'proposal' | 'run'; id: string; run?: string }>(),
    [consent, setConsent] = useState(false)
  const [scheduleWrites,setScheduleWrites]=useState(true),[prChecks,setPrChecks]=useState(false)
  const act = useAction()
  const writable = repo.can_maintain
  const admin = repo.can_administer
  const route=useRoute(), requestedFinding=route.searchParams.get('finding'), requestedRun=route.searchParams.get('run')
  useEffect(() => {
    setDetail(tab==='findings' && requestedFinding && requestedRun ? {kind:'finding',id:requestedFinding,run:requestedRun} : undefined)
  }, [tab,requestedFinding,requestedRun])
  const requestedProposal=route.searchParams.get('proposal')
  useEffect(()=>{if(tab==='proposals' && requestedProposal)setDetail({kind:'proposal',id:requestedProposal})},[tab,requestedProposal])
  const closeDetail=()=>{setDetail(undefined);if(requestedFinding||requestedProposal)navigate(href(tab),true)}
  const latest = runs.data?.data[0]
  const pending = runs.data?.data.find((run) => run.status === 'running' || run.status === 'queued')
  const lastAssessment = runs.data?.data.find(run => run.status === 'succeeded' || run.status === 'incomplete')?.id
  const refreshPolicy = policy.refresh
  useEffect(() => {
    if (tab === 'policy' && lastAssessment) refreshPolicy()
  }, [lastAssessment, tab, refreshPolicy])
  async function check(stayOnReview=false) {
    const run = await api<Run>(base + '/runs', {
      method: 'POST',
      body: { mode: 'check', semantic: false, max_cost_micro_usd: 0, max_units: 1 },
    })
    runs.refresh()
    if(!stayOnReview)navigate(href('runs'))
    if (!stayOnReview) return 'Assessment ' + run.status + '.'
  }
  async function toggle(active: boolean) {
    const digest=active?policy.data?.policy_digest:activation.data?.approved_policy_digest
    if (!digest || !activation.data) throw new Error('Refresh the approval before changing maintenance.')
    await api(base + '/activation', {
      method: 'PATCH',
      revision: activation.data.revision,
      body: {
        state: active ? 'active' : 'paused',
        maintenance_enabled: active && scheduleWrites,
        review_enabled: active && prChecks,
        policy_digest: digest,
        recurring_write_consent: active && consent,
        ...(active && schedule ? { expected_schedule_cron: schedule.cron } : {}),
      },
    })
    setConsent(false)
    activation.refresh()
    return active ? 'Maintenance activated.' : 'Maintenance paused.'
  }
  const title = repo.full_name.split('/').at(-1)
  const schedule = policy.data?.config.schedule ?? activation.data?.default_schedule
  const approvedSchedule = activation.data?.schedule
  const minimumHours = Math.max(schedule?.minimum_interval_hours ?? 24, activation.data?.minimum_schedule_interval_hours ?? 0)
  const consentOutdated = activation.data?.approved_policy_digest !== policy.data?.policy_digest ||
    (approvedSchedule && schedule && (approvedSchedule.cron !== schedule.cron || approvedSchedule.timezone !== schedule.timezone))
  const cadence =
    schedule?.enabled === false
      ? 'Scheduled checks are disabled by the current repository policy.'
      : schedule
        ? 'Eligible windows follow ' + schedule.cron + ' in ' + schedule.timezone + ', with at least ' + minimumHours + ' hours between scheduled assessments.'
        : 'The default schedule checks each Monday at 09:00 UTC.'
  const reviewable = repo.status === 'active' || repo.status === 'preview'
  const canStartReview = admin && reviewable
  const newReview = tab === 'ai' && route.searchParams.get('action') === 'new'
  const allTabs: Record<string, string> = {
    overview: 'Overview',
    findings: 'Findings',
    ai: 'History',
    proposals: 'Proposals',
    map: 'Documentation map',
    runs: 'Assessments',
    policy: 'Policy',
    ...(admin ? { authoring: 'Authoring', access: 'Access', 'review-settings': 'AI and scheduling' } : {}),
  }
  const areas = [
    { label: 'Overview', tabs: ['overview'] },
    { label: 'Reviews', tabs: ['ai', 'findings', 'proposals', 'runs'] },
    { label: 'Documentation', tabs: admin ? ['map', 'authoring'] : ['map'] },
    { label: 'Settings', tabs: admin ? ['policy', 'review-settings', 'access'] : ['policy'] },
  ]
  const currentArea = areas.find(area => area.tabs.includes(tab)) ?? areas[0]
  const section = newReview ? 'New review' : tab === 'ai' ? 'Reviews' : allTabs[tab] || 'Repository'
  usePageTitle(section + ' · ' + repo.full_name)
  const findingList = finding.error ? (
    <Fault error={finding.error} retry={finding.refresh} />
  ) : !finding.data ? (
    <Loading>Loading findings…</Loading>
  ) : !finding.data.data.length ? (
    <Empty title="No findings to review">
      {latest
        ? 'Read the run report for its precise coverage.'
        : 'Start an assessment to check the selected repository.'}
    </Empty>
  ) : (
    finding.data.data.map((f) => (
      <button
        className="item-button"
        key={f.id}
        onClick={() => setDetail({ kind: 'finding', id: f.id, run: f.run_id })}
      >
        <span className="item-icon">
          <FileText />
        </span>
        <span className="grow">
          <strong>{f.summary}</strong>
          <small>
            {f.rule_id === 'api.signature' ? 'API signature' : human(f.rule_id.replaceAll('.', ' '))} · {human(f.doc_kind)}
          </small>
        </span>
        <Badge value={f.status} />
        <ChevronRight size={16} />
      </button>
    ))
  )
  const proposalList = proposals.error ? (
    <Fault error={proposals.error} retry={proposals.refresh} />
  ) : !proposals.data ? (
    <Loading>Loading proposals…</Loading>
  ) : !proposals.data.data.length ? (
    <Empty title="No proposals yet">
      Validated edits appear here when an assessment identifies a supported fix.
    </Empty>
  ) : (
    proposals.data.data.map((p) => (
      <button className="item-button" key={p.id} onClick={() => setDetail({ kind: 'proposal', id: p.id })}>
        <span className="item-icon">
          <GitPullRequest />
        </span>
        <span className="grow">
          <strong>{p.summary}</strong>
          <small>
            {human(p.mode)} · {p.file_count} files
          </small>
        </span>
        <Badge value={p.status} />
        <ChevronRight size={16} />
      </button>
    ))
  )
  return (
    <>
      <Link className="back" href={back}>
        <ArrowLeft size={15} />
        Repositories
      </Link>
      <div className="page-heading">
        <div>
          <span className="eyebrow">{repo.full_name.split('/')[0]}</span>
          <h1>{title}<span className="sr-only"> · {section}</span></h1>
          <div className="meta">
            <span>
              <GitBranch size={15} />
              {repo.default_branch}
            </span>
            <span>{repo.visibility}</span>
            <Badge value={activation.data?.state || repo.status} />
          </div>
        </div>
        {(tab === 'overview' || tab === 'runs') && <div className="button-row">
          {tab === 'overview' && canStartReview && <Button asChild><Link href={href('ai') + '&action=new'}><Sparkles size={15}/>New review</Link></Button>}
          {writable && <Button variant={tab === 'runs' ? 'primary' : 'outline'}
            disabled={!!pending || act.pending || repo.status === 'revoked'}
            onClick={() => void act.execute(() => check())}>
            <Play size={15} aria-hidden />
            {pending ? 'Assessment in progress' : 'Run assessment'}
          </Button>}
        </div>}
      </div>
      <nav className="repository-tabs" aria-label="Repository sections">
        {areas.map(area => (
          <Link key={area.label} href={href(area.tabs[0])} aria-current={area === currentArea ? 'page' : undefined}>
            {area.label}
          </Link>
        ))}
      </nav>
      {currentArea.tabs.length > 1 && <nav className="repository-section-links" aria-label={currentArea.label + ' pages'}>
        {currentArea.tabs.map(key => <Link key={key} href={href(key)} aria-current={tab === key ? 'page' : undefined}>{allTabs[key]}</Link>)}
      </nav>}
      {act.feedback}
      {tab === 'overview' && (
        <div className="repository-overview">
          <section aria-labelledby="latest-review-heading">
            <div className="repository-section-head">
              <h2 id="latest-review-heading">Latest review</h2>
              <Link className="text-link" href={href('ai')}>All reviews <ArrowRight size={15}/></Link>
            </div>
            {reviews.error ? <Fault error={reviews.error} retry={reviews.refresh}/> : !reviews.data ? <Loading>Loading reviews…</Loading> :
              lastReview ? <div className="list-row"><div>
                {lastReview.readable ? <Link className="text-link" href={href('ai') + '&review=' + enc(lastReview.id)}>{taskNames[lastReview.reader_task]} <ArrowRight size={14}/></Link> :
                  <strong>{taskNames[lastReview.reader_task]}</strong>}<small>{date(lastReview.created_at)}</small></div>
                <span>{lastReview.state === 'completed' && lastReview.finding_count !== null ? lastReview.finding_count + (lastReview.finding_count === 1 ? ' finding' : ' findings') : human(lastReview.state)}</span></div> :
              <p className="help">No recent reviews. A review checks your documentation for conflicting instructions and missing steps.</p>}
          </section>
          <section aria-labelledby="latest-assessment-heading">
            <div className="repository-section-head">
              <h2 id="latest-assessment-heading">Latest assessment</h2>
              <Link className="text-link" href={href('runs')}>View history <ArrowRight size={15} /></Link>
            </div>
            {runs.error ? <Fault error={runs.error} retry={runs.refresh} /> : !runs.data ? <Loading /> : latest ? (
              <div className="list-row">
                <div><strong>{human(latest.mode)} assessment</strong><small>{date(latest.created_at)}</small></div>
                <div className="button-row">
                  <Badge value={latest.status} />
                  {['succeeded', 'incomplete'].includes(latest.status) && <Button size="small" variant="outline"
                    onClick={() => setDetail({ kind: 'run', id: latest.id })}>Report</Button>}
                </div>
              </div>
            ) : <p className="help">Run an assessment to check this repository’s documentation.</p>}
            {repo.coverage_note && <p className="help">{repo.coverage_note}</p>}
          </section>
        </div>
      )}
      {newReview && !reviewable && <section className="review-page"><h2>New review</h2>
        <p>Reviews are unavailable while this repository is {human(repo.status)}.</p>
        <Link className="text-link" href={href('ai')}>View review history</Link></section>}
      {newReview && reviewable && <NewReview base={base} repository={repo.full_name} historyLink={href('ai')} settingsLink={href('review-settings')}
        canStart={canStartReview} pending={!!pending || act.pending} onAssess={() => void act.execute(() => check(true))}
        recent={runs.data?.data.find(run => run.mode === 'check' && ['succeeded', 'incomplete'].includes(run.status))?.id}/>}
      {tab === 'ai' && !newReview && <HostedAIReview base={base} repository={repo.full_name} historyLink={href('ai')}
        proposalsLink={href('proposals')} admin={canStartReview} canStart={canStartReview}/>}
      {tab === 'review-settings' && (admin ? <ReviewSettings base={base} owner={workspace.role === 'owner'} policyLink={href('policy')}
        usageLink={'/workspace?workspace=' + enc(workspace.id) + '&view=usage'}/> : <p>Repository administrators can manage review settings.</p>)}
      {tab === 'findings' && <div className="panel">{findingList}</div>}
      {tab === 'proposals' && <div className="panel">{proposalList}</div>}
      {tab === 'map' && <DocumentationMap base={base} repository={repo.full_name} tabLink={href('map')}/>}
      {tab === 'runs' && (
        <div className="panel">
          <div className="panel-caption">
            <Play size={15} />
            Assessment history
          </div>
          {runs.error ? (
            <Fault error={runs.error} retry={runs.refresh} />
          ) : !runs.data ? (
            <Loading />
          ) : runs.data.data.length ? (
            runs.data.data.map((r) => (
              <div className="list-row" key={r.id}>
                <span>
                  <strong>{human(r.mode)} assessment</strong>
                  <small>
                    {date(r.created_at)}
                    {r.error_code ? ' · ' + human(r.error_code) : ''}
                  </small>
                </span>
                <div className="button-row">
                  <Badge value={r.status} />
                  {['succeeded', 'incomplete'].includes(r.status) && (
                    <Button
                      variant="outline"
                      size="small"
                      onClick={() => setDetail({ kind: 'run', id: r.id })}
                    >
                      Report
                    </Button>
                  )}
                  {writable && ['running', 'queued'].includes(r.status) && (
                    <Button
                      variant="outline"
                      size="small"
                      disabled={act.pending}
                      onClick={() =>
                        void act.execute(async () => {
                          await api(base + '/runs/' + enc(r.id) + '/cancel', {
                            method: 'POST',
                            body: {},
                            revision: r.revision,
                          })
                          runs.refresh()
                          return 'Cancellation requested.'
                        })
                      }
                    >
                      Cancel
                    </Button>
                  )}
                </div>
              </div>
            ))
          ) : (
            <Empty title="No assessments yet">
              Run a deterministic check to evaluate the current repository.
            </Empty>
          )}
        </div>
      )}
      {!admin && ['access','authoring'].includes(tab) && <p>This page requires repository administrator access.</p>}
      {tab === 'access' && admin && <><RepositoryAccess base={base} workspace={workspace} /><RepoConsent workspace={workspace} base={base}/></>}
      {tab === 'authoring' && admin && (
        <Authoring
          base={base}
          onQueued={() => {
            runs.refresh()
            navigate(href('runs'))
          }}
        />
      )}
      {tab === 'policy' && (
        <div className="panel section-body">
          <h2>Effective maintenance policy</h2>
          {policy.error ? (
            <Fault error={policy.error} retry={policy.refresh} />
          ) : !policy.data ? (
            <Loading />
          ) : (
            <>
              {policy.data.policy_file && policy.data.policy_file_url
                ? <p>GitHub supplied <a href={policy.data.policy_file_url} target="_blank" rel="noreferrer">{policy.data.policy_file}</a> at commit <code>{policy.data.policy_revision?.slice(0, 12)}</code>.</p>
                : <p>This revision uses the built-in policy. Add <code>docs-maintenance.yaml</code> at the repository root to set its documentation rules.</p>}
              {policy.data.policy_comparison_only && <p>The parent policy governs this change comparison. <a href={href('runs')}>View runs</a> to see the separate assessment of the merged file.</p>}
              <small className="mono">Assessed head {policy.data.source_sha}</small>
              <PolicyOutline policy={policy.data} activation={activation.data}/>
            </>
          )}
          {activation.error ? (
            <Fault error={activation.error} retry={activation.refresh} />
          ) : (
            activation.data &&
            admin && (
              <div className="actions-section">
                <h3>Recurring documentation changes</h3>
                {activation.data.state === 'active' && (
                  <>
                  {approvedSchedule && <p>Approved windows follow <code>{approvedSchedule.cron}</code> in {approvedSchedule.timezone}.</p>}
                  <Button
                    variant="outline"
                    disabled={act.pending || !activation.data.approved_policy_digest}
                    onClick={() => void act.execute(() => toggle(false))}
                  >
                    <Pause size={14} />
                    Pause maintenance
                  </Button>
                  </>
                )}
                {(activation.data.state !== 'active' || consentOutdated) && (
                  <>
                    <p>
                      {cadence} Approve the effective policy above to allow scheduled checks to open or update
                      a reviewable documentation pull request. Changes require a human merge.
                    </p>
                    <label className="check-field"><input type="checkbox" checked={scheduleWrites} onChange={e=>{setScheduleWrites(e.target.checked);setConsent(false)}}/>Scheduled documentation pull requests</label>
                    <label className="check-field"><input type="checkbox" checked={prChecks} onChange={e=>{setPrChecks(e.target.checked);setConsent(false)}}/>Advisory checks on pull requests (requires GitHub Checks write permission)</label>
                    <label className="check-field">
                      <input
                        type="checkbox"
                        checked={consent}
                        onChange={(e) => setConsent(e.target.checked)}
                      />
                      I authorize recurring maintenance writes under this policy.
                    </label>
                    <Button
                      disabled={!consent || (!scheduleWrites && !prChecks) || !policy.data || policy.data.policy_comparison_only || act.pending}
                      onClick={() => void act.execute(() => toggle(true))}
                    >
                      {activation.data.state === 'active' ? 'Approve updated maintenance' : 'Activate maintenance'}
                    </Button>
                  </>
                )}
              </div>
            )
          )}
        </div>
      )}
      {tab === 'policy' && policy.data && !policy.data.policy_comparison_only && admin && (
        <PolicyEditor
          key={policy.data.source_sha + policy.data.policy_digest}
          base={base}
          policy={policy.data}
          onQueued={() => {
            runs.refresh()
            navigate(href('runs'))
          }}
        />
      )}
      {detail && (
        <Dialog
          open={true}
          onOpenChange={(open) => {
            if (!open) closeDetail()
          }}
          title={
            detail.kind === 'run'
              ? 'Assessment report'
              : detail.kind === 'finding'
                ? 'Review finding'
                : 'Review proposal'
          }
          description={repo.full_name}
        >
          {detail.kind === 'finding' ? (
            <FindingDetail admin={admin}
              base={base}
              id={detail.id}
              run={detail.run!}
              repository={repo.full_name}
              writable={writable}
              onDone={() => {
                finding.refresh()
                closeDetail()
              }}
            />
          ) : detail.kind === 'proposal' ? (
            <ProposalDetail
              base={base}
              id={detail.id}
              writable={writable}
              changed={proposals.refresh}
              admin={admin}
            />
          ) : (
            <Report base={base} id={detail.id} />
          )}
        </Dialog>
      )}
    </>
  )
}
