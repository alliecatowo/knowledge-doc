import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { api, useResource, type Model } from '../lib/api'
import { Link } from '../lib/nav'
import { Button } from '../components/ui/button'
import { Fault, Loading, useAction } from '../components/common'
import { ReviewSchedule } from './ReviewSchedule'
import { modelNames } from './review-labels'

type NativeProvider = Model<'ReaderProviderList'>['providers'][number]
type Defaults = Model<'HostedReviewDefaults'>
function ProviderCredential({base,item,changed}:{base:string;item:NativeProvider;changed:()=>void}) {
  const [secret,setSecret]=useState(''),[label,setLabel]=useState(item.credential?.label??''),[approved,setApproved]=useState(false)
  const [open,setOpen]=useState(!item.credential),[remove,setRemove]=useState(false)
  const action=useAction(), path=base+'/inference/providers/'+item.id+'/credential'
  if(!item.enabled && !item.credential)return <p>{item.label} key processing is unavailable on this deployment.</p>
  return <div className="review-excerpt"><h3>{item.label} project key</h3>
    <p>{item.credential ? 'Connected key: '+item.credential.label : 'Connect a commercial project key for this repository.'}</p>
    {item.credential && <div className="button-row">{item.enabled && <Button variant="outline" onClick={()=>setOpen(!open)}>Replace key</Button>}
      <Button variant="outline" disabled={action.pending} onClick={()=>setRemove(!remove)}>Remove key</Button></div>}
    {remove && item.credential && <div className="notice">Future requests using this key will stop. <Button variant="outline" disabled={action.pending}
      onClick={()=>void action.execute(async()=>{await api(path,{method:'DELETE',revision:item.credential!.revision});setRemove(false);changed();return 'Key removed.'})}>Confirm removal</Button></div>}
    {open && item.enabled && <form autoComplete="off" onSubmit={e=>{e.preventDefault();void action.execute(async()=>{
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

function DefaultEditor({base, defaults, models, providers, reload}: {
  base: string
  defaults: Defaults
  models: Model<'HostedReviewState'>['models']
  providers: NativeProvider[]
  reload: () => void
}) {
  const [model, setModel] = useState(defaults.model_id)
  const [index, setIndex] = useState(defaults.index_repository)
  const action = useAction()
  const native = providers.find(provider => provider.id === model)
  const allowIndex = !native && defaults.indexing_allowed
  const indexValue = allowIndex && index
  const dirty = model !== defaults.model_id || indexValue !== defaults.index_repository
  const option = defaults.options.find(choice => choice.model_id === model)
  const modelLabel = (id: Defaults['model_id']) => {
    const included = models.find(entry => entry.id === id)
    if (included) return included.label + (included.available ? ' · Included' : ' · Paid plan required')
    const provider = providers.find(entry => entry.id === id)
    return modelNames[id] + (provider?.credential ? ' · Connected key' : ' · Project key required')
  }

  return <form className="review-defaults" onSubmit={event => {
    event.preventDefault()
    void action.execute(async () => {
      await api(base + '/inference/hosted/defaults', { method: 'PUT', revision: defaults.revision,
        body: {model_id: model, index_repository: indexValue} })
      reload()
      return 'Review defaults saved.'
    })
  }}>
    <label className="field">Default model
      <select value={model} onChange={event => setModel(event.target.value as typeof model)}>
        {defaults.options.map(choice => <option key={choice.model_id} value={choice.model_id}>
          {modelLabel(choice.model_id)}
        </option>)}
      </select>
    </label>
    <p className="help">{native ? 'Your provider bills the connected project for each review.' : 'Completed reviews use the workspace’s monthly credits.'}</p>
    {defaults.source === 'policy' && <p className="help">The committed repository policy sets the model for this repository.</p>}
    {option && !option.available && <p className="notice">{option.reason || 'This model is currently unavailable.'}</p>}
    {allowIndex && <label className="check-field">
      <input type="checkbox" checked={index} onChange={event => setIndex(event.target.checked)}/>
      Use semantic search and code navigation. Cloudflare embeds approved excerpts and keeps the private index for up to 24 hours.
    </label>}
    <Button variant="outline" disabled={action.pending || !dirty || !option?.available}>Save defaults</Button>
    {action.feedback}
  </form>
}

export function ReviewSettings({base, owner, policyLink, usageLink}: {
  base: string; owner: boolean; policyLink: string; usageLink: string
}) {
  const defaults = useResource<Defaults>(base + '/inference/hosted/defaults')
  const providers = useResource<Model<'ReaderProviderList'>>(base + '/inference/providers')
  const state = useResource<Model<'HostedReviewState'>>(base + '/inference/hosted')
  const [connection, setConnection] = useState<string | null>(null)
  const refresh = () => { defaults.refresh(); providers.refresh() }
  return <div className="review-settings">
    <header className="review-heading"><div><h2>Review settings</h2><p>Defaults for reviews started in this repository.</p></div></header>
    <section className="review-setting-section"><div><h3>Model and retrieval</h3><p><Link className="text-link" href={policyLink}>View repository policy</Link></p></div>
      <div>{defaults.error ? <Fault error={defaults.error} retry={defaults.refresh}/> : state.error ? <Fault error={state.error} retry={state.refresh}/> :
        providers.error ? <Fault error={providers.error} retry={providers.refresh}/> :
        !defaults.data || !state.data || !providers.data ? <Loading>Loading defaults…</Loading> :
        <DefaultEditor key={defaults.data.revision + '/' + defaults.data.model_id} base={base} defaults={defaults.data} models={state.data.models} providers={providers.data.providers} reload={defaults.refresh}/>}
      </div>
    </section>
    <section className="review-setting-section"><div><h3>Provider connections</h3><p>Bring a project key for this repository.</p><Link className="text-link" href={usageLink}>Workspace spending cap</Link></div>
      <div>{providers.data?.providers.map(provider => <div key={provider.id} className="review-connection">
        <div><div><strong>{provider.label}</strong><small>{provider.credential?.label ?? (provider.enabled ? 'No key connected' : 'Unavailable')}</small></div>
          <Button variant="outline" size="small" aria-expanded={connection === provider.id}
            disabled={!provider.enabled && !provider.credential} onClick={() => setConnection(connection === provider.id ? null : provider.id)}>
            {connection === provider.id ? 'Close' : provider.credential ? 'Manage key' : 'Connect key'}<span className="sr-only"> for {provider.label}</span>
          </Button></div>
        {connection === provider.id && <ProviderCredential key={provider.credential?.revision ?? 0} base={base} item={provider} changed={refresh}/>}
      </div>)}</div>
    </section>
    {state.data?.enabled && <section className="review-setting-section"><div><h3>Schedule</h3><p>Authorize automatic reviews on the repository’s maintenance schedule.</p></div>
      <ReviewSchedule base={base} owner={owner} models={state.data.models} policyLink={policyLink}/></section>}
    <section className="review-setting-section"><div><h3>Local reviews</h3><p>Run the CLI in your checkout.</p></div><div className="review-local-links">
      <a className="text-link" href="/docs/codex">Sign in with ChatGPT <ArrowUpRight size={13}/></a>
      <a className="text-link" href="/docs/local-provider">Use a compatible API endpoint <ArrowUpRight size={13}/></a>
    </div></section>
  </div>
}
