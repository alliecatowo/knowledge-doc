# Deterministic engine evidence

## Reproduce

```sh
mise x -- pnpm -r --filter @doc-maintain/cli... typecheck
mise x -- pnpm -r --filter @doc-maintain/cli... test
mise x -- pnpm --filter @doc-maintain/engine benchmark
mise x -- node packages/engine/test/sample.ts
```

The sample's base commit is `cf1972fa0e517cc82300105626e45e97695d689c`. Its head is `310450b47a84d2a4be9fb9b389650c621679d11b`. Recreate both with `fixtures/drift/create-repository.sh <new-directory>`. Git supplies the real blob IDs. Staged and working-tree evidence instead carries a content digest, snapshot digest and origin. The checked-in report is reproducible.

## Measurements

The December 4, 2026 local run used Node 24.22.2 on arm64 macOS. The engine behavior and CLI/stdio integration suites passed, including local authorization, provider failure and state-recovery cases. The composite Action's evaluation step was also run against the two-commit Git fixture. It recorded one warning and a JSON report. The CLI tests start fresh Git repositories, exercise actual index/worktree reads and run the MCP commands over stdio. The contract test validates canonical report JSON with draft-2020-12 JSON Schema. An actual Zola 0.23.6 build of the generated site produced index, getting-started and reference pages.

The timing suite alternates six small synthetic repository pairs twenty times each. Every pair produced its expected finding count in 120 evaluations. An observed run had median 0.41 ms and p95 1.39 ms in the already-loaded engine process. Startup, Git traversal, network and storage costs have different denominators. Rerun the benchmark for measurements on the target machine. This suite has no independently labeled holdout or production precision estimate.

## Scope of the handoff scenarios

| Scenarios | Executable evidence or remaining work |
| --- | --- |
| DQ001, DQ002 | The `cli.option` adapter checks a single-package Node ESM binary declared in root `package.json`. A literal strict `node:util` `parseArgs` registry, the same local value binding, and a colocated Node usage test must corroborate one renamed long option. A preserved old spelling stays quiet. Dynamic options, ambiguous replacements and missing test evidence abstain. |
| DQ003, DQ004, DQ006 | Stable public signatures remain quiet. A change in implementation does not rewrite accepted ADRs or old release entries. |
| DQ005, DQ008, DQ017 | Decision conflict, business motive and response-schema versus runtime implementation require authority reasoning beyond these adapters. |
| DQ007 | Generated references detect exact contract drift, preserve source ownership and request regeneration. Pinned execution of a generator recipe remains open. |
| DQ009 | Trusted version-scoped sections block edits. A full cross-version schema graph remains open. |
| DQ010, DQ011, DQ018 | Dynamic exports and MDX are incomplete. Repository instructions remain data. External links are never fetched by deterministic checks. |
| DQ012, DQ032 | The local gate loads base policy and refuses protected edits. Approved snapshot baseline reconciliation remains open. |
| DQ013, DQ019 | Hosted dismissal and GitHub effect reconciliation belong to the service tests. The engine alone cannot verify those behavior paths. |
| DQ014 | The local adapter rejects stale HEADs or edited preimages and preserves the intervening text. |
| DQ015 | Missing evidence, bounded inputs and unavailable semantic work stay incomplete. The engine benchmark performs zero model work. |
| DQ016, DQ020 | An exact unique content-preserving move can repair an inline relative link. Ambiguous targets and historical evidence links receive no patch. |
| DQ021, DQ022, DQ024–026, DQ028 | An opted-in positive guard generates a narrowly scoped source-doc suggestion. Already documented cases and caught errors receive no suggestion. Tests reject executable, directive or type-bearing comment changes. |
| DQ023, DQ027, DQ034 | Unknown propagation and async methods currently abstain. Positive async error descriptions and calibrated semantic advice remain open. |
| DQ029, DQ031, DQ033 | Unsupported required work produces incomplete, a verified required public contract violation fails, and invalid policy/unresolved execution returns an error report. |
| DQ030 | The merge-base ratchet suppresses unchanged missing-link debt. Separately approved, expiring baseline records remain open. |

The CLI adapter reads direct `Run` or `Command:` examples in current handwritten Markdown. It requires direct literal `execFileSync(process.execPath, ['src/cli.mjs', '--flag', 'value'])` usage in the adjacent `.test.mjs` file at both revisions. Each offered edit is rechecked through the complete deterministic engine. Static checks cover the documented subset of Node and npm, with no execution of repository code. [Node argument parsing](https://nodejs.org/api/util.html#utilparseargsconfig) · [npm binary entries](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#bin)

Additional tests cover YAML/JSON policy ambiguity, path traversal, case aliases, symlinks, ambiguous GraphQL declarations, OpenAPI path references, type nullability, literal counterexamples, no-clobber Zola export, staged versus working-tree inputs, checkout drift, pre-push deletion/new-branch behavior, duplicate MCP requests and read-only capability discovery. The stdio protocol tests cover both a 2026-07-28 per-request discovery exchange and a legacy 2025-11-25 client.
