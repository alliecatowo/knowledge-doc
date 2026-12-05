import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Copy, Sparkles } from 'lucide-react'
import { api, date, useResource, type Model } from '../lib/api'
import { Link, navigate } from '../lib/nav'
import { Button } from '../components/ui/button'
import { Empty, Fault, Loading, useAction } from '../components/common'
import { ReviewSchedule } from './ReviewSchedule'
import { evidenceLink } from './FindingsInbox'

type NativeProvider=Model<'ReaderProviderList'>['providers'][number]
type State=Model<'HostedReviewState'>
type Review=Model<'HostedReview'>
type Context=Model<'HostedReviewContext'>
const usd=(micro:number)=>'$'+(micro/1e6).toFixed(6).replace(/0+$/,'').replace(/\.$/,'')
const codexLogin = 'node ./doc-maintain.mjs codex login\nnode ./doc-maintain.mjs codex status'
function ProviderCredential({base,item,changed}:{base:string;item:NativeProvider;changed:()=>void}) {
  const [secret,setSecret]=useState(''),[label,setLabel]=useState(item.credential?.label??''),[approved,setApproved]=useState(false)
  const [open,setOpen]=useState(!item.credential),[remove,setRemove]=useState(false)
  const action=useAction(), path=base+'/inference/providers/'+item.id+'/credential'
  if(!item.enabled)return <p>{item.label} key processing is unavailable on this deployment.</p>
  return <div className="review-excerpt"><h3>{item.label} project key</h3>
    <p>{item.credential ? 'Connected key: '+item.credential.label : 'Connect a commercial project key for this repository.'}</p>
    {item.credential && <div className="button-row"><Button variant="outline" onClick={()=>setOpen(!open)}>Replace key</Button>
      <Button variant="outline" disabled={action.pending} onClick={()=>setRemove(!remove)}>Remove key</Button></div>}
    {remove && item.credential && <div className="notice">Future requests using this key will stop. <Button variant="outline" disabled={action.pending}
      onClick={()=>void action.execute(async()=>{await api(path,{method:'DELETE',revision:item.credential!.revision});setRemove(false);changed();return 'Key removed.'})}>Confirm removal</Button></div>}
    {open && <form autoComplete="off" onSubmit={e=>{e.preventDefault();void action.execute(async()=>{
      try {await api(path,{method:'PUT',revision:item.credential?.revision??0,body:{secret,label,commercial_data_policy_attested:true}})}
      finally{setSecret('');setApproved(false)}
      setOpen(false);changed();return 'Project key verified and connected.'
    })}}>
      <label className="field">Key label<input required maxLength={40} value={label} onChange={e=>setLabel(e.target.value)} placeholder="Documentation team"/></label>
      <label className="field">{item.label} API key<input type="password" autoComplete="new-password" spellCheck={false} required maxLength={512} value={secret} onChange={e=>setSecret(e.target.value)}/></label>
      <label className="check-field"><input type="checkbox" checked={approved} onChange={e=>setApproved(e.target.checked)}/>I can use this commercial project for this repository and have reviewed its billing and data settings.</label>
      <Button disabled={action.pending||!approved||!secret||!label.trim()}>Verify and save key</Button>
    </form>}{action.feedback}</div>
}

