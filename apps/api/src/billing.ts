import Stripe from 'stripe'
import type { Hono } from 'hono'
import { readBudget, setSpendLimit } from './metering'
import { body } from './input'
import { revision, audit } from './types'
import { requireMember } from './access'
import { Fault, key, sql, type Bindings, type Service } from './types'
import { catalogFingerprint, eventTypes, plans, isPaidPlan, type PaidPlan } from './plans'

export interface BillingBindings {
  STRIPE_MODE?: string
  STRIPE_SECRET_KEY?: string
  STRIPE_WEBHOOK_SECRET?: string
  STRIPE_WEBHOOK_SECRET_PREVIOUS?: string
  STRIPE_CATALOG?: string
  CHECKOUT_ENABLED?: string
  DEPLOYMENT_NAMESPACE?: string
}
type Catalog = {
  account: string
  mode: 'test' | 'live'
  namespace: string
  portal: string
  prices: Record<PaidPlan, string>
  automatic_tax: boolean
  api_version: string
}
type Current = { plan_id: string; status: string; revision: number; renews_at: string | null }
const disabled = () => new Fault(503, 'BILLING_UNAVAILABLE', 'Subscription checkout is currently closed.')
const conflict = () =>
  new Fault(
    409,
    'BILLING_CONFLICT',
    'A subscription or another checkout already exists. Refresh billing or open the customer portal.',
  )
const seconds = () => Math.floor(Date.now() / 1000)
function signedCatalog(env: BillingBindings): Catalog | null {
  try {
    const c: Catalog = JSON.parse(env.STRIPE_CATALOG || 'null')
    if (
      !c ||
      !['test', 'live'].includes(c.mode) ||
      c.mode !== env.STRIPE_MODE ||
      !c.namespace ||
      c.namespace !== env.DEPLOYMENT_NAMESPACE ||
      !/^acct_[a-zA-Z0-9]+$/.test(c.account) ||
      !/^bpc_[a-zA-Z0-9]+$/.test(c.portal) ||
      c.api_version !== Stripe.API_VERSION ||
      typeof c.automatic_tax !== 'boolean' ||
      ![c.prices.plus, c.prices.pro, c.prices.team].every((x) => /^price_[a-zA-Z0-9]+$/.test(x)) ||
      new Set(Object.values(c.prices)).size !== 3 ||
      !env.STRIPE_WEBHOOK_SECRET?.startsWith('whsec_')
    )
      return null
    return c
  } catch {
    return null
  }
}
export function config(env: BillingBindings): Catalog | null {
  const catalog = signedCatalog(env)
  return catalog && new RegExp('^(sk|rk)_' + catalog.mode + '_').test(env.STRIPE_SECRET_KEY || '')
    ? catalog
    : null
}
function gateway(env: BillingBindings) {
  const catalog = config(env)
  if (!catalog) throw disabled()
  const stripe = new Stripe(env.STRIPE_SECRET_KEY!, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 1,
    timeout: 8000,
  })
  return { catalog, stripe }
}
const free: Current = { plan_id: 'free', status: 'free', revision: 0, renews_at: null }
const billingRoles = ['owner', 'billing'] as const

