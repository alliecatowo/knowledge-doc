import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { defaultPolicy, type Policy } from "@doc-maintain/engine";
import { checkLocal } from "../src/local.ts";
import { consent, grantStatus, reviewLocal } from "../src/advisory.ts";
import { profile, maxCost, model, disclosureHash, costFor } from "@doc-maintain/engine/advisory";
const permitted = {
  enabled: true,
  profile_ref: profile,
  credential_ref: "local-default",
  max_cost_usd_per_run: 0.01,
};
function fixture(root: string) {
  execFileSync(fileURLToPath(new URL("../../../fixtures/drift/create-repository.sh", import.meta.url)), [
    root,
  ]);
}
function setPolicy(root: string, inference: Policy["inference"], secondFinding = false) {
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-C",
        root,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "commit.gpgSign=false",
        ...args,
      ],
      { encoding: "utf8" },
    ).trim();
  const changed = git("rev-parse", "HEAD");
  git("checkout", "--detach", "-q", "HEAD^");
  writeFileSync(join(root, "docs-maintenance.yaml"), JSON.stringify({ ...defaultPolicy, inference }));
  if (secondFinding)
    writeFileSync(
      join(root, "docs/secondary-reference.md"),
      readFileSync(join(root, "docs/api-reference.md")),
    );
  git("add", "--all");
  git("commit", "-qm", "Authorize repository policy");
  git("cherry-pick", changed);
}
test("operator-approved local review caps spend, checks snapshot and key, serializes concurrent attempts, never repeats an uncertain write", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "advisory-test-")),
    root = join(tmp, "repo");
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  fixture(root);
  setPolicy(root, permitted);
  process.env.DOC_MAINTAIN_STATE_DIR = join(tmp, "private");
  process.env.DOC_MAINTAIN_OPENAI_KEY = "fixture-advisory-key";
  const a = await checkLocal(root, "HEAD^", "worktree"),
    f = a.findings[0]!;
  const preview = await consent(root, a, f.id, "0.01", false);
  assert.equal(preview.max_cost_micro_usd, maxCost);
  assert.equal(preview.submitted.length, 3);
  assert.doesNotMatch(JSON.stringify(preview.submitted), /src\/client|new Client|README|token value/);
  await assert.rejects(consent(root, a, f.id, "0.001", false), /budget_outside/);
  await assert.rejects(consent(root, a, f.id, "0.01", true, "wrong"), /accept_current_disclosure/);
  const grant = await consent(root, a, f.id, "0.01", true, await disclosureHash());
  assert.ok("egress_grant_id" in grant);
  const input = {
    root,
    base: "HEAD^",
    head: "worktree",
    assessment: a,
    provider: profile,
    budget: "0.01",
    grant: String(grant.egress_grant_id),
    idempotency: "fixture-one-001",
  };
  let count = 0,
    calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.match(url, /^https:\/\/api\.openai\.com\/v1\/responses(?:\/input_tokens)?$/);
    assert.equal(init.redirect, "error");
    assert.doesNotMatch(String(init.body), /fixture-advisory-key|src\/client.ts|new Client/);
    if (url.endsWith("/input_tokens")) {
      count++;
      return Response.json({ input_tokens: 200 });
    }
    calls++;
    return Response.json({
      model,
      status: "completed",
      usage: { input_tokens: 200, output_tokens: 8 },
      output: [
        { type: "message", content: [{ type: "output_text", text: '{"decision":"review_reference"}' }] },
      ],
    });
  });
  process.env.DOC_MAINTAIN_OPENAI_KEY = "another-fixture-key";
  await assert.rejects(reviewLocal(input), /egress_grant_denied/);
  process.env.DOC_MAINTAIN_OPENAI_KEY = "fixture-advisory-key";
  await assert.rejects(reviewLocal({ ...input, budget: "0.05" }), /egress_grant_denied/);
  const original = f.evidence[0]!.path;
  writeFileSync(join(root, original), a.proposals[0]!.before + "\nHuman edit\n");
  await assert.rejects(reviewLocal(input), /changed_snapshot/);
  assert.equal(count, 0);
  writeFileSync(join(root, original), a.proposals[0]!.before);
  const attempts = await Promise.allSettled([reviewLocal(input), reviewLocal(input)]);
  assert.equal(attempts.filter((r) => r.status === "fulfilled").length, 1);
  const replay = await reviewLocal(input);
  assert.equal(replay.decision, "review_reference");
  assert.equal(replay.cost_micro_usd, costFor(200, 8));
  assert.equal(calls, 1);
  assert.equal(count, 1);
  await assert.rejects(reviewLocal({ ...input, idempotency: "different-payload" }), /already_bound/);
  await grantStatus(root, input.grant, true);
  await assert.rejects(reviewLocal(input), /egress_grant_denied/);
  // Pin a different snapshot and simulate a lost response after provider dispatch.
  const altered = a.proposals[0]!.before + "\nNew maintainer note.\n";
  writeFileSync(join(root, original), altered);
  const b = await checkLocal(root, "HEAD^", "worktree");
  const g = await consent(root, b, b.findings[0]!.id, "0.01", true, await disclosureHash());
  assert.ok("egress_grant_id" in g);
  const other = { ...input, assessment: b, grant: String(g.egress_grant_id) };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.endsWith("/input_tokens")) return Response.json({ input_tokens: 200 });
    throw new Error("lost_response");
  });
  await assert.rejects(reviewLocal(other), /lost_response/);
  const receipt = await grantStatus(root, other.grant);
  assert.equal(receipt.state, "dispatched");
  assert.equal(receipt.reserved_micro_usd, maxCost);
  await assert.rejects(reviewLocal(other), /pending_or_uncertain/);
});

