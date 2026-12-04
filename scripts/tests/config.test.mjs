import {test} from 'node:test'
import assert from 'node:assert/strict'
import {deployment} from '../lib/deploy.mjs'
import {readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'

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
})
test('static app has a restrictive script, frame and network policy',()=>{
  const h=readFileSync('apps/web/public/_headers','utf8')
  assert.match(h,/script-src 'self';/);assert.match(h,/connect-src 'self';/);assert.match(h,/frame-ancestors 'none';/)
})
