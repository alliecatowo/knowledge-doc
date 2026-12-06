# The documentation editor

Knowledge Doc runs the included AI editor on Cloudflare Workers AI. The Worker uses Cloudflare's Agents SDK provider (`agents/models/ai-sdk`) and the AI SDK's `ToolLoopAgent`. The interactive workspace and separately authorized scheduled work share the editor and the same output validator.

## Execution and evidence

1. The Worker reads the selected Git revision and applies the repository's document scope, protected paths and inference policy. It selects bounded, identifiable passages for the reader task. An interactive request approves that selection and the provider disclosure.
2. The agent receives verified links between the selected passages. A link to a heading identifies a passage in that section when one is available. The agent can also request one guide in reading order. For a navigation review, the model compares what a link promises with the page it opens. A second reading must confirm a reported mismatch against a substantive line from that destination. The result cites the guides and leaves the choice of replacement page to the maintainer. Its coverage count shows how many supplied links had enough evidence to assess. If none could be assessed, the attempt uses no included credit. An indexed review also offers semantic passage search and navigation between cited declarations, imports, and guide links. All tools read only approved passages. It cannot run code in the repository, browse the internet or modify GitHub. A second model step can produce a structured finding. Both steps share a deadline and a credit.
3. The validator resolves each citation against the approved passages. An editorial question can ask for a missing detail. A proposed edit must supply verifiable evidence and a literal preimage before it can become a patch. A clean result is valid.
4. A request receipt and an atomic reservation limit concurrent usage. The service checks access again before provider calls and records the outcome. An ambiguous dispatch is retained for reconciliation. The workspace's plan determines the available hosted models and monthly allowance.

## Review a selected page

From a committed page in the repository’s documentation map, choose **Review this page**. The request identifies its repository-relative path and the commit shown in the map. The preview can read a page that fell outside the repository assessment’s file limit. The Worker verifies the immutable Git blob, validates the current repository policy, and selects bounded passages from the page and its supporting material. The model can cite another page or source file as evidence. Each finding must identify the selected page as its subject. A focused navigation review follows outgoing links to guides where destination evidence is available.

The confirmation applies to the selected page, revision, task, indexing choice, provider, and passages. The retained result links back to that page at the reviewed commit. The page path expires with the source-bearing findings and is omitted from the history list. A partial parent assessment can support a read-only review. Preparing a patch still requires the writer’s full assessment and policy checks.

## Repository review defaults

A repository administrator can save the model for interactive reviews in **Settings → AI and scheduling**. New repositories use the included Llama model. A committed `inference.profile_ref` takes precedence. To pin Llama and prohibit embedding, add this section to the repository policy.

```yaml
inference:
  enabled: true
  profile_ref: cloudflare-llama
  repository_index: false
```

`cloudflare-hosted` allows either included model under the workspace plan. `cloudflare-gemma` selects the paid Gemma model. `reader-openai`, `reader-anthropic`, and `reader-gemini` select the corresponding repository project key. Connect the key in settings. Removing a key makes its reviews unavailable until an administrator reconnects it or changes the model. Each interactive review still requires approval of the exact passages, provider and cost.

## Repository index

A repository administrator can enable repository indexing in **Settings → AI and scheduling**. The preview shows every candidate passage, its immutable blob and line position, and coverage limits. The service applies the committed document and source scopes, inference settings, excluded paths, and secret filters. Set `inference.repository_index: false` in the committed policy to disable indexed reviews. Scheduled reviews, ordinary interactive reviews, and native BYOK reviews skip embedding.

Each indexed review uses one included review unit. Workers AI embeds the approved passages with BGE Base EN v1.5 (768 dimensions). The Worker ranks normalized vectors by cosine similarity for the selected reader task and for follow-up passage searches. A static graph resolves unambiguous Markdown inline symbols to parsed public declarations, relative page links to selected page passages, and named JavaScript or TypeScript imports to indexed declarations. Unresolved names produce no edge.

