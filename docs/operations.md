# Deployment and operations

The application runs as one Cloudflare Worker with static assets, D1, a private R2 bucket, a queue and a five-minute scheduled trigger. A separate installation of every resource isolates production from staging. The public `wrangler.prod.json` and `wrangler.stage.json` describe the maintained deployments. Self-hosters should use new resource names and IDs in their own account.

## Self-host

1. Install the pinned tools with `mise install`, then run `mise run setup`. Install the Playwright browser listed in the README and run `mise run check`.
2. Authenticate Wrangler to your Cloudflare account. Copy a deployment configuration to a local file in the repository root. Set its Worker name, HTTPS APP_ORIGIN, unique DEPLOYMENT_NAMESPACE, and DEPLOYMENT_MODE to `selfhost`. Set the assets path and migrations directory relative to that configuration.
3. Create a D1 database with `pnpm exec wrangler d1 create NAME`, a private bucket with `pnpm exec wrangler r2 bucket create NAME`, and a queue with `pnpm exec wrangler queues create NAME`. Substitute the returned database ID and resource names into your configuration. Both the queue consumer and producer must refer to that installation's queue. Set a one-day R2 lifecycle with `pnpm exec wrangler r2 bucket lifecycle add NAME expire-artifacts --expire-days 1`.
4. Build with `pnpm build`, apply migrations with `pnpm exec wrangler d1 migrations apply DB --remote -c YOUR_CONFIG`, then deploy with `pnpm exec wrangler deploy -c YOUR_CONFIG`. Use the supplied JSON files only when operating the maintained service.
5. Put a cryptographically generated 32-byte or longer `AUTH_SECRET` in Worker secrets, and register a GitHub App. The manifest flow for the maintained environments is `pnpm github:setup --env stage` or `--env prod`. For a self-hosted config, add `--config YOUR_CONFIG --name "Your unique App name"`. Add `--checks` for advisory PR checks, `--issue-dashboard` for a dashboard issue, or both. Each flag requests the corresponding repository write permission. The owner must also enable the feature in the repository policy or activation screen. Open the one-time loopback URL in the GitHub owner's session. GitHub returns credentials to the local setup process, which binds them to Cloudflare. Install on a deliberately selected test repository before enabling writes.
6. Verify `/api/health`, the public handbook, GitHub sign-in and an included AI review on a selected test repository. Set `WRITES_ENABLED=true` in the deployment only after verifying a real invited repository and its proposed patch. The repository administrator separately activates maintenance and approves its policy. Self-hosted analysis does not need a Stripe account.

Run `mise exec -- node scripts/doctor.mjs --config YOUR_CONFIG` to check the local deployment configuration. Add `--remote` to inspect Worker binding names, applied D1 migrations, health, unauthenticated access and checkout availability. The command reads metadata and prints exact repairs for missing bindings. A configured secret name alone does not verify the provider credential.

Use HTTPS on the app origin. A change of origin requires updating GitHub OAuth callback, App setup URL, webhook URL, Stripe webhook and portal return URLs together. Run the origin smoke check after every deployment. GitHub App registration secrets are stored by the local helper in a mode-0600 file under `.local`. The `--restore` option restores them to the same deployment. Keep a secure backup and revoke replaced credentials.

## Operations

