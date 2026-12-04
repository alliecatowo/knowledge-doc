# Release record · 2026-12-04

**Decision: limited evaluation release. Production sales are closed.** Both Cloudflare installations serve the application. The deterministic checker and the invitation-to-PR path have executable evidence. The commercial release still requires live merchant configuration and independent quality and usability review.

## Deployed evidence

- [Production](https://knowledge-doc.alliecatowo.workers.dev) and [staging](https://knowledge-doc-staging.alliecatowo.workers.dev) run separate Workers, D1, queues, R2 buckets, authentication secrets and GitHub Apps. The public [GitHub App](https://github.com/apps/knowledge-doc) is available by direct installation.
- The real staging rehearsal signed in through GitHub, created a workspace, bound the App, selected a single private synthetic repository and assessed commit `310450b47a84d2a4be9fb9b389650c621679d11b`. A maintainer activated the assessed policy, inspected the patch, approved it and requested publication. GitHub opened [one draft PR](https://github.com/alliecatowo/knowledge-doc-staging-fixture/pull/1). The private link is for the fixture owner. Queue records show one completed assessment and one completed publish attempt.
- Chromium exercised the real staging and production browser checker with a custom input. The browser verified the proposed replacement locally. The web suite covers desktop and mobile accessibility, persistent light/dark selection, component keyboard interaction, scoped navigation and checkout. Sixteen signed-in and data-handling axe scans passed across the two themes and widths. See [web verification](../apps/web/README.md).
- The authorized Stripe sandbox contains the three recurring Prices, a customer portal configuration, and the registered staging webhook. A USD 5 sandbox subscription invoice was paid through the Billing API. The provider rehearsal tested upgrade, downgrade, portal, cancellation and refund. Stripe delivered a genuine signed invoice event to staging. Redacted IDs for owner reconciliation end in `zpOVTV7` (invoice), `zGYHdBQ` (subscription). A second sandbox purchase went through the real deployed workspace and Stripe-hosted Checkout. The USD 5 invoice was paid and three signed events were reconciled. The same workspace received active Plus and three repository slots. The owner also opened the customer portal and viewed that invoice. [Payment evidence](stripe-test-evidence.md)
- Running the catalog discovery again found exactly three existing products, three matching Prices, one portal and one webhook endpoint. Production has a separate, closed checkout switch.
- The founder approved Apache-2.0 on December 4, 2026. The public repository contains implementation, synthetic fixtures and public contracts. The original handoff is retained in the local workspace.

## Acceptance coverage

| Acceptance IDs | Evidence or outstanding requirement |
| --- | --- |
| AC-001–009 | Static change/no-drift, protected decision and generated-region fixtures, bounded scope, syntax limitations, and no repository execution. Historical identity mapping and broad editorial judgment remain partial. |
| AC-010–013 | TS/JS and Python source-doc validation, executable-preservation checks, direct failure conditions and conservative skip behavior. Broader style coverage needs independent review. |
| AC-014–021 | CLI commit/index/worktree evaluation, guarded apply, advisory/enforced gates, contract parity, stdio MCP, explicit hooks and CI action. See engine evidence for supported coverage. |
| AC-022–033 | Hosted auth, tenant/repo isolation, current GitHub authority, one-time bind, signed durable receipts, queued retries, schedule/DST and stale/human-edit checks. Staging verifies the core external write. Optional check/issue integration and lifecycle combinations require additional provider trials. |
| AC-034–036 | Concurrent budget reservations, settlement and replay tests. Default deployed processor is deterministic. Provider-specific consent, uncertainty handling and live provider compatibility need separate evidence before enabling semantic review. |
| AC-037–038 | Signed payment receipt, current-state projection, downgrade capacity, repeated-event and runtime checks. The paid hosted Checkout, signed delivery, portal, upgrade, downgrade, card decline, invoice recovery, canceled renewal and final cancellation were verified on a deployed workspace. [Payment evidence](stripe-test-evidence.md) |
| AC-039–043 | Zola scaffold preservation/build, guarded authoring, owner export/deletion and writer controls have fixture coverage. A staging owner exported and downloaded metadata and deleted a separate rehearsal workspace. D1 and R2 confirmed the purge. Restore and provider-specific evidence remains. |
| AC-044 | Automated keyboard and accessibility checks. The independent ten-maintainer onboarding study has not run. |
| AC-045–046, AC-049, AC-056 | Later enterprise identity/retention controls, remote OAuth MCP and the optional GitHub Pages publisher remain follow-on milestones. |
| AC-047–048 | Self-host instructions and local checks exist. Independent fresh-account self-hosting and restore-after-revocation drills remain open. |
| AC-050–051 | Availability states and policy-proposal checks are covered in application tests. No Marketplace approval or enterprise certification is claimed. |
| AC-052–055 | Signed webhook verification and compatible SDK bundling, isolated catalogs and an actual sandbox payment. Live merchant configuration, published commercial policies and a genuine voluntary first sale remain outstanding. |

## Before opening sales

1. Complete the staged Stripe Checklist in [billing.md](billing.md). The sandbox lifecycle now has seven verified entitlement revisions. The production checklist covers the separate live merchant, catalog, policies and release approval.
2. Complete independent held-out precision and factual-support evaluation, ten-maintainer onboarding and a screen-reader review. Record denominators, failure cases and correction effort. The synthetic timings in [engine evidence](engine-evidence.md) measure a narrow adapter set.
3. Complete restore and revocation drills, credentials and legal review, budget alert ownership, supported self-host rehearsal, and incident escalation. Marketplace submission requires owner/publisher information and separate approval.
4. Use the production merchant account to approve catalog, currency, tax treatment, business identity, contact, legal terms and cancellation/refund policy. Attach a restricted live runtime key, verify the production portal and signed destination, and enable checkout only for the approved release. A genuine first customer sale is the evidence for live revenue.
