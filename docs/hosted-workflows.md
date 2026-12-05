# Hosted repository workflows

A GitHub user signs in, creates or opens a workspace, and installs the registered App. Installation state expires after ten minutes and is bound to that user and workspace. Personal-account installation requires a matching GitHub user ID. Organization installation requires an active organization owner. The repository picker shows currently administered repositories available to that installation. Selection starts a read-only assessment.

The Worker uses Better Auth with encrypted GitHub OAuth tokens, a Drizzle SQLite adapter and Cloudflare D1. Repository reads require an active workspace membership, an explicit repository grant, current GitHub access and a current installation for the same numeric repository. A billing member can manage the subscription without receiving repository data. The Worker uses repository-scoped installation tokens when acquiring Git objects or performing writes.

## Review and maintenance

1. Open an assessment to inspect its scope, reader impact, source revision, file digest and evidence.
2. Review the effective policy. Activate maintenance to approve recurring PRs under that policy digest. Pausing the repository prevents new publication.
3. Inspect an individual proposal and approve its exact content and source revision. Publishing creates a reviewed PR on a new `docbot/` branch. The service never merges the PR.
4. A later scheduled assessment may prepare a PR under the previously approved digest. The default window opens Monday at 09:00 UTC on Free and daily at 09:00 UTC on a paid plan. An existing approval keeps its recorded cadence. Repository policy can select a five-field cron expression, IANA timezone, window length and minimum interval. The scheduler observes at least seven days between Free runs and one day between paid runs.
5. Reassess when a source revision or the policy changes. A change comparison uses its parent policy. When a changed policy reaches the default branch, a separate read-only assessment uses that merged commit as its baseline. Approve the new digest to resume recurring writes under the changed policy.

A publication resolves the default branch immediately before creating a branch and PR. The commit is built from immutable Git objects and each file's preimage. The service only creates refs. A human-modified branch remains intact. A retry identifies a managed PR by repository, branch, target, App identity and effect marker. A repository permits one open or in-progress maintenance PR. Signed close events release that slot.

The hosted adapter inspects up to 18 regular files per snapshot, 64 KiB per file and 768,000 candidate bytes. It fetches immutable blobs, skips symlinks and excluded paths, and executes no project code. File-limit or unsupported scope findings carry incomplete coverage. Truncated trees or unreadable trusted configuration prevent publication. Use a narrower policy or the local CLI for a larger scope.

## Optional repository features

- An owner can request a dedicated configuration proposal for a single canonical policy file. Reviewers see its diff before a human merges it.
- In a paid workspace or self-hosted deployment, a repository administrator can prepare a Zola scaffold or request public source documentation patches. Source documentation requires repository policy opt-in. The writer validates the AST-scoped comment or docstring edit again before creating its PR. Zola prepares site files for review. Publishing the site remains a separate owner action.
- A workspace owner can invite a GitHub account by numeric ID and grant specific repository roles. Each recipient signs in with the invited GitHub identity. Granting a workspace or repository role does not expand upstream GitHub permissions.
- Pull request review requires a repository activation with review enabled and a GitHub installation granting Checks write permission. Signed events for the default target branch select same-repository PRs, pin the merge base and head, and use policy from the trusted target commit. An advisory check summarizes coverage and links the assessment. Fork PRs are outside the hosted review adapter. A clean review produces no discussion comment.
- When approved policy explicitly enables the issue dashboard and the installation grants Issues write permission, maintenance creates one issue linking the current workspace. Maintainers can pin and edit that issue. The service does not overwrite human text. An uncertain creation is reconciled by its durable marker. A workspace can continue using the web dashboard without Issues access.

GitHub permissions are installation-wide. Contents write and Pull requests write grant repository-wide capabilities even though the writer applies narrower path and action checks. Membership read supports organization ownership checks. Email read supports GitHub login. No Pages, Actions workflow write or repository administration permission is required by the core App.

## Operation and recovery

`WRITES_ENABLED=false` stops new GitHub branch, PR, check and issue effects. It does not prevent read-only evaluation. `CHECKOUT_ENABLED` independently controls new subscription checkout. Configure the app origin and credentials for each deployment. The GitHub callback is `/api/auth/callback/github`, installation setup is `/connect`, and signed deliveries target `/webhooks/github`.

