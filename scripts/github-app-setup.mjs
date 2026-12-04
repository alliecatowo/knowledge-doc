import {createServer} from 'node:http'
import {randomBytes,timingSafeEqual,createPrivateKey} from 'node:crypto'
import {parseArgs} from 'node:util'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {bindSecrets,deployment,localState,cf} from './lib/deploy.mjs'

const {values}=parseArgs({options:{env:{type:'string',default:'stage'},restore:{type:'boolean'},config:{type:'string'},org:{type:'string'},name:{type:'string'},checks:{type:'boolean'},'issue-dashboard':{type:'boolean'}}})
const target=deployment(values.env)
const file=values.config?resolve(values.config):target.file,config=values.config?JSON.parse(readFileSync(file,'utf8')):target.config,env=target.env
const origin=config.vars.APP_ORIGIN
const selfhost=config.vars.DEPLOYMENT_MODE==='selfhost'
const name=values.name ?? (selfhost?config.name:env==='prod'?'Knowledge Doc':'Knowledge Doc Staging')
const receipt='github-'+(values.config?encodeURIComponent(config.name):env)+'-registration.json'
const keys=['GITHUB_APP_ID','GITHUB_APP_SLUG','GITHUB_CLIENT_ID','GITHUB_CLIENT_SECRET','GITHUB_APP_PRIVATE_KEY','GITHUB_WEBHOOK_SECRET']
if(values.restore) {
  const saved=JSON.parse(readFileSync('.local/'+receipt,'utf8'))
  if(saved.origin!==origin || !keys.every(k=>saved.secrets[k])) throw new Error('Registration does not match deployment.')
  saved.secrets.GITHUB_APP_PRIVATE_KEY=createPrivateKey(saved.secrets.GITHUB_APP_PRIVATE_KEY).export({type:'pkcs8',format:'pem'})
  bindSecrets(file,saved.secrets)
  console.log('Restored the registered App credentials to the selected Worker.')
  process.exit(0)
}
if(!name?.trim() || name.length>34) throw new Error('Use --name with a unique GitHub App name of 1–34 characters.')
const existing=cf(['secret','list','--config',file],{quiet:true})
if(JSON.parse(existing).some(x=>keys.includes(x.name))) throw new Error('GitHub bindings already exist. Inspect the registered App before changing credentials.')
const org=values.org
if(org && !/^[a-z\d-]{1,39}$/i.test(org)) throw new Error('Invalid GitHub organization.')
const destination=org?'https://github.com/organizations/'+org+'/settings/apps/new':'https://github.com/settings/apps/new'
const state=randomBytes(32).toString('hex'), ticket=randomBytes(20).toString('hex')
let here, used=false
const safe=(a,b)=>typeof a==='string' && Buffer.byteLength(a)===Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b))
const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;')
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,here)
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Content-Security-Policy',"default-src 'none'; form-action https://github.com; frame-ancestors 'none'; base-uri 'none'")
  if(req.headers.host!==new URL(here).host || req.method!=='GET') {res.writeHead(403).end();return}
  if(url.pathname==='/start/'+ticket) {
    const manifest={
      name,url:origin,public:!selfhost && env==='prod',
      description:'Review evidence-backed documentation changes in selected repositories.',
      redirect_url:here+'/registered',callback_urls:[origin+'/api/auth/callback/github'],
      setup_url:origin+'/connect',setup_on_update:true,
      hook_attributes:{url:origin+'/webhooks/github',active:true},
      default_permissions:{contents:'write',pull_requests:'write',metadata:'read',emails:'read',members:'read',
        ...(values.checks?{checks:'write'}:{}),...(values['issue-dashboard']?{issues:'write'}:{})},
      // GitHub sends installation and installation_repositories automatically.
      default_events:['push','pull_request']
    }
    res.setHeader('Set-Cookie','setup='+ticket+'; HttpOnly; SameSite=Lax; Path=/; Max-Age=900')
    res.setHeader('Content-Type','text/html; charset=utf-8')
    res.end('<!doctype html><html lang="en"><title>Register GitHub App</title><main><h1>Register the '+(env==='prod'?'production':'staging')+' GitHub App</h1><p>GitHub will show the requested permissions for '+esc(origin)+'.</p><form method="post" action="'+destination+'?state='+state+'"><input type="hidden" name="manifest" value="'+esc(JSON.stringify(manifest))+'"><button>Continue to GitHub</button></form></main></html>')
    return
  }
  if(url.pathname!=='/registered'||used||!safe(url.searchParams.get('state'),state)||req.headers.cookie!=='setup='+ticket||!url.searchParams.get('code')) {res.writeHead(403).end();return}
  used=true
  try {
    const response=await fetch('https://api.github.com/app-manifests/'+encodeURIComponent(url.searchParams.get('code'))+'/conversions',{
      method:'POST',headers:{Accept:'application/vnd.github+json','User-Agent':'doc-maintain-setup'}})
    if(!response.ok) throw new Error('GitHub did not exchange the registration code.')
    const app=await response.json()
    if(app.external_url!==origin || !app.id || !app.slug || !app.client_id || !app.client_secret || !app.pem || !app.webhook_secret) throw new Error('GitHub returned incomplete registration data.')
    const secrets={GITHUB_APP_ID:String(app.id),GITHUB_APP_SLUG:app.slug,GITHUB_CLIENT_ID:app.client_id,GITHUB_CLIENT_SECRET:app.client_secret,
      GITHUB_APP_PRIVATE_KEY:createPrivateKey(app.pem).export({type:'pkcs8',format:'pem'}),GITHUB_WEBHOOK_SECRET:app.webhook_secret}
    localState(receipt,{origin,secrets})
    bindSecrets(file,secrets)
    console.log('Registered '+app.html_url+' and bound credentials to '+config.name+'.')
    res.end('GitHub App registered. You may close this tab and sign in to '+origin+'.')
  } catch(e) {process.exitCode=1;console.error(e.message);res.writeHead(502).end('Registration needs attention. See the local terminal.')}
  server.close()
})
server.listen(0,'127.0.0.1',()=>{
  here='http://127.0.0.1:'+server.address().port
  console.log('Open this local link in the GitHub owner session within 15 minutes:\n'+here+'/start/'+ticket)
})
setTimeout(()=>{server.close();if(!used){process.exitCode=1;console.error('Registration link expired.')}} ,900000).unref()
