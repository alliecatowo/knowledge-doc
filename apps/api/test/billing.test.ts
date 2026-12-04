import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Stripe from 'stripe'
import { Hono } from 'hono'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import {
  expirePendingCheckouts,
  config,
  registerBilling,
  receiveStripe,
  reconcileBilling,
} from '../src/billing'
import { Fault, type Service, type Bindings } from '../src/types'

const catalog = {
  mode: 'test',
  namespace: 'fixture',
  account: 'acct_fixture',
  prices: { plus: 'price_plus', pro: 'price_pro', team: 'price_team' },
  portal: 'bpc_fixture',
  api_version: Stripe.API_VERSION,
  automatic_tax: false,
} as const
const key = 'whsec_' + crypto.randomUUID()
const account = 'wk-fixture'
let mf: Miniflare, env: Bindings
const app = new Hono<Service>()
app.use('*', async (c, next) => {
  c.set('actor', { id: c.req.header('x-test-actor') || 'owner', name: 'Test maintainer' })
  await next()
})
app.onError((e, c) =>
  c.json({ code: e instanceof Fault ? e.code : 'SERVER_ERROR' }, e instanceof Fault ? e.status : 500),
)
registerBilling(app)
const post = (path: string, actor = 'owner', body = { plan_id: 'plus', interval: 'monthly' }) =>
  app.request(
    'https://example.test/api/v1/workspaces/' + account + '/billing/' + path,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'Idempotency-Key': 'operation-key',
        'x-test-actor': actor,
      },
      body: JSON.stringify(body),
    },
    env,
  )
const run = (sql: string, ...vals: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...vals)
    .run()
