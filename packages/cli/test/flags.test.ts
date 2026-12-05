import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { EvaluationReport, Finding, Proposal } from "@doc-maintain/engine";

const project = fileURLToPath(new URL("../../../", import.meta.url));
const descriptor = "{ type: 'string', short: 'p' }";
const guide = [
  "# Start the server",
  "",
  "Run `sample-tool --port 3000` to start.",
  "",
  "Run `other-tool --port 3000` to start.",
  "",
].join("\n");
const guidePath = "docs/guide.md";
const sourcePath = "src/cli.mjs";
const usagePath = "src/cli.test.mjs";
let scratch: string;
let entry: string;

before(() => {
  scratch = mkdtempSync(join(tmpdir(), "doc-cli-flags-"));
  const distribution = "doc-maintain-0.0.0-smoke-node24";
  execFileSync("python3", ["scripts/build-cli-release.py", "--out", scratch, "--version", "0.0.0-smoke"], { cwd: project });
  execFileSync("tar", ["-xzf", join(scratch, distribution + ".tar.gz"), "-C", scratch]);
  entry = join(scratch, distribution, "doc-maintain.mjs");
});
after(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

function git(root: string, ...args: string[]) {
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false",
    "-c", "user.name=Reader", "-c", "user.email=reader@example.invalid", "-C", root, ...args],
  { encoding: "utf8" }).trimEnd();
}

function registry(options: string, read: string) {
  return [
    "#!/usr/bin/env node",
    "import { parseArgs } from 'node:util';",
    `const { values } = parseArgs({ options: { ${options} } });`,
    `const listenPort = ${read};`,
    "console.log(listenPort);",
    "",
  ].join("\n");
}
const oldSource = registry(`port: ${descriptor}`, "values.port");
const newSource = registry(`'listen-port': ${descriptor}`, "values['listen-port']");
const aliasSource = registry(
  `port: ${descriptor}, 'listen-port': { type: 'string' }`,
  "values['listen-port'] ?? values.port",
);

function usage(flag: string, program = sourcePath) {
  return [
    "import { execFileSync } from 'node:child_process';",
    "import test from 'node:test';",
    `test('starts', () => execFileSync(process.execPath, ['${program}', '${flag}', '3000']));`,
    "",
  ].join("\n");
}
function commit(root: string, message: string) {
  git(root, "add", ".");
  git(root, "commit", "-qm", message);
  return git(root, "rev-parse", "HEAD");
}

function repository(options: { source?: string; testProgram?: string; docs?: string; otherBin?: boolean } = {}) {
  const root = mkdtempSync(join(scratch, "repository-"));
  git(root, "init", "-q", "--template=");
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "docs"));
  const bin: Record<string, string> = { "sample-tool": "./src/cli.mjs" };
  if (options.otherBin || options.testProgram) {
    bin["other-tool"] = "./src/other.mjs";
    writeFileSync(join(root, "src/other.mjs"), aliasSource, { mode: 0o755 });
  }
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "sample-tool", type: "module", bin }));
  writeFileSync(join(root, guidePath), options.docs ?? guide);
  writeFileSync(join(root, sourcePath), oldSource, { mode: 0o755 });
  writeFileSync(join(root, usagePath), usage("--port", options.testProgram));
  const base = commit(root, "Publish the original command and guide");
  // Expose only our synthetic bin entries as an installation would, separately from the static analyzer.
  const binDir = mkdtempSync(join(scratch, "commands-"));
  for (const [name, path] of Object.entries(bin)) symlinkSync(join(root, path), join(binDir, name));
  const env = { ...process.env, PATH: binDir + delimiter + process.env.PATH };
  const invoke = (flag: string, program = "sample-tool") =>
    spawnSync(program, [flag, "3000"], { cwd: root, env, encoding: "utf8", timeout: 10_000 });
  assert.equal(invoke("--port").stdout, "3000\n");
  writeFileSync(join(root, sourcePath), options.source ?? newSource);
  writeFileSync(join(root, usagePath), usage("--listen-port", options.testProgram));
  const head = commit(root, "Update the parser and usage test");
  return { root, base, head, invoke };
}

