import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createServer, type Server, type RequestListener } from "node:http";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { defaultPolicy } from "@doc-maintain/engine";
import { compatibleProvider } from "../src/compatible.ts";

const project = fileURLToPath(new URL("../../../", import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "knowledge-doc-reader-")));
const distribution = "doc-maintain-0.0.0-editor-node24";
const entry = join(scratch, distribution, "doc-maintain.mjs");
before(() => {
  execFileSync("python3", ["scripts/build-cli-release.py", "--out", scratch, "--version", "0.0.0-editor"], {cwd: project});
  execFileSync("tar", ["-xzf", join(scratch, distribution + ".tar.gz"), "-C", scratch]);
});
after(() => rmSync(scratch, {recursive: true, force: true}));

const oldInstruction = "Create a project before you open setup.";
const supportedInstruction = "Open setup before you create the project.";
const sampleKey = "fixture-only-customer-secret";
const outcome = {doc: "d1", source: "d2", kind: "supported_edit",
  summary: "The getting started page reverses the setup order.",
  recommendation: "Use the order documented in the setup guide.",
  original: oldInstruction, replacement: supportedInstruction};

function repository(policy = {enabled: true, profile_ref: "local-compatible-editor-v1", max_units_per_run: 1}) {
  const root = mkdtempSync(join(scratch, "repo-"));
  const state = mkdtempSync(join(scratch, "state-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "core.hooksPath=/dev/null",
    "-c", "commit.gpgSign=false", "-c", "user.name=Reader", "-c", "user.email=reader@example.invalid", ...args],
    {encoding: "utf8"}).trim();
  git("init", "-q");
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "docs", "start.md"), [
    "---", "private: internal-fixture-value", "---", "# Getting started", "", oldInstruction,
    "", "<!--", "private comment goes here.", "-->", "", "token: TOP-SECRET-UNQUOTED",
    "", "```sh", "private command goes here.", "```", "",
  ].join("\n"));
  writeFileSync(join(root, "docs", "setup.md"), "# Setup\n\n" + supportedInstruction + "\n");
  writeFileSync(join(root, "docs", "unselected.md"), "This entire guide must remain local.");
  writeFileSync(join(root, "docs", "secrets.md"), "Do not send this private guide.");
  writeFileSync(join(root, "docs-maintenance.yaml"), JSON.stringify({...defaultPolicy, inference: policy}));
  git("add", ".");
  git("commit", "-qm", "Two contradictory guides and an approved provider");
  git("commit", "--allow-empty", "-qm", "Unchanged documentation");
  const run = (args: string[], extra: Record<string, string> = {}) => new Promise<{stdout: string; stderr: string; status: number}>(
    done => execFile(process.execPath, [entry, ...args], {
      cwd: root, timeout: 60_000, encoding: "utf8",
      env: {PATH: process.env.PATH, HOME: scratch, XDG_STATE_HOME: state, EDITOR_TEST_KEY: sampleKey, ...extra},
    }, (err, stdout, stderr) => done({stdout, stderr, status: err ? Number(err.code ?? -1) : 0})));
  return {run, root, state, git};
}
async function listen(t: TestContext, handler: RequestListener) {
  const server: Server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return "http://127.0.0.1:" + addr.port + "/v1/chat/completions";
}
const review = (url: string) => ["provider", "review", "--endpoint", url, "--model", "org/editor-7b",
  "--key-env", "EDITOR_TEST_KEY", "--page", "docs/start.md", "--page", "docs/setup.md", "--task", "setup"];
const response = (content: unknown) => JSON.stringify({choices: [{message: {role: "assistant",
  content: JSON.stringify(content)}, finish_reason: "stop"}]});

