import { parseArgs } from 'node:util'
import { existsSync, readFileSync, mkdirSync, rmdirSync } from 'node:fs'
import Stripe from 'stripe'
import { cliStripe } from './lib/stripe-cli.mjs'
import { plans, eventTypes, catalogFingerprint } from '../apps/api/src/plans.ts'
import { deployment, bindSecrets, localState } from './lib/deploy.mjs'

const { values: opt } = parseArgs({
  options: {
    env: { type: 'string', default: 'stage' },
    apply: { type: 'boolean' },
    cli: { type: 'boolean' },
    'open-sales': { type: 'boolean' },
    'check-sales': { type: 'boolean' },
    'close-sales': { type: 'boolean' },
    'tax-behavior': { type: 'string' },
    'automatic-tax': { type: 'boolean' },
    'approved-release': { type: 'string' },
  },
})
const checkingSales = !!(opt['open-sales'] || opt['check-sales'])
async function setup() {
  const { env, config, file } = deployment(opt.env)
  const mode = config.vars.STRIPE_MODE,
    namespace = config.vars.DEPLOYMENT_NAMESPACE,
    origin = config.vars.APP_ORIGIN
  if (opt['close-sales']) {
    bindSecrets(file, { CHECKOUT_ENABLED: 'false' })
    console.log('New checkout is closed. Portal and subscription reconciliation continue.')
    return
  }
  const apiKey = process.env.STRIPE_PROVISION_KEY || process.env.STRIPE_SECRET_KEY
  const runtimeKey = process.env.STRIPE_SECRET_KEY
  const expected = process.env.STRIPE_ACCOUNT_ID
  console.log(
    JSON.stringify(
      { deployment: env, mode, namespace, origin, plans, events: eventTypes, write: !!(opt.apply || opt['open-sales']) },
      null,
      2,
    ),
  )
  if (!apiKey && !opt.cli) {
    if (checkingSales) throw new Error('Supply a restricted catalog-read credential or authorize the intended account with --cli.')
    if (opt.apply) throw new Error('Set STRIPE_PROVISION_KEY and STRIPE_SECRET_KEY securely for the intended account.')
    console.log('Offline plan. No authorized Stripe credential was supplied.')
    return
  }
  if (!opt.cli && !new RegExp('^(sk|rk)_' + mode + '_').test(apiKey))
    throw new Error('Stripe credential mode differs from deployment.')
  const stripe = opt.cli ? cliStripe(mode) : new Stripe(apiKey, { maxNetworkRetries: 2 })
  const account = await stripe.accounts.retrieve(null)
  const balance = await stripe.balance.retrieve()
  if (balance.livemode !== (mode === 'live') || (expected && expected !== account.id))
    throw new Error('Account or livemode mismatch.')
  console.log(
    JSON.stringify({
      account: account.id,
      mode,
      charges_enabled: account.charges_enabled,
      payouts_enabled: account.payouts_enabled,
      required_fields: account.requirements?.currently_due ?? [],
      api_version: Stripe.API_VERSION,
    }),
  )
  if (checkingSales) {
    if (!expected || expected !== account.id) throw new Error('Supply the inspected STRIPE_ACCOUNT_ID.')
    if (
      mode === 'live' &&
      (!account.charges_enabled ||
        !account.payouts_enabled ||
        account.requirements?.disabled_reason ||
        account.requirements?.past_due?.length ||
        !opt['approved-release'] ||
        !/^[0-9a-f]{40}$/.test(opt['approved-release']))
    )
      throw new Error('Live checkout requires charges and payouts enabled, no overdue verification or account restriction, and an approved release commit.')
    if (mode === 'live') {
      const health = await fetch(origin + '/api/health')
      if (!health.ok || (await health.json()).release !== opt['approved-release'])
        throw new Error('The deployed commit differs from the approved release.')
      const policyResponse = await fetch(origin + '/commercial-policies.json')
      if (!policyResponse.ok) throw new Error('The release does not publish its commercial policy links.')
      const links = await policyResponse.json()
      for (const label of ['terms', 'refunds', 'privacy', 'support']) {
        if (typeof links[label] !== 'string' || !links[label].trim())
          throw new Error('Missing approved public ' + label + ' URL.')
        const url = new URL(links[label], origin)
        if (url.protocol !== 'https:' || url.username || url.password || url.href === origin + '/')
          throw new Error('Invalid public ' + label + ' URL.')
        const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(10000) })
        if (!response.ok || !response.url.startsWith('https://'))
          throw new Error('Public ' + label + ' URL is unavailable.')
        if (label === 'terms' && new URL(response.url).origin === origin) {
          const terms = await response.text()
          if (terms.includes('<meta name="subscription-terms" content="free-preview">') ||
              terms.includes('Live subscription checkout is closed during the preview.'))
            throw new Error('Publish the merchant-approved subscription terms. The current terms apply only to the free preview.')
        } else await response.body?.cancel()
      }
    }
  }
  if (
    opt.apply &&
    (!expected ||
      expected !== account.id ||
      (!opt.cli && !runtimeKey) ||
      (runtimeKey && !new RegExp('^(sk|rk)_' + mode + '_').test(runtimeKey)))
  )
    throw new Error(
      'Set the verified STRIPE_ACCOUNT_ID and matching restricted STRIPE_SECRET_KEY before applying.',
    )
  const taxBehavior = opt['tax-behavior'] ?? (mode === 'test' ? 'exclusive' : undefined)
  if ((opt.apply || checkingSales) && !['exclusive', 'inclusive'].includes(taxBehavior))
    throw new Error('Supply the merchant-approved --tax-behavior inclusive or exclusive.')
  if (opt.apply && runtimeKey) {
    const runtime = new Stripe(runtimeKey)
    if (
      (await runtime.accounts.retrieve(null)).id !== account.id ||
      (await runtime.balance.retrieve()).livemode !== balance.livemode
    )
      throw new Error('Runtime key belongs to a different account or mode.')
  }
  const label = { deployment_namespace: namespace, application_key: 'docbot', catalog_version: 'v1' }
  const matches = (o) => Object.entries(label).every(([k, v]) => o.metadata?.[k] === v)
  const idem = (kind) => ({ idempotencyKey: [account.id, namespace, mode, 'v1', kind].join(':') })
  const planItems = plans.filter((p) => p.monthly_cents > 0)
  const products = [],
    configurations = [],
    endpoints = []
  for await (const p of stripe.products.list({ limit: 100 })) if (matches(p)) products.push(p)
  for await (const p of stripe.billingPortal.configurations.list({ limit: 100 }))
    if (matches(p)) configurations.push(p)
  for await (const p of stripe.webhookEndpoints.list({ limit: 100 }))
    if (p.url === origin + '/webhooks/stripe') endpoints.push(p)
  console.log(
    JSON.stringify({
      owned_products: products.map((p) => p.id),
      portals: configurations.map((p) => p.id),
      webhook_endpoints: endpoints.map((p) => p.id),
    }),
  )
  const prices = {},
    productPrices = []
  const stateFile = '.local/stripe-' + env + '-endpoint.json'
  if (configurations.length > 1 || endpoints.length > 1)
    throw new Error('Ambiguous existing Stripe resources. Reconcile duplicates before proceeding.')
  for (const p of planItems) {
    const lookup = [namespace, p.plan_id, 'month', 'v1'].join(':')
    const rows = products.filter((r) => r.metadata.plan_id === p.plan_id)
    if (rows.length > 1 || (rows[0] && !rows[0].active))
      throw new Error('Duplicate or inactive product for ' + p.plan_id)
    let product = rows[0]
    const metadata = { ...label, plan_id: p.plan_id }
    let result = await stripe.prices.list({ lookup_keys: [lookup], limit: 2 })
    let price = result.data[0]
    if (
      price &&
      (!product ||
        !matches(price) ||
        price.product !== product.id ||
        !price.active ||
        price.currency !== 'usd' ||
        price.unit_amount !== p.monthly_cents ||
        price.recurring?.interval !== 'month' ||
        price.recurring.interval_count !== 1 ||
        price.recurring.usage_type !== 'licensed' ||
        price.metadata.plan_id !== p.plan_id ||
        (taxBehavior && price.tax_behavior !== taxBehavior))
    )
      throw new Error('Existing Price differs from catalog for ' + p.plan_id)
    if (checkingSales) {
      if (!product || !price) throw new Error('Missing active product or Price for ' + p.plan_id)
      prices[p.plan_id] = price.id
      productPrices.push({ product: product.id, prices: [price.id] })
    }
    if (!opt.apply) {
      console.log(p.plan_id + ' ' + (price ? 'matches ' + price.id : 'requires provisioning'))
      continue
    }
    product ??= await stripe.products.create(
      { name: 'Knowledge Doc ' + p.plan_id[0].toUpperCase() + p.plan_id.slice(1), metadata },
      idem('product:' + p.plan_id),
    )
    price ??= await stripe.prices.create(
      {
        product: product.id,
        currency: 'usd',
        unit_amount: p.monthly_cents,
        tax_behavior: taxBehavior,
        recurring: { interval: 'month' },
        lookup_key: lookup,
        metadata,
      },
      idem('price:' + p.plan_id),
    )
    prices[p.plan_id] = price.id
    productPrices.push({ product: product.id, prices: [price.id] })
  }
  if (checkingSales) {
    const portal =
      configurations[0] &&
      (await stripe.billingPortal.configurations.retrieve(configurations[0].id, {
        expand: ['features.subscription_update.products'],
      }))
    const endpoint = endpoints[0]
    if (
      !portal?.active ||
      portal.default_return_url !== origin + '/workspace' ||
      !portal.features.invoice_history.enabled ||
      !portal.features.payment_method_update.enabled ||
      !portal.features.subscription_cancel.enabled ||
      portal.features.subscription_cancel.mode !== 'at_period_end' ||
      !portal.features.subscription_update.enabled ||
      portal.features.subscription_update.proration_behavior !== 'always_invoice' ||
      !portal.features.subscription_update.default_allowed_updates.includes('price') ||
      !portal.features.subscription_update.schedule_at_period_end?.conditions.some(
        (c) => c.type === 'decreasing_item_amount',
      ) ||
      portal.features.subscription_update.products?.length !== productPrices.length ||
      !productPrices.every((row) =>
        portal.features.subscription_update.products.some(
          (p) =>
            p.product === row.product &&
            !p.adjustable_quantity?.enabled &&
            p.prices.length === 1 &&
            p.prices[0] === row.prices[0],
        ),
      )
    )
      throw new Error('The configured customer portal differs from the approved plan changes.')
    if (
      !endpoint ||
      !matches(endpoint) ||
      endpoint.status !== 'enabled' ||
      endpoint.api_version !== Stripe.API_VERSION ||
      [...endpoint.enabled_events].sort().join() !== [...eventTypes].sort().join()
    )
      throw new Error('The active signed webhook destination differs from this release.')
    const deployed = await fetch(origin + '/api/v1/catalog')
    const before = await deployed.json()
    const fingerprint = await catalogFingerprint({
      account: account.id,
      mode,
      namespace,
      portal: portal.id,
      prices,
      automatic_tax: !!opt['automatic-tax'],
      api_version: Stripe.API_VERSION,
    })
    if (
      !deployed.ok ||
      before.mode !== mode ||
      JSON.stringify(before.plans) !== JSON.stringify(plans) ||
      deployed.headers.get('x-catalog-fingerprint') !== fingerprint
    )
      throw new Error('The deployed catalog or tax settings differ from the inspected Stripe resources.')
    if (opt['check-sales']) {
      console.log('Checkout readiness verified for ' + env + '. Current checkout is ' + (before.checkout_enabled ? 'open.' : 'closed.'))
      return
    }
    bindSecrets(file, { CHECKOUT_ENABLED: 'true' })
    console.log('Checkout switch enabled for ' + env + '.')
    return
  }
  if (!opt.apply) return
  const features = {
    invoice_history: { enabled: true },
    payment_method_update: { enabled: true },
    subscription_cancel: { enabled: true, mode: 'at_period_end' },
    subscription_update: {
      enabled: true,
      default_allowed_updates: ['price'],
      proration_behavior: 'always_invoice',
      products: productPrices.map((p) => ({ ...p, adjustable_quantity: { enabled: false } })),
      schedule_at_period_end: { conditions: [{ type: 'decreasing_item_amount' }] },
    },
  }
  let portal = configurations[0]
  if (!portal)
    portal = await stripe.billingPortal.configurations.create(
      { features, metadata: label, default_return_url: origin + '/workspace' },
      idem('portal'),
    )
  else {
    if (!portal.active) throw new Error('Owned customer portal is inactive.')
    portal = await stripe.billingPortal.configurations.update(portal.id, {
      features,
      default_return_url: origin + '/workspace',
    })
  }
  let endpoint = endpoints[0],
    secret = process.env.STRIPE_WEBHOOK_SECRET
  if (endpoint) {
    if (
      !matches(endpoint) ||
      endpoint.status !== 'enabled' ||
      endpoint.api_version !== Stripe.API_VERSION ||
      [...endpoint.enabled_events].sort().join() !== [...eventTypes].sort().join()
    )
      throw new Error('Existing webhook differs from the required signed destination.')
  } else {
    endpoint = await stripe.webhookEndpoints.create(
      {
        url: origin + '/webhooks/stripe',
        enabled_events: [...eventTypes],
        api_version: Stripe.API_VERSION,
        metadata: label,
      },
      idem('endpoint'),
    )
    secret = endpoint.secret
    localState('stripe-' + env + '-endpoint.json', { id: endpoint.id, account: account.id, secret })
  }
  if (!secret && existsSync(stateFile)) {
    const cached = JSON.parse(readFileSync(stateFile, 'utf8'))
    if (cached.id === endpoint.id && cached.account === account.id) secret = cached.secret
  }
  if (!secret)
    throw new Error(
      'Retrieve the existing endpoint signing secret from Stripe and set STRIPE_WEBHOOK_SECRET securely.',
    )
  const catalog = {
    account: account.id,
    mode,
    namespace,
    portal: portal.id,
    prices,
    automatic_tax: !!opt['automatic-tax'],
    api_version: Stripe.API_VERSION,
  }
  bindSecrets(file, {
    ...(runtimeKey ? { STRIPE_SECRET_KEY: runtimeKey } : {}),
    STRIPE_WEBHOOK_SECRET: secret,
    STRIPE_CATALOG: JSON.stringify(catalog),
    CHECKOUT_ENABLED: 'false',
  })
  localState('stripe-' + env + '-catalog.json', { ...catalog, webhook: endpoint.id })
  console.log('Catalog, portal and signed webhook bound. New checkout is closed.')
}
let lock
try {
  if ([opt.apply, opt['check-sales'], opt['open-sales'], opt['close-sales']].filter(Boolean).length > 1)
    throw new Error('Choose one operation: check, provision, open, or close.')
  if (opt.apply || opt['open-sales'] || opt['close-sales']) {
    deployment(opt.env)
    mkdirSync('.local', { recursive: true, mode: 0o700 })
    const candidate = '.local/stripe-' + opt.env + '.lock'
    mkdirSync(candidate, { mode: 0o700 })
    lock = candidate
  }
  await setup()
} catch (e) {
  console.error(
    e.code === 'sandbox_cli_session'
      ? 'Stripe CLI is using a sandbox. Authorize the intended live merchant with stripe login, then select it with stripe switch LIVE_ACCOUNT_ID --live. Discovery does not change checkout.'
      : e.type
      ? 'Stripe rejected the operation (' + (e.code || e.type) + '). Inspect the request in Stripe Workbench.'
      : e.message,
  )
  process.exitCode = 1
} finally {
  if (lock) rmdirSync(lock)
}
