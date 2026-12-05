# The documentation editor

Knowledge Doc runs the included AI editor on Cloudflare Workers AI. The Worker uses Cloudflare's Agents SDK provider (`agents/models/ai-sdk`) and the AI SDK's `ToolLoopAgent`. The interactive workspace and separately authorized scheduled work share the editor and the same output validator.

## Execution and evidence

1. The Worker reads the selected Git revision and applies the repository's document scope, protected paths and inference policy. It selects bounded, identifiable passages for the reader task. An interactive request approves that selection and the provider disclosure.
2. The agent reads the passages and may request one guide in reading order. An indexed review also offers semantic passage search and navigation between cited declarations, imports, and guide links. All tools read only approved passages. It cannot run code in the repository, browse the internet or modify GitHub. A second model step can produce a structured finding. Both steps share a deadline and a credit.
3. The validator resolves each citation against the approved passages. An editorial question can ask for a missing detail. A proposed edit must supply verifiable evidence and a literal preimage before it can become a patch. A clean result is valid.
4. A request receipt and an atomic reservation limit concurrent usage. The service checks access again before provider calls and records the outcome. An ambiguous dispatch is retained for reconciliation. The workspace's plan determines the available hosted models and monthly allowance.

## Repository index

A repository administrator can select **Index this revision** before previewing a hosted review. The preview shows every candidate passage, its immutable blob and line position, and coverage limits. The service applies the committed document and source scopes, inference settings, excluded paths, and secret filters. Set `inference.repository_index: false` in the committed policy to disable indexed reviews. Scheduled reviews, ordinary interactive reviews, and native BYOK reviews skip embedding.

Each indexed review uses one included review unit. Workers AI embeds the approved passages with BGE Base EN v1.5 (768 dimensions). The Worker ranks normalized vectors by cosine similarity for the selected reader task and for follow-up passage searches. A static graph resolves unambiguous Markdown inline symbols to parsed public declarations, relative page links to selected page passages, and named JavaScript or TypeScript imports to indexed declarations. Unresolved names produce no edge.

The snapshot covers up to 18 files. Selection considers up to eight non-overlapping passages per file in the first 1,200 lines. A private R2 object beside the assessment holds float32 vectors and expires with the assessment within 24 hours. Reuse requires the same workspace, repository, generation, run, commit, policy, disclosure, passages, graph and index version. Access and the branch head are checked before embedding batches and tool reads. The regular assessment cleanup and repository or workspace purge remove the index.

[Cloudflare BGE model and pricing](https://developers.cloudflare.com/workers-ai/models/bge-base-en-v1.5/)

## Operation

Set an `AI` binding and `HOSTED_AI_ENABLED=true` on each intended Worker. Use a separate workspace-scoped wrapping keyring for encrypted BYOK credentials in each deployment. `NATIVE_BYOK_ENABLED=true` enables repository-granted provider connections under that keyring. Native BYOK uses separate monetary budgets and charges the connected provider account. The customer can also use the standalone local Codex connection described in the handbook.

Keep model credentials, raw excerpts and provider responses out of application logs. Use a controlled synthetic repository for end-to-end verification. A hand-built test response exercises the contract without establishing provider availability. A real hosted verification should record the model, the result status and the usage debit, with private content excluded.

[Cloudflare Agents SDK model provider](https://developers.cloudflare.com/agents/models/ai-sdk/) · [Workers AI data usage](https://developers.cloudflare.com/workers-ai/platform/data-usage/)