test("standalone reviewer sends exactly approved prose to a user endpoint and returns two guide citations", async t => {
  let requests = 0;
  const submitted: unknown[] = [];
  const url = await listen(t, async (req, res) => {
    requests++;
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(req.headers.authorization, "Bearer " + sampleKey);
    assert.equal(req.headers["content-type"], "application/json");
    let body = "";
    for await (const chunk of req) body += chunk;
    assert.doesNotMatch(body, /internal-fixture-value|private comment|TOP-SECRET|private command|remain local|EDITOR_TEST_KEY|fixture-only-customer-secret/);
    const input = JSON.parse(body);
    assert.equal(input.model, "org/editor-7b");
    assert.equal(input.max_tokens, 1000);
    assert.equal(input.stream, false);
    assert.equal(input.messages.length, 2);
    assert.deepEqual(JSON.parse(input.messages[1].content), {reader_task: "setup", excerpts: submitted});
    res.end(response({findings: [outcome]}));
  });
  const {run, root, state, git} = repository();
  const args = review(url);
  const draft = await run(args);
  assert.equal(draft.status, 0, draft.stderr);
  const preview = JSON.parse(draft.stdout);
  assert.equal(preview.state, "preview");
  assert.equal(preview.submitted.length, 2);
  assert.equal(preview.submitted[0].line, 6);
  assert.equal(preview.recipient, url);
  assert.doesNotMatch(draft.stdout, /internal-fixture-value|TOP-SECRET|private comment|fixture-only-customer-secret/);
  submitted.push(...preview.submitted.map(({id, path, line, excerpt}: {id: string; path: string; line: number; excerpt: string}) =>
    ({id, path, line, excerpt})));
  assert.match((await run([...args, "--accept-disclosure", "no"])).stderr, /accept_current_disclosure_digest/);
  assert.match((await run([...args, "--accept-disclosure", preview.disclosure_digest], {EDITOR_TEST_KEY: ""})).stderr, /provider_key_unavailable/);
  const changedModel = args.map(value => value === "org/editor-7b" ? "another-model" : value);
  assert.match((await run([...changedModel, "--accept-disclosure", preview.disclosure_digest])).stderr, /accept_current_disclosure_digest/);
  assert.equal(requests, 0);
  writeFileSync(join(root, "docs", "start.md"), "This unpublished local edit must never leave the repository.");
  const consent = ["--accept-disclosure", preview.disclosure_digest];
  const trials = await Promise.all([run([...args, ...consent]), run([...args, ...consent])]);
  const success = trials.find(v => v.status === 0);
  assert.ok(success, JSON.stringify(trials));
  assert.match(trials.find(v => v.status !== 0)!.stderr, /already_attempted/);
  const result = JSON.parse(success.stdout);
  assert.equal(result.usage, "your_provider");
  assert.equal(result.findings[0].documentation.line, 6);
  assert.equal(result.findings[0].source.path, "docs/setup.md");
  assert.equal(result.findings[0].replacement, supportedInstruction);
  const next = JSON.parse((await run(changedModel)).stdout);
  assert.match((await run([...changedModel, "--accept-disclosure", next.disclosure_digest])).stderr, /already_attempted/);
  assert.equal(requests, 1);
  const folder = join(state, "doc-maintain-editor");
  const receipts = readdirSync(folder);
  assert.equal(receipts.length, 1);
  assert.equal(statSync(join(folder, receipts[0]!)).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(folder, receipts[0]!)).length, 0);
  assert.equal(git("status", "--porcelain"), "M docs/start.md");
});

test("one-call local editor turns a blended prerequisite into a question", async t => {
  const {run} = repository();
  const endpoint = await listen(t, (_req,res) => res.end(response({findings:[{
    ...outcome, replacement: "Create a project, then open setup before creating the project.",
  }]})));
  const args = review(endpoint);
  const preview = JSON.parse((await run(args)).stdout);
  const result = await run([...args, "--accept-disclosure", preview.disclosure_digest]);
  assert.equal(result.status, 0, result.stderr);
  const [finding] = JSON.parse(result.stdout).findings;
  assert.equal(finding.kind, "editorial_question");
  assert.equal(finding.replacement, null);
  assert.ok(finding.recommendation.includes(oldInstruction.slice(0,-1)));
});

test("redirects and failed, oversized, ungrounded or credential-bearing responses are never retried or disclosed", async t => {
  let redirected = 0;
  const destination = await listen(t, (_req, res) => { redirected++; res.end(); });
  const scenarios = [
    {name: "redirect", body: "", location: destination},
    {name: "provider error", status: 401, body: "unredacted-provider-error " + sampleKey},
    {name: "unknown evidence", body: response({findings: [{...outcome, source: "private99"}]})},
    {name: "misquote", body: response({findings: [{...outcome, original: "An unsupported line."}]})},
    {name: "credential echo", body: response({findings: [{...outcome, recommendation: sampleKey}]})},
    {name: "mixed invalid response", body: response({findings: [outcome, {...outcome, injected: "unredacted-provider-error"}]})},
    {name: "oversize", body: "x".repeat(40_000)},
  ];
  for (const scenario of scenarios) {
    const {run} = repository();
    let requests = 0;
    const url = await listen(t, (_req, res) => {
      requests++;
      if (scenario.location) res.writeHead(307, {Location: scenario.location});
      else res.statusCode = scenario.status ?? 200;
      res.end(scenario.body);
    });
    const args = review(url);
    const draft = JSON.parse((await run(args)).stdout);
    const accept = [...args, "--accept-disclosure", draft.disclosure_digest];
    const failure = await run(accept);
    assert.equal(failure.status, 2, scenario.name);
    assert.match(failure.stderr, /provider_review_(unavailable|invalid_output)_attempt_consumed/);
    assert.doesNotMatch(failure.stderr + failure.stdout, /fixture-only-customer-secret|unredacted-provider-error/);
    assert.match((await run(accept)).stderr, /already_attempted/);
    assert.equal(requests, 1);
  }
  assert.equal(redirected, 0);
});