function secureLink(url: string | null, host: string) {
  if (!url || new URL(url).origin !== 'https://' + host) throw disabled()
  return url
}
export function verifyPrice(price: Stripe.Price, plan: PaidPlan, c: Catalog) {
  const offering = plans.find((x) => x.plan_id === plan)!
  return (
    price.id === c.prices[plan] &&
    price.active &&
    price.livemode === (c.mode === 'live') &&
    price.currency === 'usd' &&
    price.unit_amount === offering.monthly_cents &&
    price.recurring?.interval === 'month' &&
    price.recurring.interval_count === 1 &&
    price.recurring.usage_type === 'licensed' &&
    price.lookup_key === [c.namespace, plan, 'month', 'v1'].join(':')
  )
}
async function customer(db: D1Database, stripe: Stripe, catalog: Catalog, workspace: string) {
  const select = () =>
    sql(db, 'SELECT stripe_customer FROM billing_customer WHERE workspace_id=?', workspace).first<string>(
      'stripe_customer',
    )
  const current = await select()
  if (current) return current
  const customers = await stripe.customers.search({
    query:
      "metadata['workspace_id']:'" +
      workspace +
      "' AND metadata['deployment_namespace']:'" +
      catalog.namespace +
      "'",
    limit: 2,
  })
  if (customers.data.length > 1) throw conflict()
  const record =
    customers.data[0] ??
    (await stripe.customers.create(
      { metadata: { workspace_id: workspace, deployment_namespace: catalog.namespace } },
      { idempotencyKey: catalog.namespace + ':customer:' + workspace },
    ))
  if (record.livemode !== (catalog.mode === 'live')) throw disabled()
  await sql(
    db,
    'INSERT INTO billing_customer(workspace_id,stripe_customer) VALUES (?,?) ON CONFLICT(workspace_id) DO NOTHING',
    workspace,
    record.id,
  ).run()
  if ((await select()) !== record.id) throw conflict()
  return record.id
}
type Attempt = {
  operation_id: string
  request_key: string
  plan_id: PaidPlan
  expires_at: number
  session_id: string | null
}
async function rawBody(request: Request) {
  const max = 256 * 1024
  if (Number(request.headers.get('content-length')) > max)
    throw new Fault(413, 'SCOPE_LIMIT', 'Event exceeds the payload limit.')
  const reader = request.body?.getReader()
  if (!reader) throw new Fault(400, 'INVALID_EVENT', 'Missing event.')
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const next = await reader.read()
    if (next.done) break
    total += next.value.byteLength
    if (total > max) {
      await reader.cancel()
      throw new Fault(413, 'SCOPE_LIMIT', 'Event exceeds the payload limit.')
    }
    chunks.push(next.value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}
export async function receiveStripe(env: Bindings, req: Request) {
  const catalog = signedCatalog(env)
  if (!catalog) throw disabled()
  // Signature verification only needs the endpoint secret, including during runtime key rotation.
  const stripe = new Stripe('', {
    authenticator: async () => {
      throw disabled()
    },
    httpClient: Stripe.createFetchHttpClient(),
  })
  const body = await rawBody(req)
  const header = req.headers.get('stripe-signature') ?? ''
  let event: Stripe.Event | undefined
  for (const signingKey of [env.STRIPE_WEBHOOK_SECRET, env.STRIPE_WEBHOOK_SECRET_PREVIOUS]) {
    if (!signingKey) continue
    try {
      event = await stripe.webhooks.constructEventAsync(
        body,
        header,
        signingKey,
        300,
        Stripe.createSubtleCryptoProvider(),
      )
      break
    } catch {
      /* A rotated endpoint secret may still verify this delivery. */
    }
  }
  if (
    !event ||
    event.livemode !== (catalog.mode === 'live') ||
    (event.account && event.account !== catalog.account)
  )
    throw new Fault(400, 'INVALID_EVENT', 'Invalid payment event.')
  if (!eventTypes.some((type) => type === event.type)) return
  const object = event.data.object as { customer?: unknown }
  if (typeof object.customer !== 'string' || !/^cus_[a-zA-Z0-9]+$/.test(object.customer))
    throw new Fault(400, 'INVALID_EVENT', 'Missing billing customer.')
  await sql(
    env.DB,
    `INSERT OR IGNORE INTO stripe_receipt(account_id,livemode,event_id,customer_id,received_at)
    VALUES (?,?,?,?,?)`,
    catalog.account,
    Number(event.livemode),
    event.id,
    object.customer,
    seconds(),
  ).run()
  return event.id
}
// Before replacing a still-valid attempt, establish at Stripe that its URL cannot collect payment.
async function retireCheckout(
  db: D1Database,
  stripe: Stripe,
  catalog: Catalog,
  workspace: string,
  cust: string,
  plan: PaidPlan,
) {
  const previous = await sql(
    db,
    'SELECT * FROM checkout_attempt WHERE workspace_id=? AND expires_at>?',
    workspace,
    seconds(),
  ).first<Attempt>()
  if (!previous?.session_id) return
  const session = await stripe.checkout.sessions.retrieve(previous.session_id)
  if (
    session.customer !== cust ||
    session.livemode !== (catalog.mode === 'live') ||
    session.metadata?.workspace_id !== workspace ||
    session.metadata.deployment_namespace !== catalog.namespace
  )
    throw conflict()
  if (session.status === 'open') {
    if (previous.plan_id === plan) return
    const expired = await stripe.checkout.sessions.expire(
      session.id,
      {},
      { idempotencyKey: catalog.namespace + ':expire:' + previous.operation_id },
    )
    if (expired.status !== 'expired') throw conflict()
  } else if (session.status === 'complete') {
    // A completed Checkout may be reused only after its specific subscription has actually ended.
    if (typeof session.subscription !== 'string') throw conflict()
    const subscription = await stripe.subscriptions.retrieve(session.subscription)
    if (subscription.customer !== cust || !['canceled', 'incomplete_expired'].includes(subscription.status))
      throw conflict()
  } else if (session.status !== 'expired') throw conflict()
  await sql(
    db,
    'UPDATE checkout_attempt SET expires_at=0 WHERE workspace_id=? AND operation_id=?',
    workspace,
    previous.operation_id,
  ).run()
}

export function registerBilling(app: Hono<Service>, connect = gateway) {
  app.get('/api/v1/catalog', async (c) => {
    const catalog = config(c.env)
    if (catalog) c.header('X-Catalog-Fingerprint', await catalogFingerprint(catalog))
    return c.json({
      currency: 'usd',
      plans,
      mode: catalog?.mode ?? 'disabled',
      checkout_enabled: !!catalog && c.env.CHECKOUT_ENABLED === 'true',
    })
  })
  app.post('/webhooks/stripe', async (c) => {
    const eventId = await receiveStripe(c.env, c.req.raw)
    if (eventId) c.executionCtx.waitUntil(c.env.JOBS.send({ id: 'stripe:' + eventId }))
    return c.json({ received: true }, 202)
  })
  const prefix = '/api/v1/workspaces/:workspaceId'
  app.get(prefix + '/billing', async (c) => {
    const { workspace_id } = await requireMember(c, billingRoles)
    const current =
      (await sql(
        c.env.DB,
        'SELECT plan_id,status,revision,renews_at FROM billing_projection WHERE workspace_id=?',
        workspace_id,
      ).first<Current>()) ?? free
    return c.json({ ...current, source: current.status === 'free' ? 'none' : 'stripe' })
  })
  app.get(prefix + '/usage', async (c) => {
    const { workspace_id } = await requireMember(c, ['owner', 'admin', 'billing'])
    const start = new Date()
    start.setUTCDate(1)
    start.setUTCHours(0, 0, 0, 0)
    const end = new Date(start)
    end.setUTCMonth(end.getUTCMonth() + 1)
    const active = await sql(
      c.env.DB,
      "SELECT COUNT(*) n FROM repository WHERE workspace_id=? AND state='active'",
      workspace_id,
    ).first<number>('n')
    const { budget, units_used } = await readBudget(c.env, workspace_id)
    return c.json({
      period_start: start.toISOString(),
      period_end: end.toISOString(),
      active_repositories: active || 0,
      analysis_units_used: units_used,
      provider_cost_micro_usd: budget.settled_micro_usd,
      provider_cost_is_estimate: budget.settled_micro_usd > 0,
    })
  })
  app.get(prefix + '/budget', async (c) => {
    const { workspace_id } = await requireMember(c, ['owner', 'admin', 'billing'])
    return c.json((await readBudget(c.env, workspace_id)).budget)
  })
  app.patch(prefix + '/budget', async (c) => {
    const m = await requireMember(c, ['owner', 'admin']),
      input = await body(c, 'BudgetPatch')
    const current = (await readBudget(c.env, m.workspace_id)).budget
    revision(c, current.revision)
    await setSpendLimit(c.env, m.workspace_id, input.limit_micro_usd, current.revision)
    await audit(c.env.DB, m.workspace_id, m.user_id, 'budget.updated', m.workspace_id).run()
    return c.json((await readBudget(c.env, m.workspace_id)).budget)
  })
  app.post(prefix + '/billing/checkout', async (c) => {
    const { workspace_id } = await requireMember(c, billingRoles)
    if (c.env.CHECKOUT_ENABLED !== 'true') throw disabled()
    const { stripe, catalog } = connect(c.env)
    const requestKey = key(c)
    const body = await c.req.json<any>().catch(() => null)
    if (!body || !isPaidPlan(body.plan_id) || body.interval !== 'monthly' || Object.keys(body).length !== 2)
      throw new Fault(422, 'INVALID_CONFIG', 'Choose an available monthly subscription.')
    const plan: PaidPlan = body.plan_id
    const price = await stripe.prices.retrieve(catalog.prices[plan])
    if (!verifyPrice(price, plan, catalog)) throw disabled()
    const cust = await customer(c.env.DB, stripe, catalog, workspace_id)
    const subs = await stripe.subscriptions.list({ customer: cust, status: 'all', limit: 100 })
    if (subs.has_more || subs.data.some((s) => !['canceled', 'incomplete_expired'].includes(s.status)))
      throw conflict()
    await retireCheckout(c.env.DB, stripe, catalog, workspace_id, cust, plan)
    const now = seconds()
    await sql(
      c.env.DB,
      `INSERT INTO checkout_attempt(workspace_id,operation_id,request_key,plan_id,expires_at)
      SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM workspace WHERE id=? AND status='active')
      AND NOT EXISTS (SELECT 1 FROM deletion_tombstone WHERE workspace_id=?)
      ON CONFLICT(workspace_id) DO UPDATE SET operation_id=excluded.operation_id,
      request_key=excluded.request_key,plan_id=excluded.plan_id,expires_at=excluded.expires_at,session_id=NULL
      WHERE checkout_attempt.expires_at<=?`,
      workspace_id,
      crypto.randomUUID(),
      requestKey,
      plan,
      now + 3600,
      workspace_id,
      workspace_id,
      now,
    ).run()
    const attempt = await sql(
      c.env.DB,
      "SELECT a.* FROM checkout_attempt a JOIN workspace w ON w.id=a.workspace_id WHERE w.id=? AND w.status='active'",
      workspace_id,
    ).first<Attempt>()
    if (!attempt || attempt.plan_id !== plan) throw conflict()
    const origin = c.env.APP_ORIGIN
    if (!origin?.startsWith('https://')) throw disabled()
    const metadata = { workspace_id, deployment_namespace: catalog.namespace }
    const back = origin + '/workspace?workspace=' + encodeURIComponent(workspace_id)
    const s = attempt.session_id
      ? await stripe.checkout.sessions.retrieve(attempt.session_id)
      : await stripe.checkout.sessions.create(
          {
            mode: 'subscription',
            customer: cust,
            client_reference_id: workspace_id,
            line_items: [{ price: price.id, quantity: 1 }],
            subscription_data: { metadata },
            metadata,
            automatic_tax: { enabled: catalog.automatic_tax },
            customer_update: { address: 'auto' },
            success_url: back + '&billing=return',
            cancel_url: back + '&billing=cancel',
            expires_at: attempt.expires_at,
          },
          { idempotencyKey: catalog.namespace + ':checkout:' + attempt.operation_id },
        )
    if (s.status !== 'open' || s.livemode !== (catalog.mode === 'live') || s.customer !== cust)
      throw conflict()
    await sql(
      c.env.DB,
      'UPDATE checkout_attempt SET session_id=? WHERE workspace_id=? AND operation_id=?',
      s.id,
      workspace_id,
      attempt.operation_id,
    ).run()
    return c.json({
      url: secureLink(s.url, 'checkout.stripe.com'),
      expires_at: new Date(s.expires_at * 1000).toISOString(),
    })
  })
  app.post(prefix + '/billing/portal', async (c) => {
    const { workspace_id } = await requireMember(c, billingRoles)
    const { stripe, catalog } = connect(c.env)
    const cust = await sql(
      c.env.DB,
      'SELECT stripe_customer FROM billing_customer WHERE workspace_id=?',
      workspace_id,
    ).first<string>('stripe_customer')
    if (!cust) throw new Fault(409, 'BILLING_CONFLICT', 'This workspace has no billing customer yet.')
    const portal = await stripe.billingPortal.sessions.create({
      customer: cust,
      configuration: catalog.portal,
      return_url:
        c.env.APP_ORIGIN + '/workspace?billing=return&workspace=' + encodeURIComponent(workspace_id),
    })
    return c.json({
      url: secureLink(portal.url, 'billing.stripe.com'),
      expires_at: new Date(Date.now() + 5 * 60000).toISOString(),
    })
  })
}

type Projection = {
  subscription_id: string | null
  plan_id: 'free' | PaidPlan
  status: string
  capacity: number
  renews_at: string | null
}
export function projectSubscription(
  subscriptions: Stripe.Subscription[],
  catalog: Catalog,
  workspace: string,
): Projection {
  const scoped = subscriptions.filter(
    (s) =>
      s.metadata.workspace_id === workspace &&
      s.metadata.deployment_namespace === catalog.namespace &&
      s.livemode === (catalog.mode === 'live'),
  )
  const current = scoped.filter((s) => !['canceled', 'incomplete_expired'].includes(s.status))
  if (current.length > 1) throw conflict()
  const sub = current[0] ?? scoped.sort((a, b) => b.created - a.created)[0]
  const base = { subscription_id: sub?.id ?? null, plan_id: 'free' as const, capacity: 1, renews_at: null }
  if (!sub) return { ...base, status: 'free' }
  if (sub.status === 'canceled' || sub.status === 'incomplete_expired') return { ...base, status: 'canceled' }
  const item = sub.items.data[0]
  const plan = (Object.keys(catalog.prices) as PaidPlan[]).find((k) => catalog.prices[k] === item?.price.id)
  if (
    !item ||
    !plan ||
    sub.items.has_more ||
    sub.items.data.length !== 1 ||
    item.quantity !== 1 ||
    !verifyPrice(item.price, plan, catalog) ||
    sub.pause_collection
  )
    return { ...base, status: 'paused' }
  if (sub.status !== 'active') return { ...base, status: sub.status === 'past_due' ? 'past_due' : 'paused' }
  return {
    subscription_id: sub.id,
    plan_id: plan,
    status: 'active',
    capacity: plans.find((p) => p.plan_id === plan)!.active_repositories,
    renews_at:
      sub.cancel_at_period_end || sub.cancel_at
        ? null
        : new Date(item.current_period_end * 1000).toISOString(),
  }
}
export async function reconcileBilling(
  db: D1Database,
  stripe: Pick<Stripe, 'subscriptions'>,
  catalog: Catalog,
  customerId: string,
) {
  const token = crypto.randomUUID(),
    now = seconds()
  const acquired = await sql(
    db,
    `UPDATE billing_customer SET lease_token=?,lease_until=? WHERE stripe_customer=? AND lease_until<=?
    RETURNING workspace_id`,
    token,
    now + 60,
    customerId,
    now,
  ).first<string>('workspace_id')
  if (!acquired) {
    const exists = await sql(db, 'SELECT 1 FROM billing_customer WHERE stripe_customer=?', customerId).first()
    return !exists // unrelated events can be acknowledged without granting access
  }
  try {
    const subs = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 })
    if (subs.has_more) throw conflict()
    const p = projectSubscription(subs.data, catalog, acquired)
    const guard =
      'EXISTS (SELECT 1 FROM billing_customer WHERE workspace_id=? AND lease_token=? AND lease_until>unixepoch())'
    const batch = await db.batch([
      sql(
        db,
        `INSERT INTO billing_projection(workspace_id,subscription_id,plan_id,status,capacity,renews_at) SELECT ?,?,?,?,?,? WHERE ${guard}
        ON CONFLICT(workspace_id) DO UPDATE SET subscription_id=excluded.subscription_id,plan_id=excluded.plan_id,status=excluded.status,
        capacity=excluded.capacity,renews_at=excluded.renews_at,revision=billing_projection.revision+1
        WHERE (billing_projection.subscription_id,billing_projection.plan_id,billing_projection.status,billing_projection.capacity,billing_projection.renews_at)
        IS NOT (excluded.subscription_id,excluded.plan_id,excluded.status,excluded.capacity,excluded.renews_at)`,
        acquired,
        p.subscription_id,
        p.plan_id,
        p.status,
        p.capacity,
        p.renews_at,
        acquired,
        token,
      ),
      sql(
        db,
        `UPDATE repository SET state='paused',maintenance_enabled=0,review_enabled=0,revision=revision+1
        WHERE workspace_id=? AND id IN (SELECT id FROM repository WHERE workspace_id=? AND state='active'
        ORDER BY approved_at,id LIMIT -1 OFFSET ?) AND ${guard}`,
        acquired,
        acquired,
        p.capacity,
        acquired,
        token,
      ),
      sql(
        db,
        'UPDATE billing_customer SET reconciled_at=?,lease_token=NULL,lease_until=0 WHERE workspace_id=? AND lease_token=? AND lease_until>unixepoch()',
        now,
        acquired,
        token,
      ),
    ])
    return batch[2].meta.changes === 1
  } catch (e) {
    await sql(
      db,
      'UPDATE billing_customer SET lease_token=NULL,lease_until=0 WHERE workspace_id=? AND lease_token=?',
      acquired,
      token,
    ).run()
    throw e
  }
}
export async function processStripeReceipt(env: Bindings, eventId: string) {
  if (!config(env)) return
  const { stripe, catalog } = gateway(env)
  const receipt = [catalog.account, Number(catalog.mode === 'live'), eventId]
  const row = await sql(
    env.DB,
    'SELECT customer_id FROM stripe_receipt WHERE account_id=? AND livemode=? AND event_id=? AND completed_at IS NULL',
    ...receipt,
  ).first<{ customer_id: string }>()
  if (!row) return
  try {
    if (await reconcileBilling(env.DB, stripe, catalog, row.customer_id))
      await sql(
        env.DB,
        'UPDATE stripe_receipt SET completed_at=? WHERE account_id=? AND livemode=? AND event_id=?',
        seconds(),
        ...receipt,
      ).run()
  } catch (e) {
    await sql(
      env.DB,
      'UPDATE stripe_receipt SET attempts=attempts+1,next_at=?+min(3600,30*(attempts+1)) WHERE account_id=? AND livemode=? AND event_id=?',
      seconds(),
      ...receipt,
    ).run()
    throw e
  }
}
export async function expirePendingCheckouts(db: D1Database, stripe: Stripe, catalog: Catalog) {
  const pending = await sql(
    db,
    `SELECT a.workspace_id,a.operation_id,a.session_id,b.stripe_customer
    FROM checkout_attempt a JOIN billing_customer b USING(workspace_id)
    WHERE a.session_id IS NOT NULL AND a.expires_at>? ORDER BY a.expires_at LIMIT 10`,
    seconds(),
  ).all<{ workspace_id: string; operation_id: string; session_id: string; stripe_customer: string }>()
  for (const attempt of pending.results) {
    try {
      const session = await stripe.checkout.sessions.retrieve(attempt.session_id)
      if (
        session.livemode !== (catalog.mode === 'live') ||
        session.customer !== attempt.stripe_customer ||
        session.metadata?.workspace_id !== attempt.workspace_id ||
        session.metadata.deployment_namespace !== catalog.namespace
      )
        continue
      if (session.status === 'open') {
        const closed = await stripe.checkout.sessions.expire(
          session.id,
          {},
          { idempotencyKey: catalog.namespace + ':expire:' + attempt.operation_id },
        )
        if (closed.status !== 'expired') continue
      }
      await sql(
        db,
        'UPDATE checkout_attempt SET expires_at=0 WHERE workspace_id=? AND operation_id=?',
        attempt.workspace_id,
        attempt.operation_id,
      ).run()
    } catch {
      // The persisted attempt remains eligible for the next sweep after an upstream outage.
    }
  }
}

