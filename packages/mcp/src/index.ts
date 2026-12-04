import { Server } from "@modelcontextprotocol/server";
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { Ajv2020 } from "ajv/dist/2020.js";
import { digest, ENGINE_VERSION, type Assessment, type EvaluationReport,type Proposal } from "@doc-maintain/engine";
import registry from "../../../contracts/mcp-tools.json" with { type: "json" };

export interface LocalHost {
  inspect():Promise<string>;
  review?:(options:{base:string;head:string;assessment:Assessment;provider:string;grant:string;budget:number;idempotency:string;finding?:string})=>Promise<{decision:string|null;report:EvaluationReport}>;
  check(base?: string, head?: string): Promise<Assessment>;
  authorize(): void;
  write?: {
    grant: string;
    digest: string;
    apply: (base: string, head: string, p: Proposal) => Promise<unknown>;
  };
}
export async function serve(host: LocalHost, project = "local") {
  const ajv = new Ajv2020({ strict: false, validateFormats: false });
  const tools = registry.tools.filter(
    (t) => !["doc_create_pull_request", ...(host.write ? [] : ["doc_apply"])].includes(t.name),
  );
  const validators = new Map(
    tools.map((t) => [t.name, { input: ajv.compile(t.inputSchema), output: ajv.compile(t.outputSchema) }]),
  );
  const history = new Map<string, { assessment: Assessment; base: string;head:string }>();
  const jobs = new Map<string, Record<string, unknown>>();
  const receipts = new Map<string, { body: string; result: Record<string, unknown> }>();
  return serveStdio(() => {
    const server = new Server(
      { name: "doc-maintain", version: ENGINE_VERSION },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler("tools/list", async () => ({
      tools: tools.map(({ name, title, description, inputSchema, outputSchema, annotations }) => ({
        name,
        title,
        description,
        inputSchema: inputSchema as { type: "object" },
        outputSchema: outputSchema as { type: "object" },
        annotations,
      })),
    }));
    // Serialize local operations to bind each idempotency key before another request can reuse it.
    let tail = Promise.resolve();
    let queued=0;
    server.setRequestHandler("tools/call", async (req) => {
      if(queued>=8)return {isError:true,content:[{type:"text",text:"session_busy_retry"}]};
      queued++;
      const run = async () => {
        try {
          host.authorize();
          const name = req.params.name,
            args = req.params.arguments ?? {},
            validator = validators.get(name);
          if (!validator?.input(args) || args.project_id !== project)
            throw new Error("project_or_arguments_denied");
          const id = String(args.idempotency_key ?? ""),
            body = JSON.stringify([name, Object.entries(args).sort()]);
          const replay = id && receipts.get(id);
          let result: Record<string, unknown>;
          if (replay) {
            if (replay.body !== body) throw new Error("idempotency_key_conflict");
            result = replay.result;
          } else if (name === "doc_inspect") {
            result = {
              project_id: project,
              policy_digest: await host.inspect(),
              engine_version: ENGINE_VERSION,
              adapters: [
                "markdown",
                "static-mdx",
                "typescript",
                "javascript",
                "python",
                "openapi",
                "graphql",
              ],
              allowed_operations: tools.map((t) => t.name),
              semantic_available: !!host.review,
              write_available: !!host.write,
            };
          } else if (name === "doc_check") {
            const a = await host.check(String(args.base), String(args.head));
            if (history.size >= 4) history.delete(history.keys().next().value!);
            history.set(a.report.evaluation_id, { assessment: a, base: String(args.base),head:String(args.head) });
            result = { ...a.report };
          } else if (name === "doc_explain") {
            const item = [...history.values()].find((x) =>
              x.assessment.findings.some((f) => f.id === args.finding_id),
            );
            const f = item?.assessment.findings.find((f) => f.id === args.finding_id);
            if (!item || !f) throw new Error("finding_unavailable_recheck");
            result = {
              finding_id: f.id,
              evaluation_id: item.assessment.report.evaluation_id,
              rule_id: f.rule_id,
              result: f.status,
              summary: f.summary,
              evidence: f.evidence,
              limitations: item.assessment.report.coverage?.limitations.map((l) => l.reason) ?? [],
            };
          } else if (name === "doc_get_job") {
            const job = jobs.get(String(args.job_id));
            if (!job) throw new Error("job_unavailable");
            result = job;
          } else if (name === "doc_apply") {
            const w = host.write;
            if (!w || w.grant !== args.write_grant_id || w.digest !== args.proposal_digest)
              throw new Error("write_grant_denied");
            const saved = [...history.values()].find((x) =>
              x.assessment.proposals.some((p) => p.id === args.proposal_id),
            );
            const p = saved?.assessment.proposals.find((p) => p.id === args.proposal_id);
            if (
              !saved ||
              !p ||
              p.proposal_digest !== w.digest ||
              p.expected_snapshot_digest !== args.expected_snapshot_digest ||
              p.expected_head_sha !== args.expected_head
            )
              throw new Error("proposal_mismatch");
            if (receipts.size >= 100) throw new Error("session_capacity_reached");
            await w.apply(saved.base, p.expected_head_sha, p);
            const updated = await host.check(saved.base, "worktree");
            result = {
              project_id: project,
              proposal_id: p.id,
              applied: true,
              files_changed: [p.path],
              result_snapshot_digest: updated.report.snapshot_digest,
              receipt_id: await digest(body),
            };
          } else {
            const saved = history.get(String(args.evaluation_id));
            if (!saved) throw new Error("evaluation_unavailable_recheck");
            if (jobs.size >= 100 || receipts.size >= 100) throw new Error("session_capacity_reached");
            const semantic = name === "doc_review" || args.mode === "semantic";
            const ids = Array.isArray(args.finding_ids) ? args.finding_ids : [];
            const p =
              ids.length === 1
                ? saved.assessment.proposals.find((p) => p.finding_ids.includes(String(ids[0])))
                : undefined;
            if(semantic && name==="doc_propose" && ids.length!==1)throw new Error("one_scoped_finding_required");
            let reviewed:{decision:string|null;report:EvaluationReport}|undefined;
            let problem="provider_unavailable";
            if(semantic && host.review && args.execution==="local_provider"){
              try {reviewed=await host.review({base:saved.base,head:saved.head,assessment:saved.assessment,provider:String(args.provider_profile_id),grant:String(args.egress_grant_id),budget:Number(args.budget_usd),idempotency:id,finding:ids.length===1?String(ids[0]):undefined})}
              catch(e){problem=e instanceof Error&&/^[a-z_]{1,90}$/.test(e.message)?e.message:"provider_unavailable_or_uncertain"}
            }
            if(semantic && args.execution==="hosted_service")problem="hosted_execution_unavailable";
            const validPatch=!!p&&(!semantic||reviewed?.decision==="review_reference");
            const ok=name==="doc_review"?reviewed?.report.completed===true:validPatch;
            const jobId = await digest(body);
            result = {
              project_id: project,
              job_id: jobId,
              kind: name === "doc_review" ? "semantic_review" : "proposal",
              state: ok ? "succeeded" : "incomplete",
              evaluation: name==="doc_review"?(reviewed?.report??null):null,
              proposal: name==="doc_propose" && validPatch && p
                ? {
                    proposal_id: p.id,
                    proposal_digest: p.proposal_digest,
                    project_id: project,
                    evaluation_id: saved.assessment.report.evaluation_id,
                    expected_head_sha: p.expected_head_sha,
                    expected_snapshot_digest: p.expected_snapshot_digest,
                    policy_digest: p.policy_digest,
                    mutation: "propose_patch",
                    targets: [
                      {
                        path: p.path,
                        preimage_digest: p.preimage_digest,
                        postimage_digest: p.postimage_digest,
                      },
                    ],
                    summary: p.summary,
                  }
                : null,
              error: ok
                ? null
                : {
                    code: semantic ? (reviewed?"insufficient_evidence":problem) : "no_validated_proposal",
                    message: semantic
                      ? "Advisory review could not produce an authorized action for this snapshot."
                      : "Select one finding with a validated patch.",
                    retryable: false,
                  },
              retry_after_seconds: 0,
            };
            jobs.set(jobId, result);
          }
          if (!validator.output(result)) throw new Error("result_contract_mismatch");
          if (id && !replay) receipts.set(id, { body, result });
          return {
            content: [
              {
                type: "text" as const,
                text: String(result.summary ?? result.status ?? result.state ?? name),
              },
            ],
            structuredContent: result,
          };
        } catch (err) {
          const code =
            err instanceof Error && /^[a-z_]{1,90}$/.test(err.message) ? err.message : "operation_failed";
          return { isError: true, content: [{ type: "text" as const, text: code }] };
        }
      };
      const pending = tail.then(run).finally(()=>{queued--});
      tail = pending.then(
        () => {},
        () => {},
      );
      return server.projectCallToolResult(
        await pending,
        tools.find((t) => t.name === req.params.name)?.outputSchema,
      );
    });
    return server;
  },{transport:new StdioServerTransport(process.stdin,process.stdout,{maxBufferSize:65536})});
}