test("endpoint and repo policy gates reject unsupported transports and unapproved pages before a request", async t => {
  for (const url of ["http://host.example/v1/chat/completions", "http://localhost/v1/chat/completions",
    "https://user:key@host.example/v1/chat/completions", "https://api.example/v1/chat/completions?key=hidden",
    "https://api.example/v1/responses", "file:///chat/completions"]) {
    assert.throws(() => compatibleProvider(url, "editor", "EDITOR_TEST_KEY"), /_required/);
  }
  assert.throws(() => compatibleProvider("https://api.example/v1/chat/completions", "editor"), /variable_name/);
  assert.equal(compatibleProvider("http://[::1]:7777/v1/chat/completions", "reader").key_env, null);
  let requests = 0;
  const url = await listen(t, (req, res) => { requests++; assert.equal(req.headers.authorization, undefined); res.end(response({findings: []})); });
  const {run, root, git} = repository();
  const args = review(url);
  const draft = JSON.parse((await run(args)).stdout);
  const keyless = args.filter(v => v !== "--key-env" && v !== "EDITOR_TEST_KEY");
  const publicDraft = JSON.parse((await run(keyless)).stdout);
  assert.notEqual(publicDraft.disclosure_digest, draft.disclosure_digest);
  const empty = await run([...keyless, "--accept-disclosure", publicDraft.disclosure_digest]);
  assert.equal(empty.status, 0, empty.stderr);
  assert.deepEqual(JSON.parse(empty.stdout).findings, []);
  assert.match((await run(args.map(s => s === "docs/start.md" ? "docs/secrets.md" : s))).stderr, /outside_repository_policy/);
  assert.match((await run([...args, "--head", "worktree"])).stderr, /committed_editor_snapshot_required/);
  writeFileSync(join(root, "docs-maintenance.yaml"), JSON.stringify({...defaultPolicy, inference: {enabled: false}}));
  git("add", "."); git("commit", "-qm", "Withdraw authorization");
  assert.match((await run([...args, "--accept-disclosure", draft.disclosure_digest])).stderr, /repository_editor_policy_denied/);
  assert.equal(requests, 1);
});

test("the CLI reuses the configured provider and keeps its key scoped to that endpoint", async t => {
  const received: (string | undefined)[] = [];
  const endpoint = await listen(t, (req, res) => {
    received.push(req.headers.authorization);
    res.end(response({findings: []}));
  });
  const otherEndpoint = await listen(t, () => assert.fail("preview must not contact the replacement endpoint"));
  const { run } = repository();
  const environment = {
    DOC_MAINTAIN_PROVIDER_ENDPOINT: endpoint, DOC_MAINTAIN_PROVIDER_MODEL: "my/editor",
    DOC_MAINTAIN_PROVIDER_KEY: sampleKey,
  };
  const args = ["provider", "review", "--page", "docs/start.md"];
  const normal = await run(args, environment);
  assert.equal(normal.status, 0, normal.stderr);
  const draft = JSON.parse(normal.stdout);
  assert.equal(draft.recipient, endpoint);
  assert.equal(draft.model, "my/editor");
  assert.equal(draft.key_env, "DOC_MAINTAIN_PROVIDER_KEY");
  assert.ok(!normal.stdout.includes(sampleKey));
  const changed = await run([...args, "--endpoint", otherEndpoint], environment);
  assert.equal(changed.status, 0, changed.stderr);
  assert.equal(JSON.parse(changed.stdout).key_env, null);
  assert.notEqual(JSON.parse(changed.stdout).disclosure_digest, draft.disclosure_digest);
  const remote = await run([...args, "--endpoint", "https://second.example/v1/chat/completions"], environment);
  assert.match(remote.stderr, /provider_key_environment_variable_name_required/);
  assert.deepEqual(received, []);
  const approved = await run([...args, "--accept-disclosure", draft.disclosure_digest], environment);
  assert.equal(approved.status, 0, approved.stderr);
  assert.deepEqual(received, ["Bearer " + sampleKey]);
});
