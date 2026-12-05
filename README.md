# Knowledge Doc

[![CI](https://github.com/alliecatowo/knowledge-doc/actions/workflows/ci.yml/badge.svg)](https://github.com/alliecatowo/knowledge-doc/actions/workflows/ci.yml)

Knowledge Doc helps maintainers find the documentation that needs to change with a public interface. A report points to the source and the affected passage, explains the discrepancy, and proposes a small correction when the evidence supports one.

**[Check your own example in the browser](https://knowledge-doc.alliecatowo.workers.dev/check)** · [Open a hosted workspace](https://knowledge-doc.alliecatowo.workers.dev/workspace) · [Explore a sample assessment](https://knowledge-doc.alliecatowo.workers.dev/sample)

Paste an old function signature, its replacement, and a Markdown guide into the browser checker. The shared engine runs on your device. Try adding a required parameter, then apply the suggested guide revision and check again. Unsupported inputs produce an explicit coverage limitation.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workspace-dark.png">
  <img src="docs/images/workspace-light.png" alt="The workspace lists a synthetic repository in preview and its recent GitHub activity." width="960">
</picture>

## Use the CLI

Install [mise](https://mise.jdx.dev/), then run these commands in a trusted clone.

```sh
mise install
mise run setup
fixtures/drift/create-repository.sh /tmp/doc-maintain-example
mise exec -- node packages/cli/src/main.ts check --root /tmp/doc-maintain-example --base HEAD^ --head HEAD
```

The fixture contains two real commits. The second changes a TypeScript function's public arguments while the reference still shows the original call. The CLI also supports staged and worktree changes, JSON reports, SARIF, guarded local fixes, opt-in hooks, and stdio MCP. See [CLI and agent setup](docs/local-tools.md).

## Configure it in Git

Commit `docs-maintenance.yaml` to the repository you want to check. It defines source and documentation paths, protected files, scheduling and pull request rules. Run `doc-maintain init --write` to create it and `doc-maintain config validate` before submitting a change. Use the **Policy** tab to inspect the assessed version. [Configuration guide](docs/repository-configuration.md) · [This repository's policy](docs-maintenance.yaml)

## Hosted workflow

1. Sign in with GitHub, choose the workspace and install the App on selected repositories.
2. Select a repository to assess. The service reads immutable GitHub objects, applies the policy, and records coverage.
3. Inspect evidence and the proposed patch. A repository administrator can approve maintenance after the first assessment. Every external edit goes through a reviewable pull request.
4. Use workspace settings for grants, budgets, exports and deletion. Stripe-hosted Checkout and the customer portal operate separately from repository access.

Production sales are closed. The initial deployment is available for evaluation. See the [release record](docs/release.md) for evidence, available categories, and outstanding release gates.

## Develop

```sh
mise run dev     # Vite on 127.0.0.1:5173; local Worker on 127.0.0.1:8787
mise run check   # lint, type checking, behavioral tests and production build
```

Install the Playwright Chromium binary before the first browser test using `mise exec -- pnpm --filter @docmaint/web exec playwright install chromium`. Local database operations use Wrangler's local storage. GitHub callbacks require registered App credentials. The browser checker, fixture, CLI and stdio MCP work without a hosted account.

| Directory | Responsibility |
| --- | --- |
| `packages/engine` | Portable repository policy, syntax-aware evidence, proposals and validation |
| `packages/cli`, `packages/mcp` | Local Git snapshots, guarded file changes and agent access |
| `apps/api` | Hono Worker, GitHub integration, D1 migrations, billing and jobs |
| `apps/web` | React dashboard, onboarding, pricing and local checker |
| `contracts` | Public API, report and policy contracts. Coverage evolves by milestone. |
| `actions`, `fixtures` | CI integration and reproducible synthetic examples |

[Hosted workflows](docs/hosted-workflows.md) · [Deployment and self-hosting](docs/operations.md) · [Stripe setup and release controls](docs/billing.md) · [Data handling](https://knowledge-doc.alliecatowo.workers.dev/data-handling.html) · [Security reporting](SECURITY.md) · [Apache-2.0 license](LICENSE)