The snapshot covers up to 18 files. Selection considers up to eight non-overlapping passages per file in the first 1,200 lines. A private R2 object beside the assessment holds float32 vectors and expires with the assessment within 24 hours. Reuse requires the same workspace, repository, generation, run, commit, policy, disclosure, passages, graph and index version. Access and the branch head are checked before embedding batches and tool reads. The regular assessment cleanup and repository or workspace purge remove the index.

[Cloudflare BGE model and pricing](https://developers.cloudflare.com/workers-ai/models/bge-base-en-v1.5/)

## Operation

Set an `AI` binding and `HOSTED_AI_ENABLED=true` on each intended Worker. Use a separate workspace-scoped wrapping keyring for encrypted BYOK credentials in each deployment. `NATIVE_BYOK_ENABLED=true` enables repository-granted provider connections under that keyring. Native BYOK uses separate monetary budgets and charges the connected provider account. The customer can also use the standalone local Codex connection described in the handbook.

Keep model credentials, raw excerpts and provider responses out of application logs. Use a controlled synthetic repository for end-to-end verification. A hand-built test response exercises the contract without establishing provider availability. A real hosted verification should record the model, the result status and the usage debit, with private content excluded.

[Cloudflare Agents SDK model provider](https://developers.cloudflare.com/agents/models/ai-sdk/) · [Workers AI data usage](https://developers.cloudflare.com/workers-ai/platform/data-usage/)

## Recurring editorial draft pull requests

A scheduled review normally delivers findings for a maintainer to inspect. A workspace owner with GitHub repository administration rights can authorize a scheduled writer for one qualified category of ordinary Markdown how-to guides. The effective, committed policy must set all three options below. Activate that policy for repository maintenance, then select the draft pull request disclosure in **Recurring AI reviews**. The expiry and attempt limit apply to this authorization. Existing authorizations continue to produce reviews only.

```yaml
inference:
  enabled: true
pull_requests:
  maintenance: true
  scheduled_ai_drafts: true
```

The service considers a draft only when a scheduled review returns exactly one supported edit. It verifies the cited documentation and supporting blob against the assessed commit, re-reads the target guide, validates its original prose, and applies repository path and patch limits. It uses the ordinary proposal outbox and creates at most one open managed PR per repository. Other findings remain available for manual review. The writer checks the owner, grant, deadline, branch, generation, qualification and policy again before changing GitHub. Revoke the recurring authorization from the repository. An existing PR remains under its normal GitHub review rules.

### Qualification for unattended editorial patches

The founder's publication policy requires independent measured evidence before a semantic finding can go directly to a draft PR. The optional `SCHEDULED_DRAFT_QUALIFICATION` Worker binding identifies an operator-approved, held-out evaluation of the deployed release and exact Workers AI model. Shipments have no qualification by default. Changing the release, model, report or approved repository policy requires a fresh draft-specific authorization.

Use a clean frozen release, independently labeled how-to cases, recorded denominators and confidence intervals. Evaluate the actual hosted editorial pipeline and archive the report privately. The qualification object contains the full `release` Git SHA, `model` provider ID, `category: "semantic/how_to"`, the report's `report_sha256`, and `independent_holdout: true`. For `finding_precision` and `introduced_claim_support`, supply integer `numerator` and `denominator` from that evaluation. For `protected_edits`, `tenant_leaks` and `instruction_attacks`, provide integer `cases` and `failures`. The runtime requires at least 95% precision, 98% claim support and zero failures on all three measured boundary suites. A missing or inapplicable qualification leaves the scheduled review and manual proposal flow available. The operator is responsible for the evaluation's provenance and sample adequacy.

The [hosted editorial scorecard](quality-review-format.md#qualify-a-hosted-editorial-release) freezes the case selection and model, joins actual hosted receipts to the independent labels, computes the gate metrics and writes an eligible qualification object for operator review.
