#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync, statSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { applyLocal, capture, checkLocal, repositoryRoot, writeBootstrap } from "./local.ts";
import {
  defaultPolicy,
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
      "doc-maintain <init | check | explain | suggest | apply | bootstrap | source-docs | mcp serve>\n  --root <repository> --base <ref> --head <ref|index|worktree> --format <text|json|sarif>\n",
    );
    return;
  }
  const root = repositoryRoot(opts.root ?? process.cwd());
  if (cmd === "init") {
    const content = JSON.stringify(defaultPolicy, null, 2) + "\n";
    if (opts.write) {
      if (
        ["", ".github/"].some((prefix) =>
          ["yaml", "yml", "json"].some((ext) =>
            existsSync(resolve(root, prefix + "docs-maintenance." + ext)),
          ),
        )
      )
        throw new Error("config_already_exists");
      writeFileSync(resolve(root, "docs-maintenance.yaml"), content, { flag: "wx", mode: 0o644 });
      console.error("Created docs-maintenance.yaml");
    } else process.stdout.write(content);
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
    output(
      cmd === "bootstrap"
        ? planBootstrap(head, policy)
        : {
            head_sha: head.sha,
            owner_review_required: true,
            patches: head.files.flatMap((f) => suggestSourceDoc(f, policy)),
          },
    );
    return;
  }
  if (!["check", "explain", "suggest"].includes(cmd)) throw new Error("unknown_command");
  const a = await checkLocal(root, opts.base, opts.head);
  if (opts.semantic || opts.execution) {
    const c = a.report.coverage!;
    c.required_scopes_total++;
    c.ratio = c.required_scopes_completed / c.required_scopes_total;
    c.limitations.push({
      scope: "semantic",
      reason:
        opts.execution === "service"
          ? "hosted_execution_unavailable"
          : "approved_local_provider_unavailable",
    });
    a.report.completed = false;
    if (a.report.status !== "fail") a.report.status = "incomplete";
    a.report.checks.push({ id: "semantic", status: "incomplete", completed: false });
    a.proposals = [];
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
    e instanceof Error && /^[a-z_]{1,100}$/.test(e.message)
      ? e.message
      : "invalid_or_unavailable_repository_input";
  if (opts.format === "json") output(errorReport());
  else if (opts.format === "sarif") output(sarif({ report: errorReport(), findings: [], proposals: [] }));
  console.error(code);
  process.exitCode = 2;
}
