import { useState } from 'react'
import { api, date, human, useResource, type Model } from '../lib/api'
import { Link } from '../lib/nav'
import { Fault, Loading, useAction } from '../components/common'
import { Button } from '../components/ui/button'

export function ReviewSchedule({base,owner,models,policyLink}: {base:string;owner:boolean;models:Model<'HostedReviewState'>['models'];policyLink:string}) {
  const state=useResource<Model<'HostedScheduleState'>>(base+'/inference/hosted/schedule')
  const action=useAction(),[model,setModel]=useState(models.find(m=>m.available)?.id??'llama'),[task,setTask]=useState('guide')
  const [maximum,setMaximum]=useState('3'),[expiry,setExpiry]=useState(new Date(Date.now()+7*86400000).toISOString().slice(0,10))
  const [consent,setConsent]=useState(''),[edit,setEdit]=useState(false)
  const [draftConsent,setDraftConsent]=useState('')
  const grant=state.data?.grant, expires=new Date(expiry+'T00:00:00Z').getTime()
  const draftTerms=[model,task,maximum,expiry,state.data?.draft_disclosure_digest,grant?.revision].join('/')
  const allowDraft=state.data?.draft_model===model && !!state.data?.draft_disclosure_digest
  const drafts=allowDraft && draftConsent===draftTerms
  const approved=[draftTerms,drafts,state.data?.disclosure_digest].join('/')
  const valid=Number.isInteger(Number(maximum))&&Number(maximum)>=1&&Number(maximum)<=20&&expires>Date.now()&&expires<=Date.now()+90*86400000
  return <details className="review-excerpt"><summary>Recurring AI reviews</summary>
    {state.error?<Fault error={state.error} retry={state.refresh}/>:!state.data?<Loading>Reading scheduled consent…</Loading>:<>
      <p>{state.data.disclosure}</p>
      {grant ? <><p><strong>{grant.active?'Active':'Inactive'}</strong> · {human(grant.reader_task)} · {grant.model_id} · {grant.scheduled_drafts?'Draft pull requests authorized · ':''}{grant.attempts_used} of {grant.max_credits} {grant.max_credits===1?'attempt':'attempts'} · {grant.used_credits} {grant.used_credits===1?'credit':'credits'} used · expires {date(grant.expires_at)}</p>
        <Button variant="outline" disabled={action.pending} onClick={()=>void action.execute(async()=>{await api(base+'/inference/hosted/schedule',{method:'DELETE',revision:grant.revision});state.refresh();setConsent('');return 'Recurring AI consent revoked.'})}>Revoke recurring AI consent</Button></> : <p>Recurring AI is off.</p>}
      {owner && <><p>Activate repository maintenance and commit <code>inference.enabled: true</code> before granting a schedule. <Link href={policyLink}>View effective policy</Link></p>
        <Button variant="outline" onClick={()=>setEdit(!edit)}>{edit?'Close schedule settings':grant?'Update AI schedule':'Set up recurring AI'}</Button>
        {edit && <form onSubmit={e=>{e.preventDefault();void action.execute(async()=>{
          await api(base+'/inference/hosted/schedule',{method:'PUT',revision:grant?.revision??0,body:{
            model_id:model,reader_task:task,max_credits:Number(maximum),expires_at:new Date(expires).toISOString(),consent:true,disclosure_digest:state.data!.disclosure_digest,
            ...(drafts?{scheduled_drafts:true,draft_disclosure_digest:state.data!.draft_disclosure_digest}:{})}})
          setEdit(false);setConsent('');state.refresh();return 'Recurring AI consent saved.'
        })}}>
          <label className="field">Scheduled model<select value={model} onChange={e=>setModel(e.target.value as typeof model)}>{models.map(m=><option key={m.id} value={m.id} disabled={!m.available}>{m.label}</option>)}</select></label>
          <label className="field">Scheduled reader task<select value={task} onChange={e=>setTask(e.target.value)}>{['guide','setup','usage','troubleshooting','navigation'].map(t=><option key={t}>{t}</option>)}</select></label>
          <label className="field">Maximum review attempts<input type="number" min="1" max="20" required value={maximum} onChange={e=>setMaximum(e.target.value)}/></label>
          <label className="field">Expiry date (UTC)<input type="date" required value={expiry} onChange={e=>setExpiry(e.target.value)}/></label>
          {!allowDraft && <p className="help">This model delivers scheduled findings for manual review. Automatic draft pull requests require a model qualified for how-to guide edits on this release.</p>}
          {allowDraft && <label className="check-field"><input type="checkbox" checked={drafts} onChange={e=>{setDraftConsent(e.target.checked?draftTerms:'');setConsent('')}}/>{state.data?.draft_disclosure} Requires <code>pull_requests.scheduled_ai_drafts: true</code> and <code>pull_requests.maintenance: true</code>.</label>}
          <label className="check-field"><input type="checkbox" checked={consent===approved} onChange={e=>setConsent(e.target.checked?approved:'')}/>Authorize this attempt limit and expiry. Each delivered review uses one included credit.</label>
          <Button disabled={consent!==approved||!valid||action.pending}>Authorize scheduled AI</Button>
        </form>}</>}{action.feedback}</>}
  </details>
}
