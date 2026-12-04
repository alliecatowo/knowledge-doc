# Subscriptions and launch controls

Production and staging use separate D1 databases, application credentials, webhook destinations, customer records and environment-qualified catalogs. The initial monthly catalog is USD 5 for Plus (3 active repositories), USD 10 for Pro (10), and USD 39 for Team (25). Free permits one active repository. Deterministic scans consume zero semantic units. Production checkout starts closed.

## Inspect and provision

Use the project mise toolchain. `mise exec -- stripe login` authorizes an operator session in the Stripe CLI. Confirm the intended environment with `mise exec -- stripe whoami`. The deployed Worker needs a separate runtime API key. Put that key into the deployment's secret store. Request access for customer creation/search, Price reads, subscription lookup/cancellation, Checkout session creation/expiry, and portal sessions.

```sh
mise exec -- pnpm exec wrangler secret put STRIPE_SECRET_KEY -c wrangler.stage.json
mise exec -- node scripts/stripe-setup.mjs --env stage --cli
# Set STRIPE_ACCOUNT_ID to the ID printed by discovery.
mise exec -- node scripts/stripe-setup.mjs --env stage --cli --apply
mise exec -- node scripts/stripe-setup.mjs --env stage --cli --open-sales
```

The CLI provisioner inspects products, lookup keys, portal configurations and endpoints before mutation. It checks amounts, intervals, tax treatment, active state, namespace and API version. Exact matches are reused. The endpoint secret is captured at creation, transferred through standard input into Worker secrets and cached in the owner-only, gitignored `.local` directory for recovery. Store that directory in your secret manager. For an existing endpoint created elsewhere, supply its signing secret through the operator's environment. Catalog credentials never enter Vite settings. Repeat provisioning closes new checkout by design.

For unattended provisioning use a scoped `STRIPE_PROVISION_KEY`, `STRIPE_SECRET_KEY` and `STRIPE_ACCOUNT_ID` instead of `--cli`. Live mode requires merchant-approved `--tax-behavior inclusive` or `exclusive`. Supply `--automatic-tax` when the approved registrations and collection policy require it. Annual plans and automatic recharge are outside the current catalog.

## Sandbox rehearsal

Run `mise exec -- node scripts/sandbox-rehearsal.mjs` after provisioning staging. It creates a dedicated test customer, charges a test payment method through Stripe Billing, verifies a paid USD 5 invoice, upgrades and downgrades, opens the portal, tests cancellation and refunds the initial test charge. The script terminates its subscription. It only accepts the test-mode staging account. Its redacted provider receipt goes to `.local`.

For the browser rehearsal, sign into staging, upgrade a workspace, and use a [Stripe test payment method](https://docs.stripe.com/testing). Check the server billing projection after the signed webhook has been processed. Open the portal, change a plan, verify failure and recovery, and cancel. Record the provider invoice, durable event and workspace projection together. Redirects only return the browser to the workspace.

## Production switch

The merchant must finish account activation, approve prices, tax treatment, support, statement descriptor, terms, privacy and cancellation/refund policies, and authorize the live account to the operator. Complete the staging and quality gates in [release.md](release.md) before approving a commit for sales. With the production catalog and runtime key bound, the operator has one switch.

```sh
mise exec -- node scripts/stripe-setup.mjs --env prod --cli --open-sales --approved-release FULL_APPROVED_GIT_SHA
```

To stop new subscriptions at any time, run `mise exec -- node scripts/stripe-setup.mjs --env prod --close-sales`. Portal and reconciliation continue. Changes to the catalog require explicit provisioning. Stripe Dashboard remains the source for invoices, tax registrations, disputes and payouts. Chargebacks and refunds need operator review of the associated subscription.

Billing roles can manage a subscription without gaining source access. A downgrade keeps the longest-active selected repositories, then pauses excess repositories. Past-due workspaces fall back to free capacity. Canceled renewals retain capacity until Stripe ends the subscription. Deleting a workspace expires its pending checkout and cancels its subscription before purging the customer binding.

[Stripe Checkout](https://docs.stripe.com/billing/subscriptions/build-subscriptions) · [Stripe webhook delivery](https://docs.stripe.com/events/manage-webhook-endpoints) · [Customer portal](https://docs.stripe.com/customer-management)
