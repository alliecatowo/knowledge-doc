import { useState } from 'react'
import { KeyRound, LockKeyhole, ShieldCheck } from 'lucide-react'
import { Badge, Fault, Loading, useAction } from '../components/common'
import { Button } from '../components/ui/button'
import { api, wsPath, useResource, type List, type Model } from '../lib/api'

type Profile={enabled:boolean;profile_ref:string;model:string;disclosure:string;data_policy_digest:string;approved_data_categories:string[];max_cost_micro_usd:number}
const usd=(micro:number)=>'$'+(micro/1e6).toFixed(6)
export function ProviderKeys({workspace}:{workspace:Model<'Workspace'>}){
  const base=wsPath(workspace.id),profile=useResource<Profile>(base+'/inference/profile'),keys=useResource<List<Model<'Credential'>>>(base+'/credentials')
  const repos=useResource<List<Model<'Repository'>>>(profile.data?.enabled?base+'/repos':null)
  const [secret,setSecret]=useState(''),[label,setLabel]=useState('OpenAI project'),[grants,setGrants]=useState<string[]>([]),[attested,setAttested]=useState(false),action=useAction()
  const [rotating,setRotating]=useState(false),[revoking,setRevoking]=useState(false)
  if(profile.error||keys.error)return <Fault error={(profile.error||keys.error)!} retry={()=>{profile.refresh();keys.refresh()}}/>
  if(!profile.data||!keys.data)return <Loading>Loading provider settings…</Loading>
  const p=profile.data,active=keys.data.data.find(k=>k.status!=='revoked')
  if(!p.enabled&&!active)return null
  const credentialUrl=active?base+'/credentials/'+encodeURIComponent(active.id):''
  function reset(){setSecret('');setAttested(false);setRotating(false);setRevoking(false);keys.refresh()}
  return <details className="review-excerpt" open={!!active}><summary><KeyRound size={16}/> OpenAI signature advice</summary>
    <p>{p.enabled?'Repository administrators can request advice on a supported public signature finding. The authorized OpenAI project pays for each request.':'New signature requests are paused. You can revoke this saved project key.'}</p>
    {active&&<><div className="list-row"><span><strong>{active.label}</strong><small>{active.permitted_repo_ids.length} permitted repositories visible to you</small></span><Badge value={active.status}/></div>
    <div className="button-row">{p.enabled&&<><Button variant="outline" disabled={action.pending} onClick={()=>void action.execute(async()=>{const r=await api<Model<'CredentialTestResult'>>(credentialUrl+'/test',{method:'POST',body:{max_cost_micro_usd:p.max_cost_micro_usd}});keys.refresh();return r.message+' Estimated cost '+usd(r.cost_micro_usd)+'.'})}>Test with synthetic input</Button><Button variant="outline" onClick={()=>setRotating(v=>!v)}>Rotate key</Button></>}<Button variant="danger" onClick={()=>setRevoking(true)}>Revoke key</Button></div>
    {revoking&&<div className="notice">Revocation stops new use of this credential and revokes its repository consents. <button className="text-link" onClick={()=>setRevoking(false)}>Keep key</button><button className="text-link" disabled={action.pending} onClick={()=>void action.execute(async()=>{await api(credentialUrl,{method:'DELETE',revision:active.revision});reset();return 'Credential revoked.'})}>Confirm revocation</button></div>}</>}
    {p.enabled&&<><p className="help">Pinned model {p.model}. Maximum estimated provider charge per test or review is {usd(p.max_cost_micro_usd)}. The workspace spend cap also applies. BYOK consumes zero hosted units.</p>
    {(!active||rotating)&&<form autoComplete="off" onSubmit={e=>{e.preventDefault();void action.execute(async()=>{try{
      if(active)await api(credentialUrl+'/rotate',{method:'POST',revision:active.revision,body:{secret,commercial_data_policy_attested:attested}})
      else await api(base+'/credentials',{method:'POST',body:{provider:'openai',label,secret,permitted_repo_ids:grants,commercial_data_policy_attested:attested}})
      reset();return 'Key stored. Run the synthetic test before approving any repository.'
    }finally{setSecret('')}})}}>
    {!active&&<label className="field">Key label<input required maxLength={40} value={label} onChange={e=>setLabel(e.target.value)}/></label>}
    <label className="field">{active?'Replacement project key':'OpenAI project key'}<input required type="password" autoComplete="new-password" minLength={16} value={secret} onChange={e=>setSecret(e.target.value)}/></label>
    {!active&&<fieldset><legend>Permitted repositories</legend>{repos.error?<Fault error={repos.error} retry={repos.refresh}/>:repos.data?.data.length?repos.data.data.map(r=><label key={r.id} className="check-field"><input type="checkbox" checked={grants.includes(r.id)} onChange={e=>setGrants(current=>e.target.checked?[...current,r.id]:current.filter(id=>id!==r.id))}/>{r.full_name}</label>):<p className="help">Connect a repository you administer to configure a key.</p>}</fieldset>}
    <label className="check-field"><input type="checkbox" checked={attested} onChange={e=>setAttested(e.target.checked)}/>I have reviewed this commercial OpenAI project’s billing and data controls and may use it for these repositories.</label><Button disabled={action.pending||!attested||!secret||(!active&&!grants.length)}>{active?'Replace key and revoke previous consents':'Store encrypted key'}</Button>
    </form>}</>}{action.feedback}</details>
}
export function RepoConsent({base,workspace}:{base:string;workspace:Model<'Workspace'>}){
  const p=useResource<Profile>(wsPath(workspace.id)+'/inference/profile'),consents=useResource<List<Model<'ProcessingConsent'>>>(base+'/processing-consents')
  const [approved,setApproved]=useState(false),action=useAction()
  if(p.error||consents.error)return <Fault error={(p.error||consents.error)!} retry={()=>{p.refresh();consents.refresh()}}/>
  if(!p.data||!consents.data)return <Loading>Loading processing consent…</Loading>
  const profile=p.data,current=consents.data.data.find(c=>c.status==='approved')
  if(!profile.enabled&&!current)return null
  return <section className="panel section-body"><span className="eyebrow"><LockKeyhole size={15}/>Repository consent</span><h2>OpenAI signature advice</h2>
    {profile.enabled?<><p>{profile.disclosure}</p><p className="help">{profile.model} · Up to {usd(profile.max_cost_micro_usd)} per explicit request. Repository installation and deterministic checks require no model consent.</p></>:<p>Advisory processing is disabled on this deployment.</p>}
    {current?<Button variant="outline" disabled={action.pending} onClick={()=>void action.execute(async()=>{await api(base+'/processing-consents/'+current.id,{method:'DELETE',revision:current.revision});consents.refresh();return 'Processing consent revoked.'})}>Revoke repository consent</Button>:profile.enabled?<><label className="check-field"><input type="checkbox" checked={approved} onChange={e=>setApproved(e.target.checked)}/>I authorize the disclosed data, provider, profile and cost for manually requested reviews.</label><Button disabled={!approved||action.pending} onClick={()=>void action.execute(async()=>{await api(base+'/processing-consents',{method:'POST',body:{provider:'openai',execution_mode:'byok',profile_ref:profile.profile_ref,data_policy_digest:profile.data_policy_digest,approved_data_categories:profile.approved_data_categories,consent:true}});setApproved(false);consents.refresh();return 'Repository consent recorded.'})}>Approve provider processing</Button></>:null}{action.feedback}</section>
}
export function FindingAdvisory({base,run,finding}:{base:string;run:string;finding:string}){
  const p=useResource<Profile>(base.split('/repos/')[0]+'/inference/profile'),action=useAction()
  const consent=useResource<List<Model<'ProcessingConsent'>>>(p.data?.enabled?base+'/processing-consents':null)
  if(!p.data?.enabled||!consent.data?.data.some(c=>c.status==='approved'))return null
  const profile=p.data
  return <div className="actions-section"><h3>Optional advisory review</h3><p>Send the documented, previous and current public declarations above to {profile.model} using the repo-approved project key. Maximum estimated cost {usd(profile.max_cost_micro_usd)}. This advice can never authorize a patch.</p>
    <Button variant="outline" disabled={action.pending} onClick={()=>void action.execute(async()=>{const r=await api<{decision:'review_reference'|'ask_owner'|'insufficient_context'|null;cost_micro_usd:number}>(base+'/inference/reviews',{method:'POST',body:{run_id:run,finding_id:finding,max_cost_micro_usd:profile.max_cost_micro_usd}});const labels={review_reference:'Review the documented signature with its source evidence.',ask_owner:'Ask the repository owner to resolve the intended contract.',insufficient_context:'The declarations provide insufficient context.'};return (r.decision?labels[r.decision]:'The provider returned no valid advisory.')+' Estimated provider charge '+usd(r.cost_micro_usd)+'.'})}><ShieldCheck size={15}/>Request OpenAI advice</Button>{action.feedback}</div>
}
