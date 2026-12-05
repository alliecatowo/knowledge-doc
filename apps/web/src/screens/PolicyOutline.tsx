import type { ReactNode } from 'react'
import { human, type Model } from '../lib/api'

function Row({title,children}:{title:string;children:ReactNode}) {
  return <div><dt>{title}</dt><dd>{children}</dd></div>
}
function Paths({values,empty='None configured'}:{values?:string[];empty?:string}) {
  return values?.length ? <span className="policy-code">{values.map((p,i)=><code key={i}>{p}</code>)}</span> : <>{empty}</>
}
export function PolicyOutline({policy, activation}:{policy:Model<'EffectivePolicy'>;activation?:Model<'Activation'>}) {
  const c=policy.config, gates=c.quality_gates, pr=c.pull_requests, schedule=c.schedule??activation?.default_schedule
  return <div className="policy-outline">
    <section className="policy-group"><h3>Pages and sources</h3><dl>
      <Row title="Documentation"><Paths values={c.docs.include}/></Row><Row title="Excluded documentation"><Paths values={c.docs.exclude}/></Row>
      <Row title="Source evidence"><Paths values={c.source.include}/></Row><Row title="Excluded source"><Paths values={c.source.exclude}/></Row>
      <Row title="Protected paths"><Paths values={c.docs.protected}/></Row><Row title="Generated paths"><Paths values={c.docs.generated}/></Row>
      {!!c.docs.sections?.length && <Row title="Section rules"><ul>{c.docs.sections.map((s,i)=><li key={i}><code>{s.path}</code>{s.heading && ' · '+s.heading} · {human(s.kind)} · {s.source_mode??'handwritten'} · {s.lifecycle??'current'}</li>)}</ul></Row>}
      {!!c.mappings?.length && <Row title="Source-to-page mappings"><ul>{c.mappings.map(m=><li key={m.id}>{m.id} · <Paths values={m.sources}/> → <Paths values={m.documents}/></li>)}</ul></Row>}
    </dl></section>
    <section className="policy-group"><h3>Checks and review</h3><dl>
      <Row title="Repository checks">{c.enabled===false?'Disabled':'Enabled'} · {human(gates?.mode??'advisory')} · {human(gates?.scope??'new_drift')}</Row>
      <Row title="Gate checks">Local links {gates?.checks?.links===false?'off':'on'} · protected documents {gates?.checks?.policy===false?'off':'on'} · generated boundaries {gates?.checks?.generated_boundaries===false?'off':'on'} · public API coverage {gates?.checks?.public_api_docs?'required':'advisory'}</Row>
      <Row title="Incomplete coverage">{gates?.on_incomplete==='fail'?'Fail the hosted check':'Report the limitation'} · baseline {human(gates?.baseline.strategy??'merge_base')}</Row>
      <Row title="Manual AI review">{c.inference?.enabled===false?'Disabled by repository policy':c.inference?.profile_ref?'Profile '+c.inference.profile_ref:'Included review requires administrator consent for each request'}{c.inference?.max_units_per_run!==undefined && ' · '+c.inference.max_units_per_run+' units per run'}</Row>
      <Row title="Repository index">{c.inference?.enabled===false || c.inference?.repository_index===false?'Disabled by repository policy':'An administrator can approve a private index for the current assessment'}</Row>
    </dl></section>
    <section className="policy-group"><h3>Maintenance and publication</h3><dl>
      <Row title="Repository permissions">Maintenance PRs {pr?.maintenance===false?'disabled':'permitted with approval'} · PR checks {pr?.review===false?'disabled':'permitted with approval'}</Row>
      <Row title="Approved activity">{activation ? 'Scheduled writes '+(activation.maintenance_enabled?'on':'off')+' · PR checks '+(activation.review_enabled?'on':'off') : 'Reading repository activation…'}</Row>
      <Row title="Scheduled AI drafts">{pr?.maintenance===true && pr?.scheduled_ai_drafts===true?'Permitted with a separate owner grant and a qualified model release':'Off'}</Row>
      <Row title="Change limits">Up to {pr?.max_files??10} files and {pr?.max_changed_lines??400} changed lines per proposal</Row>
      <Row title="Schedule">{schedule ? schedule.enabled===false?'Disabled':schedule.cron+' · '+schedule.timezone : 'Reading plan schedule…'}</Row>
      <Row title="Source docstrings">{c.source_docstrings?.enabled?'Enabled for owner review':'Disabled'}</Row>
    </dl></section>
    <details className="policy-group"><summary>View policy YAML</summary><pre className="snippet" aria-label="Effective policy YAML">{policy.policy_yaml??JSON.stringify(c,null,2)}</pre></details>
  </div>
}
