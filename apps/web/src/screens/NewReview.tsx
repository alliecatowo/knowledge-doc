import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowUpRight, ChevronDown, FileText, SlidersHorizontal } from 'lucide-react'
import { Button } from '../components/ui/button'
import { Fault, Loading, useAction } from '../components/common'
import { api, RequestError, useResource, type Model } from '../lib/api'
import { Link, navigate, useRoute } from '../lib/nav'
import { evidenceLink } from './FindingsInbox'
import { modelNames, providerCost, taskNames } from './review-labels'

type State = Model<'HostedReviewState'>
type Defaults = Model<'HostedReviewDefaults'>
type Task = Model<'HostedReview'>['reader_task']
type PageScope = {page_path:string; page_revision:string}
type Native = Model<'ReaderProviderList'>['providers'][number]

function ReviewPreview({base, state, scope, currentPageLink, usageLink, task, setTask, defaults, native, repository, historyLink, settingsLink, onAssess, pending, reloadSettings}: {
  scope?: PageScope; usageLink?:string; currentPageLink: string; task: Task; setTask: (task: Task) => void
  base: string; state: State; defaults: Defaults; native?: Native; repository: string; historyLink: string; settingsLink: string; onAssess: () => void; pending: boolean; reloadSettings: () => void
}) {
  const action = useAction()
  const errorCode = action.error instanceof RequestError ? action.error.code : null
  const needsAssessment = errorCode === 'ASSESSMENT_BUDGET_EXHAUSTED' || errorCode === 'REVIEW_UNDELIVERED'
  const request = useRef<{hash: string; key: string} | null>(null)
  const query = new URLSearchParams({run_id: state.assessment_run_id!, reader_task: task})
  if (scope) {query.set('page_path',scope.page_path); query.set('page_revision',scope.page_revision)}
  if (native) query.set('provider', native.id)
  if (defaults.index_repository && !native) query.set('index_repository', 'true')
  const budget = useResource<Model<'Budget'>>(native ? base.split('/repos/')[0] + '/budget' : null)
  const preview = useResource<Model<'HostedReviewContext'>>(base + '/inference/hosted/context?' + query)
  const data = preview.data
  const scopeMismatch = scope && data && (scope.page_revision !== data.head_sha || scope.page_path !== data.page_path ||
    (data.excerpts.length > 0 && !data.excerpts.some(ref => ref.kind === 'documentation' && ref.path === scope.page_path)))
  const stalePagePreview = scope && preview.error instanceof RequestError && preview.error.code === 'STALE_REVISION'
  const model = state.models.find(entry => entry.id === defaults.model_id)
  const units = model?.units ?? 1
  const provider = native?.label ?? 'Cloudflare Workers AI'
  const cost = native ? 'Up to ' + providerCost(native.max_cost_micro_usd) + ' on your ' + native.label + ' project' :
    units + (units === 1 ? ' credit' : ' credits') + ' · ' + state.remaining_units + ' remaining this month'
  const disclosure = native ?? state
  const availableBudget = budget.data ? budget.data.limit_micro_usd - budget.data.reserved_micro_usd - budget.data.settled_micro_usd : 0
  const budgetLow = !!native && !!budget.data && availableBudget < native.max_cost_micro_usd
  const allowed = defaults.available && (native ? !!native.enabled && !!native.credential && !!budget.data && !budgetLow : !!model?.available && units <= state.remaining_units)
  const excerpts = data?.excerpts ?? []
  const fileCount = new Set(excerpts.map(item=>item.path)).size

  return <div className="review-composer">
    {preview.error ? <>
      <Fault error={preview.error} retry={stalePagePreview ? undefined : preview.refresh}/>
      {stalePagePreview && <div className="button-row">
        <Link className="text-link" href={currentPageLink}>Open this page at its current revision</Link>
        <Button variant="outline" disabled={pending} onClick={onAssess}>{pending ? 'Gathering passages…' : 'Gather fresh passages'}</Button>
      </div>}
    </> : scopeMismatch ? <div role="alert">
      <p>The preview does not match the selected page at this revision.</p>
      <Link className="text-link" href={currentPageLink}>Open this page at its current revision</Link>
    </div> : !data ? <Loading>Gathering passages from this revision…</Loading> :
      scope && task === 'navigation' && data.can_review_navigation === false ?
        <p className="notice" role="status">No outgoing link from this page to another supplied guide could be verified. Choose another review focus or page.</p> : <>
      <details className="review-evidence" key={data.context_digest}>
        <summary><FileText size={19} aria-hidden/><span><strong>{excerpts.length} {excerpts.length === 1 ? 'passage' : 'passages'} for review</strong>
          <small>{fileCount === 1 ? excerpts[0].path : fileCount + ' files'} · <code>{data.head_sha.slice(0,8)}</code></small></span><ChevronDown size={16} aria-hidden/></summary>
        <ul className="review-passages">{excerpts.map(excerpt => <li key={excerpt.id}>
          <a href={evidenceLink(repository,data.head_sha,excerpt.path,'L'+excerpt.line)} target="_blank" rel="noreferrer">
            {excerpt.path} · L{excerpt.line}<ArrowUpRight size={13} aria-hidden/></a>
          <blockquote>{excerpt.excerpt}</blockquote>
        </li>)}</ul>
        {!!data.limitations.length && <div className="review-evidence-limits"><strong>Coverage limits</strong><ul>
          {data.limitations.map(item=><li key={item}>{item.replaceAll('_',' ')}</li>)}</ul></div>}
      </details>
      {!excerpts.some(excerpt => excerpt.kind === 'documentation') && <p className="notice">This revision has no eligible documentation passages for the selected focus.</p>}
      <div className="review-confirm">
        <p>Running this review sends the selected passages to {provider}{defaults.index_repository && !native ? ' for semantic indexing and review' : ''}.</p>
        <div className="review-confirm-actions"><Button disabled={!allowed || needsAssessment || pending || errorCode === 'STALE_REVISION' || !excerpts.some(entry => entry.kind === 'documentation') || action.pending} onClick={() => void action.execute(async () => {
          const hash = [scope?.page_path, scope?.page_revision, data.run_id, task, data.context_digest, disclosure.disclosure_digest, defaults.model_id, defaults.revision, native?.credential?.revision].join('/')
          if (!request.current || request.current.hash !== hash) request.current = {hash, key: crypto.randomUUID()}
          const result = await api<Model<'HostedReview'>>(base + (native ? '/inference/providers/' + native.id + '/reviews' : '/inference/hosted/reviews'), {
            method: 'POST', idempotency: request.current.key,
            body: {...scope, run_id: data.run_id, reader_task: task, defaults_revision: defaults.revision, context_digest: data.context_digest,
              disclosure_digest: disclosure.disclosure_digest, consent: true,
              ...(native ? {credential_id: native.credential!.id, credential_revision: native.credential!.revision, max_cost_micro_usd: native.max_cost_micro_usd}
                : {model_id: defaults.model_id, ...(defaults.index_repository ? {index_repository: true} : {})})},
          })
          navigate(historyLink + '&review=' + encodeURIComponent(result.id))
        })}>{action.pending ? 'Reviewing passages…' : 'Run review'}</Button><span>{cost}</span></div>
        {budget.error && <Fault error={budget.error} retry={budget.refresh}/>}
        {budgetLow && <p className="notice">The remaining workspace spending cap is below the maximum charge for this review. {usageLink ? <Link href={usageLink}>Adjust workspace spending cap</Link> : 'Ask a workspace owner or administrator to adjust the cap.'}</p>}
        {!native && !allowed && <p className="notice">{defaults.reason || 'The workspace has too few credits for this review.'} <Link href={settingsLink}>Review settings</Link></p>}
        {action.feedback}
        {needsAssessment && <Button variant="outline" disabled={pending} onClick={onAssess}>{pending ? 'Gathering passages…' : 'Gather fresh passages'}</Button>}
        {errorCode === 'STALE_REVISION' && (scope ?
          <Link className="text-link" href={currentPageLink}>Open this page at its current revision</Link> :
          <Button variant="outline" onClick={reloadSettings}>Reload review</Button>)}
      </div>
    </>}
    <details className="review-options">
      <summary><SlidersHorizontal size={15} aria-hidden/>Review options{task !== 'guide' && <span>{taskNames[task]}</span>}<ChevronDown size={14} aria-hidden/></summary>
      <div className="review-options-body">
        <label className="review-focus-select">Review focus
          <span><select disabled={action.pending} value={task} onChange={event=>setTask(event.target.value as Task)}>
            {(Object.keys(taskNames) as Task[]).map(id => <option key={id} value={id}>{taskNames[id]}</option>)}
          </select><ChevronDown size={15} aria-hidden/></span>
        </label>
        <div><strong>Model and data handling</strong><p>{native?.model ?? model?.label ?? modelNames[defaults.model_id]}</p><p>{disclosure.disclosure}</p></div>
      </div>
    </details>
  </div>
}