before(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {fetch(){return new Response()}}',
      compatibilityDate: '2026-11-04',
      d1Databases: ['DB'],
      cf: false,
    }),
  )
  const db = await mf.getD1Database('DB')
  env = {
    DB: db,
    STRIPE_MODE: 'test',
    DEPLOYMENT_NAMESPACE: 'fixture',
    STRIPE_SECRET_KEY: 'sk_test_fixture',
    STRIPE_CATALOG: JSON.stringify(catalog),
    STRIPE_WEBHOOK_SECRET: key,
    APP_ORIGIN: 'https://example.test',
  } as unknown as Bindings
  for (const migration of [
    '0001_hosted',
    '0002_billing',
    '0004_metering',
    '0008_inference',
    '0011_run_budget',
  ]) {
    const sql = readFileSync(new URL('../migrations/' + migration + '.sql', import.meta.url), 'utf8')
    for (const statement of sql
      .replace(/^--.*$/gm, '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean))
      await db.prepare(statement).run()
  }
  await run('INSERT INTO workspace(id,display_name) VALUES (?,?)', account, 'Fixture')
  for (const [id, role] of [
    ['owner', 'owner'],
    ['viewer', 'viewer'],
    ['finance', 'billing'],
  ]) {
    await run(
      'INSERT INTO user(id,name,email,createdAt,updatedAt) VALUES (?,?,?,0,0)',
      id,
      id,
      id + '@example.test',
    )
    await run('INSERT INTO membership(workspace_id,user_id,role) VALUES (?,?,?)', account, id, role)
  }
})
after(async () => {
  await mf?.dispose()
})
test('closed sales and billing-only authorization are enforced before provider access', async () => {
  assert.equal((await post('checkout')).status, 503)
  assert.equal((await post('checkout', 'viewer')).status, 404)
  assert.equal((await post('portal', 'finance')).status, 409)
  const summary = await app.request('https://example.test/api/v1/workspaces/' + account + '/billing', {}, env)
  assert.deepEqual(await summary.json(), {
    plan_id: 'free',
    status: 'free',
    source: 'none',
    revision: 0,
    renews_at: null,
  })
  assert.equal(config({ ...env, STRIPE_MODE: 'live' }), null)
  assert.equal(config({ ...env, STRIPE_MODE: 'test', STRIPE_SECRET_KEY: 'rk_live_fixture' }), null)
})
test('signed duplicates share one durable receipt; changed, stale, wrong-account and wrong-mode events are rejected', async () => {
  const stripe = new Stripe('sk_test_fixture')
  const event = {
    id: 'evt_fixture',
    object: 'event',
    api_version: Stripe.API_VERSION,
    livemode: false,
    type: 'invoice.paid',
    data: { object: { customer: 'cus_fixture' } },
  }
  const base = JSON.stringify(event)
  const request = (payload: string, signature: string) =>
    new Request('https://example.test/webhooks/stripe', {
      method: 'POST',
      body: payload,
      headers: { 'stripe-signature': signature },
    })
  const sign = (payload: string, secret = key, timestamp = Math.floor(Date.now() / 1000)) =>
    stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp })
  await Promise.all([1, 2].map(() => receiveStripe(env, request(base, sign(base)))))
  assert.equal(await env.DB.prepare('SELECT count(*) n FROM stripe_receipt').first('n'), 1)
  assert.equal(await env.DB.prepare('SELECT count(*) n FROM billing_projection').first('n'), 0)
  for (const [body, header] of [
    [base + ' ', sign(base)],
    [base, sign(base, 'whsec_wrong')],
    [base, sign(base, key, 1)],
  ]) {
    await assert.rejects(() => receiveStripe(env, request(body, header)), /Invalid payment event/)
  }
  for (const changed of [
    { ...event, livemode: true },
    { ...event, account: 'acct_else' },
  ]) {
    const body = JSON.stringify(changed)
    await assert.rejects(() => receiveStripe(env, request(body, sign(body))), /Invalid payment event/)
  }
})
test('current subscription state controls entitlements across retries, replay, failed payment and cancellation', async () => {
  await run("INSERT INTO billing_customer(workspace_id,stripe_customer) VALUES (?,'cus_fixture')", account)
  await run("INSERT INTO installation VALUES ('install',?,'org','fixture','active')", account)
  for (const n of [1, 2, 3])
    await run(
      `INSERT INTO repository(id,workspace_id,installation_id,github_repo_id,full_name,visibility,default_branch,state,approved_at,maintenance_enabled)
    VALUES (?,?,'install',?,?,'private','main','active',?,1)`,
      'repo' + n,
      account,
      String(n),
      'fixture/repo' + n,
      '2026-01-0' + n,
    )
  let status = 'active'
  const price = {
    id: 'price_plus',
    active: true,
    livemode: false,
    currency: 'usd',
    unit_amount: 500,
    recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
    lookup_key: 'fixture:plus:month:v1',
  }
  const provider = {
    subscriptions: {
      list: async () => ({
        has_more: false,
        data: [
          {
            id: 'sub_fixture',
            metadata: { workspace_id: account, deployment_namespace: 'fixture' },
            status,
            livemode: false,
            created: 1,
            items: { data: [{ quantity: 1, price, current_period_end: 1900000000 }], has_more: false },
          },
        ],
      }),
    },
  } as unknown as Stripe
  const apply = () => reconcileBilling(env.DB, provider, catalog, 'cus_fixture')
  await Promise.all([apply(), apply()])
  const projection = () =>
    env.DB.prepare('SELECT plan_id,status,capacity,revision FROM billing_projection').first()
  assert.deepEqual(await projection(), { plan_id: 'plus', status: 'active', capacity: 3, revision: 1 })
  await apply()
  assert.equal((await projection())?.revision, 1)
  status = 'past_due'
  await apply()
  assert.equal((await projection())?.status, 'past_due')
  const repos = (await env.DB.prepare('SELECT id,state FROM repository ORDER BY id').all()).results
  assert.deepEqual(
    repos.map((r) => r.state),
    ['active', 'paused', 'paused'],
  )
  status = 'active'
  await apply()
  assert.equal((await projection())?.capacity, 3)
  status = 'canceled'
  await apply()
  await apply()
  assert.deepEqual(await projection(), { plan_id: 'free', status: 'canceled', capacity: 1, revision: 4 })
})
test('concurrent reservations consume one bounded budget and replay cannot settle twice', async () => {
  const { readBudget, setSpendLimit, reserveUsage, settleUsage } = await import('../src/metering')
  await setSpendLimit(env, account, 100, 0)
  const attempts = await Promise.allSettled([
    reserveUsage(env, account, 'first', 75, 1),
    reserveUsage(env, account, 'second', 75, 1),
  ])
  assert.equal(attempts.filter((x) => x.status === 'fulfilled').length, 1)
  const effect = attempts[0].status === 'fulfilled' ? 'first' : 'second'
  assert.equal(await reserveUsage(env, account, effect, 75, 1), 'reserved')
  await assert.rejects(setSpendLimit(env, account, 50, 1), /limit must cover/)
  await settleUsage(env, account, effect, 42)
  await settleUsage(env, account, effect, 42)
  await assert.rejects(settleUsage(env, account, effect, 41), /conflicts/)
  const result = await readBudget(env, account)
  assert.equal(result.units_used, 1)
  assert.equal(result.budget.settled_micro_usd, 42)
  assert.equal(result.budget.reserved_micro_usd, 0)
})

