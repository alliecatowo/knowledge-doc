import { parseArgs } from 'node:util'
import assert from 'node:assert/strict'
import { deployment, cf } from './lib/deploy.mjs'
import { cliStripe } from './lib/stripe-cli.mjs'

// Read-only correlation of a sandbox Checkout, provider invoice, signed receipt and workspace projection.
const { values } = parseArgs({
  options: { workspace: { type: 'string' }, env: { type: 'string', default: 'stage' } },
})
const { config, file } = deployment(values.env)
assert.equal(config.vars.STRIPE_MODE, 'test', 'This rehearsal command requires a sandbox deployment.')
assert.match(values.workspace || '', /^[a-f0-9-]{36}$/i)
function rows(query) {
  const response = JSON.parse(
    cf(['d1', 'execute', 'DB', '--remote', '-c', file, '--command', query, '--json'], { quiet: true }),
  )
  assert.equal(response[0].success, true)
  return response[0].results
}
const [bound] =
  rows(`SELECT a.session_id,c.stripe_customer,p.plan_id,p.status,p.capacity,p.subscription_id,p.revision
  FROM billing_customer c JOIN checkout_attempt a ON a.workspace_id=c.workspace_id
  LEFT JOIN billing_projection p ON c.workspace_id=p.workspace_id WHERE c.workspace_id='${values.workspace}'`)
assert.ok(bound?.session_id, 'No deployed checkout attempt for this workspace.')
const api = cliStripe('test')
const session = await api.checkout.sessions.retrieve(bound.session_id)
assert.equal(session.livemode, false)
assert.equal(session.mode, 'subscription')
assert.equal(session.payment_status, 'paid')
assert.equal(session.status, 'complete')
assert.equal(session.customer, bound.stripe_customer)
assert.equal(session.client_reference_id, values.workspace)
const sub = await api.subscriptions.retrieve(session.subscription)
const invoice = await api.invoices.retrieve(
  typeof session.invoice === 'string' ? session.invoice : session.invoice.id,
)
assert.equal(invoice.status, 'paid')
assert.equal(invoice.livemode, false)
assert.equal(bound.subscription_id, sub.id, 'The Worker has not yet projected the subscription.')
const matching = []
for (const type of ['checkout.session.completed', 'invoice.paid', 'customer.subscription.created']) {
  for await (const event of api.events.list({ type, limit: 20, created: { gte: session.created - 30 } })) {
    const obj = event.data.object
    if (event.livemode || ![session.id, invoice.id, sub.id].includes(obj.id)) continue
    assert.match(event.id, /^evt_[A-Za-z0-9]+$/)
    const captured = rows(
      `SELECT completed_at FROM stripe_receipt WHERE event_id='${event.id}' AND livemode=0`,
    )
    if (captured[0]?.completed_at) matching.push(type)
  }
}
assert.equal(
  matching.length,
  3,
  'Missing completed signed provider event for the Checkout, invoice or subscription.',
)
console.log(
  JSON.stringify(
    {
      observed_at: new Date().toISOString(),
      mode: 'test',
      invoice_id: invoice.id,
      invoice_status: invoice.status,
      amount_paid_cents: invoice.amount_paid,
      currency: invoice.currency,
      plan: bound.plan_id,
      entitlement: bound.status,
      capacity: bound.capacity,
      revision: bound.revision,
      reconciled_event_types: matching,
    },
    null,
    2,
  ),
)
