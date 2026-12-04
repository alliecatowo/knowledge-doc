import { openSync, closeSync, constants, mkdirSync, lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, join, relative, isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  digest,
  evaluate,
  policyDigest,
  type Assessment,
  type EvaluationReport,
  type Policy,
} from "@doc-maintain/engine";
import {
  createAdvisoryProvider,
  disclosure,
  disclosureHash,
  profile,
  rateCard,
  model,
  maxCost,
  type Decision,
} from "@doc-maintain/engine/advisory";
import { repositoryRoot, capture, localPolicy } from "./local.ts";

const provider = createAdvisoryProvider({
  invalid: () => new Error("evidence_outside_approved_profile"),
  unavailable: () => new Error("provider_unavailable"),
  invalidCredential: () => new Error("provider_key_unavailable"),
});
const fail = (code: string): never => {
  throw new Error(code);
};
const key = () => process.env.DOC_MAINTAIN_OPENAI_KEY || fail("local_provider_key_required");
const microUsd = (raw: string | number) => {
  if (!/^\d{1,5}(?:\.\d{1,16})?$/.test(String(raw))) fail("invalid_budget_usd");
  const [usd, fraction = ""] = String(raw).split(".");
  const micro = Number(usd) * 1_000_000 + Number(fraction.padEnd(6, "0").slice(0, 6));
  if (micro < maxCost || micro > 10_000_000_000) fail("budget_outside_review_profile");
  return micro;
};
async function scope(root: string) {
  const canonical = repositoryRoot(root),
    st = statSync(canonical);
  return digest(JSON.stringify([canonical, st.dev, st.ino]));
}
function stateDb(root: string) {
  const folder = resolve(
    process.env.DOC_MAINTAIN_STATE_DIR ||
      join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "doc-maintain"),
  );
  const inside = (dir: string) => {
    const p = relative(root, dir);
    return !p || (!p.startsWith(".." + "/") && p !== ".." && !isAbsolute(p));
  };
  if (inside(folder)) fail("state_directory_must_be_outside_repository");
  mkdirSync(folder, { mode: 0o700, recursive: true });
  const canonical = realpathSync(folder),
    st = lstatSync(folder),
    uid = process.getuid?.();
  if (
    inside(canonical) ||
    !st.isDirectory() ||
    uid === undefined ||
    st.uid !== uid ||
    (st.mode & 0o077) !== 0
  )
    fail("private_owner_state_directory_required");
  const path = join(canonical, "review-grants.sqlite");
  const fd = openSync(path, constants.O_CREAT | constants.O_NOFOLLOW | constants.O_RDWR, 0o600);
  closeSync(fd);
  const file = lstatSync(path);
  if (!file.isFile() || file.uid !== uid || file.nlink !== 1 || (file.mode & 0o077) !== 0)
    fail("unsafe_local_state_file");
  const db = new DatabaseSync(path, { allowExtension: false });
  db.exec(`PRAGMA busy_timeout=4000; PRAGMA journal_mode=DELETE; PRAGMA trusted_schema=OFF;
    CREATE TABLE IF NOT EXISTS review_grant (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, evaluation TEXT NOT NULL, finding TEXT NOT NULL,
      key_digest TEXT NOT NULL, disclosure_digest TEXT NOT NULL, budget INTEGER NOT NULL, expires INTEGER NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'ready', request TEXT,
      decision TEXT, cost INTEGER, UNIQUE(project,evaluation,finding,key_digest,disclosure_digest)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS review_run_usage ON review_grant(project,evaluation,state);`);
  return db;
}
interface Grant {
  id: string;
  project: string;
  evaluation: string;
  finding: string;
  key_digest: string;
  disclosure_digest: string;
  budget: number;
  expires: number;
  revoked: number;
  state: string;
  request: string | null;
  decision: Decision | null;
  cost: number | null;
}
interface ReviewOptions {
  root: string;
  base?: string;
  head?: string;
  assessment: Assessment;
  provider: string;
  budget: string | number;
  grant: string;
  idempotency: string;
  finding?: string;
}
function currentGrant(db: DatabaseSync, id: string, project: string): Grant {
  const row = db.prepare("SELECT * FROM review_grant WHERE id=? AND project=?").get(id, project) as
    | Grant
    | undefined;
  return row ?? fail("egress_grant_unavailable");
}
function repoLimits(policy: Policy) {
  const settings = policy.inference;
  if (
    policy.enabled === false ||
    !settings?.enabled ||
    settings.profile_ref !== profile ||
    (settings.credential_ref !== undefined && settings.credential_ref !== "local-default") ||
    !Number.isFinite(settings.max_cost_usd_per_run)
  ) {
    return fail("repository_inference_policy_denied");
  }
  const ceiling = Math.floor(settings.max_cost_usd_per_run! * 1_000_000);
  const units = settings.max_units_per_run ?? 1;
  if (ceiling < maxCost || !Number.isSafeInteger(units) || units < 1 || units > 3) {
    return fail("repository_inference_policy_denied");
  }
  return { ceiling, units };
}
function reserve(db: DatabaseSync, g: Grant, request: string, limits: ReturnType<typeof repoLimits>) {
  // One transaction includes all key versions, findings and operator grants for this evaluation.
  db.exec("BEGIN IMMEDIATE");
  try {
    const usage = db
      .prepare(
        `SELECT COUNT(*) AS units,
      COALESCE(SUM(CASE WHEN state='done' THEN COALESCE(cost, ?) ELSE ? END), 0) AS cost
      FROM review_grant WHERE project=? AND evaluation=? AND state IN ('reserved','dispatched','done')`,
      )
      .get(maxCost, maxCost, g.project, g.evaluation)!;
    if (Number(usage.units) >= limits.units || Number(usage.cost) + maxCost > limits.ceiling)
      fail("repository_run_budget_exhausted");
    const changed = db
      .prepare(
        "UPDATE review_grant SET state='reserved',request=? WHERE id=? AND state='ready' AND revoked=0 AND expires>?",
      )
      .run(request, g.id, Date.now());
    if (!changed.changes) fail("grant_already_bound_to_request");
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
export async function consent(
  root: string,
  assessment: Assessment,
  findingId: string,
  budget: string,
  write: boolean,
  accept?: string,
) {
  const finding =
    assessment.findings.find((f) => f.id === findingId) ?? fail("finding_unavailable_recheck");
  if (!assessment.report.completed) fail("incomplete_snapshot");
  const base = assessment.report.base_sha;
  if (!base || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base)) fail("committed_policy_required");
  const committed = localPolicy(root, base!);
  if (!committed.path || (await policyDigest(committed.policy)) !== assessment.report.policy_digest)
    fail("repository_inference_policy_denied");
  const limits = repoLimits(committed.policy);
  const submitted = provider.approvedSnippets(finding),
    cap = microUsd(budget),
    hash = await disclosureHash();
  const info = {
    provider: "OpenAI",
    model,
    profile,
    repository_max_units: limits.units,
    repository_max_cost_micro_usd: limits.ceiling,
    rate_card: rateCard,
    disclosure,
    disclosure_digest: hash,
    submitted,
    max_cost_micro_usd: maxCost,
    approved_cap_micro_usd: cap,
    evaluation_id: assessment.report.evaluation_id,
    finding_id: finding.id,
  };
  if (!write) return info;
  if (accept !== hash) fail("accept_current_disclosure_digest");
  const project = await scope(root),
    keyDigest = await digest(key()),
    db = stateDb(root);
  try {
    db.prepare(
      "INSERT OR IGNORE INTO review_grant(id,project,evaluation,finding,key_digest,disclosure_digest,budget,expires) VALUES(?,?,?,?,?,?,?,?)",
    ).run(
      randomUUID(),
      project,
      assessment.report.evaluation_id,
      finding.id,
      keyDigest,
      hash,
      cap,
      Date.now() + 86_400_000,
    );
    const row = db
      .prepare(
        "SELECT id,state,revoked,expires,budget FROM review_grant WHERE project=? AND evaluation=? AND finding=? AND key_digest=? AND disclosure_digest=?",
      )
      .get(project, assessment.report.evaluation_id, finding.id, keyDigest, hash)!;
    if (row.revoked || Number(row.expires) < Date.now() || Number(row.budget) !== cap)
      fail("prior_grant_inactive_or_has_another_cap");
    return {
      ...info,
      egress_grant_id: row.id,
      state: row.state,
      expires_at: new Date(Number(row.expires)).toISOString(),
    };
  } finally {
    db.close();
  }
}
export async function grantStatus(root: string, id: string, revoke = false) {
  const project = await scope(root),
    db = stateDb(root);
  try {
    if (revoke) db.prepare("UPDATE review_grant SET revoked=1 WHERE id=? AND project=?").run(id, project);
    const g = currentGrant(db, id, project);
    return {
      id: g.id,
      state: g.state,
      revoked: !!g.revoked,
      decision: g.decision,
      estimated_cost_micro_usd: g.cost,
      reserved_micro_usd: ["reserved", "dispatched"].includes(g.state) ? maxCost : 0,
      expires_at: new Date(g.expires).toISOString(),
    };
  } finally {
    db.close();
  }
}
export function semanticReport(
  input: EvaluationReport,
  decision: Decision | null,
  reason = "insufficient_evidence",
): EvaluationReport {
  const report = structuredClone(input),
    coverage = report.coverage;
  if (!coverage) return report;
  const complete = decision === "review_reference" || decision === "ask_owner";
  coverage.required_scopes_total++;
  if (complete) coverage.required_scopes_completed++;
  else coverage.limitations.push({ scope: "semantic", reason });
  coverage.ratio = coverage.required_scopes_completed / coverage.required_scopes_total;
  report.completed = report.completed && complete;
  if (report.status !== "fail" && report.status !== "error")
    report.status = report.completed ? "warn" : "incomplete";
  report.checks.push({
    id: "semantic." + (decision ?? "unavailable"),
    completed: complete,
    status: complete ? "warn" : "incomplete",
  });
  return report;
}
export async function reviewLocal(o: ReviewOptions) {
  if (o.provider !== profile) fail("unapproved_local_provider_profile");
  const cap = microUsd(o.budget),
    apiKey = key(),
    keyDigest = await digest(apiKey),
    hash = await disclosureHash();
  const project = await scope(o.root),
    db = stateDb(o.root);
  const request = await digest(
    JSON.stringify([o.assessment.report.evaluation_id, o.grant, o.idempotency, cap]),
  );
  let reserved = false,
    dispatched = false;
  try {
    function verify() {
      const g = currentGrant(db, o.grant, project);
      if (
        g.revoked ||
        Date.now() >= g.expires ||
        g.key_digest !== keyDigest ||
        g.disclosure_digest !== hash ||
        cap > g.budget ||
        g.evaluation !== o.assessment.report.evaluation_id ||
        (o.finding && g.finding !== o.finding)
      )
        fail("egress_grant_denied");
      return g;
    }
    const g = verify();
    if (g.state === "done" && g.request === request)
      return {
        decision: g.decision,
        report: semanticReport(o.assessment.report, g.decision),
        cost_micro_usd: g.cost,
      };
    if (g.state !== "ready")
      fail(
        g.request === request ? "provider_effect_pending_or_uncertain" : "grant_already_bound_to_request",
      );
    if (!o.assessment.report.completed) fail("incomplete_snapshot");
    const finding =
      o.assessment.findings.find((f) => f.id === g.finding) ?? fail("finding_unavailable_recheck");
    const input = provider.approvedSnippets(finding);
    const recheck = async () => {
      verify();
      const captured = capture(o.root, o.base, o.head);
      const limits = repoLimits(captured.policy);
      const fresh = await evaluate(captured);
      if (fresh.report.evaluation_id !== g.evaluation || (await scope(o.root)) !== project)
        fail("changed_snapshot_requires_new_grant");
      if (!reserved) {
        reserve(db, g, request, limits);
        reserved = true;
      }
    };
    const result = await provider.classify(apiKey, input, recheck, async () => {
      const sent = db
        .prepare(
          "UPDATE review_grant SET state='dispatched' WHERE id=? AND request=? AND state='reserved' AND revoked=0 AND expires>?",
        )
        .run(g.id, request, Date.now());
      if (!sent.changes) fail("egress_grant_denied");
      dispatched = true;
    });
    db.prepare(
      "UPDATE review_grant SET state='done',decision=?,cost=? WHERE id=? AND request=? AND state='dispatched'",
    ).run(result.decision, result.cost_micro_usd, g.id, request);
    return {
      decision: result.decision,
      report: semanticReport(o.assessment.report, result.decision),
      cost_micro_usd: result.cost_micro_usd,
    };
  } catch (e) {
    // Ambiguous post-dispatch calls retain their entire reservation. No automatic retry.
    if (reserved && !dispatched)
      db.prepare(
        "UPDATE review_grant SET state='ready',request=NULL WHERE id=? AND state='reserved' AND request=?",
      ).run(o.grant, request);
    throw e;
  } finally {
    db.close();
  }
}
