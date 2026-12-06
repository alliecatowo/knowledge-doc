# Local evaluation and agent setup

The downloadable CLI includes the local engine and stdio MCP server. Install Node 24.12 or later and Git. Working-tree reads and protected writes also require Python 3.11 or later on macOS or Linux. Commit and index comparisons use Git directly.

To review guides in your checkout, use [Codex device sign-in](https://knowledge-doc.alliecatowo.workers.dev/docs/codex) or a [compatible model endpoint](https://knowledge-doc.alliecatowo.workers.dev/docs/local-provider). The archive includes both guides under `reference/apps/web/handbook/`.

## Download and run

Download the archive and matching `.sha256` file from the same release. In the downloads directory, verify the checksum before extracting. For a versioned prerelease archive, substitute its exact filename in these commands. [GitHub releases](https://github.com/alliecatowo/knowledge-doc/releases)

```sh
shasum -a 256 -c doc-maintain-0.1.0-node24.tar.gz.sha256
tar -xzf doc-maintain-0.1.0-node24.tar.gz
node ./doc-maintain-0.1.0-node24/doc-maintain.mjs check --root /path/to/your/repository --base HEAD^ --head HEAD
```

Keep `secure-files.py` beside the executable. To run the stdio server use the same Node and `doc-maintain.mjs` paths with `mcp serve --root /path/to/your/repository --project local`. The archive contains the project license and bundled third-party notices.

## Run from a source checkout

Install the repository's mise tools and run these commands from a trusted checkout of this application. Release maintainers can build the distributable with `mise x -- python3 scripts/build-cli-release.py`. It writes the archive and checksum to `.local/release/`. The `--out` flag selects another destination. Rebuild from the same checkout and frozen dependencies to reproduce the SHA-256.

```sh
mise install
mise run setup
export DOC_MAINTAIN_CLI="$PWD/packages/cli/src/main.ts"
fixtures/drift/create-repository.sh /tmp/doc-maintain-example
mise x -- node "$DOC_MAINTAIN_CLI" check --root /tmp/doc-maintain-example --base HEAD^ --head HEAD
```

The two-commit fixture adds a required token argument. Its reference guide still shows the previous signature. The check reports the exact document line and a finding ID. To inspect evidence, save and apply its proposed correction, use the ID and full head SHA from the commands below.

```sh
project=/tmp/doc-maintain-example
run_cli() { mise x -- node "$DOC_MAINTAIN_CLI" "$@" --root "$project"; }
run_cli check --format json > /tmp/doc-maintain-evaluation.json
finding=$(jq -r '.finding_ids[0]' /tmp/doc-maintain-evaluation.json)
head=$(jq -r '.head_sha' /tmp/doc-maintain-evaluation.json)
run_cli explain "$finding"
run_cli suggest --finding "$finding" --out /tmp/doc-maintain-proposal.json
run_cli apply --proposal /tmp/doc-maintain-proposal.json --expected-head "$head"
run_cli check --base HEAD^ --head worktree
git -C "$project" diff
```

`apply` reconstructs one exact candidate and checks the current HEAD, snapshot, policy digest and preimage. It leaves the change in the working tree. The output names a recovery file beside the edited document. This retains the displaced inode if another editor still has the file open. Remove that copy after inspecting the diff. Discarded or old proposals must be regenerated. JSON files saved with `--out` use exclusive creation and owner-only file permissions.

## Policy and coverage

The [repository configuration guide](repository-configuration.md) includes a complete example and the review workflow. `init` prints the default policy as YAML. `init --write` creates `docs-maintenance.yaml` in the selected root. The engine accepts a single policy at the root or in `.github/`, validated against the shared configuration schema. Local comparisons load it from the merge base. Policy changes in an unmerged head cannot grant themselves write permission.

| Input | Evaluated facts |
| --- | --- |
| TypeScript and JavaScript | A top-level, directly exported named function with a single-line declaration. Inline reference text explicitly labeled as the current signature. |
| Python | Top-level public function declarations with a single-line signature. A direct typed argument/return change can invalidate a guide. |
| OpenAPI 3.0/3.1 JSON or YAML | An HTTP method and path belong to a single stable operationId in both versions. Acknowledged document forms include `` Operation: `GET /accounts/{id}`. `` |
| Package manifests | A labeled npm script command whose unique replacement runs the same checked-in script body. Supported aliases remain valid. |
| Node command-line options | A current guide shows how to invoke a package binary. A strict literal `node:util` option registry, the same local value binding, and a matching checked-in usage test at both revisions can verify a renamed long option. [Supported command and guide forms](engine-evidence.md) |
| GraphQL SDL | Object and interface fields with qualified names, argument names/types, lists and nullability. Example claim format is `` Field: `Query.account(id: ID!): Account`. `` |
| Markdown and static MDX | Inline code spans and inline relative link destinations parsed as syntax. A unique byte-identical move can repair the link with a one-line patch. |
| ADRs, historical and generated docs | Decision edits are protected. Generated references may flag a changed declaration and ask the owner to regenerate. Historical, ambiguous, operational and policy text receive no automatic prose patch. |

The rule for signatures expects a standalone line such as `` Declared signature: `createClient(endpoint: string): Client`. `` Recognized current claims get old and new declarations as evidence. Formatting, arbitrary counterexamples and free-form prose do not establish an interface claim. The link check uses committed source and asset paths. A VitePress configuration lets it recognize extensionless pages, HTML aliases, directory indexes and files under the site’s public directory. It reports a missing relative file only with a complete inventory. A URL that may come from a rewrite or a generated route stays unverified. Historical and release-scoped guides are outside current-revision checks. Fragment matching, rendered MDX, external URLs, transitive imports, arbitrary CLI option registries, response-body schemas and runtime implementation behavior are outside those checks. Coverage represents completion of configured supported checks. An unchanged or unrecognized claim is not evidence that every sentence in the repository is accurate.

The CLI reads Git objects directly without running repository code. Opaque or oversized files, dynamic MDX, dynamic exports, unsupported required changes, ambiguous GraphQL definitions, unresolved OpenAPI path references and partial inventory produce visible limitations. Deterministic local and stdio checks perform no network requests. Approved snapshot baselines and owner waiver reconciliation return incomplete until supported. Existing missing links under merge-base scope are excluded from new-debt gating.

`check --format json` emits the canonical evaluation report. `--format sarif` emits SARIF 2.1.0. Status codes are 0 for pass or warning, 1 for a verified gate failure, 2 for an invalid invocation or execution error, and 3 for incomplete required scope. A known failure remains exit 1 when additional coverage is incomplete.

## Optional local provider review

Commit the following block alongside your repository's `docs` and `source` settings before assessing a change. The local adapter reads the policy from the comparison's trusted merge base. An uncommitted policy or a new policy in the proposed change cannot authorize a request.

```yaml
inference:
  enabled: true
  profile_ref: openai-reference-review-v1
  credential_ref: local-default
  fallback: false
  max_cost_usd_per_run: 0.01
  max_units_per_run: 1
```

For the local process, choose `local-default` or omit `credential_ref`. The operator grant pins the actual local key. To designate a hosted workspace credential, use `workspace-default` or the approved hosted credential ID and complete the hosted repository-consent flow. Switching execution environments requires the corresponding policy and consent. An enabled policy alone grants no permission to send source.

A maintainer can send the three declarations from a supported reference finding to the pinned OpenAI profile. Preview the exact submitted strings and current financial disclosure before creating an authorization. Supply the OpenAI credential through the environment variable `DOC_MAINTAIN_OPENAI_KEY` in the local process. The state store sits outside the repository. The grant expires after 24 hours and binds one evaluation, finding, credential and budget.

```sh
run_cli consent --finding "$finding" --budget-usd 0.01
run_cli consent --finding "$finding" --budget-usd 0.01 --write --accept-disclosure "$disclosure_digest"
run_cli check --semantic --provider openai-reference-review-v1 --finding "$finding" --budget-usd 0.01 --egress-grant "$grant_id"
run_cli consent --grant-status "$grant_id"
run_cli consent --revoke "$grant_id"
```

Use the disclosure digest and grant ID printed by the first two commands. The adapter caps one request at 3,648 microUSD and reserves the quoted ceiling before transmission. The project and evaluation share one cumulative dollar and unit limit across findings, grants and credential versions. An uncompleted dispatch holds the full ceiling and one unit. A settled request retains its actual charge and one unit, including after revocation. A rejected preflight releases its reservation. The stdio server accepts the same operator-supplied grant through `--egress-grant` when started with the key in its environment. The browser checker performs its evaluation locally.

## Stdio MCP

The v2 official MCP server SDK implements stdio discovery. Start with a process explicitly confined to a Git top-level directory. Use an absolute installed Node 24 executable and CLI path in the client configuration.

```json
{
  "mcpServers": {
    "docs": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/packages/cli/src/main.ts", "mcp", "serve", "--root", "/absolute/path/to/project", "--project", "local"]
    }
  }
}
```

Use `doc_inspect`, `doc_check`, `doc_explain`, `doc_propose` and `doc_get_job` with the configured project ID. `doc_review` returns an incomplete job when the requested provider is unavailable. Cached evaluations and idempotent job receipts stay scoped to the running process. A restarted server requires a fresh evaluation. The client supplies a new idempotency key when it changes an operation's arguments.

To authorize a specific reviewed local patch, the process owner may supply its digest in `--allow-proposal` and a random identifier via `DOC_MAINTAIN_WRITE_GRANT`. The client must reference both in `doc_apply`. The process rechecks the project root and regenerates the exact proposal before applying it. Write tools are absent in the normal read-only setup. The stdio service has no remote publication capability.

## Hooks and CI

The optional scripts in `examples/hooks` call a trusted `doc-maintain` executable on PATH. Install the scripts in your existing hook manager only when desired. A wrapper can invoke the absolute Node and CLI paths above. Pre-commit reads the staged index. Pre-push reads every branch update Git supplies on stdin, skips deletions and checks immutable local tips. Set `DOC_MAINTAIN_PUSH_BASE` to a locally available trusted ref for new branches. Missing bases need an explicit fetch or a new comparison chosen by the maintainer.

### GitHub Actions

Download `documentation-check.yml` from the release and commit it as `.github/workflows/documentation.yml`. The workflow pins both actions to full commit SHAs. An identical copy is included in the CLI archive. [Release downloads](https://github.com/alliecatowo/knowledge-doc/releases)

Copy this workflow into the repository you want to check. Replace `REVIEWED_FULL_SHA` with the full commit SHA of the Knowledge Doc release you reviewed. GitHub downloads the checker separately from the customer checkout. Dependency installation runs in that trusted action directory with a frozen lockfile and lifecycle scripts disabled. Give the job read-only repository access. [Published releases](https://github.com/alliecatowo/knowledge-doc/releases)

```yaml
name: Documentation
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  documentation:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803
        with:
          fetch-depth: 0
          persist-credentials: false
      - id: docs
        uses: alliecatowo/knowledge-doc/actions/documentation-check@REVIEWED_FULL_SHA
```

On a pull request, the Action compares the merge base with the actual contributor head, including a fork's head, and reads the current target commit's policy. GitHub's synthetic test merge can remain checked out. On a push it compares the exact `before` and `after` objects and reads the policy at `before`. A merge-group event uses its base and head. The runner needs local commit history for both endpoints and the PR merge base. An inaccessible force-push parent or absent history produces an error. [GitHub event reference](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)

For a manual workflow or a new branch with an all-zero `before`, supply the trusted full commit SHA with `base` and the revision to evaluate with `head`. A branch deletion has no head to assess. For a checkout under a workspace subdirectory, set `path` to that directory. Use a pinned external Action in read-only `pull_request` jobs. Executing `uses: ./actions/documentation-check` from a contributor checkout gives that contributor control of the checker.

The Action honors the committed `docs-maintenance.yaml` policy and the other supported policy paths. The job summary shows the governing path or built-in defaults, policy digest, coverage, finding counts by rule and severity, and verified revisions. The check step prints a single JSON summary with the same fields. Source excerpts, finding paths and repository-defined messages stay out of both summaries. The runner-local canonical report can include repository paths in coverage limitations.

| Output | Value |
| --- | --- |
| `report` | Private runner-local path to the canonical evaluation JSON |
| `status` | `pass`, `warn`, `fail`, `error` or `incomplete` |
| `exit-code` | 0 for pass or warn, 1 for a failing gate, 2 for an evaluation error, 3 for incomplete coverage |
| `finding-count` | Number of findings in the evaluated comparison |
| `policy-digest` | SHA-256 of the effective policy when evaluation resolves it |

The original gate exit code determines the step outcome. Later steps that need the report on failing or incomplete runs can use `if: always()` and inspect `steps.docs.outputs.report`.

## Bootstrap and source documentation

`bootstrap` previews a six-file Zola scaffold with private local preview as its base URL, a getting-started guide, and a checked-in public declaration reference. Policy can supply an audience and reader tasks. Tasks with matching guide headings point to the repository file. Unresolved tasks request the maintainer's procedure. `bootstrap --write` creates the whole site in a new directory with an exclusive rename on macOS or Linux. It preserves existing site content even when an untracked directory is present. Publication requires a distinct decision.

```sh
run_cli bootstrap --write
mise x github:getzola/zola@0.23.6 -- zola --root "$project/site" build
```

`source-docs` returns patch previews when owner-approved source documentation is enabled. The bounded rule adds a documented failure for one directly observed, simple numeric guard in an exported JS/TS or public Python function with an existing doc comment/docstring. It abstains on async, nested/caught or unknown propagation. Candidate edits must preserve all bytes outside the exact existing comment or docstring, reparse successfully, and preserve directives. Typed or custom JSDoc may make a symbol ineligible. A Python docstring change updates its runtime `__doc__`. The maintainer reviews the preview or an eligible hosted source-doc PR.

The parsers and fixtures are ordinary versioned source files. The executable contract tests use Git's object database and an actual stdio subprocess. [Lezer](https://lezer.codemirror.net/docs/guide/) · [OpenAPI 3.1](https://spec.openapis.org/oas/v3.1.1.html) · [GraphQL.js language API](https://www.graphql-js.org/api-v16/language/) · [Git cat-file](https://git-scm.com/docs/git-cat-file) · [MCP TypeScript server SDK](https://github.com/modelcontextprotocol/typescript-sdk) · [Zola](https://www.getzola.org/documentation/getting-started/overview/)
