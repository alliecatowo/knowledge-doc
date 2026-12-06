import assert from 'node:assert/strict'
import {parseArgs} from 'node:util'
import {setTimeout as delay} from 'node:timers/promises'
import {deployment} from './lib/deploy.mjs'
import {scriptsIn} from './lib/html-scripts.mts'
import {plans} from '../apps/api/src/plans.ts'
const {values}=parseArgs({options:{env:{type:'string',default:'stage'},release:{type:'string'},'expect-closed':{type:'boolean'},'require-github':{type:'boolean'}}})
const {config}=deployment(values.env),origin=config.vars.APP_ORIGIN
// The Worker and immutable assets can finish edge propagation a few seconds apart.
const expectedRelease = values.release
const rolloutDeadline = Date.now() + (expectedRelease ? 30000 : 0)
if (expectedRelease) {
  assert.match(expectedRelease, /^[a-f0-9]{40}$/)
  let observed
  do {
    const health = await fetch(origin + '/api/health?rollout=' + expectedRelease, {cache:'no-store'})
    assert.equal(health.status, 200, 'Worker health')
    observed = (await health.json()).release
    if (observed === expectedRelease) break
    if (Date.now() < rolloutDeadline) await delay(1000)
  } while (Date.now() < rolloutDeadline)
  assert.equal(observed, expectedRelease, 'Deployed release')
}
async function fetchReleaseAsset(url) {
  for (;;) {
    const response = await fetch(url, {redirect:'error'})
    if (response.status !== 404 || Date.now() >= rolloutDeadline) return response
    await response.body?.cancel()
    await delay(1000)
  }
}
const publicPaths = ['/', '/product', '/integrations', '/pricing']
const titles = new Set()
for(const path of [...publicPaths,'/workspace']){
  const page=await fetch(origin+path)
  assert.equal(page.status,200,path);assert.match(page.headers.get('content-type'),/text\/html/)
  assert.match(page.headers.get('content-security-policy')||'',/frame-ancestors 'none'/)
  const html=await page.text()
  if(path==='/workspace'){
    assert.match(html,/<meta name="robots" content="noindex, nofollow"/)
    assert.doesNotMatch(html,/data-prerendered/)
  }else{
    assert.match(html,/<div id="root" data-prerendered>/,path+' prerendered content')
    assert.match(html,/<h1\b/,path+' heading')
    assert.match(html,/<form\b[^>]*action="\/sign-in\/github"/,path+' signup form')
    assert.match(html,/<meta name="description" content="[^"]+"/,path+' page description')
    const title=html.match(/<title>([^<]+)<\/title>/)?.[1]
    assert.ok(title && !titles.has(title),path+' unique title');titles.add(title)
    if(config.vars.PUBLIC_CRAWL==='on')assert.ok(html.includes('<link rel="canonical" href="'+origin+path+'">'),path+' canonical')
    else assert.equal(page.headers.get('x-robots-tag'),'noindex',path+' staging visibility')
  }
  const entry=scriptsIn(html).find(script=>script.type==='module' && script.src)?.src
  assert.ok(entry,path+' module entry')
  const entryUrl=new URL(entry,origin)
  assert.equal(entryUrl.origin,new URL(origin).origin)
  assert.equal((await fetchReleaseAsset(entryUrl)).status,200)
}
const robots=await fetch(origin+'/robots.txt')
assert.equal(robots.status,200)
const sitemap=await fetch(origin+'/sitemap.xml')
if(config.vars.PUBLIC_CRAWL==='on'){
  assert.ok((await robots.text()).includes('Sitemap: '+origin+'/sitemap.xml'))
  assert.equal(sitemap.status,200)
  const xml=await sitemap.text()
  for(const path of [...publicPaths,'/docs/','/docs/blog/','/docs/policy','/docs/local-provider']){
    assert.ok(xml.includes('<loc>'+origin+path+'</loc>'),path+' discoverable in sitemap')
  }
  assert.doesNotMatch(xml,/\/workspace|\/app-shell|\/api\//)
}else{
  assert.equal((await robots.text()).trim(),'User-agent: *\nDisallow: /')
  assert.equal(sitemap.status,404)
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
  const asset=await fetchReleaseAsset(script)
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
if(github.ok){
  const form=await fetch(origin+'/sign-in/github',{method:'POST',redirect:'manual',headers:{Origin:origin}})
  assert.equal(form.status,303,'public signup response')
  const githubUrl=new URL(form.headers.get('location'))
  assert.equal(githubUrl.origin+githubUrl.pathname,'https://github.com/login/oauth/authorize')
  assert.ok(githubUrl.searchParams.get('state') && form.headers.get('set-cookie')?.includes('HttpOnly'),'signed GitHub signup state')
}
console.log(JSON.stringify({origin,release:expectedRelease,public_pages:publicPaths.length,handbook:'available',asset:'available',catalog:pricing.mode,checkout_enabled:pricing.checkout_enabled,
  private_workspace:restricted.status,github:githubStatus},null,2))