A signed GitHub delivery commits a hashed receipt and routed work in one D1 batch. Queue messages contain short work IDs. Consumers reload current state, lease work, retry dependency failures and use generation checks after revocation. The five-minute scheduler repairs missed outbox sends, dispatches eligible maintenance, reconciles feedback and processes retention. The database distinguishes accepted, running, failed and completed work. To enable optional GitHub features on an existing App, select Checks write or Issues write under Permissions & events. Subscribe to the Pull request event for advisory checks. An installation owner reviews and accepts the new permissions on the selected repositories. The next operation verifies the installation grant directly with GitHub. Enable advisory checks on the repository activation screen or opt into the dashboard in its maintenance policy.

Versioned D1 migrations create application and authentication state. Restore the current deletion/revocation controls before admitting traffic to a restored database. Workspace deletion immediately blocks tenant access, cancels scoped billing as part of purge, deletes R2 objects and removes tenant rows. GitHub PRs already created and processor records are managed at their respective providers. Owner-requested exports expire after one hour. Source-bearing exports require live repository access both when generated and when downloaded.

## Verification

Run the backend suite from a clean checkout after installing the mise toolchain and workspace dependencies.

```sh
mise exec -- pnpm --filter @doc-maintain/api typecheck
mise exec -- pnpm --filter @doc-maintain/api test
```

The suite exercises signed sessions, one-time installation claims, current repository authority, duplicate deliveries, immutable Git objects, stale bases, edited branches, reconciliation after an uncertain PR creation, authoring entitlements, PR review, dashboard ownership, export and purge. A compiled workerd test covers the RSA key format returned by GitHub App registration and the Worker's supported outbound fetch redirect mode. Billing and advisory providers have separate verification requirements.

During the December 4, 2026 staging rehearsal, a signed-in maintainer selected a private synthetic GitHub repository and completed one staged D1/Queues/R2 assessment. It returned one finding and one proposed change. After activation and approval, the GitHub App opened a draft PR and recorded its URL.

On the same workspace, the signed-in owner opened the Stripe sandbox portal and saw the active Plus subscription and its paid five-dollar invoice. The owner then requested a Zola scaffold, inspected six validated files, selected private visibility and received the manual GitHub Pages prerequisites. A second assessment used an opt-in policy and produced a one-file TypeScript patch documenting the direct range guard on `pageSize`. The owner approved the patch. Its publication request hit the one-open-PR limit. The original PR retained its head and file count.

At 23:45 UTC, the scheduler admitted a Plus assessment under an approved policy with five-minute cron ticks, a ten-minute window and a 24-hour minimum between runs. The queue completed it at 23:46:04 UTC with a passing quality gate. A database-backed regression also verifies denial inside the weekly Free minimum, admission after two days on Plus, suppression of an immediate repeat, and restoration of the Free default on a past-due account.

For optional feedback, the staging App owner enabled Checks write, Issues write and pull request events. GitHub reported exactly one installation with one selected private fixture. The repository owner opted in and opened a separate advisory PR containing an unresolved example link. GitHub recorded a neutral documentation check on that PR and a single dashboard issue from the App. The original draft maintenance PR remained open. [Advisory check](https://github.com/alliecatowo/knowledge-doc-staging-fixture/runs/145448692849) · [Dashboard issue](https://github.com/alliecatowo/knowledge-doc-staging-fixture/issues/3)

The owner then merged a one-file policy change in the fixture. The change comparison used the parent policy and held publication. A separate read-only run assessed the new file at the merge commit. D1 recorded distinct effective and approved policy digests. In the workspace, Policy linked to the merged file at that exact SHA, displayed the new exclusion in YAML and required fresh consent. Editing a dashboard title in the YAML editor produced one validated diff for the existing file. [Policy-only merge](https://github.com/alliecatowo/knowledge-doc-staging-fixture/pull/4)

In the same rehearsal, the signed-in owner downloaded a metadata export and repeated the export in an isolated workspace. The owner entered that workspace’s name to request deletion. After the queued purge, D1 showed a completed deletion tombstone and zero workspace, membership or export-job rows. R2 confirmed removal of the previously downloaded export object. The original workspace’s draft PR remained open.

Platform references cover [GitHub App permissions](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app), [Better Auth GitHub login](https://better-auth.com/docs/authentication/github), [D1 batch transactions](https://developers.cloudflare.com/d1/worker-api/d1-database/) and [Cloudflare Workers cryptography](https://developers.cloudflare.com/workers/runtime-apis/nodejs/crypto/).
