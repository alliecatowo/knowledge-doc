# Configure repository policy

Commit a single `docs-maintenance.yaml` at the root or in `.github/`. The same parser reads it in the hosted workspace, CLI and CI. The YAML file is reviewable alongside the documentation it governs.

## Set the document scope

For a VitePress publication in `website/`, a small starting policy looks like this:

```yaml
schema_version: "1"
docs:
  include: ["website/**/*.md"]
  protected: ["website/decisions/**"]
source:
  include: ["src/**"]
  exclude: ["src/generated/**"]
```

## Validate before merging

Open **Policy** in the repository to see the effective settings. Use the editor's validation when changing YAML. The reported field and location tell you where to repair an unknown key, wrong type or disallowed value.

The CLI can validate the same file on your machine:

```sh
doc-maintain config validate
doc-maintain config show --head HEAD
```

Use `doc-maintain init --write` to create a starter with an editor schema hint. If validation finds several supported filenames, keep one authoritative copy. A pull request uses its trusted base policy while the proposed new policy is under review.

<a href="/schemas/docs-maintenance.schema.json">Download the JSON Schema</a> · [Configuration reference](https://github.com/alliecatowo/knowledge-doc/blob/main/docs/repository-configuration.md)
