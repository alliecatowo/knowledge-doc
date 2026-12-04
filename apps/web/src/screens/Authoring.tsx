import { useState } from 'react'
import { BookOpen, CalendarClock, Code2, FileText, GitPullRequest } from 'lucide-react'
import { api, useResource, type Model } from '../lib/api'
import { Fault, Loading, useAction } from '../components/common'
import { Button } from '../components/ui/button'

type Policy = Model<'EffectivePolicy'>
export function Authoring({ base, onQueued }: { base: string; onQueued: () => void }) {
  const policy = useResource<Policy>(base + '/policy')
  const [mode, setMode] = useState('bootstrap'),
    [audience, setAudience] = useState('Developers integrating the public API'),
    [tasks, setTasks] = useState('Make a first request'),
    [dir, setDir] = useState('site'),
    action = useAction()
  return (
    <div className="panel section-body">
      <span className="eyebrow">
        <BookOpen size={15} />
        Documentation proposals
      </span>
      <h2>Plan documentation changes</h2>
      <p>
        Hosted authoring requires an eligible plan. The plan produces reviewable files from the selected
        snapshot. Publishing a site requires a separate decision.
      </p>
      <label className="field">
        Proposal type
        <select value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="bootstrap">Start a Zola documentation site</option>
          <option value="source_docstrings">Public API documentation</option>
        </select>
      </label>
      {policy.error ? (
        <Fault error={policy.error} retry={policy.refresh} />
      ) : !policy.data ? (
        <Loading>Reading the selected revision…</Loading>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const p = policy.data!
            void action.execute(async () => {
              if (mode === 'bootstrap')
                await api<Model<'AsyncJob'>>(base + '/bootstrap-plans', {
                  method: 'POST',
                  body: {
                    generator: 'zola',
                    audience: audience.trim(),
                    tasks: tasks
                      .split('\n')
                      .map((t) => t.trim())
                      .filter(Boolean),
                    expected_head_sha: p.source_sha,
                    output_dir: dir.trim(),
                    site_visibility: 'unpublished',
                    max_cost_micro_usd: 0,
                  },
                })
              else
                await api<Model<'Run'>>(base + '/runs', {
                  method: 'POST',
                  body: {
                    mode: 'source_docstrings',
                    semantic: false,
                    expected_head_sha: p.source_sha,
                    max_units: 1,
                    max_cost_micro_usd: 0,
                  },
                })
              onQueued()
            })
          }}
        >
          {mode === 'bootstrap' ? (
            <>
              <label className="field">
                Audience
                <input
                  required
                  maxLength={200}
                  value={audience}
                  onChange={(e) => setAudience(e.target.value)}
                />
              </label>
              <label className="field">
                Reader tasks, one per line
                <textarea
                  required
                  rows={3}
                  maxLength={1200}
                  value={tasks}
                  onChange={(e) => setTasks(e.target.value)}
                />
              </label>
              <label className="field">
                New site directory
                <input required maxLength={150} value={dir} onChange={(e) => setDir(e.target.value)} />
              </label>
              <p className="help">
                Visibility is unpublished. Existing documentation and site files are preserved.
              </p>
            </>
          ) : (
            <p className="help">
              The repository policy must enable source docstrings and select public source paths. Only
              supported documentation edits are eligible for review.
            </p>
          )}
          <Button
            disabled={
              action.pending || (mode === 'bootstrap' && (!audience.trim() || !tasks.trim() || !dir.trim()))
            }
          >
            {mode === 'bootstrap' ? <FileText size={15} /> : <Code2 size={15} />}Prepare proposal
          </Button>
        </form>
      )}
      {action.feedback}
    </div>
  )
}
export function PolicyEditor({
  base,
  policy,
  defaultSchedule,
  onQueued,
}: {
  base: string
  policy: Policy
  defaultSchedule?: Model<'Activation'>['default_schedule']
  onQueued: () => void
}) {
  const schedule = policy.config.schedule ?? defaultSchedule
  const [cron, setCron] = useState(schedule?.cron || '0 9 * * 1'),
    [zone, setZone] = useState(schedule?.timezone || 'UTC'),
    [validated, setValidated] = useState(''),
    action = useAction()
  const candidate = {
    ...policy.config,
    schedule: {
      enabled: true,
      cron: cron.trim(),
      timezone: zone.trim(),
      window_minutes: 180,
      debounce_minutes: 15,
      minimum_interval_hours: 24,
      reconcile_days: 7,
      ...schedule,
    },
  }
  candidate.schedule.cron = cron.trim()
  candidate.schedule.timezone = zone.trim()
  const serialized = JSON.stringify(candidate),
    different =
      cron.trim() !== (schedule?.cron || '0 9 * * 1') || zone.trim() !== (schedule?.timezone || 'UTC')
  return (
    <div className="panel section-body">
      <span className="eyebrow">
        <CalendarClock size={16} />
        Schedule
      </span>
      <h2>Propose a schedule change</h2>
      <p>
        The candidate policy takes effect after an authorized merge and a fresh assessment. Workspace billing
        and processing permissions are managed separately.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void action.execute(async () => {
            const v = await api<Model<'ConfigValidation'>>(base + '/policy/validate', {
              method: 'POST',
              body: { candidate, expected_policy_digest: policy.policy_digest },
            })
            if (!v.valid) throw new Error(v.errors.map((x) => x.message).join(' '))
            setValidated(serialized)
            return 'Schedule validated against the current policy.'
          })
        }}
      >
        <label className="field">
          Schedule (five-field cron)
          <input required maxLength={100} value={cron} onChange={(e) => setCron(e.target.value)} />
        </label>
        <label className="field">
          IANA time zone
          <input required maxLength={100} value={zone} onChange={(e) => setZone(e.target.value)} />
        </label>
        <details className="map-detail">
          <summary>Preview proposed effective policy</summary>
          <pre className="snippet">{JSON.stringify(candidate, null, 2)}</pre>
        </details>
        <div className="button-row">
          <Button variant="outline" disabled={!different || action.pending}>
            Validate schedule
          </Button>
          <Button
            type="button"
            disabled={validated !== serialized || !different || action.pending}
            onClick={() =>
              void action.execute(async () => {
                await api(base + '/policy/proposals', {
                  method: 'POST',
                  body: {
                    candidate,
                    expected_policy_digest: policy.policy_digest,
                    expected_head_sha: policy.source_sha,
                  },
                })
                onQueued()
              })
            }
          >
            <GitPullRequest size={14} />
            Prepare configuration proposal
          </Button>
        </div>
      </form>
      {action.feedback}
    </div>
  )
}

