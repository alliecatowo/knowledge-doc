# Configure a repository

Commit one `docs-maintenance.yaml` to the default branch. Its Git history records who changed the rules and when. CLI checks, CI, the hosted GitHub App, and stdio MCP use the shared policy reader. A repository without a file starts with conservative source and document defaults. This project's [own policy](../docs-maintenance.yaml) covers its packages and protects its release and billing documentation.

From a Git repository with the CLI installed:

```sh
doc-maintain init --write
doc-maintain config validate
git add docs-maintenance.yaml
```

The generated YAML includes an editor schema hint. The schema is also checked into this release. `init` prints the starter instead of writing it. Existing policy files are preserved. [Schema](../contracts/docs-maintenance.schema.json)

A small SDK might use this policy:

```yaml
schema_version: "1"
docs:
  include: [README.md, "docs/**/*.md"]
  protected: ["docs/decisions/**"]
source:
  include: ["src/**"]
  exclude: ["src/generated/**"]
pull_requests:
  maintenance: true
  review: false
  draft: true
  max_files: 3
  max_changed_lines: 80
schedule:
  enabled: true
  cron: "0 9 * * 1"
  timezone: UTC
inference:
  enabled: false
```

This checks the SDK's source against its README and guides. The specified cron requests Mondays at 09:00 UTC. Hosted runs also observe the workspace's minimum interval. The repository owner separately authorizes recurring writes for the assessed policy. An approved policy still requires current GitHub access.

## Review a change before it takes effect

Use `doc-maintain config validate` to check a proposed edit in your working tree. Use `doc-maintain config show --head HEAD` for the committed version or `--head index` to inspect what will be committed. `--format json` reports the chosen path, normalized configuration and policy digest. A pull request is evaluated against its trusted base policy. A change that expands write scope requires fresh owner approval.

The loader recognizes `docs-maintenance.yaml`, `docs-maintenance.yml`, or `docs-maintenance.json`, in the root or under `.github/`. Keep exactly one file across those locations. Ambiguous policies and invalid configurations stop evaluation. The loader accepts local data and performs no network requests to evaluate a policy. Inline secrets and remote configuration imports are outside the schema.

The hosted repository's **Policy** view shows the assessed configuration. File changes proposed there are reviewed in GitHub. Workspace roles, billing, provider credentials, outbound processing consent and incident controls remain server decisions. Checking a policy into Git grants none of those permissions. See the [supported settings](policy-coverage.md) for the implemented scope of individual schema fields.