function ReviewForm({base, runId, state, published, repository, native, available}: {base:string;runId:string;state:State;published:()=>void;repository:string;native?:NativeProvider;available:number}) {
  const [choice, choose] = useState<string>(state.models.find(m=>m.available)?.id ?? '')
  const [indexRepository, setIndexRepository] = useState(false)
  const [task, setTask] = useState('guide')
  const [preview, show] = useState(false), [consent, setConsent] = useState('')
  const draft = useResource<Context>(preview ? base+'/inference/hosted/context?run_id='+encodeURIComponent(runId)+'&reader_task='+encodeURIComponent(task)+(native?'&provider='+native.id:indexRepository?'&index_repository=true':'') : null)
  const action = useAction()
  const request = useRef<{hash:string;key:string}|null>(null)
  const model = state.models.find(m => m.id === choice)
  const disclosure=native??state
  const hash = [runId,task,draft.data?.context_digest,disclosure.disclosure_digest,native?.credential?.id,native?.credential?.revision,choice].join('/')
  const enough = native ? !!native.enabled && !!native.credential && available >= native.max_cost_micro_usd : !!model?.available && model.units <= state.remaining_units
  const charge = native ? 'up to '+usd(native.max_cost_micro_usd)+' on my '+native.label+' project' : (model?.units??0)+' included '+(model?.units===1?'unit':'units')
  const categories = draft.data?.excerpts
  return <div className="actions-section"><h3>Review this assessment with AI</h3>
    <label className="field">Reader task<select value={task} onChange={e=>{setTask(e.target.value);setConsent('')}}>
      <option value="guide">Understand this guide</option><option value="setup">Get started</option><option value="usage">Use the product</option><option value="troubleshooting">Troubleshoot a problem</option><option value="navigation">Find the next page</option>
    </select></label>
    {native ? <p>Selected model <code>{native.model}</code> · Maximum provider charge {usd(native.max_cost_micro_usd)}</p> : <label className="field">Included model<select value={choice} onChange={e=>{choose(e.target.value);setConsent('')}}>
      {!choice && <option value="">Choose a model</option>}
      {state.models.map(m=><option key={m.id} value={m.id} disabled={!m.available}>{m.label} · {m.units} {m.units===1?'unit':'units'}{!m.available?' · Unavailable':''}</option>)}
    </select></label>}
    {!enough && <p className="help">{native?'Connect the provider key and set a workspace spending cap that covers this review.':'This model requires an available allowance for your workspace.'}</p>}
    {!native && <label className="check-field"><input type="checkbox" checked={indexRepository} onChange={e=>{setIndexRepository(e.target.checked);setConsent('');show(false)}}/>Index this revision for semantic search and code navigation. Cloudflare will embed the passages you approve and store their private index for up to 24 hours. Included in the review allowance.</label>}
    {!preview && <Button variant="outline" disabled={!enough} onClick={()=>show(true)}>Preview review evidence</Button>}
    {preview && (draft.error ? <Fault error={draft.error} retry={draft.refresh}/> : !draft.data ? <Loading>Preparing evidence at this revision…</Loading> : <>
      <p>{disclosure.disclosure}</p><p className="help">Commit <code>{draft.data.head_sha.slice(0,12)}</code> · {draft.data.excerpts.length} excerpts</p>
      {draft.data.excerpts.map(ex=><details className="review-excerpt" key={ex.id}><summary>{ex.kind} · {ex.path} · L{ex.line}</summary><pre>{ex.excerpt}</pre>
        <a className="text-link" href={evidenceLink(repository,draft.data!.head_sha,ex.path,'L'+ex.line)} target="_blank" rel="noreferrer">Open this revision <ArrowUpRight size={13}/></a></details>)}
      {!!draft.data.limitations.length && <p className="help">Coverage limits: {draft.data.limitations.join(', ').replaceAll('_',' ')}</p>}
      {categories?.some(e=>e.kind==='documentation') ? <>
        <label className="check-field"><input type="checkbox" checked={consent===hash} onChange={e=>setConsent(e.target.checked?hash:'')}/>
          {native || !indexRepository ? 'Send these excerpts to the selected model' : 'Send these excerpts to Cloudflare for semantic indexing and editorial review'}, using {charge}.</label>
        <Button disabled={consent!==hash || !enough || action.pending} onClick={()=>void action.execute(async()=>{
          if (!request.current || request.current.hash !== hash) request.current={hash,key:crypto.randomUUID()}
          await api<Review>(base+(native?'/inference/providers/'+native.id+'/reviews':'/inference/hosted/reviews'),{method:'POST',idempotency:request.current.key,body:{
            run_id:runId,reader_task:task,...(native?{credential_id:native.credential!.id,credential_revision:native.credential!.revision,max_cost_micro_usd:native.max_cost_micro_usd}:{model_id:choice,...(indexRepository?{index_repository:true}:{})}),context_digest:draft.data!.context_digest,disclosure_digest:disclosure.disclosure_digest,consent:true}})
          setConsent('');show(false);published()
          return 'AI review completed. Read the findings below.'
        })}><Sparkles size={15}/>{action.pending?'Reviewing evidence…':'Run AI review'}</Button>
      </> : <p>This revision has no eligible guide excerpts for the selected task.</p>}
    </>)}
    {action.feedback}
  </div>
}

