# Optional OpenAI advisory review

The workspace also offers the [hosted documentation editor and native provider connections](hosted-ai.md). This page describes the narrower project-key adapter for signature classification and existing grants.


Standard hosted checks run locally on static source. This optional operation lets a repository administrator request one advisory judgment about a retained public-function signature finding. The result is a category for a human reviewer. It cannot create a proposal, change the deterministic gate, open a PR or modify the repository.

## What leaves the service

The adapter extracts at most three declarations from the existing evidence. It permits a labeled Markdown signature and the corresponding previous and current public declarations. Literals, unusually long tokens, arbitrary prose and implementation bodies are excluded. It sends the bounded declarations to the OpenAI standard Responses input-token-count endpoint and then to the Responses generation endpoint. The request chooses the pinned model, disables response storage, uses a fixed structured output and exposes no tools. Only the advisory category, estimated cost and operational status are persisted. Operator and model output never receive the project key as content.

OpenAI’s default API data controls and the customer’s own account settings govern provider retention. Abuse-monitoring retention can extend to 30 days or longer when legally required. Data handling for the operator or a customer’s specific account must be verified separately. [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data)

## Configure a self-hosted deployment

Leave the feature disabled until the operator reviews the exact model, rates, provider terms and disclosure for the intended audience. The supported snapshot is `gpt-5.4-mini-2026-03-17`. The fixed standard-service rate card uses $0.75 per million input tokens and $4.50 per million output tokens. A check counts actual input tokens prior to generation, permits at most 4,096 input and 128 output tokens, and reserves at most $0.003648 before dispatch. Displayed cost is an upper estimate using the standard input rate. The customer’s invoice may reflect discounts. [Model and rates](https://developers.openai.com/api/docs/models/gpt-5.4-mini) · [Input token counting](https://developers.openai.com/api/docs/guides/token-counting)

Apply migration `0008_inference.sql`. Set the following independent Worker bindings in the intended environment only.

| Binding | Value |
| --- | --- |
| `BYOK_ENABLED` | `true` after review. `false` or absent disables new provider operations. |
| `BYOK_PROFILE` | `openai-reference-review-v1` |
| `BYOK_RATE_CARD` | `standard-usd-input-0.75-output-4.50-per-million-20261204` |
| `BYOK_DISCLOSURE_DIGEST` | The reviewed disclosure digest printed by the command below. |
| `BYOK_KEYRING` | Worker secret containing an active key identifier and versioned 32-byte, base64-encoded AES wrapping keys. Use independent values for each environment. |

Read the installed disclosure and its digest from the checked-out implementation.

```sh
mise x -- pnpm --filter @doc-maintain/api exec node --input-type=module -e 'import {disclosure,disclosureHash} from "@doc-maintain/engine/advisory"; console.log(disclosure); console.log(await disclosureHash())'
```

For an initial environment only, the following pipeline generates the wrapping key directly into Wrangler secret storage. Specify the intended Worker configuration. Retain a separately secured recoverable copy if your recovery policy requires it. Replacing an existing keyring without its historical keys makes older credentials unreadable.

```sh
mise x -- node -e 'const {randomBytes}=require("node:crypto");process.stdout.write(JSON.stringify({active:"v1",keys:{v1:randomBytes(32).toString("base64")}}))' | mise x -- pnpm exec wrangler secret put BYOK_KEYRING --config wrangler.stage.json
```

Credential storage uses one random data key per submitted credential version with AES-GCM. A wrapping key encrypts each data key. Both ciphertexts bind their workspace, provider, credential identity and wrapping-key identifier with authenticated data. To rotate the wrapping key, deploy a keyring containing the old and new keys with the new identifier active. Rotate customer credentials and verify the remaining envelopes before retiring the old wrapping keys. Backup copies have their own retention period.

## Workspace controls

1. A workspace owner or administrator sets a nonzero USD spend cap in **Usage**. BYOK consumes zero hosted analysis units.
2. In **Settings → Providers**, the administrator selects the repositories they currently administer and supplies a commercial OpenAI project key over HTTPS. The service supports one active project credential per workspace.
3. **Test with synthetic input** sends only example declarations, shows the maximum charge, and verifies the pinned profile. A repeated successful test on the same credential revision reuses its result.
4. In **Repository → Access**, an administrator approves the exact recipient, data categories, profile, repository and spend disclosure. Key rotation revokes prior approval.
5. **Request OpenAI advice** appears on supported finding details for a repository administrator. The worker checks current GitHub authority, head, repository policy, generation, key/grant revision, consent, operation cap and monthly budget. An explicit repository inference policy must allow the pinned profile, selected key and cost.
6. Revoke a repository consent in **Access** or the project credential in **Providers**. Rotation requires a fresh synthetic test and consent. Remove the corresponding key from OpenAI if it must be invalidated at the provider.

## Reconciliation and evidence

A lost model response is retained as an uncertain effect with the maximum reserved. Replays of that logical review cannot send a second model-generation request. **Usage** lists outstanding effects. Restrict provider logs, verify external billing records and the effect identity before correcting a reservation. A fail-closed provider preflight can be retried after reauthorizing the repository or replacing an invalid credential. The service emits sanitized errors and avoids retaining raw prompts or responses. Workspace deletion cascades active provider credentials and their grants.

`apps/api/test/inference.test.ts` exercises synthetic lifecycle, concurrent/replayed reviews, tenant/key binding, access revocation between preflight and generation, safe output and uncertain reservations with Miniflare D1/R2 and isolated fake transports. Automated tests send no repository data to an external provider. An operator must verify the pinned request and pricing against a deliberately authorized commercial test project before enabling this feature for customer source. This implementation does not offer hosted trial credits, unattended inference or model-generated publication.


A hosted advisory also requires an explicit repository `inference` block enabling the deployed profile, naming the allowed credential reference and specifying the maximum provider cost per run. Each run has its own cumulative cost and unit ceiling, enforced when a reservation is created. Simultaneous findings and uncertain provider outcomes share this allowance. A workspace-level consent or a higher workspace budget cannot expand the repository ceiling. Standard deterministic checks work with inference disabled.