export async function billingTick(env: Bindings) {
  if (!config(env)) return
  const { stripe, catalog } = gateway(env)
  const mode = Number(catalog.mode === 'live'),
    now = seconds()
  if (env.CHECKOUT_ENABLED !== 'true') await expirePendingCheckouts(env.DB, stripe, catalog)
  const pending = await sql(
    env.DB,
    `SELECT event_id,customer_id FROM stripe_receipt WHERE account_id=? AND livemode=?
    AND completed_at IS NULL AND next_at<=? ORDER BY received_at LIMIT 10`,
    catalog.account,
    mode,
    now,
  ).all<{ event_id: string; customer_id: string }>()
  for (const event of pending.results) {
    try {
      await processStripeReceipt(env, event.event_id)
    } catch {
      /* The durable receipt carries its retry time. */
    }
  }
  const due = await sql(
    env.DB,
    'SELECT stripe_customer FROM billing_customer WHERE reconciled_at<? AND lease_until<=? ORDER BY reconciled_at LIMIT 3',
    now - 3600,
    now,
  ).all<{ stripe_customer: string }>()
  for (const row of due.results) await reconcileBilling(env.DB, stripe, catalog, row.stripe_customer)
  await sql(
    env.DB,
    'DELETE FROM stripe_receipt WHERE completed_at IS NOT NULL AND completed_at<?',
    now - 86400 * 30,
  ).run()
}

