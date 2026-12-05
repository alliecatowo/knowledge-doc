# GitHub Marketplace listing packet

The production GitHub App is available by direct installation. The current hosted service is a free evaluation release. The copy and assets below are prepared for the owner to use after the listing requirements are met. [Production app](https://github.com/apps/knowledge-doc) · [Release record](release.md)

## Listing fields

| Field | Entry |
| --- | --- |
| Listing name | Knowledge Doc |
| Primary category | Code quality |
| Secondary category | AI Assisted |
| Language tags | Leave blank. Repository Markdown and supported checks have different language coverage. |
| Website | [Knowledge Doc](https://knowledge-doc.alliecatowo.workers.dev/) |
| Documentation | [Handbook](https://knowledge-doc.alliecatowo.workers.dev/docs/) |
| Customer support | [GitHub issues](https://github.com/alliecatowo/knowledge-doc/issues) for public product and technical questions. Use [private security reporting](https://github.com/alliecatowo/knowledge-doc/security/advisories/new) for vulnerabilities. The owner supplies a monitored private channel for account inquiries. |
| Privacy policy | [Repository data handling](https://knowledge-doc.alliecatowo.workers.dev/data-handling) |
| Terms | [Current preview terms](https://knowledge-doc.alliecatowo.workers.dev/terms). Enter the approved launch terms after the owner publishes them. |
| App setup | GitHub App post-installation setup URL is `https://knowledge-doc.alliecatowo.workers.dev/connect`. The listing's standalone installation URL field is for OAuth apps. |
| Status URL | Leave blank until there is a maintained status page. |

**Very short description**

Documentation checks and reviewed fixes for GitHub repositories

**Introductory description**

Knowledge Doc checks repository guides against code and reviews them with AI. Inspect cited evidence and proposed edits, then approve documentation pull requests or authorize a recurring maintenance schedule.

**Detailed description**

```markdown
### Check the guide against the repository
Connect selected repositories and check documentation against a committed revision. Inspect findings for supported links and public interfaces.

### Investigate a reader’s question
Choose a reader task and preview which excerpts go to the model. Follow citations back to the guide and source evidence before deciding whether a suggested edit belongs.

### Review documentation changes in GitHub
Inspect a proposal's diff and approve an eligible pull request. Use repository policy to scope changes, protect sensitive and generated files, and authorize scheduled maintenance.
```

### Upload assets

Use the image files below. Screenshots depict the real interface with synthetic repository data. Use `#414fbb` for the badge background and white text for the feature card title. Check cropping and title contrast in the draft preview. [GitHub listing field and image guidelines](https://docs.github.com/en/apps/github-marketplace/listing-an-app-on-github-marketplace/writing-a-listing-description-for-your-app) · [Marketplace categories](https://github.com/marketplace?type=apps)

| Upload | File | Caption |
| --- | --- | --- |
| 256 × 256 logo | [logo.png](images/marketplace/logo.png) | |
| 965 × 482 feature card | [feature-card.jpg](images/marketplace/feature-card.jpg) | |
| 1440 × 900 product screenshot | [findings.png](images/marketplace/findings.png) | Follow a finding to the guide and source lines behind it. |
| 1440 × 900 product screenshot | [documentation.png](images/marketplace/documentation.png) | Browse a guide and its links at the committed revision. |

## Choose the billing path before submission

| Path | Requirements |
| --- | --- |
| Free Marketplace listing | Keep the listed service free and define the Free plan. The current hosted allowance is one active repository and 20 included AI reviews per month. Ship the Marketplace purchase and cancellation handling, complete public launch, and remove the preview limitation when the actual release and terms support it. |
| Paid Marketplace listing | Transfer the App to the chosen GitHub organization, verify the organization publisher, and meet GitHub's published minimum of 100 GitHub App installations. The owner approves monthly and annual USD plans. The service reconciles Marketplace purchases, plan changes, cancellations, trials if offered, and effective dates. Complete financial onboarding with GitHub. |
| Direct Stripe sales | The direct-install App can continue outside Marketplace under the existing merchant launch runbook. The ordinary GitHub App webhook and the Stripe checkout webhook do not handle Marketplace subscription entitlements. |

GitHub's pricing rules restrict free listings when a paid service is sold outside Marketplace. Its listing requirements also describe adding a Marketplace paid plan once a free listing becomes eligible and the publisher sells a paid version elsewhere. Keep live Stripe checkout closed for a free-only Marketplace launch unless GitHub confirms a compliant arrangement for this App. A paid Marketplace launch needs a separate GitHub billing integration. Keep Marketplace purchases and account entitlements distinct from direct Stripe purchases, including changes and cancellations through the originating billing channel. [Listing requirements](https://docs.github.com/en/apps/github-marketplace/creating-apps-for-github-marketplace/requirements-for-listing-an-app) · [Pricing rules](https://docs.github.com/en/apps/github-marketplace/selling-your-app-on-github-marketplace/pricing-plans-for-github-marketplace-apps) · [Billing customers](https://docs.github.com/en/apps/github-marketplace/selling-your-app-on-github-marketplace/billing-customers) · [Direct billing runbook](billing.md)

## Owner and release handoff

1. **Choose the publisher and contact.** The production App is currently personal-account owned. For paid plans, choose the organization and have an organization owner review the transfer from the App's **Advanced** settings. Check any uninstall warning before approving the transfer. Verify the organization-owned domain with GitHub, require two-factor authentication, and enter accurate organization and support contact details under **Organization settings → Developer settings → Publisher Verification**. The owner supplies contact and financial details directly in GitHub. [App transfer](https://docs.github.com/en/apps/maintaining-github-apps/transferring-ownership-of-a-github-app) · [Publisher verification](https://docs.github.com/en/apps/github-marketplace/github-marketplace-overview/applying-for-publisher-verification-for-your-organization)
2. **Finish public release and verify install-first setup.** GitHub requires a publicly available production service. The current preview terms and release status are still open gates. In a disposable installation, begin on GitHub, continue setup, sign in, choose a workspace, explicitly connect the installation and select one repository. Also test the ordinary workspace-started install. The installation hint only advances to confirmation. The server rechecks GitHub authority before binding it. [GitHub setup URL](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/about-the-setup-url)
3. **Prepare the actual draft configuration.** An authorized owner opens the public App and selects **List in Marketplace** or **Edit Marketplace listing**, or opens the Marketplace new-listing page. Enter copy, images, contact and plan. Add a dedicated HTTPS Marketplace webhook from the draft's **Webhook** tab when the receiver is ready. Verify signed purchases and cancellations for Free. For paid plans also verify changes, effective dates and entitlement reconciliation without duplicate charges. Keep test deliveries and credentials separate. [New Marketplace listing](https://github.com/marketplace/new) · [Drafting](https://docs.github.com/en/apps/github-marketplace/listing-an-app-on-github-marketplace/drafting-a-listing-for-your-app) · [Marketplace webhook setup](https://docs.github.com/en/apps/github-marketplace/listing-an-app-on-github-marketplace/configuring-a-webhook-to-notify-you-of-plan-changes)
4. **Request review only after the gates pass.** The owner confirms listing eligibility and paid installation count where applicable, reviews the developer agreement, and uses **Overview → Request publish**. Complete the financial onboarding GitHub requests for paid plans and wait for GitHub review. A draft or direct installation does not establish Marketplace approval. [Developer agreement](https://docs.github.com/en/site-policy/github-terms/github-marketplace-developer-agreement) · [Submission](https://docs.github.com/en/apps/github-marketplace/listing-an-app-on-github-marketplace/submitting-your-listing-for-publication) · [Financial onboarding](https://docs.github.com/en/apps/github-marketplace/selling-your-app-on-github-marketplace/receiving-payment-for-app-purchases)
