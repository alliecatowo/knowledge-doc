import {test} from 'node:test'
import assert from 'node:assert/strict'
import {deployment} from '../lib/deploy.mjs'
import {readFileSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, delimiter} from 'node:path'
import {fileURLToPath} from 'node:url'
import {once} from 'node:events'
import {spawn, spawnSync} from 'node:child_process'

test('production and staging isolate Worker, data, queues, artifacts and Stripe mode',()=>{
  const stage=deployment('stage').config, prod=deployment('prod').config
  assert.notEqual(stage.name,prod.name);assert.notEqual(stage.vars.APP_ORIGIN,prod.vars.APP_ORIGIN)
  assert.notEqual(stage.d1_databases[0].database_id,prod.d1_databases[0].database_id)
  assert.notEqual(stage.r2_buckets[0].bucket_name,prod.r2_buckets[0].bucket_name)
  for(const c of [stage,prod]) {
    assert.equal(c.vars.APP_ORIGIN.startsWith('https://'),true)
    assert.equal(c.queues.consumers[0].queue,c.queues.producers[0].queue)
    assert.equal(c.vars.CHECKOUT_ENABLED,undefined)
    assert.ok(c.preview_urls===false)
    assert.ok(c.d1_databases[0].migrations_dir.includes('apps/api/migrations'))
  }
  assert.notEqual(stage.queues.consumers[0].queue,prod.queues.consumers[0].queue)
  assert.equal(stage.vars.STRIPE_MODE,'test');assert.equal(prod.vars.STRIPE_MODE,'live')
})
test('billing provisioner supports a fully offline plan and rejects writes without credentials',()=>{
  const opts={encoding:'utf8',env:{PATH:process.env.PATH}}
  const plan=spawnSync(process.execPath,['scripts/stripe-setup.mjs','--env','prod'],opts)
  assert.equal(plan.status,0);assert.match(plan.stdout,/Offline plan/)
  const apply=spawnSync(process.execPath,['scripts/stripe-setup.mjs','--env','stage','--apply'],opts)
  assert.equal(apply.status,1);assert.match(apply.stderr,/STRIPE_PROVISION_KEY/)
  const verify=spawnSync(process.execPath,['scripts/stripe-setup.mjs','--env','prod','--check-sales'],opts)
  assert.equal(verify.status,1);assert.match(verify.stderr,/catalog-read credential/)
  const conflict=spawnSync(process.execPath,['scripts/stripe-setup.mjs','--env','prod','--check-sales','--open-sales'],opts)
  assert.equal(conflict.status,1);assert.match(conflict.stderr,/Choose one operation/)
})
test('static app has a restrictive script, frame and network policy',()=>{
  const h=readFileSync('apps/web/public/_headers','utf8')
  assert.match(h,/script-src 'self';/);assert.match(h,/connect-src 'self';/);assert.match(h,/frame-ancestors 'none';/)
})

test('the production switch stops at free preview terms even with an approved revision and verified merchant', () => {
  const dir = mkdtempSync(join(tmpdir(), 'doc-maintain-sale-policy-'))
  const release = 'a'.repeat(40)
  const origin = 'https://docs.example'
  try {
    const config = deployment('prod').config
    config.vars.APP_ORIGIN = origin
    writeFileSync(join(dir, 'wrangler.prod.json'), JSON.stringify(config))
    writeFileSync(join(dir, 'stripe'), `#!/bin/sh
case "$1 $2" in
  'get /v1/account') echo '{"id":"acct_fixture","charges_enabled":true,"payouts_enabled":true,"requirements":{"past_due":[]}}';;
  'get /v1/balance') echo '{"livemode":true}';;
  *) exit 2;;
esac
`, {mode: 0o700})
    const mock = join(dir, 'offline.mjs')
    writeFileSync(mock, `import {readFileSync} from 'node:fs'
globalThis.fetch = async url => {
  const path = new URL(url).pathname
  let response
  if (path === '/api/health') response = Response.json({release: ${JSON.stringify(release)}})
  else if (path === '/commercial-policies.json') response = Response.json({terms: '/terms', refunds: ''})
  else if (path === '/terms') response = new Response(readFileSync('terms.html'))
  else throw new Error('Unexpected request in offline switch test')
  Object.defineProperty(response, 'url', {value: String(url)})
  return response
}`)
    const currentTerms = readFileSync('apps/web/public/terms.html', 'utf8')
    const script = fileURLToPath(new URL('../stripe-setup.mjs', import.meta.url))
    for (const [operation, contents, expected] of [
      ['--open-sales', currentTerms, /terms apply only to the free preview/],
      ['--check-sales', currentTerms, /terms apply only to the free preview/],
      ['--check-sales', '<p>Live subscription checkout is closed during the preview.</p>', /terms apply only to the free preview/],
      ['--check-sales', '<h1>Fixture subscription terms</h1>', /Missing approved public refunds URL/],
    ]) {
      writeFileSync(join(dir, 'terms.html'), contents)
      const result = spawnSync(process.execPath, ['--import', mock, script, '--env', 'prod', '--cli',
        operation, '--approved-release', release], {cwd: dir, encoding: 'utf8',
        env: {PATH: dir + delimiter + process.env.PATH, STRIPE_ACCOUNT_ID: 'acct_fixture'}})
      assert.equal(result.status, 1)
      assert.match(result.stderr, expected)
    }
  } finally { rmSync(dir, {recursive:true, force:true}) }
})

test('self-host registration requests only selected GitHub permissions', {timeout:20000}, async () => {
  const dir=mkdtempSync(join(tmpdir(),'doc-maintain-manifest-'))
  try {
    // The registration process only needs the names of existing Worker secrets before showing its form.
    writeFileSync(join(dir,'pnpm'),'#!/bin/sh\nprintf "[]"\n',{mode:0o700})
    const config=join(dir,'worker.json')
    writeFileSync(config, JSON.stringify({name:'fixture-docs',vars:{DEPLOYMENT_MODE:'selfhost',APP_ORIGIN:'https://docs.example'}}))
    for(const flags of [[], ['--checks'], ['--issue-dashboard']]) {
      const child=spawn(process.execPath,['scripts/github-app-setup.mjs','--config',config,'--name','Fixture Docs',...flags],
        {env:{PATH:dir+delimiter+process.env.PATH},stdio:['ignore','pipe','pipe']})
      try {
        const [output]=await once(child.stdout,'data')
        const url=output.toString().trim().split('\n').at(-1)
        assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/start\/[a-f0-9]+$/)
        const html=await (await fetch(url)).text()
        const encoded=html.match(/name="manifest" value="(.*?)"/)?.[1]
        assert.ok(encoded)
        const manifest=JSON.parse(encoded.replaceAll('&quot;','"').replaceAll('&amp;','&'))
        assert.equal(manifest.name,'Fixture Docs')
        assert.equal(manifest.public,false)
        assert.equal(manifest.default_permissions.checks,flags.includes('--checks')?'write':undefined)
        assert.equal(manifest.default_permissions.issues,flags.includes('--issue-dashboard')?'write':undefined)
        assert.deepEqual(manifest.default_events,['push','pull_request'])
      } finally {
        const exited=once(child,'exit')
        child.kill()
        await exited
      }
    }
  } finally {rmSync(dir,{recursive:true,force:true})}
})
