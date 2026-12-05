# Product design review

The December 4 review examined the public landing page, sample, checker, and sign-in in isolated Chromium at 1440 × 960 and 390 × 844. The workspace and billing views used synthetic account responses. Baseline images are in the workspace under `.local/design/before`. The synthetic account shows an accessible preview repository and a Free plan.

| Observation | Design decision |
| --- | --- |
| The landing illustration abbreviates both signatures and cannot establish whether the suggested edit works. | Put the actual two-commit fixture in the first screen. Compare source revisions, inspect the precise changed reference, and run the corrected guide through the same local engine. |
| A row of format icons and three generic process cards postpone the first usable evidence. | Use one review surface on the landing page. Explain installation alongside the steps a maintainer actually authorizes and show repository limits in a compact price table. |
| In the mobile checker, the heading and privacy panel consume much of the viewport before the first input. | Put privacy next to the run action and identify each editor by its input. Keep the control and result accessible without horizontal page scrolling. |
| The workspace repeats the selected workspace, page name and an explanatory promotional banner. | Let the repository list lead. Put activity or a concrete first action in the space below it. Reuse this hierarchy for findings, policy, access and billing. |
| Serif display copy, pale card stacks and equally prominent badges make marketing and operational controls hard to distinguish. | Use a self-hosted sans display face, tabular monospace evidence, ink navigation and one cobalt action color. Reserve status colors for actual outcomes. |

GitHub Primer connects empty states to the next useful action. Here, an empty repository list leads to installation, whereas a filter with no matches invites a different search. [Primer empty states](https://primer.style/product/ui-patterns/empty-states/)

Stripe Workbench associates an object with its inspector. In this application, the related objects are a public declaration, a guide line and a proposed change. Their paths and revisions stay adjacent to the actual text. [Stripe Workbench](https://docs.stripe.com/workbench/overview)

The GOV.UK Design System advises using plain, specific language for interface controls. Actions in the review use verbs that name their effect, including checking a replacement locally or connecting a repository. [Writing for user interfaces](https://design-system.service.gov.uk/styles/writing-for-user-interfaces/)

Radix supplies keyboard navigation on revision tabs and focus management for modal dialogs. The original implementation used native selects for short, single-choice inputs. The public site revision below supersedes that treatment. Check the final layout with keyboard input, dark mode, narrow screens and automated accessibility analysis. [Radix tabs](https://www.radix-ui.com/primitives/docs/components/tabs) · [Radix accessibility](https://www.radix-ui.com/primitives/docs/overview/accessibility)

## Implemented review

The workspace opens on the repository list. A name filter and maintenance-state filter operate on the repositories visible to the signed-in user. Owners and administrators also see recent activity. The mobile navigation drawer traps focus and restores it to its trigger. At phone widths, the repository section selector provides direct access to findings, proposals, runs, policy and authorized administration.

Both surfaces use one persisted System, Light and Dark preference. Public pages expose it in the footer and signed-in pages keep it in the header. The static data document uses the same pre-paint script. Diff additions and positive outcomes use cobalt and explicit symbols. Warnings use amber, and removals use crimson.

Browser coverage includes actual signature comparison, patch verification, restoring the example, role-limited navigation, and desktop and phone layout checks. The authenticated theme checks exercise a 320-pixel width and a 1440-pixel width, reload the selected preference, change the operating-system preference, measure horizontal overflow and run axe on the overview, billing, settings and data-handling pages. The review used synthetic account responses. The before and after images are stored under `.local/design/before` and `.local/design/after` in the delivery workspace.

## Public site revision

The site opens with a reader’s task. Large editorial type makes the promise legible at a glance. Tighter labels, tabular plan figures and an explicit billing period support the next decision. The open field manual supplies the visual identity without implying it is a screenshot of a customer’s work. The mark uses two solid page silhouettes with an index cut into the right page so the outline survives at favicon size. Carbon distinguishes expressive marketing typography from productive interface typography for this reason. [Carbon typography](https://carbondesignsystem.com/elements/typography/overview/)

Appearance is a short, mutually exclusive choice. Its popover names all three options, uses native radio keyboard behavior and exposes the current preference on the trigger. Device theme is a distinct setting. The same stored preference applies in the workspace. This applies the GOV.UK form guidance for a single choice from a list. [GOV.UK radios](https://design-system.service.gov.uk/components/radios/)

The public review and paste-in checker have been retired. The homepage and pricing page send signup directly to GitHub authorization. The docs link opens the first-party guide, and pricing exposes repository and review allowances before signup. Closed paid checkout has an explicit state alongside the price table, following Primer’s practice of explaining what a user can do when an action is unavailable. [Primer empty states](https://primer.style/product/ui-patterns/empty-states/)

Renovate introduces itself by naming the artifact maintainers receive, then explains scheduling and repository configuration. The Knowledge Doc homepage applies that sequence to documentation work. It names the guides a team maintains, illustrates the first-time contributor’s question, and explains where suggestions and eligible pull requests are reviewed. GitHub’s Dependabot documentation uses a similarly concrete sequence from repository settings to a reviewable change. [Renovate overview](https://docs.renovatebot.com/) · [Dependabot version updates](https://docs.github.com/en/code-security/concepts/supply-chain-security/dependabot-version-updates)