export async function cancelBillingForDeletion(env: Bindings, workspace: string) {
  const cust = await sql(
    env.DB,
    'SELECT stripe_customer FROM billing_customer WHERE workspace_id=?',
    workspace,
  ).first<string>('stripe_customer')
  if (!cust) return
  const { stripe, catalog } = gateway(env)
  const attempt = await sql(
    env.DB,
    'SELECT * FROM checkout_attempt WHERE workspace_id=?',
    workspace,
  ).first<Attempt>()
  // An interrupted create may still acquire a session upstream. Wait through its bounded lifetime.
  if (attempt && !attempt.session_id && attempt.expires_at > seconds())
    throw new Fault(503, 'BILLING_PENDING', 'An in-flight checkout is being reconciled.')
  for await (const session of stripe.checkout.sessions.list({ customer: cust, status: 'open', limit: 100 })) {
    if (
      session.livemode === (catalog.mode === 'live') &&
      session.metadata?.workspace_id === workspace &&
      session.metadata.deployment_namespace === catalog.namespace
    )
      await stripe.checkout.sessions.expire(session.id)
  }
  for await (const sub of stripe.subscriptions.list({ customer: cust, status: 'all', limit: 100 })) {
    if (
      sub.livemode === (catalog.mode === 'live') &&
      sub.metadata.workspace_id === workspace &&
      sub.metadata.deployment_namespace === catalog.namespace &&
      !['canceled', 'incomplete_expired'].includes(sub.status)
    )
      await stripe.subscriptions.cancel(sub.id, { prorate: false, invoice_now: false })
  }
}
