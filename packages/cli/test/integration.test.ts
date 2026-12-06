import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, cpSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { capture, checkLocal, applyLocal } from "../src/local.ts";
const entry = fileURLToPath(new URL("../src/main.ts", import.meta.url));
function git(root: string, ...args: string[]) {
  return execFileSync(
    "git",
    ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", "-C", root, ...args],
    { encoding: "utf8" },
  ).trim();
}
function setup() {
  const root = mkdtempSync(join(tmpdir(), "doc-project-"));
  git(root, "init", "-q", "--template=");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.invalid");
  for (const stage of ["base", "head"]) {
    cpSync(fileURLToPath(new URL("../../../fixtures/drift/" + stage, import.meta.url)), root, {
      recursive: true,
    });
    git(root, "add", ".");
    git(root, "commit", "-qm", stage);
  }
  return root;
}
function cli(root: string, ...args: string[]) {
  return spawnSync(process.execPath, [entry, ...args, "--root", root], {
    encoding: "utf8",
    timeout: 15_000,
  });
}
test("CLI gates, evidence, preimage-safe apply and exact Git index/worktree semantics", async (t) => {
  const root = setup();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const raw = cli(root, "check", "--base", "HEAD^", "--head", "HEAD", "--format", "json");
  assert.equal(raw.status, 0, raw.stderr);
  const report = JSON.parse(raw.stdout);
  assert.equal(report.status, "warn");
  const sarif = JSON.parse(cli(root, "check", "--format", "sarif").stdout);
  assert.equal(sarif.runs[0].results[0].locations[0].physicalLocation.region.startLine, 7);
  const p = JSON.parse(cli(root, "suggest", "--finding", report.finding_ids[0]).stdout).proposal;
  const md = join(root, p.path);
  writeFileSync(md, p.before + "\nHuman edit.\n");
  await assert.rejects(applyLocal(root, "HEAD^", report.head_sha, p), /stale_or_invalid/);
  assert.match(readFileSync(md, "utf8"), /Human edit/);
  writeFileSync(md, p.before);
  const applied = await applyLocal(root, "HEAD^", report.head_sha, p);
  assert.equal(readFileSync(md, "utf8"), p.after);
  assert.equal(readFileSync(join(root, applied.recovery), "utf8"), p.before);
  const fixed = await checkLocal(root, "HEAD^", "worktree");
  assert.equal(fixed.report.status, "pass");
  const staged = await checkLocal(root, "HEAD^", "index");
  assert.equal(staged.report.status, "warn");
  assert.equal(staged.findings[0]!.evidence[0]!.origin, "index");
  assert.equal(staged.findings[0]!.evidence[0]!.commit_sha, null);
  git(root, "add", p.path);
  assert.equal((await checkLocal(root, "HEAD^", "index")).report.status, "pass");
  assert.equal(cli(root, "check", "--base", "--help", "--format", "json").status, 2);
});
test("Symlinks, missing semantic capability and malicious MDX remain incomplete, no customer code runs", async (t) => {
  const root = setup();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const md = join(root, "docs", "api-reference.md");
  rmSync(md);
  symlinkSync("/etc/passwd", md);
  assert.equal((await checkLocal(root, "HEAD^", "worktree")).report.status, "incomplete");
  rmSync(md);
  writeFileSync(md, "## Docs");
  writeFileSync(join(root, "docs", "unsafe.mdx"), "{process.exit(99)}");
  assert.equal(cli(root, "check", "--head", "worktree", "--format", "json").status, 3);
  assert.equal(cli(root, "check", "--semantic", "--format", "json").status, 3);
  assert.equal(cli(root, "check", "--head", "missing-local-ref", "--format", "json").status, 2);
});
test("Git inventory isolates opaque subtrees and still checks unrelated links across commit, index and worktree", async t => {
  const root = mkdtempSync(join(tmpdir(),"doc-paths-")), external = mkdtempSync(join(tmpdir(),"doc-external-"));
  t.after(() => {rmSync(root,{recursive:true,force:true}); rmSync(external,{recursive:true,force:true});});
  git(root,"init","-q","--template=");
  git(root,"config","user.name","Test");
  git(root,"config","user.email","test@example.invalid");
  writeFileSync(join(root,"README.md"),"# Start\n");
  git(root,"add","."); git(root,"commit","-qm","Baseline");
  const base = git(root,"rev-parse","HEAD");
  writeFileSync(join(external,"private.md"),"Outside content must remain unread.");
  symlinkSync(external,join(root,"mount"));
  symlinkSync(join(external,"private.md"),join(root,"skipped.md"));
  // Insert a Git link without cloning or initializing another repository.
  git(root,"update-index","--add","--cacheinfo","160000,"+base+",submodule");
  writeFileSync(join(root,"README.md"),"# Start\n[Mounted](mount/private.md)\n[Submodule](submodule/manual.md)\n[Missing](absent.md)\n");
  mkdirSync(join(root,"notes"));
  writeFileSync(join(root,"notes","tracked.txt"),"tracked content");
  git(root,"add","README.md","mount","skipped.md","notes/tracked.txt");
  git(root,"commit","-qm","Opaque sources");
  for (const revision of ["HEAD","index","worktree"]) {
    const data=capture(root,base,revision);
    assert.equal(data.head.pathsComplete,true);
    assert.deepEqual(data.head.opaquePaths?.sort(),["mount","skipped.md","submodule"]);
    assert.ok(!data.head.paths?.includes("mount"));
    assert.ok(!data.head.files.some(f => f.text.includes("Outside content")));
    const check=await checkLocal(root,base,revision);
    assert.deepEqual(check.findings.filter(f => f.rule_id==="links.missing").map(f=>f.evidence[0]?.locator),["L4"]);
  }
  assert.equal(capture(root,base,"HEAD",undefined,["README.md"]).head.pathsComplete,false);

  // Replace a tracked parent directory in the unstaged worktree. The index
  // remains a regular tree and the filesystem adapter never traverses the symlink.
  rmSync(join(root,"notes"),{recursive:true});
  symlinkSync(external,join(root,"notes"));
  writeFileSync(join(root,"image.png"),"local untracked asset");
  writeFileSync(join(root,"README.md"),"# Guide\n[Mounted](notes/private.md)\n[Image](image.png)\n[Missing](absent.md)\n");
  const unstaged=capture(root,base,"worktree").head;
  assert.ok(unstaged.opaquePaths?.includes("notes"));
  assert.ok(unstaged.paths?.includes("image.png"));
  assert.ok(!unstaged.files.some(f => f.path==="image.png" || f.text.includes("Outside content")));
  const checks=await checkLocal(root,base,"worktree");
  assert.deepEqual(checks.findings.filter(f=>f.rule_id==="links.missing").map(f=>f.evidence[0]?.locator),["L4"]);
  assert.ok(capture(root,base,"index").head.paths?.includes("notes/tracked.txt"));
});
test(
  "MCP discovery, schema-validated parity, scoped job replay and absence of default write grants",
  { timeout: 25_000 },
  async (t) => {
    const root = setup();
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const proc = spawn(process.execPath, [entry, "mcp", "serve", "--root", root], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    t.after(() => proc.kill());
    const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
    let id = 0;
    async function rpc(method: string, params: Record<string, unknown>) {
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
      const res = await lines.next();
      assert.ok(!res.done);
      return JSON.parse(res.value).result;
    }
    const setupResult = await rpc("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    assert.equal(setupResult.serverInfo.name, "doc-maintain");
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const listed = await rpc("tools/list", {});
    assert.ok(
      listed.tools.every(
        (t: { name: string }) => !["doc_apply", "doc_create_pull_request"].includes(t.name),
      ),
    );
    const call = (name: string, args: Record<string, unknown>) =>
      rpc("tools/call", { name, arguments: { project_id: "local", ...args } });
    assert.equal(
      (await call("doc_check", { project_id: "unapproved", base: "HEAD^", head: "HEAD" })).isError,
      true,
    );
    const a = await call("doc_check", { base: "HEAD^", head: "HEAD" });
    const report = JSON.parse(cli(root, "check", "--format", "json").stdout);
    assert.deepEqual(a.structuredContent, report);
    const e = await call("doc_explain", { finding_id: report.finding_ids[0] });
    assert.equal(e.structuredContent.evidence.length, 3);
    const args = {
      evaluation_id: report.evaluation_id,
      mode: "deterministic",
      finding_ids: report.finding_ids,
      idempotency_key: "request-001",
    };
    const j = await call("doc_propose", args);
    assert.equal(j.structuredContent.state, "succeeded");
    assert.deepEqual(await call("doc_propose", args), j);
    assert.equal((await call("doc_propose", { ...args, finding_ids: [] })).isError, true);
    assert.deepEqual(
      (await call("doc_get_job", { job_id: j.structuredContent.job_id })).structuredContent,
      j.structuredContent,
    );
  },
);
test("CLI init refuses overwrite and bootstrap never changes the repository on preview", (t) => {
  const root = setup();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(cli(root, "init", "--write").status, 0);
  assert.equal(cli(root, "init", "--write").status, 2);
  const output = JSON.parse(cli(root, "bootstrap").stdout);
  assert.equal(output.files.length, 6);
  mkdirSync(join(root, "site"));
});
test("new Zola site exports exclusively and a concurrent existing directory is preserved", (t) => {
  const root = setup();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const first = cli(root, "bootstrap", "--write");
  assert.equal(first.status, 0, first.stderr);
  const config = join(root, "site", "zola.toml");
  writeFileSync(config, "owner config");
  assert.equal(cli(root, "bootstrap", "--write").status, 2);
  assert.equal(readFileSync(config, "utf8"), "owner config");
});
test("pre-push consumes every ref and distinguishes deletions and new missing bases", (t) => {
  const root = setup();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const current = git(root, "rev-parse", "HEAD"),
    prior = git(root, "rev-parse", "HEAD^"),
    zero = "0".repeat(40);
  const push = (input: string, ...opts: string[]) =>
    spawnSync(process.execPath, [entry, "pre-push", "--root", root, ...opts], { input, encoding: "utf8" });
  assert.equal(
    push(
      "refs/heads/main " +
        current +
        " refs/heads/main " +
        prior +
        "\n(deletion) " +
        zero +
        " refs/heads/gone " +
        prior +
        "\n",
    ).status,
    0,
  );
  assert.equal(push("refs/heads/topic " + current + " refs/heads/topic " + zero + "\n").status, 3);
  assert.equal(
    push("refs/heads/topic " + current + " refs/heads/topic " + zero + "\n", "--base", "HEAD^").status,
    0,
  );
});
test(
  "2026-07-28 stdio discovery and validation use per-request protocol metadata",
  { timeout: 15_000 },
  async (t) => {
    const root = setup();
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const proc = spawn(process.execPath, [entry, "mcp", "serve", "--root", root], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    t.after(() => proc.kill());
    const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
    let id = 0;
    async function rpc(method: string, params: Record<string, unknown> = {}) {
      proc.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: ++id,
          method,
          params: {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }) + "\n",
      );
      const res = await lines.next();
      assert.ok(!res.done);
      const body = JSON.parse(res.value);
      assert.ok(!body.error, JSON.stringify(body.error));
      return body.result;
    }
    const discovery = await rpc("server/discover");
    assert.equal(
      discovery._meta["io.modelcontextprotocol/serverInfo"].name,
      "doc-maintain",
      JSON.stringify(discovery),
    );
    const listed = await rpc("tools/list");
    assert.ok(listed.tools.some((t: { name: string }) => t.name === "doc_check"));
    const result = await rpc("tools/call", {
      name: "doc_check",
      arguments: { project_id: "local", base: "HEAD^", head: "HEAD" },
    });
    assert.equal(result.structuredContent.status, "warn");
  },
);

test("a repository policy can be initialized, reviewed by revision and validated before commit", (t) => {
  const root=setup()
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  assert.equal(cli(root,"init","--write").status,0)
  const path=join(root,"docs-maintenance.yaml")
  const starter=readFileSync(path,"utf8")
  assert.match(starter,/^# yaml-language-server: \$schema=/)
  assert.match(starter,/^docs:$/m)
  assert.equal(JSON.parse(cli(root,"config","show","--head","HEAD","--format","json").stdout).source,"built-in defaults")
  const stored={...JSON.parse(cli(root,"init","--format","json").stdout),enabled:false}
  mkdirSync(join(root,".github"),{recursive:true})
  rmSync(path)
  writeFileSync(join(root,".github","docs-maintenance.yml"),JSON.stringify(stored))
  git(root,"add",".github/docs-maintenance.yml")
  const staged=JSON.parse(cli(root,"config","validate","--head","index","--format","json").stdout)
  assert.equal(staged.source,".github/docs-maintenance.yml")
  assert.equal(staged.config.enabled,false)
  git(root,"commit","-qm","Set repository policy")
  assert.deepEqual(JSON.parse(cli(root,"config","show","--head","HEAD","--format","json").stdout),staged)
  writeFileSync(path,starter)
  assert.match(cli(root,"config","validate").stderr,/ambiguous_policy/)
  rmSync(path)
  writeFileSync(join(root,".github","docs-maintenance.yml"),"secret_key: example\n")
  assert.equal(cli(root,"config","validate").status,2)
})

test("index policy is available before the first commit and reads the staged blob", (t) => {
  const root = mkdtempSync(join(tmpdir(), "doc-first-policy-"));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  git(root, "init", "-q", "--template=");
  assert.equal(cli(root, "init", "--write").status, 0);
  const current = cli(root, "config", "validate", "--format", "json");
  assert.equal(current.status, 0, current.stderr);
  const starter = JSON.parse(current.stdout);
  git(root, "add", "docs-maintenance.yaml");
  const staged = cli(root, "config", "show", "--head", "index", "--format", "json");
  assert.equal(staged.status, 0, staged.stderr);
  assert.deepEqual(JSON.parse(staged.stdout), starter);

  writeFileSync(join(root, "docs-maintenance.yaml"), JSON.stringify({ ...starter.config, enabled: false }));
  const tracked = cli(root, "config", "show", "--head", "index", "--format", "json");
  assert.equal(tracked.status, 0, tracked.stderr);
  assert.deepEqual(JSON.parse(tracked.stdout), starter);
  assert.equal(JSON.parse(cli(root, "config", "show", "--format", "json").stdout).config.enabled, false);
  assert.equal(cli(root, "config", "show", "--head", "HEAD").status, 2);

  // A conflict outside the policy paths does not change the staged policy. A conflict inside does.
  const blob = git(root, "rev-parse", ":docs-maintenance.yaml");
  function conflicts(path: string) {
    const rows = [`0 ${"0".repeat(blob.length)}`, `100644 ${blob} 1`, `100644 ${blob} 2`];
    execFileSync("git", ["-C", root, "update-index", "--index-info"], {
      input: rows.map((row) => row + "\t" + path + "\n").join(""),
    });
  }
  conflicts("unrelated.md");
  assert.deepEqual(JSON.parse(cli(root, "config", "show", "--head", "index", "--format", "json").stdout), starter);
  conflicts("docs-maintenance.yaml");
  assert.match(cli(root, "config", "validate", "--head", "index").stderr, /unresolved_index_conflict/);
});