test('changing an abandoned Checkout expires its URL and a completed subscription prevents another purchase', async () => {
  const workspace = 'checkout-lifecycle-fixture',
    cust = 'cus_checkoutfixture',
    scoped = { workspace_id: workspace, deployment_namespace: 'fixture' }
  await run('INSERT INTO workspace(id,display_name) VALUES (?,?)', workspace, 'Checkout fixture')
  await run("INSERT INTO membership(workspace_id,user_id,role) VALUES (?,'owner','owner')", workspace)
  await run('INSERT INTO billing_customer(workspace_id,stripe_customer) VALUES (?,?)', workspace, cust)
  const sessions = new Map<
    string,
    {
      id: string
      status: string
      customer: string
      livemode: boolean
      metadata: typeof scoped
      url: string
      expires_at: number
      subscription: string | null
    }
  >()
  let active = false
  const provider = {
    prices: {
      retrieve: async (id: string) => ({
        id,
        active: true,
        livemode: false,
        currency: 'usd',
        unit_amount: id === 'price_plus' ? 500 : 1000,
        recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
        lookup_key: 'fixture:' + id.slice(6) + ':month:v1',
      }),
    },
    subscriptions: {
      list: async () => ({ data: active ? [{ status: 'active' }] : [], has_more: false }),
      retrieve: async () => ({ customer: cust, status: active ? 'active' : 'canceled' }),
    },
    checkout: {
      sessions: {
        retrieve: async (id: string) => sessions.get(id),
        expire: async (id: string) => {
          const row = sessions.get(id)!
          row.status = 'expired'
          return row
        },
        create: async (options: { expires_at: number }) => {
          const id = 'cs_' + (sessions.size + 1)
          const session = {
            id,
            status: 'open',
            customer: cust,
            livemode: false,
            metadata: scoped,
            url: 'https://checkout.stripe.com/' + id,
            expires_at: options.expires_at,
            subscription: null,
          }
          sessions.set(id, session)
          return session
        },
      },
    },
  }
  const api = new Hono<Service>()
  api.use('*', async (c, next) => {
    c.set('actor', { id: 'owner', name: 'Test maintainer' })
    await next()
  })
  api.onError((e, c) =>
    c.json({ code: e instanceof Fault ? e.code : 'ERROR' }, e instanceof Fault ? e.status : 500),
  )
  registerBilling(api, () => ({ catalog, stripe: provider as unknown as Stripe }))
  const checkout = (plan: string) =>
    api.request(
      'https://example.test/api/v1/workspaces/' + workspace + '/billing/checkout',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ plan_id: plan, interval: 'monthly' }),
      },
      { ...env, CHECKOUT_ENABLED: 'true' },
    )
  assert.equal((await checkout('plus')).status, 200)
  assert.equal((await checkout('plus')).status, 200)
  assert.equal(sessions.size, 1)
  assert.equal((await checkout('pro')).status, 200)
  assert.equal(sessions.get('cs_1')?.status, 'expired')
  const completed = sessions.get('cs_2')!
  completed.status = 'complete'
  completed.subscription = 'sub_finished'
  active = true
  assert.equal((await checkout('plus')).status, 409)
  assert.equal(sessions.size, 2)
  active = false
  assert.equal((await checkout('pro')).status, 200)
  assert.equal(sessions.size, 3)
  await expirePendingCheckouts(env.DB, provider as unknown as Stripe, catalog)
  assert.equal(sessions.get('cs_3')?.status, 'expired')
  assert.equal(sessions.get('cs_2')?.status, 'complete')
})

test('one assessment shares its strictest unit and cost allowance across concurrent advisory requests', async () => {
  const { reserveUsage, settleUsage, setSpendLimit } = await import('../src/metering')
  const workspace = 'workspace-run-cap'
  await run('INSERT INTO workspace(id,display_name) VALUES (?,?)', workspace, 'Run budget')
  await setSpendLimit(env, workspace, 1000, 0)
  const budget = { id: 'run-one', maxCost: 90, maxUnits: 2 }
  const reserve = (effect: string, amount: number, b = budget) =>
    reserveUsage(env, workspace, effect, amount, 1, 'byok', b)
  const attempts = await Promise.allSettled([reserve('A', 60), reserve('B', 60)])
  assert.equal(attempts.filter((r) => r.status === 'fulfilled').length, 1)
  const winner = attempts[0].status === 'fulfilled' ? 'A' : 'B'
  await settleUsage(env, workspace, winner, 20)
  assert.equal(await reserve('C', 60), 'reserved')
  await assert.rejects(reserve('D', 1), /repository run limit/)
  assert.equal(await reserve('C', 60), 'reserved')
  await assert.rejects(reserve('C', 60, { ...budget, id: 'run-two' }), /differs/)
  assert.equal(await reserve('E', 60, { ...budget, id: 'run-two' }), 'reserved')
})
