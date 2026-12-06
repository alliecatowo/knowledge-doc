#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync, statSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { applyLocal, capture, checkLocal, inspectLocal, localPolicy, repositoryRoot, writeBootstrap } from "./local.ts";
import {
  defaultPolicy,
  stringifyPolicy,
  POLICY_PATHS,
  policyDigest,
  errorReport,
  exitCode,
  planBootstrap,
  suggestSourceDoc,
  type Assessment,
} from "@doc-maintain/engine";

const readArguments = () =>
  parseArgs({
    allowPositionals: true,
    options: {
      root: { type: "string" },
      base: { type: "string" },
      head: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      finding: { type: "string" },
      proposal: { type: "string" },
      "expected-head": { type: "string" },
      "allow-proposal": { type: "string" },
      project: { type: "string" },
      write: { type: "boolean" },
      help: { type: "boolean" },
      semantic: { type: "boolean" },
      provider: { type: "string" },
      endpoint: { type: "string" },
      model: { type: "string" },
      "key-env": { type: "string" },
      page: { type: "string", multiple: true },
      task: { type: "string" },
      "egress-grant":{type:"string"},
      "accept-disclosure":{type:"string"},
      "grant-status":{type:"string"},
      revoke:{type:"string"},
      "idempotency-key":{type:"string"},
      "budget-usd": { type: "string" },
      execution: { type: "string" },
    },
  });
