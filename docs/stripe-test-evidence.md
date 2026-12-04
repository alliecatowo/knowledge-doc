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
