import { useState } from 'react'
import { BookOpen, Code2, FileText, GitPullRequest } from 'lucide-react'
import { api, useResource, type Model } from '../lib/api'
import { Fault, Loading, useAction } from '../components/common'
import { Button } from '../components/ui/button'

type Policy = Model<'EffectivePolicy'>
export function Authoring({ base, onQueued }: { base: string; onQueued: () => void }) {
  const policy = useResource<Policy>(base + '/policy')
  const [mode, setMode] = useState('bootstrap'),
    [generatorChoice, setGenerator] = useState<'zola' | 'vitepress' | 'sphinx'>('vitepress'),
    [audience, setAudience] = useState('Developers integrating the public API'),
    [tasks, setTasks] = useState('Make a first request'),
    [directoryChoice, setDir] = useState('site'),
    action = useAction()
  const bootstrap = policy.data?.config.bootstrap
  const generator = bootstrap?.generator ?? generatorChoice
  const dir = bootstrap?.output_dir ?? directoryChoice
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
      <fieldset className="author-choice"><legend>What would you like to prepare?</legend>
        {([['bootstrap','Documentation site'],['source_docstrings','API docstrings']] as const).map(([value,label]) =>
          <label key={value}><input type="radio" name="author-mode" checked={mode===value} onChange={() => setMode(value)} /> {label}</label>)}
      </fieldset>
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
                    generator,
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
              <fieldset className="author-choice" disabled={!!bootstrap}><legend>Site generator</legend>
                {(['vitepress','zola','sphinx'] as const).map((value) =>
                  <label key={value}><input type="radio" name="site-generator" checked={generator===value} onChange={() => setGenerator(value)} />
                    {' ' + {vitepress:'VitePress',zola:'Zola',sphinx:'Sphinx'}[value]}</label>)}
              </fieldset>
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
                <input required maxLength={150} value={dir} readOnly={!!bootstrap} onChange={(e) => setDir(e.target.value)} />
              </label>
              {bootstrap && <p className="help">The repository policy sets the generator and directory.</p>}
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
export function PolicyEditor({base, policy, onQueued}: {
  base: string
  policy: Policy
  onQueued: () => void
}) {
  const initial = policy.policy_yaml ?? JSON.stringify(policy.config, null, 2)
  const path = policy.policy_file ?? 'docs-maintenance.yaml'
  const [candidate, setCandidate] = useState(initial), [validated, setValidated] = useState<string>()
  const action = useAction()
  const [diagnostics, setDiagnostics] = useState<Model<'ConfigValidation'>['errors']>([])
  const changed = candidate !== initial || policy.policy_file === null
  const validSize = candidate.trim().length > 0 && new TextEncoder().encode(candidate).length <= 65536
  const payload = {candidate_yaml: candidate, expected_policy_digest: policy.policy_digest}
  return <div className="panel section-body">
    <h2>Propose a policy change</h2>
    <p>Review a change to <code>{path}</code> in a pull request. After it merges, a fresh assessment reads the committed settings. Recurring writes require approval of the new policy.</p>
    <form onSubmit={e => {
      e.preventDefault()
      void action.execute(async () => {
        const result = await api<Model<'ConfigValidation'>>(base + '/policy/validate', {method: 'POST', body: payload})
        setDiagnostics(result.errors)
        if (!result.valid) { setValidated(undefined); return }

        setValidated(candidate)
        return 'Policy YAML validated.'
      })
    }}>
      <label className="field">Proposed policy YAML
        <textarea className="mono" rows={16} maxLength={65536} spellCheck={false} value={candidate}
          onChange={e => {setCandidate(e.target.value); setValidated(undefined);setDiagnostics([])}} />
      </label>
      {diagnostics.length>0 && <div role="alert" className="notice"><strong>Fix the following policy settings</strong><ul>{diagnostics.map((error,i)=><li key={i}>
        <strong>Line {error.line}, column {error.column} · <code>{error.path}</code></strong><p>{error.message} {error.guidance}</p>
      </li>)}</ul></div>}
      {!validSize && <p className="help">Enter a policy of up to 64 KiB.</p>}
      <div className="button-row">
        <Button variant="outline" disabled={!changed || !validSize || action.pending}>Validate policy</Button>
        <Button type="button" disabled={validated !== candidate || !changed || action.pending} onClick={() => void action.execute(async () => {
          await api(base + '/policy/proposals', {method: 'POST', body: {...payload, expected_head_sha: policy.source_sha}})
          onQueued()
        })}><GitPullRequest size={14}/>Prepare configuration proposal</Button>
      </div>
    </form>
    {action.feedback}
  </div>
}

export function PublicationReadiness({ base, proposal }: { base: string; proposal: Model<'Proposal'> }) {
  const [visibility, setVisibility] = useState('private'),
    [consent, setConsent] = useState(false),
    [report, setReport] = useState<Model<'PublishingReadiness'>>(),
    [target, setTarget] = useState(''),
    [approvedPlan, setApprovedPlan] = useState('')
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
            setTarget('')
            setApprovedPlan('')
          }}
        >
          <option value="private">Private site</option>
          <option value="public">Public site</option>
        </select>
      </label>
      <label className="check-field">
        <input type="checkbox" checked={consent} onChange={(e) => {setConsent(e.target.checked);setReport(undefined);setApprovedPlan('')}} />I intend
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
            setTarget('')
            setApprovedPlan('')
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
            <strong>{report.public_url ? 'Verified GitHub Pages deployment' : report.plan ? 'Review the public deployment' : 'Publication status and next steps'}</strong>
            {report.plan && <p>Target <code>{report.plan.url}</code> · Commit <code>{report.plan.commit}</code></p>}
            {report.instructions.map((step, i) => (
              <p key={i}>{step}</p>
            ))}
            {report.public_url && <a href={report.public_url}>Open the verified site</a>}
            {report.plan && <>
              <details><summary>Files to publish ({report.plan.files.length})</summary><ul>{report.plan.files.map(path=><li key={path}><code>{path}</code></li>)}</ul></details>
              <label className="field">Type {report.plan.repository} to confirm the destination<input value={target} onChange={e=>setTarget(e.target.value)}/></label>
              <label className="check-field"><input type="checkbox" checked={approvedPlan===report.plan.digest} onChange={e=>setApprovedPlan(e.target.checked ? report.plan!.digest : '')}/>I approve public publication of this branch, future updates and the stated GitHub plan terms.</label>
              <Button disabled={action.pending || target!==report.plan.repository || approvedPlan!==report.plan.digest} onClick={()=>void action.execute(async()=>{
                const updated=await api<Model<'PublishingReadiness'>>(base+'/publishing/pages',{method:'POST',body:{
                  proposal_id:proposal.id,proposal_digest:proposal.proposal_digest,destination:'github_pages',visibility:'public',
                  explicit_visibility_consent:true,plan_digest:approvedPlan,confirm_repository:target,accept_public_branch_and_cost:true,
                }})
                setReport(updated);setTarget('');setApprovedPlan('')
              })}>Publish public GitHub Pages site</Button>
            </>}
          </div>
        </div>
      )}
    </section>
  )
}