- **Deployment.** Apply forward-compatible migrations, deploy staging, run the browser and webhook smoke tests, then promote the same source to production. The GitHub Actions CI job has read-only source access. Use the manual deployment workflow only with a deployment-scoped Cloudflare API token in the relevant GitHub environment.
- **Incident controls.** Set `WRITES_ENABLED=false` and redeploy to stop new GitHub mutations. Close checkout using the billing runbook. Revoke affected installation or provider keys at their issuer. A queue already in flight rechecks authorization before an external write.
- **Queue health.** Inspect due jobs with `SELECT kind,state,count(*),min(next_at) FROM job GROUP BY kind,state` and billing backlog with `SELECT count(*),min(received_at) FROM stripe_receipt WHERE completed_at IS NULL`. Investigate an increasing oldest age or a repeated failed operation. Keep source, private filenames, signatures, tokens and provider payloads out of incident artifacts.
- **Undo a deployment.** In Workers Deployments, restore the last compatible Worker version after checking its D1 schema requirements. Pause writes before a database restore. Preserve tombstones and all post-backup installation revocations, then reapply them before resuming jobs. Reconcile current GitHub and Stripe authority and uncertain effects. The isolated [restore drill](recovery.md) verifies quarantined recovery from a stale SQLite backup. A hosted Cloudflare cutover remains an outstanding release gate.
- **Privacy.** Owner exports expire after one hour. R2 assessments expire in the application after 24 hours. Bucket lifecycle cleanup is asynchronous. D1 metadata and disaster-recovery backups follow distinct lifecycles. See the public data-handling page and authorize each export download against current permissions.

### Documentation hosting

The application serves deployed documentation at `/sites/{id}/`. Both Wrangler environments route these paths to the Worker before static assets. A deployment reads Git blobs through the existing GitHub App and replaces the complete rendered site in one D1 update. Managed hosting needs the application's normal GitHub access and D1 binding. Repository files, templates, workflows and package scripts are never executed.

Private readers sign in and pass the same repository access checks as the workspace. Public publication requires an owner with current GitHub admin access to a public repository and approval of the source plan. A signed default-branch push invalidates the earlier build and queues a refresh for that site. The worker reads the current branch head. A five-minute scheduled task recovers pending builds after a queue or GitHub outage. The reader URL withholds pages when the deployed revision or access cannot be confirmed. Unpublishing clears the rendered pages. Recovery into a quarantined database discards existing publications.

### Optional GitHub Pages publisher

The assisted public-site path requires a separately installed GitHub App. Assign the companion repository permissions **Administration: write**, **Pages: write** and **Contents: read**. The installation owner selects the specific target repository. Configure its numeric ID in `PAGES_PUBLISHER_APP_ID` and its PEM key as the secret `PAGES_PUBLISHER_PRIVATE_KEY`. Regular repository writes must also be enabled on the deployment. The publisher uses short-lived, single-repository installation tokens. The core App retains its existing permissions.

The service previews the contents of a public repository's dedicated prebuilt branch, records a single owner approval and asks GitHub to create a branch-based Pages site. It never modifies an existing site or workflow. If a setup call has an uncertain outcome, inspect repository settings and build history. A repeated request cannot start another publication. A successful build and the expected index file at the canonical public URL are both required for a verified result.

[GitHub Pages REST permissions and endpoints](https://docs.github.com/en/rest/pages/pages)

Generate the companion registration locally with the following command. Substitute your own organization, deployment and unique App name. Omit `--org` for a personal account. Add `--manifest` to print the JSON permission configuration for inspection. These commands neither contact GitHub nor create credentials.

```sh
pnpm github:pages-config --name "Example Docs Publisher" --origin https://docs.example.org --org example
```

Open the printed GitHub registration URL as the intended App owner. Review the three repository permissions, leave webhooks and user OAuth disabled, and select **Only on this account** for a single-owner deployment. After creation, copy the numeric App ID and generate a private key under the App's **General** settings. Bind the ID and PEM to the deployment using the two variable names above. In **Install App**, or at `https://github.com/apps/APP-SLUG/installations/new`, select **Only select repositories** and choose the intended public site repository. A multi-customer operator must explicitly choose whether to make its companion installable by other owners.

Immediately before requesting site creation, the service uses the companion token to re-read GitHub's repository ID, name, visibility, default branch and Pages status. The branch revision is checked against the preview. GitHub's create-site API takes a branch name and has no atomic precondition on visibility, repository metadata or branch SHA. A change made after the last successful read can therefore race GitHub's processing of the request. Coordinate visibility, branch and Pages configuration changes with the owner during publication. Verification also checks live public repository metadata before requesting the public URL.

[GitHub App registration parameters](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-using-url-parameters) · [GitHub App manifest fields](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest)
