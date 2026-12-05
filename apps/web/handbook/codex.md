# Use your ChatGPT plan for local reviews

The Knowledge Doc CLI starts a dedicated local Codex app server and connects it to your OpenAI account with a device code. Run a focused review of a public API signature finding using an eligible ChatGPT plan or available ChatGPT credits. Your Codex session stays on your computer. OpenAI processes the declarations you approve. [Manage ChatGPT usage](https://chatgpt.com/settings/usage).

## Connect Codex

Download the standalone Node CLI archive and its matching checksum from [Knowledge Doc preview.4](https://github.com/alliecatowo/knowledge-doc/releases/tag/v0.1.0-preview.4) or a later release. Verify the checksum, extract the archive, and open a terminal in the directory containing `doc-maintain.mjs`. Use Node 24.12 or later and [OpenAI Codex CLI](https://learn.chatgpt.com/docs/cli) version `0.163.0` on macOS or Linux.

In ChatGPT security settings, enable device code login. Managed ChatGPT workspaces may require an administrator to enable it. [OpenAI device code instructions](https://learn.chatgpt.com/docs/auth#login-on-headless-devices).

```sh
export KNOWLEDGE_DOC_CLI="$PWD/doc-maintain.mjs"
node "$KNOWLEDGE_DOC_CLI" codex login
node "$KNOWLEDGE_DOC_CLI" codex status
```

Open the address shown by the CLI and enter the one-time code in your browser. After you finish, the CLI displays whether your dedicated local Codex connection is active.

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
