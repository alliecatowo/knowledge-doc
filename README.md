# Knowledge Doc

[![CI](https://github.com/alliecatowo/knowledge-doc/actions/workflows/ci.yml/badge.svg)](https://github.com/alliecatowo/knowledge-doc/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/alliecatowo/knowledge-doc?include_prereleases)](https://github.com/alliecatowo/knowledge-doc/releases)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

Knowledge Doc maintains documentation on GitHub. Its AI editor reads guides alongside related pages and source code, finds instructions that disagree, and proposes a correction with the evidence attached. A versioned repository policy sets the schedule and which pages the app can edit. Maintainers review changes in pull requests.

**[Sign up with GitHub](https://knowledge-doc.alliecatowo.workers.dev/)** · [Read the docs](https://knowledge-doc.alliecatowo.workers.dev/docs/) · [Compare plans](https://knowledge-doc.alliecatowo.workers.dev/pricing) · [Download the CLI](https://github.com/alliecatowo/knowledge-doc/releases)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workspace-dark.png">
  <img src="docs/images/workspace-light.png" alt="The documentation map shows the pages, headings and related guides in an example repository." width="960">
</picture>

## Start with a repository

Sign in with GitHub and select the repository that holds your guides. Knowledge Doc reads the committed files and opens a review with the included model. Inspect the selected passages, then run the review. Free workspaces include one repository and 20 hosted AI reviews each month. [Connect a repository](https://knowledge-doc.alliecatowo.workers.dev/docs/connect) · [Models and credits](https://knowledge-doc.alliecatowo.workers.dev/docs/inference)

- **Reviews** holds completed reviews and their evidence. Open **New review** to check your guides, or select **Review this page** from a guide in the documentation map. A navigation review can flag a working link that takes readers to instructions for a different task.
- **Findings** in the workspace shows items across the repositories you can access. Open a citation to read its passage at the reviewed commit. A supported correction can become a draft pull request for a maintainer to review.
- **Documentation → Site → Create and deploy** builds a private site from the default branch. The installed GitHub App reads the guides and keeps the same URL current as changes merge. If there are no guides, the service can generate a starter from supported manifests and source declarations. [Host a documentation site](https://knowledge-doc.alliecatowo.workers.dev/docs/publications#create-and-deploy-a-site)
- **Settings → AI and scheduling** in a repository holds its default model, provider connection and schedule. You can also run a local review using an eligible ChatGPT plan. [Codex device sign-in](https://knowledge-doc.alliecatowo.workers.dev/docs/codex)

The hosted app is open for free evaluation. Production checkout is closed. [Release record](docs/release.md)

## Download the CLI

Download the CLI archive and its matching `.sha256` file from the same [GitHub prerelease](https://github.com/alliecatowo/knowledge-doc/releases). Commit and staged-file checks need Node.js 24.12 or later and Git. Working-tree checks and guarded local fixes also need Python 3.11 or later on macOS or Linux.

From the download directory, use the archive name shown on the release.

```sh
archive=doc-maintain-0.1.0-node24.tar.gz
shasum -a 256 -c "$archive.sha256" && tar -xzf "$archive"
CLI="$PWD/${archive%.tar.gz}/doc-maintain.mjs"
```

### Check your first change

In the same shell, go to the Git repository you want to check. Create its policy and edit the source and documentation paths to match your project. If a policy already exists, stage that file at its existing path.

```sh
cd /path/to/your/repository
node "$CLI" init --write
# Edit docs-maintenance.yaml to match your repository.
git add docs-maintenance.yaml
node "$CLI" config validate --head index
```

The staged policy can be validated even before the repository’s first commit. Commit it to establish the baseline. After staging your next code or documentation change, compare the index with the last commit.

```sh
node "$CLI" check --base HEAD --head index
```

The report identifies the affected passage, shows the supporting code, and records any limits on coverage. JSON, SARIF, guarded local fixes, Git hooks and stdio MCP are also available. The same policy controls protected files, scheduling and pull request rules in the hosted workspace. Open **Settings → Policy** in the repository to see the assessed version. [Configuration guide](docs/repository-configuration.md) · [Example policy](docs-maintenance.yaml) · [CLI and stdio MCP guide](docs/local-tools.md)

### Check pull requests on GitHub

Download `documentation-check.yml` from the release and commit it as `.github/workflows/documentation.yml` in your repository. The workflow pins the checker to the release commit and needs only read access. On a pull request, the job summary shows the evaluated commits, the repository policy, and the result. Application code and tests in the repository are read as text. [Release downloads](https://github.com/alliecatowo/knowledge-doc/releases) · [Action inputs and outputs](docs/local-tools.md#github-actions)

## Develop

Install [mise](https://mise.jdx.dev/) in a trusted source checkout. The sample creates two commits in a disposable repository. The second adds a required argument to a TypeScript function while the reference still shows its old signature.

```sh
mise install
mise run setup
fixtures/drift/create-repository.sh /tmp/doc-maintain-example
mise exec -- node packages/cli/src/main.ts check --root /tmp/doc-maintain-example --base HEAD^ --head HEAD
```

```sh
mise run dev     # Vite on 127.0.0.1:5173; local Worker on 127.0.0.1:8787
mise run check   # lint, type checking, behavioral tests and production build
```

Install the Playwright Chromium binary before the first browser test using `mise exec -- pnpm --filter @docmaint/web exec playwright install chromium`. Local database operations use Wrangler's local storage. GitHub callbacks require registered App credentials. The fixture, local Git checks and stdio MCP server run without a hosted account.

| Directory | Responsibility |
| --- | --- |
| `packages/engine` | Portable repository policy, syntax-aware evidence, proposals and validation |
| `packages/cli`, `packages/mcp` | Local Git snapshots, guarded file changes and agent access |
| `apps/api` | Hono Worker, GitHub integration, D1 migrations, billing and jobs |
| `apps/web` | React dashboard, onboarding and public pricing |
| `contracts` | Public API, report and policy contracts. Coverage evolves by milestone. |
| `actions`, `fixtures` | CI integration and reproducible synthetic examples |

[Hosted workflows](docs/hosted-workflows.md) · [Deployment and self-hosting](docs/operations.md) · [Stripe setup and release controls](docs/billing.md) · [Data handling](https://knowledge-doc.alliecatowo.workers.dev/data-handling.html) · [Security reporting](SECURITY.md) · [Apache-2.0 license](LICENSE)

## License

Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for attribution.
