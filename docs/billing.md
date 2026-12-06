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
mise exec -- node scripts/stripe-setup.mjs --env prod --cli --open-sales --approved-release FULL_APPROVED_GIT_SHA --tax-behavior YOUR_APPROVED_BEHAVIOR
```

For the maintained repository, open the **Production checkout** workflow on the main branch and run the default **verify** action to inspect launch readiness without changing checkout. The CLI equivalent uses `--check-sales` in place of `--open-sales`. Choose **open** when the merchant approves sales. Closing uses the same workflow with **close**. Opening verifies the deployed commit, live account with charges and payouts enabled and no overdue verification, three active recurring Prices, portal plan-change settings, signed endpoint registration and the Worker catalog fingerprint. The action reads the tax policy approved during provisioning. The CLI needs the identical tax options, including `--automatic-tax` if enabled. [Production checkout workflow](https://github.com/alliecatowo/knowledge-doc/actions/workflows/checkout.yml)

Configure these once in GitHub's **prod** environment. The Cloudflare account ID is already present for the maintained deployment.

| Entry | Purpose |
| --- | --- |
| Secret `CLOUDFLARE_API_TOKEN` | Scope to the intended Cloudflare account and Workers Scripts edit for this switch. The deploy workflow also needs D1 edit and access to the bound resources. |
| Secret `STRIPE_CATALOG_READ_KEY` | Restricted live operator key with reads for account, balance, products, prices, customer portal configurations and webhook endpoints. The switch reads Stripe and changes the checkout flag on the Worker. |
| Variable `STRIPE_ACCOUNT_ID` | Approved live merchant account ID reported by the provisioner. |
| Variables `STRIPE_TAX_BEHAVIOR`, `STRIPE_AUTOMATIC_TAX` | Choose `inclusive` or `exclusive`, and `true` or `false`, consistent with the merchant's registrations. |

Publish the merchant-approved subscription terms, cancellation/refund policy, privacy notice and support contact in `apps/web/brand.json` or the corresponding `VITE_TERMS_URL`, `VITE_REFUNDS_URL`, `VITE_PRIVACY_URL` and `VITE_SUPPORT_URL` at build time. The public footer and checkout preflight read the same release configuration. The maintained site publishes terms for its free preview, a data-handling notice and a GitHub support link. The refund URL is empty. The switch rejects the built-in free-preview terms. When replacing the built-in document with approved subscription terms, also remove its `subscription-terms` free-preview marker.

One-time live provisioning uses the approved merchant account, a runtime live key in Worker secrets, and a separate operator credential with catalog/portal/webhook provisioning rights. Run the staging commands above with `--env prod`, the approved tax flags and `--apply`. This leaves production checkout closed. Verify the support and policy URLs, statement descriptor, public prices, and webhook delivery in the live Dashboard before opening. On manual Wrangler deploys pass `--var "RELEASE_SHA:$(git rev-parse HEAD)"` from the tested clean release checkout. The deployment workflow embeds this automatically. [Stripe activation](https://docs.stripe.com/get-started/account/activate) · [Workers deployment options](https://developers.cloudflare.com/workers/wrangler/commands/workers/)

To stop new subscriptions at any time, run `mise exec -- node scripts/stripe-setup.mjs --env prod --close-sales`. The Worker stops creating Checkout sessions as soon as the switch propagates. Its five-minute scheduler expires outstanding hosted links in batches of ten. Portal and subscription reconciliation continue. Changes to the catalog require explicit provisioning. Stripe Dashboard remains the source for invoices, tax registrations, disputes and payouts. Chargebacks and refunds need operator review of the associated subscription.

## Maintained deployment

The December 6, 2026 account check found a single Stripe CLI authorization with test mode access. Staging's three monthly prices, portal and signed endpoint matched the catalog. Stripe still reports the original USD 5 hosted Checkout invoice paid. The rehearsal subscription is canceled in Stripe, and the deployed staging database shows revision 7, Free, one active repository. Production reported disabled billing and closed checkout. The live merchant's verification and payout status could not be inspected with this authorization.

The production Worker has its GitHub and authentication bindings and checkout switch. It still needs `STRIPE_SECRET_KEY`, `STRIPE_CATALOG` and `STRIPE_WEBHOOK_SECRET`. The latter two are installed by the provisioning command. GitHub's `prod` environment currently has `CLOUDFLARE_ACCOUNT_ID` and permits deployments from `main`. It has neither launch secret listed above. Local Wrangler OAuth can deploy this application. Its permissions exclude managing the dedicated Cloudflare API token needed by GitHub Actions.

1. In the intended live Stripe account, confirm payment and payout activation, complete any outstanding Dashboard verification, and approve the public business details, descriptor and payout destination. Authorize live access for this account with `mise exec -- stripe login` and select it with `mise exec -- stripe switch LIVE_ACCOUNT_ID --live`. Read-only discovery with `mise exec -- node scripts/stripe-setup.mjs --env prod --cli` reports the account and its actual status. [Stripe account setup](https://docs.stripe.com/get-started/account/set-up)
2. Approve the monthly USD prices and tax treatment, the paid terms, refund/cancellation policy, privacy notice and customer support contact. Supply those public URLs in the release. These decisions determine what the service offers to customers.
3. Store a restricted live runtime key in the production Worker, and a separate live catalog-read key in GitHub's `prod` environment. Set the three approved Stripe variables in the table above. Provide an account-scoped Cloudflare token for the workflow. An authorized operator can then provision the live catalog, portal and webhook with `--apply`, leave sales closed and confirm readiness using **verify**. [Stripe restricted keys](https://docs.stripe.com/keys) · [Cloudflare token creation](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/)
4. After the approved release is deployed, choose **open** in **Production checkout** when ready to accept customers. A genuine customer sale is verified separately from setup and sandbox evidence.

Billing roles can manage a subscription without gaining source access. A downgrade keeps the longest-active selected repositories, then pauses excess repositories. Past-due workspaces fall back to free capacity. Canceled renewals retain capacity until Stripe ends the subscription. Deleting a workspace expires its pending checkout and cancels its subscription before purging the customer binding.

[Stripe Checkout](https://docs.stripe.com/billing/subscriptions/build-subscriptions) · [Stripe webhook delivery](https://docs.stripe.com/events/manage-webhook-endpoints) · [Customer portal](https://docs.stripe.com/customer-management)
