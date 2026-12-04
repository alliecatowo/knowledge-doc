import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { cf, deployment, localState } from './lib/deploy.mjs'
import { cliStripe } from './lib/stripe-cli.mjs'

// Change and finally cancel only the explicitly selected disposable staging subscription.
const { values } = parseArgs({ options: { workspace: { type: 'string' }, subscription: { type: 'string' } } })
const workspace = values.workspace,
  subscription = values.subscription
assert.match(workspace || '', /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
assert.match(subscription || '', /^sub_[a-zA-Z0-9]+$/)
const stripe = cliStripe('test')
const { file, config } = deployment('stage')
const catalog = JSON.parse(readFileSync('.local/stripe-stage-catalog.json', 'utf8'))
const run = randomUUID(),
  observations = []
const idem = (step) => ({ idempotencyKey: 'workspace-rehearsal:' + run + ':' + step })
function projection() {
  const query =
    "SELECT p.plan_id,p.status,p.capacity,p.renews_at,p.revision,p.subscription_id,c.stripe_customer FROM billing_projection p JOIN billing_customer c USING(workspace_id) WHERE workspace_id='" +
    workspace +
    "'"
  return JSON.parse(
    cf(['d1', 'execute', 'DB', '--remote', '-c', file, '--command', query, '--json'], { quiet: true }),
  )[0].results[0]
}
async function observe(label, plan, status, capacity, renewing) {
  const deadline = Date.now() + 360000
  while (Date.now() < deadline) {
    const row = projection()
    if (
      row?.subscription_id === subscription &&
      row.plan_id === plan &&
      row.status === status &&
      row.capacity === capacity &&
      (row.renews_at !== null) === renewing
    ) {
      const record = { label, plan, status, capacity, renewing, revision: row.revision }
      observations.push(record)
      console.log(JSON.stringify(record))
      return
    }
    await delay(3000)
  }
  throw new Error('Timed out waiting for deployed entitlement after ' + label)
}
async function rehearse() {
  assert.equal(config.vars.STRIPE_MODE, 'test')
  assert.equal(catalog.mode, 'test')
  assert.equal(catalog.account, (await stripe.accounts.retrieve(null)).id)
  assert.equal((await stripe.balance.retrieve()).livemode, false)
  const sub = await stripe.subscriptions.retrieve(subscription)
  const current = projection()
  assert.equal(sub.livemode, false)
  assert.equal(sub.metadata.workspace_id, workspace)
  assert.equal(sub.metadata.deployment_namespace, catalog.namespace)
  assert.equal(current?.subscription_id, sub.id)
  assert.equal(current.stripe_customer, sub.customer)
  assert.equal(sub.status, 'active')
  assert.equal(sub.items.data.length, 1)
  assert.equal(sub.items.data[0].price.id, catalog.prices.plus)
  const item = sub.items.data[0].id
  await observe('paid Checkout', 'plus', 'active', 3, true)
  const change = (plan, options, step) =>
    stripe.subscriptions.update(
      sub.id,
      {
        items: [{ id: item, price: catalog.prices[plan] }],
        ...options,
      },
      idem(step),
    )
  await change(
    'pro',
    { proration_behavior: 'always_invoice', payment_behavior: 'error_if_incomplete' },
    'upgrade',
  )
  await observe('upgrade', 'pro', 'active', 10, true)
  await change('plus', { proration_behavior: 'none' }, 'downgrade')
  await observe('downgrade', 'plus', 'active', 3, true)
  const decline = await stripe.paymentMethods.attach(
    'pm_card_chargeCustomerFail',
    { customer: sub.customer },
    idem('decline-method'),
  )
  const failed = await change(
    'team',
    {
      proration_behavior: 'always_invoice',
      payment_behavior: 'allow_incomplete',
      default_payment_method: decline.id,
      expand: ['latest_invoice'],
    },
    'failed-upgrade',
  )
  assert.equal(failed.status, 'past_due')
  assert.equal(failed.latest_invoice.status, 'open')
  await observe('declined invoice', 'free', 'past_due', 1, false)
  const success = await stripe.paymentMethods.attach(
    'pm_card_visa',
    { customer: sub.customer },
    idem('recovery-method'),
  )
  await stripe.subscriptions.update(sub.id, { default_payment_method: success.id }, idem('update-method'))
  const paid = await stripe.invoices.pay(
    failed.latest_invoice.id,
    { payment_method: success.id },
    idem('recover'),
  )
  assert.equal(paid.status, 'paid')
  assert.equal(paid.livemode, false)
  await observe('recovered invoice', 'team', 'active', 25, true)
  await stripe.subscriptions.update(sub.id, { cancel_at_period_end: true }, idem('end-renewal'))
  await observe('cancel renewal', 'team', 'active', 25, false)
  await stripe.subscriptions.cancel(sub.id, { invoice_now: false, prorate: false })
  await observe('subscription ended', 'free', 'canceled', 1, false)
  localState('sandbox-workspace-lifecycle-' + run + '.json', {
    observed_at: new Date().toISOString(),
    mode: 'test',
    subscription,
    recovered_invoice: paid.id,
    observations,
  })
  console.log('Verified deployed lifecycle. Recovered invoice ' + paid.id)
}
try {
  await rehearse()
} catch (e) {
  console.error(e.type ? 'Stripe rejected the sandbox request (' + (e.code || e.type) + ').' : e.message)
  process.exitCode = 1
}
