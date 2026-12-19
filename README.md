# Knowledge Doc

[![CI](https://github.com/alliecatowo/knowledge-doc/actions/workflows/ci.yml/badge.svg)](https://github.com/alliecatowo/knowledge-doc/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/alliecatowo/knowledge-doc?include_prereleases)](https://github.com/alliecatowo/knowledge-doc/releases)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

Knowledge Doc maintains documentation on GitHub. Its engine and AI editor read guides alongside related pages and source code, flag instructions that disagree, and propose corrections with the supporting evidence attached. A versioned repository policy (`docs-maintenance.yaml`) sets the schedule, protected files, and pull request limits—and maintainers review every change in pull requests.

**[Sign up with GitHub](https://knowledge-doc.alliecatowo.workers.dev/)** · [Read the docs](https://knowledge-doc.alliecatowo.workers.dev/docs/) · [Compare plans](https://knowledge-doc.alliecatowo.workers.dev/pricing) · [Download the CLI](https://github.com/alliecatowo/knowledge-doc/releases)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workspace-dark.png">
  <img src="docs/images/workspace-light.png" alt="The documentation map shows the pages, headings and related guides in an example repository." width="960">
</picture>

## Features

- **Syntax-aware drift detection**: Compares Git revisions across TypeScript/JavaScript exports, Python functions, OpenAPI 3.0/3.1 specs, GraphQL SDL, package scripts, `node:util` CLI options, and Markdown/static MDX links without executing repository code.
- **Evidence-backed findings & guarded patches**: Every finding links exact document lines to source revisions. `suggest` and `apply` verify the `HEAD` commit, snapshot, policy digest, and file preimage while keeping a recovery backup beside the edited file.
- **Hosted GitHub App & workspace**: Review documentation maps, run on-demand or scheduled reviews, open draft `docbot/` pull requests under an approved policy digest, publish a private documentation site, or enable advisory PR checks and a repository status issue.
- **Local CLI, CI & stdio MCP**: Run deterministic checks offline via `doc-maintain`, enforce checks on pull requests with the pinned GitHub Action (`actions/documentation-check`), hook into pre-commit/pre-push (`examples/hooks`), or expose `doc_inspect`, `doc_check`, `doc_explain`, `doc_propose`, `doc_get_job`, `doc_review`, and gated `doc_apply` over stdio MCP.
- **Flexible AI review**: Use the included hosted model, Codex device sign-in (`codex login` / `codex review`), or a compatible OpenAI endpoint with explicit disclosure previews and per-run budget grants (`consent`).

## Quickstart

### 1. Hosted workspace

Sign in with GitHub and select the repository that holds your guides. Knowledge Doc reads the committed files and opens a review with the included model. Inspect the selected passages, then run the review. Free workspaces include one repository and 20 hosted AI reviews each month. [Connect a repository](https://knowledge-doc.alliecatowo.workers.dev/docs/connect) · [Models and credits](https://knowledge-doc.alliecatowo.workers.dev/docs/inference)

- **Reviews** holds completed reviews and their evidence. Open **New review** to check your guides, or select **Review this page** from a guide in the documentation map. A navigation review can flag a working link that takes readers to instructions for a different task.
- **Findings** in the workspace shows items across the repositories you can access. Open a citation to read its passage at the reviewed commit. A supported correction can become a draft pull request for a maintainer to review.
- **Documentation → Site → Create and deploy** builds a private site from the default branch. The installed GitHub App reads the guides and keeps the same URL current as changes merge. If there are no guides, the service can generate a starter from supported manifests and source declarations. [Host a documentation site](https://knowledge-doc.alliecatowo.workers.dev/docs/publications#create-and-deploy-a-site)
- **Settings → AI and scheduling** in a repository holds its default model, provider connection and schedule. You can also run a local review using an eligible ChatGPT plan. [Codex device sign-in](https://knowledge-doc.alliecatowo.workers.dev/docs/codex)

The hosted app is open for free evaluation. Production checkout is closed. [Release record](docs/release.md)

### 2. Local CLI

Download the CLI archive and its matching `.sha256` file from the same [GitHub prerelease](https://github.com/alliecatowo/knowledge-doc/releases). Commit and staged-file checks need Node.js 24.12 or later and Git. Working-tree checks and guarded local fixes also need Python 3.11 or later on macOS or Linux.

From the download directory, use the archive name shown on the release:

```sh
archive=doc-maintain-0.1.0-node24.tar.gz
shasum -a 256 -c "$archive.sha256" && tar -xzf "$archive"
CLI="$PWD/${archive%.tar.gz}/doc-maintain.mjs"
```

Create a policy in your repository, stage it, validate it against the schema, and compare staged changes against `HEAD`:

```sh
cd /path/to/your/repository
node "$CLI" init --write
# Edit docs-maintenance.yaml to match your repository.
git add docs-maintenance.yaml
node "$CLI" config validate --head index

# After staging your next code or documentation change:
node "$CLI" check --base HEAD --head index
```

![Knowledge Doc CLI check and explain output showing verified signature drift between source code and documentation](docs/images/cli-check.webp)

The report identifies the affected passage, shows the supporting code, and records any limits on coverage. JSON (`--format json`), SARIF 2.1.0 (`--format sarif`), guarded local fixes (`suggest` / `apply`), Git hooks (`examples/hooks`), and stdio MCP (`mcp serve`) are also available. The same policy controls protected files, scheduling, and pull request rules in the hosted workspace—open **Settings → Policy** in the repository to see the assessed version. [Configuration guide](docs/repository-configuration.md) · [Example policy](docs-maintenance.yaml) · [CLI and stdio MCP guide](docs/local-tools.md)

### 3. Check pull requests on GitHub

Download `documentation-check.yml` from the release and commit it as `.github/workflows/documentation.yml` in your repository. The workflow pins the checker to the release commit and needs only read access. On a pull request, the job summary shows the evaluated commits, the repository policy, and the result. Application code and tests in the repository are read as text. [Release downloads](https://github.com/alliecatowo/knowledge-doc/releases) · [Action inputs and outputs](docs/local-tools.md#github-actions)

## Architecture

Knowledge Doc shares a single portable evaluation engine across local developer workflows, CI, MCP agents, and the Cloudflare Workers hosted platform:

```text
  Git repo / index / worktree                  GitHub App & Webhooks
               │                                          │
               ▼                                          ▼
  ┌─────────────────────────┐              ┌──────────────────────────────┐
  │ packages/cli & mcp      │              │ apps/api (Hono Worker)       │
  │ Local checks, guarded   │              │ Better Auth, D1 (Drizzle),   │
  │ apply, Codex & stdio MCP│              │ Queues, R2, draft PR writer  │
  └────────────┬────────────┘              └──────────────┬───────────────┘
               │                                          │
               └──────────────────┬───────────────────────┘
                                  ▼
                 ┌─────────────────────────────────┐
                 │ packages/engine                 │
                 │ Policy validation, syntax-aware │
                 │ evidence, drift rules & patches │
                 └─────────────────────────────────┘
                                  ▲
                                  │
                 ┌────────────────┴────────────────┐
                 │ apps/web (React + Vite +        │
                 │ VitePress handbook)             │
                 └─────────────────────────────────┘
```

| Directory | Responsibility |
| --- | --- |
| `packages/engine` | Portable repository policy, syntax-aware evidence, proposals and validation |
| `packages/cli`, `packages/mcp` | Local Git snapshots, guarded file changes, Codex/provider review, and stdio MCP server |
| `apps/api` | Hono Worker, GitHub App integration, Better Auth, D1 migrations, Queues, R2, and billing |
| `apps/web` | React dashboard, onboarding, public pricing, and VitePress handbook |
| `contracts` | Public OpenAPI, report, and `docs-maintenance.yaml` policy JSON schemas |
| `actions`, `fixtures` | Pinned GitHub Action (`documentation-check`) and reproducible drift fixtures |

[Hosted workflows](docs/hosted-workflows.md) · [Deployment and self-hosting](docs/operations.md) · [Stripe setup and release controls](docs/billing.md) · [Data handling](https://knowledge-doc.alliecatowo.workers.dev/data-handling.html) · [Security reporting](SECURITY.md)

## Develop

Install [mise](https://mise.jdx.dev/) in a trusted source checkout. The drift fixture creates two commits in a disposable repository where the second adds a required argument to a TypeScript function while its reference doc still shows the old signature.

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

## License

Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for attribution.
