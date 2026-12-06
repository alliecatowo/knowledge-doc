# Stripe sandbox evidence

All transactions below are in the authorized Stripe sandbox. The maintained production application keeps checkout closed.

| Rehearsal | Observed evidence |
| --- | --- |
| Provisioning | Three matching monthly USD Prices at 500, 1000 and 3900 cents. One portal, one signed staging webhook endpoint. A second discovery found the same resource IDs. |
| Billing API | USD 5 invoice `in_1Uj5mnCxxfKOUJOU6zpOVTV7` reported paid. Plus → Pro → Plus, portal creation, cancellation at period end, and USD 5 test refund succeeded. |
| Hosted Checkout, local authority | Stripe's hosted test payment page accepted the official test card. Invoice `in_1Uj5tKCxxfKOUJOUZaw7mfzG` was paid. The real application billing handler projected active Plus in a synthetic D1 workspace. |
| Hosted Checkout, deployed workspace | A GitHub-authenticated staging owner selected Plus, reached Stripe's sandbox checkout for USD 5/month and returned to the same workspace. Stripe invoice `in_1Uj5yBCxxfKOUJOUWhiA6Rsy` reported paid. See the correlated deployment receipt below. |

The Billing API scenario can be repeated with `mise exec -- node scripts/sandbox-rehearsal.mjs`. The checkout correlation can be repeated with `mise exec -- node scripts/verify-subscription.mjs --env stage --workspace WORKSPACE_UUID`. The latter reads the real test subscription, invoice, signed webhook receipt and deployed entitlement. Return pages and local receipts cannot grant paid access.

At 23:35 UTC on December 4 the deployed verification command correlated the paid USD 5 Checkout invoice to the workspace's Stripe customer, subscription, and D1 projection. The signed events for Checkout completion, invoice payment, and subscription creation were all durably completed. Staging recorded revision 1, active Plus, and capacity for three repositories. The redirect alone granted no access.

## Subscription changes on the deployed workspace

On December 6, 2026, read-only catalog verification compared all three Prices, the portal's upgrade and cancellation settings, the registered signed webhook and its event/API version, and the deployed staging catalog fingerprint. All matched. Stripe confirmed that the original hosted Checkout invoice and the payment-recovery invoice were paid in test mode. Stripe and the deployed database agreed that the rehearsal subscription ended, with Free capacity at revision 7. No new checkout or charge was created during this check.

The same disposable subscription moved through seven distinct D1 entitlement revisions. Each change was made against Stripe's real sandbox API, then observed in the deployed database after signed delivery. The rehearsal read D1 throughout.

| Revision | Stripe action | Observed workspace state | Active repository slots |
| --- | --- | --- | --- |
| 1 | Paid hosted Checkout | Plus, active | 3 |
| 2 | Upgrade with proration | Pro, active | 10 |
| 3 | Downgrade | Plus, active | 3 |
| 4 | Card declined the upgrade invoice | Free capacity, past due | 1 |
| 5 | Pay the open invoice with a valid test method | Team, active | 25 |
| 6 | Cancel at period end | Team, active through the period, renewal stopped | 25 |
| 7 | End the subscription | Free capacity, canceled | 1 |

The payment recovery used invoice `in_1Uj6BdCxxfKOUJOUMob1OMwH`. The earlier owner checkout and that recovered invoice remain visible in Stripe's sandbox. The rehearsal finished on Free and closed the test subscription. To repeat with a new disposable paid staging workspace, run `mise exec -- node scripts/sandbox-workspace-lifecycle.mjs --workspace WORKSPACE_UUID --subscription TEST_SUBSCRIPTION_ID`. It verifies the live-mode bit is false, the catalog matches the authorized sandbox account, and the workspace owns the selected subscription before changing it. [Stripe subscription testing](https://docs.stripe.com/billing/testing)
