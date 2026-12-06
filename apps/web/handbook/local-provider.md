# Review a guide with a local provider

Use the Knowledge Doc CLI to send approved excerpts from selected Markdown or MDX pages to a compatible chat-completions endpoint. Run the command from your own checkout. Any provider charges or limits apply directly to your account. The review uses zero hosted workspace credits and does not use the workspace spending cap.

## Set up the CLI

Download the standalone CLI archive and matching checksum from [Knowledge Doc preview 6](https://github.com/alliecatowo/knowledge-doc/releases/tag/v0.1.0-preview.6). Verify the checksum and extract the archive. Run `node /path/to/doc-maintain.mjs` in place of `doc-maintain` in the examples below. You can also [run the CLI from a source checkout](https://github.com/alliecatowo/knowledge-doc/blob/main/docs/local-tools.md#run-from-a-source-checkout).

Use the full chat-completions endpoint URL supplied by your provider. The CLI accepts HTTPS or literal HTTP loopback at `127.0.0.1` or `[::1]`. Supply a credential through an environment variable for HTTPS and authenticated loopback services. Omit `--key-env` only for a keyless loopback service. Keep the credential out of the repository, the browser workspace and command-line arguments.

## Approve the repository policy

Commit this policy on the trusted base before the review. The CLI defaults to `HEAD` and uses the merge base or first parent to read policy. An uncommitted policy cannot authorize a transfer.

```yaml
inference:
  enabled: true
  profile_ref: local-compatible-editor-v1
  max_units_per_run: 1
```

Both the trusted base and the selected commit must permit the review. Omit a per-run dollar ceiling for this profile. The CLI cannot calculate prices for a user-selected model. Set any monetary limit with your provider. Leave `credential_ref` out or set it to `local-default`. This flow has one local attempt for the selected immutable snapshot, across reader tasks, models and endpoints. Failed execution can still use the attempt or incur a provider charge.

## Preview and review a guide

Set `DOC_MAINTAIN_PROVIDER_ENDPOINT` to your full endpoint URL and `DOC_MAINTAIN_PROVIDER_MODEL` to your model ID once in your shell configuration. Have your secret manager export `DOC_MAINTAIN_PROVIDER_KEY` when a credential is required. Then choose one to three pages for each review.

```sh
doc-maintain provider review --page docs/start.md --page docs/setup.md --task setup
```

Read the endpoint, model, task and up to six exact excerpts in the preview. If they are appropriate to send, repeat the same command with `--accept-disclosure DISCLOSURE_DIGEST` using its printed digest. A changed revision or review choice requires a new preview.

Override the defaults for one review with `--endpoint`, `--model`, or `--key-env`. When you change the endpoint, specify its credential separately so your default key stays with its original provider.

Review the cited result against the complete guide. The CLI does not update files, create pull requests, or add results to the hosted workspace. Use the repository's normal review process for any edit.

## Use a self-hosted model

For a local Ollama installation, set `OLLAMA_MODEL` to the name of an installed model. A keyless service on literal loopback accepts the following preview command. [Ollama chat completions](https://docs.ollama.com/api/openai-compatibility#local-server-usage)

```sh
doc-maintain provider review --endpoint http://127.0.0.1:11434/v1/chat/completions \
  --model "$OLLAMA_MODEL" --page docs/start.md --task setup
```

The provider must accept a non-streaming Chat Completions POST with system and user messages and `max_tokens`. The model must return a completed assistant text response containing the requested editorial JSON. Providers with a different request or response protocol need an adapter. One request allows up to 1,000 output tokens.
