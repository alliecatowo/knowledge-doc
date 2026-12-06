# Use your ChatGPT plan for local reviews

The Knowledge Doc CLI starts a dedicated local Codex app server and connects it to your OpenAI account with a device code. Use an eligible ChatGPT plan or available ChatGPT credits to review a guide or a supported public API signature finding. The Codex session stays on your computer. OpenAI processes the excerpts you approve. Local reviews use zero hosted workspace credits. [Manage ChatGPT usage](https://chatgpt.com/settings/usage).

## Connect Codex

Use Node 24.12 or later and [OpenAI Codex CLI](https://learn.chatgpt.com/docs/cli) version `0.163.0` on macOS or Linux.

Download the standalone Node CLI archive and its matching checksum from [Knowledge Doc preview 6](https://github.com/alliecatowo/knowledge-doc/releases/tag/v0.1.0-preview.6). Verify the checksum, extract the archive, and point `KNOWLEDGE_DOC_CLI` at its executable.

In ChatGPT security settings, enable device code login. Managed ChatGPT workspaces may require an administrator to enable it. [OpenAI device code instructions](https://learn.chatgpt.com/docs/auth#login-on-headless-devices).

If you use the archive, open a terminal in the directory that contains `doc-maintain.mjs`.

```sh
export KNOWLEDGE_DOC_CLI="$PWD/doc-maintain.mjs"
node "$KNOWLEDGE_DOC_CLI" codex login
node "$KNOWLEDGE_DOC_CLI" codex status
```

Open the address shown by the CLI and enter the one-time code in your browser. After you finish, the CLI displays whether your dedicated local Codex connection is active.

## Review a guide

Guide review is available in preview 6. You can also [run the CLI from a source checkout](https://github.com/alliecatowo/knowledge-doc/blob/main/docs/local-tools.md#run-from-a-source-checkout).

Commit this policy on the trusted base before reviewing a guide. The CLI defaults to `HEAD` and reads policy from the merge base or first parent. The selected commit must still permit the same profile and guide paths. Omit `credential_ref` or set it to `local-codex`. This profile permits one turn and cannot enforce a dollar ceiling.

```yaml
inference:
  enabled: true
  profile_ref: codex-editor-v1
  max_units_per_run: 1
```

After signing in to Codex, select up to three Markdown or MDX pages from the local checkout. Guide review does not require a deterministic finding. If you run the CLI from an extracted archive, replace `doc-maintain` with `node "$KNOWLEDGE_DOC_CLI"`.

```sh
doc-maintain codex review --page docs/start.md --page docs/setup.md --task setup
```

Inspect up to six approved excerpts and their model, task and revision. Repeat the same command with `--accept-disclosure DISCLOSURE_DIGEST` using the digest in the preview. Review the resulting citations in the full guide. The CLI does not write changes, open a pull request, or add a result to the hosted workspace. It reserves one attempt for the selected immutable snapshot, across reader tasks and models. An interrupted review can still count toward ChatGPT usage.

## Review a finding

The repository owner must commit the following policy on the trusted base branch before the review. It allows one Codex turn per approved evaluation and finding.

```yaml
inference:
  enabled: true
  profile_ref: codex-reference-review-v1
  max_units_per_run: 1
```

In the same terminal, change to your repository checkout. Run a deterministic check and copy the ID of a supported public signature finding. Preview the review using the same base and head.

```sh
node "$KNOWLEDGE_DOC_CLI" check --base main --head HEAD
node "$KNOWLEDGE_DOC_CLI" codex review --base main --head HEAD --finding FINDING_ID
```

The preview shows up to three declarations, the reader task, the selected model, and the disclosure digest. Read the preview and copy its digest into the command to run the review.

```sh
node "$KNOWLEDGE_DOC_CLI" codex review --base main --head HEAD --finding FINDING_ID \
  --accept-disclosure DISCLOSURE_DIGEST
```

Read the review alongside the original finding. The result suggests checking the reference, consulting the maintainer, or collecting more evidence. The command leaves your files and pull requests untouched. If the revision or policy changes, preview the new snapshot first. A failed or interrupted review can still count toward ChatGPT usage. The CLI reserves the attempt before sending it and blocks repeat submissions for the same snapshot and finding.

The selected account needs access to GPT-6 Luna. If the model is unavailable, ask your ChatGPT workspace administrator about model access or use a repository-approved provider through a separate review. [Codex model availability](https://learn.chatgpt.com/docs/models).

## Disconnect

```sh
node "$KNOWLEDGE_DOC_CLI" codex logout
```

This clears the dedicated Codex sign-in on your computer. Control device sign-in permission in ChatGPT security settings or with your ChatGPT workspace administrator.
