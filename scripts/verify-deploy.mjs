import assert from 'node:assert/strict'
import {parseArgs} from 'node:util'
import {deployment} from './lib/deploy.mjs'
import {scriptsIn} from './lib/html-scripts.mts'
import {plans} from '../apps/api/src/plans.ts'
const {values}=parseArgs({options:{env:{type:'string',default:'stage'},'expect-closed':{type:'boolean'},'require-github':{type:'boolean'}}})
const {config}=deployment(values.env),origin=config.vars.APP_ORIGIN
for(const path of ['/','/pricing','/workspace']){
  const page=await fetch(origin+path)
  assert.equal(page.status,200,path);assert.match(page.headers.get('content-type'),/text\/html/)
  assert.match(page.headers.get('content-security-policy')||'',/frame-ancestors 'none'/)
  const entry=scriptsIn(await page.text()).find(script=>script.type==='module' && script.src)?.src
  assert.ok(entry,path+' module entry')
  const entryUrl=new URL(entry,origin)
  assert.equal(entryUrl.origin,new URL(origin).origin)
  assert.equal((await fetch(entryUrl,{redirect:'error'})).status,200)
}
const handbook=await fetch(origin+'/docs/policy')
assert.equal(handbook.status,200)
assert.match(handbook.headers.get('content-security-policy')||'',/script-src 'self';/)
const handbookMarkup=await handbook.text()
assert.match(handbookMarkup,/<title>Configure repository policy \| Knowledge Doc<\/title>/)
assert.match(handbookMarkup,/href="\/workspace" target="_self"/)
const scripts=scriptsIn(handbookMarkup).filter(script=>!script.isJson)
assert.ok(scripts.length)
for(const {src,body} of scripts){
  assert.ok(src && !body.trim())
  const script=new URL(src,origin)
  assert.equal(script.origin,new URL(origin).origin)
  assert.ok(script.pathname.startsWith('/docs/assets/'))
  const asset=await fetch(script,{redirect:'error'})
  assert.equal(asset.status,200,src)
  assert.match(asset.headers.get('content-type')||'',/javascript/)
}
for(const path of ['/docs/verification-missing','/docs/assets/verification-missing.js']){
  assert.equal((await fetch(origin+path)).status,404,path)
}
const response=await fetch(origin+'/api/v1/catalog')
assert.equal(response.status,200);const pricing=await response.json();assert.deepEqual(pricing.plans,plans)
if(values['expect-closed']) assert.equal(pricing.checkout_enabled,false)
const restricted=await fetch(origin+'/api/v1/workspaces')
assert.ok([401,503].includes(restricted.status));assert.match(restricted.headers.get('cache-control')||'',/no-store/)
const github=await fetch(origin+'/api/auth/sign-in/social',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({provider:'github',callbackURL:origin+'/workspace',disableRedirect:true})})
let githubStatus='credentials_required'
if(github.ok){const result=await github.json();assert.equal(new URL(result.url).origin,'https://github.com');githubStatus='authorization_redirect_verified'}
else assert.equal(github.status,503)
if(values['require-github']) assert.equal(githubStatus,'authorization_redirect_verified')
console.log(JSON.stringify({origin,shells:3,handbook:'available',asset:'available',catalog:pricing.mode,checkout_enabled:pricing.checkout_enabled,
  private_workspace:restricted.status,github:githubStatus},null,2))
