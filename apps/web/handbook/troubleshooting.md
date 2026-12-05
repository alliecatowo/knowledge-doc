# Troubleshooting

## My repository is missing

Check which GitHub account you used, then inspect the GitHub App's selected repositories. If an organization administrator approved the app after your first attempt, return to the workspace and refresh the installation list.

## My guide is missing from the outline

Confirm the assessment's commit and check the included Markdown paths in **Policy**. A VitePress deployment can publish generated pages that have no corresponding Markdown file. Compare the generated page with its checked-in content source and include that directory in the policy.

## My policy does not validate

Keep one policy file at a supported location. Check the highlighted field name, value type and indentation. Run `doc-maintain config validate` on the working tree before committing. Compare the effective policy for the revision the app actually assessed.

## An AI review is unavailable

Check **Usage**, the model available under your plan and the inference setting in the repository policy. Refresh an expired assessment. For a provider key, verify the credential and the repository grant. An interrupted model request can require reconciliation before the same work runs again.

## A proposal is stale

Another commit may have changed the expected revision or file. Start a fresh assessment against the current branch. Review the new diff before authorizing publication.

## Get help

For a reproducible product issue, [contact the maintainers](https://github.com/alliecatowo/knowledge-doc/issues) with public or synthetic material. For sensitive reports, use [private security reporting](https://github.com/alliecatowo/knowledge-doc/security/advisories/new).
