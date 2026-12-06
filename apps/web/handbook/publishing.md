# Open a documentation pull request

Start in the connected repository. Review the evidence and open a proposal for a supported correction. The patch preview shows the exact files and lines to be changed. If the finding only asks an editorial question, resolve it with the author before drafting an answer.

## Inspect the proposed change

Check the destination, guide wording and source revision. Accepted decision records and other protected paths remain outside the writable scope. If the branch changes or someone edits the proposed file, refresh the assessment. A maintainer's later edit must survive.

## Send it to GitHub

Authorize the proposal from an account with the required repository rights. Follow the returned pull request to review the diff and merge through your usual process. A [Knowledge Doc hosted site](./publications#create-and-deploy-a-site) tracks the default branch. For a site on another host, your usual deployment workflow publishes the change.

## Schedule maintenance

Set an allowed schedule and pull request limits in the [repository policy](./policy), then approve the effective policy for recurring maintenance. Merging a policy that expands scope can require fresh approval. You can keep a repository in read-only assessment while deciding whether recurring PRs are appropriate.

## Publish a public GitHub Pages site

For a merged site scaffold, build and review the site in your usual environment. Put only the static output on a dedicated `gh-pages` branch, with `index.html` and an empty `.nojekyll` at its root. The assisted path supports public repositories and GitHub's default Pages domain.

A workspace owner with GitHub repository admin access can check **Site publishing readiness** on the scaffold proposal. When the separate Pages publisher is installed for that repository, the preview lists the destination URL, commit, files, permissions and hosting terms. Type the repository name and confirm to enable the site. Everyone on the internet can read the result, and future pushes to that branch publish automatically. Check readiness again after GitHub builds the site. Verification checks both GitHub's build commit and the contents served at the URL.

Public repositories can use Pages on GitHub Free. GitHub's plan and usage limits apply. For private repositories, restricted audiences, custom domains or existing Pages configurations, use the repository's Pages settings and check the actual audience there. To stop an active site, unpublish it in GitHub Pages settings. Removing the companion installation revokes its ability to change settings.

[GitHub Pages plans and visibility](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages) · [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)

## Scheduled editorial drafts

On deployments with a qualified hosted model, a workspace owner who administers the repository can authorize scheduled draft PRs for handwritten Markdown how-to guides. Commit `pull_requests.maintenance: true`, `pull_requests.scheduled_ai_drafts: true` and `inference.enabled: true`. Activate that policy, open **Recurring AI reviews**, and explicitly select the option to open draft pull requests. A previous review-only grant continues to deliver findings until an owner changes it.

A draft requires one supported edit with a unique original passage, a current default branch and room for an open managed PR. Review the cited evidence and diff on GitHub before merging. Questions and findings outside this scope stay in the inbox. Revoking the recurring grant stops pending drafts. Existing GitHub pull requests remain available for review.