export function HostedAIReview({base,runId:recent,admin,owner,repository,settings,inbox,proposalsLink,policyLink,onAssess,pending}: {
  base:string;runId?:string;admin:boolean;owner:boolean;policyLink:string;repository:string;settings:string;inbox:string;proposalsLink:string;onAssess:()=>void;pending:boolean}) {
  const state=useResource<State>(base+'/inference/hosted')
  const providers=useResource<Model<'ReaderProviderList'>>(admin?base+'/inference/providers':null)
  const proposal=useAction(), copy=useAction()
  const [source,setSource]=useState('included')
  const native=providers.data?.providers.find(p=>p.id===source)
  const projectOptions=providers.data?.providers ?? []
  const firstProject=projectOptions.find(p=>p.enabled) ?? projectOptions[0]
  const local=source==='codex'
  const budget=useResource<Model<'Budget'>>(native?.enabled&&admin?base.split('/repos/')[0]+'/budget':null)
  const refreshReview=state.refresh
  useEffect(()=>{if(recent)refreshReview()},[recent,refreshReview])
  const s=state.data,runId=s?.assessment_run_id
  const remaining=budget.data?budget.data.limit_micro_usd-budget.data.settled_micro_usd-budget.data.reserved_micro_usd:0
  return <section className="panel section-body"><div className="inbox-title"><h2>AI guide review</h2><Link href={inbox} className="text-link">Workspace findings</Link></div>
    <fieldset className="review-provider-options"><legend>Review provider</legend>
      <label><input type="radio" name="review-provider" checked={source==='included'} onChange={()=>setSource('included')}/>
        <span><strong>Cloudflare Workers AI</strong><small>Included workspace credits</small></span></label>
      {admin && <label><input type="radio" name="review-provider" checked={!!native} disabled={!firstProject}
        onChange={()=>{if(firstProject)setSource(firstProject.id)}}/>
        <span><strong>Your project API key</strong><small>{projectOptions.length?projectOptions.map(p=>p.label).join(', '):'Provider connections'}</small></span></label>}
      <label><input type="radio" name="review-provider" checked={local} onChange={()=>setSource('codex')}/>
        <span><strong>Local Codex</strong><small>Sign in with ChatGPT</small></span></label>
    </fieldset>
    {source==='included' && <p>Cloudflare reviews the guide and supporting passages you approve. Each completed review uses one workspace credit.
      {s && <> <strong>{s.remaining_units} of {s.monthly_units} credits available.</strong></>}</p>}
    {local && <div className="review-excerpt"><h3>Review a public signature with local Codex</h3>
      <p>Use your eligible ChatGPT plan or credits to review a supported signature finding from a local checkout. Sign in on your computer with OpenAI’s device code.</p>
      <p>From the extracted Knowledge Doc CLI directory, run these commands with the supported Codex CLI installed.</p>
      <pre><code>{codexLogin}</code></pre>
      <div className="button-row"><Button variant="outline" onClick={()=>void copy.execute(async()=>{
        await navigator.clipboard.writeText(codexLogin)
        return 'Sign-in commands copied.'
      })}><Copy size={15}/>Copy sign-in commands</Button>
      <a className="text-link" href="/docs/codex#connect-codex">Set up Codex and review a finding <ArrowUpRight size={14}/></a></div>{copy.feedback}</div>}
    {providers.error && !local && <Fault error={providers.error} retry={providers.refresh}/>}
    {native && <><label className="field">Project API provider<select value={native.id} onChange={e=>setSource(e.target.value)}>
      {projectOptions.map(p=><option key={p.id} value={p.id}>{p.label}{p.enabled?'':' · Unavailable'}</option>)}</select></label>
      <p>{native.label} reviews the approved guide excerpts with your repository’s project key. The provider bills your project for the request.</p>
      <ProviderCredential key={native.id+'/'+native.credential?.revision} base={base} item={native} changed={providers.refresh}/>
      {native.enabled && <p className="help"><Link href={settings.replace('view=settings','view=usage')}>Manage workspace spending cap</Link></p>}
      {budget.error && <Fault error={budget.error} retry={budget.refresh}/>}</>}
    {!local && (state.error ? <Fault error={state.error} retry={state.refresh}/> : !s ? <Loading>Loading AI review options…</Loading> :
      !admin ? <p>A repository administrator can start a hosted review.</p> : source==='included'&&!s.enabled ?
      <p>Included AI is unavailable on this deployment.</p> : native && !native.enabled ? null : !runId ?
      <div><p>Start with a read-only assessment to gather guide evidence. It uses no AI credits.</p>
        <Button onClick={onAssess} disabled={pending}>{pending?'Gathering repository evidence…':'Gather evidence for AI review'}</Button></div> :
      (source==='included'||native?.enabled)&&<ReviewForm key={runId+'/'+source+'/'+native?.credential?.revision} base={base} runId={runId} state={s}
        native={native} available={remaining} published={()=>{state.refresh();budget.refresh()}} repository={repository}/>)}
    {source==='included' && admin && s?.enabled && <ReviewSchedule base={base} owner={owner} models={s.models} policyLink={policyLink}/>}
    {s && <><h3>Completed repository reviews</h3>{proposal.feedback}
    {!s.reviews.length && <Empty title="No AI reviews yet">Completed reviews and their cited findings will appear here.</Empty>}
    {s.reviews.map(r=><article className="review-excerpt" key={r.id}><h3>{s.models.find(m=>m.id===r.model_id)?.label ?? r.model_id} · {r.findings.length} {r.findings.length===1?'finding':'findings'}</h3>
      <p className="help">{date(r.created_at)} · Commit {r.head_sha.slice(0,12)} · {r.billing_mode==='byok'?usd(r.cost_micro_usd??0)+' estimated provider charge':r.units+' included '+(r.units===1?'credit':'credits')}</p>
      {r.findings.map(f=><div className="inbox-item" key={f.id}><small>{f.kind==='editorial_question'?'Editorial question':'Suggested edit'}</small><h4>{f.summary}</h4><p>{f.recommendation}</p>{f.replacement && <>{f.original && <><p>Current wording</p><blockquote>{f.original}</blockquote></>}<p>Suggested wording</p><blockquote>{f.replacement}</blockquote></>}
        {f.can_prepare_patch===false && f.kind==='supported_edit' && <p className="help">Edit this passage on GitHub. Automatic patches apply to ordinary Markdown prose.</p>}
        {admin && f.can_prepare_patch!==false && f.kind==='supported_edit' && f.original && f.replacement && <Button variant="outline" disabled={proposal.pending} onClick={()=>void proposal.execute(async()=>{
          const prepared=await api<Model<'Proposal'>>(base+'/inference/reviews/'+encodeURIComponent(r.id)+'/findings/'+encodeURIComponent(f.id)+'/proposal',
            {method:'POST',body:{run_id:r.run_id,expected_head_sha:r.head_sha}})
          navigate(proposalsLink+'&proposal='+encodeURIComponent(prepared.id))
        })}>Prepare patch for review</Button>}
        {[f.documentation,f.source].map((e,i)=><p key={i}><a className="text-link" href={evidenceLink(repository,r.head_sha,e.path,'L'+e.line)} target="_blank" rel="noreferrer">{i===0?'Guide':e.kind==='documentation'?'Related guide':'Source'} · {e.path} · L{e.line}</a></p>)}</div>)}
    </article>)}</>}
  </section>
}