test("local disclosure requires a committed matching policy before any external request", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "advisory-policy-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("unexpected_provider_request");
  });
  const root = join(tmp, "unconfigured");
  fixture(root);
  async function denied(repository: string) {
    const a = await checkLocal(repository, "HEAD^", "worktree");
    await assert.rejects(
      consent(repository, a, a.findings[0]!.id, "0.01", false),
      /repository_inference_policy_denied/,
    );
  }
  await denied(root);
  writeFileSync(
    join(root, "docs-maintenance.yaml"),
    JSON.stringify({ ...defaultPolicy, inference: permitted }),
  );
  await denied(root);
  execFileSync("git", ["-C", root, "add", "docs-maintenance.yaml"]);
  execFileSync("git", [
    "-C",
    root,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "--amend",
    "--no-edit",
    "-q",
  ]);
  await denied(root);
  for (const [n, inference] of [
    { ...permitted, enabled: false },
    { ...permitted, profile_ref: "other" },
    { ...permitted, max_cost_usd_per_run: 0.001 },
    { enabled: true, profile_ref: profile },
    { ...permitted, credential_ref: "workspace-default" },
  ].entries()) {
    const repo = join(tmp, "denied-" + n);
    fixture(repo);
    setPolicy(repo, inference);
    await denied(repo);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("per-evaluation unit and cost limits aggregate concurrent reservations, key changes and settled charges", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "advisory-run-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  process.env.DOC_MAINTAIN_STATE_DIR = join(tmp, "state");
  for (const kind of ["units", "cost"]) {
    const root = join(tmp, kind);
    fixture(root);
    setPolicy(
      root,
      {
        ...permitted,
        ...(kind === "cost" ? { max_units_per_run: 2 } : {}),
        max_cost_usd_per_run: kind === "cost" ? 0.004 : 0.02,
      },
      true,
    );
    const a = await checkLocal(root, "HEAD^", "HEAD");
    assert.equal(a.findings.length, 2);
    async function approve(index: number, key: string) {
      process.env.DOC_MAINTAIN_OPENAI_KEY = key;
      const g = await consent(root, a, a.findings[index]!.id, "0.01", true, await disclosureHash());
      if (!("egress_grant_id" in g)) throw new Error("expected_grant");
      return {
        root,
        base: "HEAD^",
        head: "HEAD",
        assessment: a,
        provider: profile,
        budget: "0.01",
        grant: String(g.egress_grant_id),
        idempotency: "logical-" + index,
      };
    }
    const first = await approve(0, "local-key-one"),
      other = await approve(1, "local-key-two");
    let openCount!: () => void,
      releaseCount!: () => void,
      requests = 0;
    const entered = new Promise<void>((resolve) => {
        openCount = resolve;
      }),
      release = new Promise<void>((resolve) => {
        releaseCount = resolve;
      });
    const transport = t.mock.method(globalThis, "fetch", async (url: string) => {
      requests++;
      if (url.endsWith("/input_tokens")) {
        openCount();
        await release;
        return Response.json({ input_tokens: 4096 });
      }
      return Response.json({
        model,
        status: "completed",
        usage: { input_tokens: 4096, output_tokens: 128 },
        output: [
          { type: "message", content: [{ type: "output_text", text: '{"decision":"review_reference"}' }] },
        ],
      });
    });
    process.env.DOC_MAINTAIN_OPENAI_KEY = "local-key-one";
    const running = reviewLocal(first);
    await entered;
    process.env.DOC_MAINTAIN_OPENAI_KEY = "local-key-two";
    try {
      await assert.rejects(reviewLocal(other), /repository_run_budget_exhausted/);
    } finally {
      releaseCount();
    }
    assert.equal((await running).cost_micro_usd, maxCost);
    await grantStatus(root, first.grant, true);
    await assert.rejects(reviewLocal(other), /repository_run_budget_exhausted/);
    assert.equal(requests, 2);
    transport.mock.restore();
  }
});