let args: ReturnType<typeof readArguments>;
try {
  args = readArguments();
} catch {
  if (process.argv.includes("json")) process.stdout.write(JSON.stringify(errorReport()) + "\n");
  console.error("invalid_command_arguments");
  process.exit(2);
}
const { values: opts, positionals } = args;
function output(data: unknown) {
  const text = JSON.stringify(data, null, 2) + "\n";
  if (opts.out) {
    writeFileSync(resolve(opts.out), text, { flag: "wx", mode: 0o600 });
    console.error("Saved " + opts.out);
  } else process.stdout.write(text);
}
function sarif(a: Assessment) {
  const rules = [...new Set(a.findings.map((f) => f.rule_id))];
  return {
    version: "2.1.0",
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    runs: [
      {
        tool: {
          driver: {
            name: "doc-maintain",
            version: a.report.engine_version,
            rules: rules.map((id) => ({ id, shortDescription: { text: id } })),
          },
        },
        invocations: [
          {
            executionSuccessful: a.report.completed,
            toolExecutionNotifications: (a.report.coverage?.limitations ?? []).map((l) => ({
              level: "warning",
              message: { text: l.scope + " — " + l.reason },
            })),
          },
        ],
        results: a.findings.map((f) => ({
          ruleId: f.rule_id,
          level: a.report.status === "fail" ? "error" : "warning",
          message: { text: f.summary },
          partialFingerprints: { "documentation/v1": f.id },
          locations: f.evidence
            .slice(0, 1)
            .map((e) => ({
              physicalLocation: {
                artifactLocation: { uri: e.path.split("/").map(encodeURIComponent).join("/") },
                region: { startLine: Number(e.locator.slice(1)) || 1 },
              },
            })),
        })),
      },
    ],
  };
}
async function main() {
  const cmd = positionals[0];
  if (opts.help || !cmd) {
    process.stdout.write(
      "doc-maintain <init | config show | config validate | check | explain | suggest | apply | bootstrap | source-docs | consent | provider review | codex login|status|logout|review | mcp serve>\n  --root <repository> --base <ref> --head <ref|index|worktree> --format <text|json|sarif>\n" +
      "  provider review --page <guide> [--page <related-guide>] [--task setup]\n" +
      "    Set DOC_MAINTAIN_PROVIDER_ENDPOINT, DOC_MAINTAIN_PROVIDER_MODEL and DOC_MAINTAIN_PROVIDER_KEY, or supply --endpoint, --model and --key-env.\n" +
      "  codex review --page <guide> [--page <related-guide>] [--task setup]\n" +
      "  Run either guide review without a digest to preview. Add --accept-disclosure <digest> to send once.\n",
    );
    return;
  }
  if (cmd === "provider" || (cmd === "codex" && positionals[1] === "review" && opts.page)) {
    if (positionals.length !== 2 || positionals[1] !== "review" || !opts.page || opts.finding)
      throw new Error("select_editor_review_and_guide_pages");
    if (opts["budget-usd"] !== undefined) throw new Error("local_editor_cannot_enforce_a_dollar_budget");
    if (cmd === "codex" && (opts.endpoint !== undefined || opts.model !== undefined || opts["key-env"] !== undefined))
      throw new Error("codex_editor_uses_local_chatgpt_account");
    const { localEditor } = await import("./reader.ts");
    const { compatibleProvider } = await import("./compatible.ts");
    const savedEndpoint = process.env.DOC_MAINTAIN_PROVIDER_ENDPOINT;
    const endpoint = opts.endpoint ?? savedEndpoint;
    // A one-off endpoint must never inherit another provider's credential.
    const savedKey = endpoint === savedEndpoint && process.env.DOC_MAINTAIN_PROVIDER_KEY
      ? "DOC_MAINTAIN_PROVIDER_KEY" : undefined;
    const provider = cmd === "provider" ? compatibleProvider(
      endpoint,
      opts.model ?? process.env.DOC_MAINTAIN_PROVIDER_MODEL,
      opts["key-env"] ?? savedKey,
    ) : undefined;
    output(await localEditor({
      root: repositoryRoot(opts.root ?? process.cwd()), base: opts.base, head: opts.head,
      pages: opts.page, task: opts.task, provider,
    }, opts["accept-disclosure"]));
    return;
  }
  if (cmd === "codex") {
    const action = positionals[1];
    const { codexAccount, codexReview } = await import("./codex.ts");
    if (action === "login" || action === "status" || action === "logout") {
      output(await codexAccount(action));
      return;
    }
    if (action !== "review") throw new Error("select_codex_login_status_logout_or_review");
    if (!opts.finding) throw new Error("finding_required");
    if (opts["budget-usd"] !== undefined) throw new Error("codex_review_uses_chatgpt_plan_allowance");
    const root = repositoryRoot(opts.root ?? process.cwd());
    output(await codexReview(root, opts.base, opts.head, opts.finding, opts["accept-disclosure"]));
    return;
  }
  const root = repositoryRoot(opts.root ?? process.cwd());
  if (cmd === "init") {
    const content = "# yaml-language-server: $schema=https://knowledge-doc.alliecatowo.workers.dev/schemas/docs-maintenance.schema.json\n" + stringifyPolicy(defaultPolicy);
    if (opts.write) {
      if (POLICY_PATHS.some(path => existsSync(resolve(root, path))))
        throw new Error("config_already_exists");
      writeFileSync(resolve(root, "docs-maintenance.yaml"), content, { flag: "wx", mode: 0o644 });
      console.error("Created docs-maintenance.yaml");
    } else if (opts.format === "json") output(defaultPolicy);
    else process.stdout.write(content);
    return;
  }
  if (cmd === "config") {
    if (!["validate", "show"].includes(positionals[1] ?? "")) throw new Error("select_config_show_or_validate");
    const {path, policy} = localPolicy(root, opts.head ?? "worktree");
    const source = path ?? "built-in defaults";
    if (opts.format === "json") output({source, policy_digest: await policyDigest(policy), config: policy});
    else if (positionals[1] === "validate") process.stdout.write("Valid repository policy (" + source + ")\n");
    else process.stdout.write("# " + source + "\n" + stringifyPolicy(policy));
    return;
  }
  if (cmd === "mcp" && positionals[1] === "serve") {
    const { serve } = await import("@doc-maintain/mcp");
    const dev = statSync(root).dev,
      ino = statSync(root).ino;
    const grant = process.env.DOC_MAINTAIN_WRITE_GRANT;
    if (opts["allow-proposal"] && (!/^[a-f\d]{64}$/.test(opts["allow-proposal"]) || !grant))
      throw new Error("explicit_write_grant_required");
    await serve(
      {
        authorize: () => {
          const st = statSync(root);
          if (st.dev !== dev || st.ino !== ino || realpathSync(root) !== root)
            throw new Error("project_root_changed");
        },
        inspect:()=>inspectLocal(root),
        review:opts["egress-grant"]&&process.env.DOC_MAINTAIN_OPENAI_KEY?async(options)=>{
          if(options.grant!==opts["egress-grant"])throw new Error("egress_grant_denied");
          return (await import("./advisory.ts")).reviewLocal({...options,root});
        }:undefined,
        check: (base, head) => checkLocal(root, base, head),
        write:
          opts["allow-proposal"] && grant
            ? {
                grant,
                digest: opts["allow-proposal"],
                apply: (base, head, p) => applyLocal(root, base, head, p),
              }
            : undefined,
      },
      opts.project ?? "local",
    );
    return;
  }
  if (cmd === "apply") {
    if (!opts.proposal || !opts["expected-head"]) throw new Error("proposal_and_expected_head_required");
    if (statSync(opts.proposal).size > 4_000_000) throw new Error("proposal_too_large");
    const envelope = JSON.parse(readFileSync(opts.proposal, "utf8"));
    output(await applyLocal(root, opts.base ?? envelope.base, opts["expected-head"], envelope.proposal));
    return;
  }
  if (cmd === "pre-push") {
    const lines = readFileSync(0, "utf8").trim();
    if (lines.length > 131072) throw new Error("push_ref_limit");
    let code = 0;
    for (const line of lines.split("\n").filter(Boolean)) {
      const [local, tip, remote, prior] = line.split(/\s+/);
      if (
        !local ||
        !remote ||
        !tip ||
        !prior ||
        ![tip, prior].every((s) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s))
      )
        throw new Error("invalid_push_refs");
      if (!remote.startsWith("refs/heads/") || /^0+$/.test(tip)) continue;
      const base = /^0+$/.test(prior) ? opts.base : prior;
      if (!base) {
        console.error("New branch has no comparison base. Supply --base with an available local ref.");
        if (!code) code = 3;
        continue;
      }
      try {
        const a = await checkLocal(root, base, tip);
        console.log(remote + ": " + a.report.status + " (" + a.findings.length + " findings)");
        const next = exitCode[a.report.status];
        if (next === 1 || !code) code = next;
      } catch {
        console.error("Comparison unavailable. Fetch the trusted base explicitly and retry.");
        if (!code) code = 3;
      }
    }
    process.exitCode = code;
    return;
  }
  if (cmd === "bootstrap" && opts.write) {
    output(writeBootstrap(root, opts.base, opts.head));
    return;
  }
  if (cmd === "bootstrap" || cmd === "source-docs") {
    const { head, policy } = capture(root, opts.base, opts.head);
    if(cmd==="bootstrap"){output(planBootstrap(head,policy));return}
    const patches:ReturnType<typeof suggestSourceDoc>=[];
    const limitations=[...(head.limitations??[])];
    let previewBytes=0;
    scan:for(const f of head.files){
      for(const patch of suggestSourceDoc(f,policy)){
        previewBytes+=Buffer.byteLength(patch.before)+Buffer.byteLength(patch.after);
        if(patches.length>=10||previewBytes>2_000_000){limitations.push({scope:"source_docstrings",reason:"preview_limit"});break scan}
        patches.push(patch);
      }
    }
    output({head_sha:head.sha,owner_review_required:true,patches,limitations});
    return;
  }
  if(cmd==="consent"){
    const {consent,grantStatus}=await import("./advisory.ts");
    const id=opts.revoke??opts["grant-status"];
    if(id){output(await grantStatus(root,id,!!opts.revoke));return}
    if(!opts.finding||!opts["budget-usd"])throw new Error("finding_and_budget_required");
    const a=await checkLocal(root,opts.base,opts.head);
    output(await consent(root,a,opts.finding,opts["budget-usd"],!!opts.write,opts["accept-disclosure"]));return;
  }
  if (!["check", "explain", "suggest"].includes(cmd)) throw new Error("unknown_command");
  const a = await checkLocal(root, opts.base, opts.head);
  if (opts.semantic || opts.execution) {
    const {semanticReport,reviewLocal}=await import("./advisory.ts");
    try{
      if(opts.execution && opts.execution!=="local_provider")throw new Error("hosted_execution_unavailable");
      if(!opts.semantic||!opts.provider||!opts["egress-grant"]||!opts["budget-usd"])throw new Error("approved_local_provider_unavailable");
      const result=await reviewLocal({root,base:opts.base,head:opts.head,assessment:a,finding:opts.finding,provider:opts.provider,budget:opts["budget-usd"],grant:opts["egress-grant"],idempotency:opts["idempotency-key"]??"cli-advisory"});
      a.report=result.report;
      if(result.decision!=="review_reference")a.proposals=[];
      if(!opts.format||opts.format==="text")console.log("Advisory: "+(result.decision??"incomplete")+". Estimated provider cost: "+result.cost_micro_usd+" microUSD.");
    }catch(e){
      const code=e instanceof Error && /^[a-z_0-9]{1,100}$/.test(e.message)?e.message:"provider_unavailable_or_uncertain";
      a.report=semanticReport(a.report,null,code);a.proposals=[];
    }
  }
  if (cmd === "check") {
    if (opts.format === "json") output(a.report);
    else if (opts.format === "sarif") output(sarif(a));
    else if (!opts.format || opts.format === "text") {
      console.log(
        a.report.status.toUpperCase() +
          " · " +
          a.findings.length +
          " finding(s) · " +
          a.report.coverage!.required_scopes_completed +
          "/" +
          a.report.coverage!.required_scopes_total +
          " required scopes",
      );
      for (const f of a.findings)
        console.log(
          "\n" +
            f.summary +
            "\n  " +
            f.evidence[0]?.path +
            " " +
            f.evidence[0]?.locator +
            "\n  doc-maintain explain " +
            f.id,
        );
      for (const l of a.report.coverage!.limitations) console.log(l.scope + " — " + l.reason);
    } else throw new Error("unsupported_format");
    process.exitCode = exitCode[a.report.status];
    return;
  }
  const f = a.findings.find((f) => f.id === (opts.finding ?? positionals[1]));
  if (!f) throw new Error("finding_unavailable_recheck_same_snapshot");
  if (cmd === "explain") {
    output(f);
    return;
  }
  const p = a.proposals.find((p) => p.finding_ids.includes(f.id));
  if (!p) throw new Error("no_validated_proposal");
  output({ base: a.report.base_sha, projection: "review_only", proposal: p });
}
try {
  await main();
} catch (e) {
  const code =
    e instanceof Error && /^[a-z_0-9]{1,100}$/.test(e.message)
      ? e.message
      : "invalid_or_unavailable_repository_input";
  if (opts.format === "json") output(errorReport());
  else if (opts.format === "sarif") output(sarif({ report: errorReport(), findings: [], proposals: [] }));
  console.error(code);
  process.exitCode = 2;
}
