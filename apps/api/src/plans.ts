// Stable product identifiers. Amounts are integer USD cents per month.
export const plans = [
  { plan_id: 'free', monthly_cents: 0, active_repositories: 1 },
  { plan_id: 'plus', monthly_cents: 500, active_repositories: 3 },
  { plan_id: 'pro', monthly_cents: 1000, active_repositories: 10 },
  { plan_id: 'team', monthly_cents: 3900, active_repositories: 25 },
] as const
export type PlanId = (typeof plans)[number]['plan_id']
export type PaidPlan = Exclude<PlanId, 'free'>
export const monthlyAIReviews = { free: 20, plus: 100, pro: 300, team: 1000 } as const satisfies Record<PlanId, number>
export function isPaidPlan(value: unknown): value is PaidPlan {
  return value === 'plus' || value === 'pro' || value === 'team'
}
export const eventTypes = [
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'invoice.paid',
  'invoice.payment_failed',
] as const

// Identify the public configuration bound to a deployment without returning provider identifiers.
export async function catalogFingerprint(catalog: {
  account: string
  mode: string
  namespace: string
  portal: string
  automatic_tax: boolean
  prices: Record<PaidPlan, string>
  api_version: string
}) {
  const fields = [
    catalog.account,
    catalog.mode,
    catalog.namespace,
    catalog.portal,
    catalog.prices.plus,
    catalog.prices.pro,
    catalog.prices.team,
    catalog.automatic_tax,
    catalog.api_version,
  ]
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(fields)))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