function cli(root: string, ...args: string[]) {
  return spawnSync(process.execPath, [entry, ...args], { cwd: root, encoding: "utf8", timeout: 20_000 });
}
function check(root: string, base: string, head: string, exit: number): EvaluationReport {
  const result = cli(root, "check", "--base", base, "--head", head, "--format", "json");
  assert.equal(result.status, exit, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

test("DQ001: the extracted CLI repairs only the broken public invocation and emits reviewable CI evidence", () => {
  const { root, base, head, invoke } = repository({ otherBin: true });
  const removed = invoke("--port");
  assert.notEqual(removed.status, 0);
  assert.match(removed.stderr, /ERR_PARSE_ARGS_UNKNOWN_OPTION/);
  assert.equal(invoke("--listen-port").stdout, "3000\n");
  assert.equal(invoke("--port", "other-tool").stdout, "3000\n");

  const report = check(root, base, head, 0);
  assert.equal(report.status, "warn");
  assert.equal(report.finding_ids.length, 1);
  const id = report.finding_ids[0]!;
  const explain = cli(root, "explain", id, "--base", base, "--head", head);
  assert.equal(explain.status, 0, explain.stderr);
  const finding: Finding = JSON.parse(explain.stdout);
  assert.equal(finding.rule_id, "cli.option");
  assert.equal(finding.status, "verified_drift");
  assert.match(finding.confidence_basis, /static/i);
  for (const [revision, path, excerpt] of [
    [base, guidePath, "sample-tool --port"],
    [base, sourcePath, "port"],
    [head, sourcePath, "listen-port"],
    [head, usagePath, "--listen-port"],
  ] as const) {
    const citation = finding.evidence.find(e => e.path === path && e.commit_sha === revision && e.excerpt.includes(excerpt));
    assert.ok(citation, `Missing ${revision}:${path} evidence for ${excerpt}`);
    assert.equal(citation.origin, "commit");
    assert.equal(citation.blob_id, git(root, "rev-parse", revision + ":" + path));
  }
  const sarif = cli(root, "check", "--base", base, "--head", head, "--format", "sarif");
  assert.equal(sarif.status, 0, sarif.stderr);
  const [result] = JSON.parse(sarif.stdout).runs[0].results;
  assert.equal(result.ruleId, "cli.option");
  assert.equal(result.partialFingerprints["documentation/v1"], id);
  assert.deepEqual(result.locations[0].physicalLocation, { artifactLocation: { uri: guidePath }, region: { startLine: 3 } });

  const envelope = join(scratch, "flag-fix.json");
  const suggest = cli(root, "suggest", "--finding", id, "--base", base, "--head", head, "--out", envelope);
  assert.equal(suggest.status, 0, suggest.stderr);
  const { proposal }: { proposal: Proposal } = JSON.parse(readFileSync(envelope, "utf8"));
  const corrected = guide.replace("sample-tool --port", "sample-tool --listen-port");
  assert.equal(proposal.path, guidePath);
  assert.equal(proposal.before, guide);
  assert.equal(proposal.after, corrected);
  const apply = () => cli(root, "apply", "--expected-head", head, "--proposal", envelope);
  const applied = apply();
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(readFileSync(join(root, guidePath), "utf8"), corrected);
  assert.equal(readFileSync(join(root, JSON.parse(applied.stdout).recovery), "utf8"), guide);
  assert.equal(git(root, "diff", "--name-only"), guidePath);
  assert.equal(check(root, base, "worktree", 0).status, "pass");
  assert.equal(check(root, base, "index", 0).status, "warn");
  const replay = apply();
  assert.equal(replay.status, 2, replay.stderr);
  assert.match(replay.stderr, /stale_or_invalid_proposal/);
  assert.equal(readFileSync(join(root, guidePath), "utf8"), corrected);
  git(root, "add", guidePath);
  assert.equal(check(root, base, "index", 0).status, "pass");
});

test("DQ002: keeping --port as a working alias preserves the reader's guide", () => {
  const { root, base, head, invoke } = repository({ source: aliasSource });
  for (const flag of ["--port", "--listen-port"]) {
    assert.equal(invoke(flag).stdout, "3000\n");
  }
  const report = check(root, base, head, 0);
  assert.equal(report.status, "pass");
  assert.deepEqual(report.finding_ids, []);
  assert.equal(git(root, "status", "--porcelain"), "");
});

test("a missing option with two possible replacements remains incomplete", () => {
  const ambiguous = registry(`'listen-port': ${descriptor}, 'admin-port': { type: 'string' }`, "values['listen-port'] ?? values['admin-port']");
  const { root, base, head } = repository({ source: ambiguous });
  const report = check(root, base, head, 3);
  assert.equal(report.status, "incomplete");
  assert.ok(report.coverage!.limitations.length);
  assert.deepEqual(report.finding_ids, []);
  assert.equal(git(root, "status", "--porcelain"), "");
});

test("a dynamic registry can retain the old option and requires review", () => {
  const source = registry("...aliases, 'listen-port': { type: 'string' }", "values['listen-port'] ?? values.port")
    .replace("const { values }", `const aliases = { port: ${descriptor} };\nconst { values }`);
  const { root, base, head, invoke } = repository({ source });
  assert.equal(invoke("--port").stdout, "3000\n");
  const report = check(root, base, head, 3);
  assert.equal(report.status, "incomplete");
  assert.deepEqual(report.finding_ids, []);
  assert.equal(git(root, "status", "--porcelain"), "");
});

test("usage of a flag by a different executable cannot corroborate this rename", () => {
  const { root, base, head, invoke } = repository({ testProgram: "src/other.mjs" });
  assert.equal(invoke("--listen-port", "other-tool").stdout, "3000\n");
  const report = check(root, base, head, 3);
  assert.equal(report.status, "incomplete");
  assert.deepEqual(report.finding_ids, []);
  assert.equal(git(root, "status", "--porcelain"), "");
});

test("an invocation owned by another program receives no correction", () => {
  const { root, base, head, invoke } = repository({ otherBin: true, docs: "# Start\n\nRun `other-tool --port 3000` to start.\n" });
  assert.equal(invoke("--port", "other-tool").stdout, "3000\n");
  const report = check(root, base, head, 0);
  assert.deepEqual(report.finding_ids, []);
  assert.equal(git(root, "status", "--porcelain"), "");
});

test("a guide documenting the old flag's rejection retains its counterexample", () => {
  const docs = "# Check your installation\n\nRun `sample-tool --port 3000` to confirm the old flag is rejected.\n";
  const { root, base, head, invoke } = repository({ docs });
  const removed = invoke("--port");
  assert.match(removed.stderr, /ERR_PARSE_ARGS_UNKNOWN_OPTION/);
  const result = cli(root, "check", "--base", base, "--head", head, "--format", "json");
  assert.ok(result.status === 0 || result.status === 3, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).finding_ids, []);
  assert.equal(readFileSync(join(root, guidePath), "utf8"), docs);
});