export function PublicationReadiness({ base, proposal }: { base: string; proposal: Model<'Proposal'> }) {
  const [visibility, setVisibility] = useState('private'),
    [consent, setConsent] = useState(false),
    [report, setReport] = useState<Model<'PublishingReadiness'>>()
  const action = useAction()
  return (
    <section className="actions-section">
      <h3>Site publishing readiness</h3>
      <p>
        This checks the requirements for GitHub Pages. A private repository can serve a public site. Review
        the intended site audience before continuing.
      </p>
      <label className="field">
        Intended site visibility
        <select
          value={visibility}
          onChange={(e) => {
            setVisibility(e.target.value)
            setConsent(false)
            setReport(undefined)
          }}
        >
          <option value="private">Private site</option>
          <option value="public">Public site</option>
        </select>
      </label>
      <label className="check-field">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />I intend
        this site to be {visibility} on GitHub Pages.
      </label>
      <Button
        variant="outline"
        disabled={!consent || action.pending}
        onClick={() =>
          void action.execute(async () => {
            const readiness = await api<Model<'PublishingReadiness'>>(base + '/publishing/readiness', {
              method: 'POST',
              body: {
                proposal_id: proposal.id,
                proposal_digest: proposal.proposal_digest,
                destination: 'github_pages',
                visibility,
                explicit_visibility_consent: true,
              },
            })
            setReport(readiness)
          })
        }
      >
        Check publication requirements
      </Button>
      {action.feedback}
      {report && (
        <div className="side-note">
          <BookOpen size={17} />
          <div>
            <strong>{report.ready ? 'Publication requirements met' : 'Manual publication steps'}</strong>
            {report.instructions.map((step, i) => (
              <p key={i}>{step}</p>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
