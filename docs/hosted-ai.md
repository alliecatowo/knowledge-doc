# The documentation editor

Knowledge Doc runs the included AI editor on Cloudflare Workers AI. The Worker uses Cloudflare's Agents SDK provider (`agents/models/ai-sdk`) and the AI SDK's `ToolLoopAgent`. The interactive workspace and separately authorized scheduled work share the editor and the same output validator.

## Execution and evidence

1. The Worker reads the selected Git revision and applies the repository's document scope, protected paths and inference policy. It selects bounded, identifiable passages for the reader task. An interactive request approves that selection and the provider disclosure.
2. The agent reads the passages and may request one guide in reading order. Its only tool returns lines already covered by the approval. It cannot run code in the repository, browse the internet or modify GitHub. A second model step can produce a structured finding. Both steps share a deadline and a credit.
3. The validator resolves each citation against the approved passages. An editorial question can ask for a missing detail. A proposed edit must supply verifiable evidence and a literal preimage before it can become a patch. A clean result is valid.
4. A request receipt and an atomic reservation limit concurrent usage. The service checks access again before provider calls and records the outcome. An ambiguous dispatch is retained for reconciliation. The workspace's plan determines the available hosted models and monthly allowance.

## Operation

Set an `AI` binding and `HOSTED_AI_ENABLED=true` on each intended Worker. Use a separate workspace-scoped wrapping keyring for encrypted BYOK credentials in each deployment. `NATIVE_BYOK_ENABLED=true` enables repository-granted provider connections under that keyring. Native BYOK uses separate monetary budgets and charges the connected provider account. The customer can also use the standalone local Codex connection described in the handbook.

Keep model credentials, raw excerpts and provider responses out of application logs. Use a controlled synthetic repository for end-to-end verification. A hand-built test response exercises the contract without establishing provider availability. A real hosted verification should record the model, the result status and the usage debit, with private content excluded.

[Cloudflare Agents SDK model provider](https://developers.cloudflare.com/agents/models/ai-sdk/) · [Workers AI data usage](https://developers.cloudflare.com/workers-ai/platform/data-usage/)