export function NewReview({base, repository, historyLink, settingsLink, mapLink, usageLink, recent, canStart, onAssess, pending}: {
  base: string; repository: string; historyLink: string; settingsLink: string; mapLink:string; usageLink?:string; recent?: string; canStart: boolean; onAssess: () => void; pending: boolean
}) {
  const state = useResource<State>(canStart ? base + '/inference/hosted' : null)
  const defaults = useResource<Defaults>(canStart ? base + '/inference/hosted/defaults' : null)
  const params = useRoute().searchParams
  const path = params.get('page_path'), revision = params.get('page_revision')
  const scoped = path !== null || revision !== null
  const scope = path && revision && /^[0-9a-f]{40}$/.test(revision) ? {page_path:path,page_revision:revision} : undefined
  const initialFocus = params.get('review_focus') ?? ''
  const [task, setTask] = useState<Task>(Object.hasOwn(taskNames, initialFocus) ? initialFocus as Task : 'guide')
  const choosePage = mapLink + '&review_focus=' + task + (path ? '&page='+encodeURIComponent(path) : '')
  const [reload, setReload] = useState(0)
  const id = defaults.data?.model_id
  const isNative = id === 'openai' || id === 'anthropic' || id === 'gemini'
  const providers = useResource<Model<'ReaderProviderList'>>(isNative ? base + '/inference/providers' : null)
  const native = providers.data?.providers.find(entry => entry.id === id)
  const refreshState = state.refresh, refreshDefaults = defaults.refresh
  useEffect(() => { if (recent) { refreshState(); refreshDefaults() } }, [recent, refreshState, refreshDefaults])
  const reloadSettings = () => { refreshState(); refreshDefaults(); providers.refresh(); setReload(value => value + 1) }
  return <section className="review-page"><Link className="back" href={historyLink}><ArrowLeft size={14}/>Reviews</Link>
    <header className="review-heading"><div><h1>New review</h1>{scoped && <p>{repository}</p>}</div></header>
    {canStart && <div className="review-scope">
      {scope ? <p><strong>Page to review</strong> <span>{scope.page_path}</span> · <code>{scope.page_revision.slice(0,12)}</code></p>
        : <p><strong>Repository</strong> <span>{repository}</span></p>}
      <Link className="text-link" href={choosePage}>{scoped ? 'Choose another page' : 'Choose a page to review'}</Link>
      {scoped && <Link className="text-link" href={historyLink+'&action=new'}>Review the repository</Link>}
    </div>}
    {!canStart ? <p>Ask a repository administrator to start a review.</p> :
      scoped && !scope ? <p role="alert">Choose a page from the documentation map to review its current revision.</p> :
      state.error ? <Fault error={state.error} retry={state.refresh}/> : defaults.error ? <Fault error={defaults.error} retry={defaults.refresh}/> :
      providers.error ? <Fault error={providers.error} retry={providers.refresh}/> :
      !state.data || !defaults.data || (isNative && !providers.data) ? <Loading>Reading repository defaults…</Loading> :
      !state.data.assessment_run_id ? <div className="review-start"><h3>Gather the documentation</h3><p>Read the current revision to prepare the passages. This step uses no credits.</p>
        <Button disabled={pending} onClick={onAssess}>{pending ? 'Gathering passages…' : 'Gather passages'}</Button></div> :
      !defaults.data.available || (isNative && !native?.credential) ?
        <p className="notice">{defaults.data.reason || 'The saved model needs a provider connection.'} <Link href={settingsLink}>Open review settings</Link></p> :
      <ReviewPreview usageLink={usageLink} scope={scope} currentPageLink={choosePage} key={[scope?.page_path,scope?.page_revision,state.data.assessment_run_id, id, defaults.data.revision, native?.credential?.revision, reload].join('/')} base={base} state={state.data} defaults={defaults.data}
        task={task} setTask={setTask} native={native} repository={repository} historyLink={historyLink} settingsLink={settingsLink} onAssess={onAssess} pending={pending} reloadSettings={reloadSettings}/>}
  </section>
}
