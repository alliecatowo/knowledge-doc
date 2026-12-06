import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { defaultPolicy } from "@doc-maintain/engine";
import { checkLocal } from "../src/local.ts";

test("local CLI logs in and runs a single environment-free Codex review after exact consent", async (t) => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "codex-integration-")));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, "repository");
  execFileSync(fileURLToPath(new URL("../../../fixtures/drift/create-repository.sh", import.meta.url)), [root]);
  const bin = join(temp, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "codex"), `#!/usr/bin/env node
const { createInterface } = require("node:readline");
const assert = require("node:assert/strict");
const { existsSync, writeFileSync, rmSync } = require("node:fs");
const { join } = require("node:path");
if (process.argv.includes("--version")) {
  console.log("codex-cli 0.163.0");
  process.exit(0);
}
assert.equal(process.env.OPENAI_API_KEY, undefined);
assert.equal(process.env.CODEX_ACCESS_TOKEN, undefined);
assert.notEqual(process.env.HOME, process.env.CODEX_HOME);
assert.ok(process.argv.includes("shell_tool"));
assert.ok(process.argv.includes("plugins"));
assert.ok(process.argv.includes("mcp_servers={}"));
const connected = join(process.env.CODEX_HOME, "fixture-connected");
const send = (m) => console.log(JSON.stringify(m));
const emit = (method, params) => send({ method, params });
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  const reply = (result) => send({ id, result });
  switch (method) {
    case "initialize": assert.equal(params.capabilities.experimentalApi, true); reply({}); break;
    case "initialized": break;
    case "account/read": reply({ account: existsSync(connected) ? { type: "chatgpt" } : null }); break;
    case "account/login/start":
      assert.equal(params.type, "chatgptDeviceCode");
      reply({ type: "chatgptDeviceCode", loginId: "fixture-login", verificationUrl: "https://auth.openai.com/codex/device", userCode: "FAKE-1234" });
      writeFileSync(connected, "");
      emit("account/login/completed", { loginId: "fixture-login", success: true });
      break;
    case "account/logout": rmSync(connected, { force: true }); reply({}); break;
    case "config/read": reply({ config: { mcp_servers: {}, chatgpt_base_url: "https://chatgpt.com/backend-api/" } }); break;
    case "thread/start":
      assert.deepEqual(params.environments, []);
      assert.deepEqual(params.dynamicTools, []);
      assert.equal(params.approvalPolicy, "never");
      assert.equal(params.ephemeral, true);
      assert.equal(params.cwd, process.cwd());
      assert.equal(params.model, "gpt-6-luna");
      reply({ thread: { id: "fixture-thread", ephemeral: true }, sandbox: { type: "readOnly", networkAccess: false }, model: params.model, modelProvider: params.modelProvider, approvalPolicy: params.approvalPolicy, cwd: params.cwd, instructionSources: [] });
      break;
    case "turn/start": {
      assert.deepEqual(params.environments, []);
      assert.equal(params.threadId, "fixture-thread");
      const input = JSON.parse(params.input[0].text);
      let text;
      if (Array.isArray(input)) {
        assert.deepEqual(input.map((s) => s.kind), ["documented", "previous", "current"]);
        assert.ok(input.every((s) => Object.keys(s).length === 2 && s.declaration.startsWith("createClient(")));
        text = '{"decision":"review_reference"}';
      } else {
        assert.equal(input.reader_task, "setup");
        assert.deepEqual(input.excerpts.map(e => e.path), ["docs/start.md", "docs/setup.md"]);
        assert.ok(input.excerpts.every(e => Object.keys(e).sort().join(",") === "excerpt,id,line,path"));
        assert.ok(params.outputSchema.properties.findings);
        text = JSON.stringify({ findings: [{doc: "d1", source: "d2", kind: "supported_edit",
          summary: "The two guides disagree about the first setup step.",
          recommendation: "Open the setup page before creating a project.",
          original: input.excerpts[0].excerpt, replacement: input.excerpts[1].excerpt}] });
      }
      reply({ turn: { id: "fixture-turn" } });
      const keys = { threadId: "fixture-thread", turnId: "fixture-turn" };
      emit("item/completed", { ...keys, item: { type: "agentMessage", text } });
      emit("turn/completed", { ...keys, turn: { id: "fixture-turn", status: "completed" } });
      break;
    }
    default: throw Error("Unexpected request: " + method);
  }
});
`, { mode: 0o755 });

  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=Fixture",
    "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" }).trim();
  const apiChange = git("rev-parse", "HEAD");
  git("checkout", "--detach", "-q", "HEAD^");
  writeFileSync(join(root, "docs-maintenance.yaml"), JSON.stringify({ ...defaultPolicy,
    inference: { enabled: true, profile_ref: "codex-reference-review-v1" } }));
  git("add", "docs-maintenance.yaml");
  git("commit", "-qm", "Authorize local Codex reviews");
  git("cherry-pick", apiChange);
  const evaluation = await checkLocal(root, "HEAD^", "HEAD");
  const finding = evaluation.findings.find((f) => f.rule_id === "api.signature")!;
  assert.ok(finding);
  const env = { ...process.env, PATH: [bin, process.env.PATH].join(delimiter),
    XDG_STATE_HOME: join(temp, "state"), OPENAI_API_KEY: "hidden-api-key", CODEX_ACCESS_TOKEN: "hidden-token" };
  const cli = fileURLToPath(new URL("../src/main.ts", import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, "codex", ...args], {
    cwd: root, env, encoding: "utf8", timeout: 10000,
  });
  const review = ["review", "--base", "HEAD^", "--head", "HEAD", "--finding", finding.id];
  assert.deepEqual(JSON.parse(run("status").stdout), { connected: false });
  const preview = JSON.parse(run(...review).stdout);
  assert.equal(preview.state, "preview");
  assert.equal(preview.model, "gpt-6-luna");
  assert.equal(preview.submitted.length, 3);
  assert.doesNotMatch(JSON.stringify(preview.submitted), /src\/client|README|new Client/);
  assert.match(run(...review, "--accept-disclosure", "wrong").stderr, /accept_current_disclosure_digest/);
  assert.match(run(...review, "--accept-disclosure", preview.disclosure_digest).stderr, /codex_chatgpt_account_required/);
  const login = run("login");
  assert.deepEqual(JSON.parse(login.stdout), { connected: true });
  assert.ok(login.stderr.split("\n").includes(
    "Open https://auth.openai.com/codex/device and enter this one-time code: FAKE-1234",
  ));
  assert.doesNotMatch(login.stdout, /FAKE-1234|hidden-token/);
  const response = run(...review, "--accept-disclosure", preview.disclosure_digest);
  assert.equal(response.status, 0, response.stderr);
  const result = JSON.parse(response.stdout);
  assert.equal(result.decision, "review_reference");
  assert.match(result.reader_note, /before editing/);
  assert.match(run(...review, "--accept-disclosure", preview.disclosure_digest).stderr, /codex_review_already_attempted/);
  assert.match(run(...review.map((arg) => arg === "HEAD^" ? apiChange : arg)).stderr, /incomplete_snapshot|repository_inference_policy_denied|finding_unavailable_recheck/);
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(join(root, "docs", "start.md"), "# Getting started\n\nCreate the project before opening setup.\n");
  writeFileSync(join(root, "docs", "setup.md"), "# Setup\n\nOpen setup before creating a project.\n");
  writeFileSync(join(root, "docs-maintenance.yaml"), JSON.stringify({...defaultPolicy,
    inference: {enabled: true, profile_ref: "codex-editor-v1", max_units_per_run: 1}}));
  git("add", "docs", "docs-maintenance.yaml");
  git("commit", "-qm", "Authorize two-page guide review");
  git("commit", "--allow-empty", "-qm", "Stable guides with no deterministic finding");
  const editorArgs = ["review", "--page", "docs/start.md", "--page", "docs/setup.md", "--task", "setup"];
  const guidePreview = run(...editorArgs);
  assert.equal(guidePreview.status, 0, guidePreview.stderr);
  const guide = JSON.parse(guidePreview.stdout);
  assert.equal(guide.profile, "codex-editor-v1");
  const accepted = run(...editorArgs, "--accept-disclosure", guide.disclosure_digest);
  assert.equal(accepted.status, 0, accepted.stderr);
  const edit = JSON.parse(accepted.stdout).findings[0];
  assert.equal(edit.documentation.line, 3);
  assert.equal(edit.replacement, "Open setup before creating a project.");
  assert.equal(edit.source.path, "docs/setup.md");
  assert.match(run(...editorArgs, "--accept-disclosure", guide.disclosure_digest).stderr, /already_attempted/);
  assert.deepEqual(JSON.parse(run("logout").stdout), { connected: false });
  assert.deepEqual(JSON.parse(run("status").stdout), { connected: false });
  assert.equal(git("status", "--porcelain"), "");
});
