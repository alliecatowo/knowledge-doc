import { retainedGuideEdit } from "./review-edits";
import { hostedContext, type ReviewContext } from "./hosted-model";
import { evaluate, type Assessment, type Policy } from "@doc-maintain/engine";
import {
  author,
  hasAuthoring,
  type AuthoredProposal,
  type Change,
} from "./authoring";
import { pullContext, reviewInputs } from "./feedback";
import { authorizeRepo } from "./access";
import { repositoryClient } from "./github";
import { headSha, snapshots, type PolicySource } from "./snapshot";
import {
  sql,
  now,
  id,
  denied,
  digest,
  Fault,
  type Bindings,
  type Run,
  type Repository,
  type Proposal,
} from "./types";

// User idempotency keys must be printable ASCII; this namespace can only be assigned by the server.
export const preparationPrefix = "\x01review-preparation/";
export const preparationJobPrefix = "review-preparation:";
export const preparationAuthority = `SELECT r.source_sha, r.policy_digest FROM repository r JOIN installation i ON (i.id,i.workspace_id)=(r.installation_id,r.workspace_id)
  JOIN workspace w ON w.id=r.workspace_id JOIN repo_grant g ON (g.repository_id,g.workspace_id)=(r.id,w.id)
  JOIN membership m ON (m.workspace_id,m.user_id)=(w.id,g.user_id)
  WHERE (r.workspace_id,r.id,r.generation)=(?,?,?) AND m.user_id=? AND m.status='active'
  AND m.role IN ('owner','admin') AND g.role='admin' AND r.state IN ('active','preview')
  AND w.status='active' AND i.state='active' AND NOT EXISTS(SELECT 1 FROM deletion_tombstone WHERE workspace_id=w.id)`;

export type Artifact = Assessment & {
  policy: Policy;
  hostedContext?: ReviewContext;
  policySource?: PolicySource;
  policyComparisonOnly?: boolean;
  authored?: AuthoredProposal[];
};
export const runFields = (r: Run) => ({
  id: r.id,
  repository_id: r.repository_id,
  status: r.status,
  revision: r.revision,
  mode: ["configuration", "pr_review"].includes(r.mode) ? "check" : r.mode,
  created_at: r.created_at,
  completed_at: r.completed_at,
  quality_gate: r.quality_gate,
  error_code: r.error_code,
  evaluation_id: r.evaluation_id,
});
export const repoFields = (r: Awaited<ReturnType<typeof authorizeRepo>>) => ({
  id: r.id,
  github_repo_id: r.github_repo_id,
  full_name: r.full_name,
  visibility: r.visibility,
  active: r.state === "active" && !r.github_archived,
  can_maintain: r.can_maintain,
  can_administer: r.can_administer,
  status: r.github_archived ? "paused" : r.state,
  default_branch: r.default_branch,
  revision: r.revision,
  coverage_note: "Static analysis of bounded repository content.",
});
export const activation = (r: Repository, defaultSchedule: import("./schedule").Schedule, selfhost: boolean) => ({
  state: r.state,
  maintenance_enabled: !!r.maintenance_enabled,
  review_enabled: !!r.review_enabled,
  approved_policy_digest: r.approved_policy_digest,
  approved_at: r.approved_at,
  default_schedule: defaultSchedule,
  minimum_schedule_interval_hours: selfhost ? 0 : defaultSchedule.minimum_interval_hours,
  schedule: r.maintenance_enabled && r.schedule_json ? JSON.parse(r.schedule_json) : null,
  revision: r.revision,
});
export const proposalFields = (p: Proposal) => ({
  id: p.id,
  run_id: p.run_id,
  mode: p.mode,
  status: p.status,
  revision: p.revision,
  proposal_digest: p.proposal_digest,
  expected_head_sha: p.expected_head_sha,
  policy_digest: p.policy_digest,
  summary: p.summary,
  file_count: p.file_count,
  finding_ids: JSON.parse(p.finding_ids) as string[],
  github_pull_request_url: p.pr_url,
});
export async function requestRun(
  env: Bindings,
  repo: Repository,
  actor: string,
  key: string,
  expectedHead: string | null,
  hash: string,
  writerUntil: number | null = null,
  mode = "check",
  options: unknown = null,
  fromScheduler = false,
) {
  const db = env.DB,
    runId = id();
  await db.batch([
    sql(
      db,
      `INSERT OR IGNORE INTO run (id,workspace_id,repository_id,actor_id,request_key,request_hash,expected_head,created_at,generation,writer_until,mode,options_json,scheduled_ai_grant)
      SELECT ?,?,?,?,?,?,?,?,(SELECT generation FROM repository WHERE id=?),?,?,?,CASE WHEN ? THEN (SELECT id FROM scheduled_review_grant WHERE workspace_id=? AND repository_id=? AND active=1 AND expires_at>?) ELSE NULL END WHERE (SELECT COUNT(*) FROM run WHERE repository_id=? AND status IN ('queued','running'))<3`,
      runId,
      repo.workspace_id,
      repo.id,
      actor,
      key,
      hash,
      expectedHead,
      now(),
      repo.id,
      writerUntil,
      mode,
      options ? JSON.stringify(options) : null,
      Number(fromScheduler),repo.workspace_id,repo.id,Date.now(),
      repo.id,
    ),
    sql(
      db,
      `INSERT OR IGNORE INTO job(id,kind,workspace_id,resource_id) SELECT ?, 'assessment',workspace_id,id FROM run WHERE id=?`,
      id(),
      runId,
    ),
  ]);
  const run = await sql(
    db,
    "SELECT * FROM run WHERE workspace_id=? AND repository_id=? AND request_key=?",
    repo.workspace_id,
    repo.id,
    key,
  ).first<Run>();
  if (!run)
    throw new Fault(
      429,
      "QUOTA_EXCEEDED",
      "Three assessments are already in progress. Wait for one to finish.",
    );
  if (run.request_hash !== hash || run.actor_id !== actor)
    throw new Fault(
      409,
      "CONFLICT",
      "This request key was used for a different assessment.",
    );
  return run;
}
export async function getArtifact(env: Bindings, run: Run) {
  if (!run.artifact_key || !run.expires_at || run.expires_at <= Date.now())
    throw new Fault(
      410,
      "ARTIFACT_EXPIRED",
      "The report has expired or is unavailable. Run a fresh assessment.",
    );
  const obj = await env.ARTIFACTS.get(run.artifact_key);
  if (!obj)
    throw new Fault(
      410,
      "ARTIFACT_EXPIRED",
      "The report is no longer retained. Run a fresh assessment.",
    );
  return obj.json<Artifact>();
}
export async function currentAssessment(env: Bindings, r: Repository) {
  if (!r.source_sha || !r.policy_digest) return null
  const candidates = await sql(
    env.DB,
    `SELECT * FROM run WHERE workspace_id=? AND repository_id=? AND generation=? AND mode='check'
    AND (expected_head IS NULL OR expected_head=?) AND status IN ('succeeded','incomplete') AND artifact_key IS NOT NULL AND expires_at>? ORDER BY completed_at DESC,created_at DESC,id DESC LIMIT 5`,
    r.workspace_id,
    r.id,
    r.generation,
    r.source_sha,
    Date.now(),
  ).all<Run>()
  for (const run of candidates.results) {
    try {
      const artifact = await getArtifact(env, run)
      if (
        !artifact.policyComparisonOnly &&
        artifact.report.head_sha === r.source_sha &&
        artifact.report.policy_digest === r.policy_digest
      )
        return { run, artifact }
    } catch (error) {
      if (!(error instanceof Fault && error.status === 410)) throw error
    }
  }
  return null
}
export async function assess(env: Bindings, runId: string, preparationJob=false) {
  const run = await sql(
    env.DB,
    "SELECT * FROM run WHERE id=?",
    runId,
  ).first<Run>();
  if (!run || !["queued", "running"].includes(run.status)) return;
  const prepareOnly = run.request_key.startsWith(preparationPrefix);
  if (preparationJob && !prepareOnly) throw denied();
  const permission = !prepareOnly && ["check", "pr_review"].includes(run.mode) ? "maintain" : "admin";
  const repo = await authorizeRepo(
    env,
    run.workspace_id,
    run.repository_id,
    run.actor_id,
    permission,
  );
  await sql(
    env.DB,
    "UPDATE run SET status='running',revision=revision+1 WHERE id=? AND status='queued'",
    runId,
  ).run();
  if (repo.generation !== run.generation || (prepareOnly && !["active","preview"].includes(repo.state))) throw denied();
  if (
    run.mode === "pr_review" &&
    (repo.state !== "active" || !repo.review_enabled)
  )
    throw denied();
  const git = await repositoryClient(
    env,
    repo.installation_id,
    repo.github_repo_id,
    run.mode === "pr_review" ? "review-read" : false,
  );
  const review =
    run.mode === "pr_review" ? await reviewInputs(git, repo, run) : undefined;
  const head =
    review?.head ?? (await headSha(git, repo.full_name, repo.default_branch));
  if (run.expected_head && run.expected_head !== head)
    throw new Fault(
      409,
      "STALE_REVISION",
      "A newer commit superseded this assessment.",
    );
  const fromPush = run.request_key.startsWith("push/");
  const snapshotsAtHead = await snapshots(git, repo.full_name, head, review, !fromPush);
  if (run.mode === "pr_review" && snapshotsAtHead.policy.pull_requests?.review === false) throw denied();
  const assessment = await evaluate(snapshotsAtHead);
  if (["bootstrap", "source_docstrings"].includes(run.mode))
    await hasAuthoring(env, repo.workspace_id);
  const authored = prepareOnly ? [] : await author(
    run,
    snapshotsAtHead.head,
    snapshotsAtHead.policy,
    assessment.report,
  );
  if (!["check", "pr_review"].includes(run.mode)) assessment.findings = [];
  if (run.mode !== "check" || prepareOnly) assessment.proposals = [];
  const artifact: Artifact = {
    ...assessment,
    policy: snapshotsAtHead.policy,
    ...(run.mode === "check" && snapshotsAtHead.policy.inference?.enabled !== false && {hostedContext: hostedContext(snapshotsAtHead.head, snapshotsAtHead.base, snapshotsAtHead.policy)}),
    policySource: snapshotsAtHead.policySource,
    policyComparisonOnly: snapshotsAtHead.policyChanged,
    authored,
  };
  if (review) await pullContext(git, repo, run);
  else if ((await headSha(git, repo.full_name, repo.default_branch)) !== head)
    throw new Fault(
      409,
      "STALE_REVISION",
      "A new commit superseded this assessment.",
    );
  const artifactKey =
    run.workspace_id + "/" + repo.id + "/" + runId + "/" + id() + ".json";
  const current = await authorizeRepo(
    env,
    run.workspace_id,
    repo.id,
    run.actor_id,
    permission,
  );
  if (current.generation !== run.generation || (prepareOnly && !["active","preview"].includes(current.state))) throw denied();
  if (prepareOnly && current.default_branch !== repo.default_branch)
    throw new Fault(409, "STALE_REVISION", "The default branch changed during preparation.");
  const expires = Date.now() + 86400000;
  await env.ARTIFACTS.put(artifactKey, JSON.stringify(artifact), {
    customMetadata: { expires: String(expires) },
  });
  if (prepareOnly) {
    try {
      if (await headSha(git,repo.full_name,repo.default_branch)!==head) throw new Fault(409,"STALE_REVISION","A new commit superseded this preparation.");
    } catch (error) {
      await env.ARTIFACTS.delete(artifactKey);
      throw error;
    }
  }
  const { report } = assessment;
  const captureAuthority = prepareOnly ? ` AND EXISTS(${preparationAuthority}
    AND (r.source_sha IS ? OR r.source_sha IS ?))` : "";
  const updates = [
    sql(
      env.DB,
      `UPDATE run SET status=?,revision=revision+1,quality_gate=?,evaluation_id=?,completed_at=?,expires_at=?,artifact_key=?,
      options_json=CASE WHEN mode='configuration' THEN NULL ELSE options_json END
      WHERE id=? AND status='running' AND EXISTS(SELECT 1 FROM repository WHERE id=run.repository_id AND generation=run.generation AND state!='revoked') AND NOT EXISTS(SELECT 1 FROM deletion_tombstone WHERE workspace_id=run.workspace_id)` + captureAuthority,
      report.completed ? "succeeded" : "incomplete",
      report.status,
      report.evaluation_id,
      now(),
      expires,
      artifactKey,
      runId,
      ...(prepareOnly ? [run.workspace_id, repo.id, run.generation, run.actor_id, repo.source_sha, head] : []),
    ),
    sql(
      env.DB,
      `UPDATE repository SET policy_digest=?,source_sha=? WHERE id=? AND EXISTS
      (SELECT 1 FROM run WHERE id=? AND artifact_key=? AND mode='check')
      AND (?=0 OR NOT EXISTS(SELECT 1 FROM run WHERE repository_id=? AND request_key=? AND artifact_key IS NOT NULL))`,
      report.policy_digest,
      head,
      repo.id,
      runId,
      artifactKey,
      Number(snapshotsAtHead.policyChanged),
      repo.id,
      "\x01policy-baseline/" + head,
    ),
  ];
  if (fromPush && !review && snapshotsAtHead.policyChanged) {
    const baselineId = id(), baselineKey = "\x01policy-baseline/" + head;
    updates.push(
      sql(env.DB, `INSERT OR IGNORE INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,expected_head,created_at,generation)
        SELECT ?,workspace_id,repository_id,actor_id,?,?,?,?,generation FROM run WHERE id=? AND artifact_key=?`,
        baselineId, baselineKey, baselineKey, head, now(), run.id, artifactKey),
      sql(env.DB, "INSERT OR IGNORE INTO job(id,kind,workspace_id,resource_id) SELECT ?,'assessment',workspace_id,id FROM run WHERE id=?", id(), baselineId),
    );
  }
  if (report.completed && report.status !== "error")
    for (const p of assessment.proposals.slice(0, 10)) {
      updates.push(
        sql(
          env.DB,
          `INSERT OR IGNORE INTO proposal (id,workspace_id,repository_id,run_id,engine_id,proposal_digest,
      expected_head_sha,policy_digest,summary,finding_ids) SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM run WHERE id=? AND status='succeeded' AND artifact_key=?)
      ON CONFLICT(workspace_id,repository_id,proposal_digest) DO UPDATE SET run_id=excluded.run_id,engine_id=excluded.engine_id
      WHERE proposal.status IN ('validated','approved') AND proposal.expected_head_sha=excluded.expected_head_sha AND proposal.policy_digest=excluded.policy_digest`,
          id(),
          repo.workspace_id,
          repo.id,
          runId,
          p.id,
          p.proposal_digest,
          p.expected_head_sha,
          p.policy_digest,
          p.summary,
          JSON.stringify(p.finding_ids),
          runId,
          artifactKey,
        ),
      );
    }
  for (const p of authored)
    updates.push(
      sql(
        env.DB,
        `INSERT OR IGNORE INTO proposal(id,workspace_id,repository_id,run_id,engine_id,proposal_digest,expected_head_sha,policy_digest,summary,finding_ids,mode,file_count)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM run WHERE id=? AND status='succeeded' AND artifact_key=?)
      ON CONFLICT(workspace_id,repository_id,proposal_digest) DO UPDATE SET run_id=excluded.run_id,engine_id=excluded.engine_id
      WHERE proposal.status IN ('validated','approved') AND proposal.expected_head_sha=excluded.expected_head_sha AND proposal.policy_digest=excluded.policy_digest`,
        id(),
        repo.workspace_id,
        repo.id,
        runId,
        p.id,
        p.proposal_digest,
        p.expected_head_sha,
        p.policy_digest,
        p.summary,
        "[]",
        p.mode,
        p.files.length,
        runId,
        artifactKey,
      ),
    );
  const kind =
    run.mode === "pr_review"
      ? artifact.policy.pull_requests?.review === false ? null : "check"
      : (artifact.policy as { dashboard?: { enabled: boolean } }).dashboard
            ?.enabled &&
          current.github_permissions.issues === "write" &&
          current.maintenance_enabled
        ? "dashboard"
        : null;
  if (
    !prepareOnly && kind &&
    current.state === "active" &&
    current.approved_policy_digest === report.policy_digest
  ) {
    updates.push(
      sql(
        env.DB,
        `INSERT OR IGNORE INTO github_feedback(id,workspace_id,repository_id,run_id,kind)
      SELECT ?,workspace_id,repository_id,id,? FROM run WHERE id=? AND artifact_key=?`,
        kind === "check" ? "check-" + run.id : "dashboard-" + repo.id,
        kind,
        run.id,
        artifactKey,
      ),
    );
  }
  const stored = await env.DB.batch(updates);
  if (!stored[0].meta.changes) {
    await env.ARTIFACTS.delete(artifactKey);
    if (prepareOnly) throw new Fault(409,"STALE_REVISION","The repository changed during preparation.");
    return;
  }
  if (
    !prepareOnly && artifact.policy.pull_requests?.maintenance !== false &&
    run.writer_until &&
    run.writer_until > Date.now() &&
    env.WRITES_ENABLED === "true" &&
    repo.state === "active" &&
    repo.maintenance_enabled &&
    repo.approved_policy_digest === report.policy_digest
  ) {
    await env.DB.batch([
      sql(
        env.DB,
        `UPDATE proposal SET status='publishing',actor_id=?,writer_until=?,revision=revision+1 WHERE id=(
        SELECT p.id FROM proposal p JOIN repository r ON p.repository_id=r.id WHERE p.run_id=? AND p.status='validated' AND p.hosted_review_id IS NULL
        AND r.state='active' AND r.maintenance_enabled=1 AND r.generation=? AND r.approved_policy_digest=p.policy_digest
        AND NOT EXISTS(SELECT 1 FROM proposal other WHERE other.repository_id=r.id AND other.status IN ('publishing','open'))
        AND NOT EXISTS(SELECT 1 FROM finding_decision d WHERE d.repository_id=r.id AND d.finding_id IN (SELECT value FROM json_each(p.finding_ids)) AND d.decision!='reopen' AND (d.expires_at IS NULL OR d.expires_at>?))
        ORDER BY p.id LIMIT 1)`,
        run.actor_id,
        run.writer_until,
        runId,
        run.generation,
        now(),
      ),
      sql(
        env.DB,
        "INSERT OR IGNORE INTO job(id,kind,workspace_id,resource_id) SELECT ?,'publish',workspace_id,id FROM proposal WHERE run_id=? AND status='publishing'",
        id(),
        runId,
      ),
    ]);
  }
}
export async function findRun(env: Bindings, repo: Repository, runId?: string) {
  const selected = runId
    ? await sql(
        env.DB,
        "SELECT * FROM run WHERE workspace_id=? AND repository_id=? AND id=? AND generation=?",
        repo.workspace_id,
        repo.id,
        runId,
        repo.generation,
      ).first<Run>()
    : await sql(
        env.DB,
        "SELECT * FROM run WHERE workspace_id=? AND repository_id=? AND generation=? AND mode='check' AND artifact_key IS NOT NULL ORDER BY created_at DESC LIMIT 1",
        repo.workspace_id,
        repo.id,
        repo.generation,
      ).first<Run>();
  if (!selected) throw denied();
  return selected;
}
export async function evidenceId(run: string, finding: string, index: number) {
  const hex = await digest([run, finding, index].join("/"));
  return (
    hex.slice(0, 8) +
    "-" +
    hex.slice(8, 12) +
    "-8" +
    hex.slice(13, 16) +
    "-a" +
    hex.slice(17, 20) +
    "-" +
    hex.slice(20, 32)
  );
}
export async function findingRows(a: Artifact, r: Run) {
  return Promise.all(
    a.findings.map(async ({ evidence, reader_task: _, ...f }) => ({
      ...f,
      run_id: r.id,
      revision: 0,
      evidence_ids: await Promise.all(
        evidence.map((__, i) => evidenceId(r.id, f.id, i)),
      ),
    })),
  );
}
export async function findProposal(
  env: Bindings,
  repo: Repository,
  id: string,
) {
  const p = await sql(
    env.DB,
    "SELECT p.* FROM proposal p JOIN run r ON r.id=p.run_id JOIN repository repo ON repo.id=p.repository_id WHERE p.workspace_id=? AND p.repository_id=? AND p.id=? AND r.generation=repo.generation",
    repo.workspace_id,
    repo.id,
    id,
  ).first<Proposal>();
  if (!p) throw denied();
  return p;
}
export async function proposedChanges(
  env: Bindings,
  repo: Repository,
  p: Proposal,
) {
  const run = await findRun(env, repo, p.run_id);
  const a = await getArtifact(env, run);
  if (p.hosted_review_id) {
    const edit = await retainedGuideEdit(env, repo, run, a, p.hosted_review_id, p.engine_id);
    if (edit.proposal_digest !== p.proposal_digest) throw denied();
    return {files:[edit.change],policy:a.policy,citations:edit.citations};
  }
  if (p.mode !== "maintenance") {
    const group = a.authored?.find(
      (x) =>
        x.id === p.engine_id &&
        x.mode === p.mode &&
        x.proposal_digest === p.proposal_digest,
    );
    if (!group) throw denied();
    const options = p.mode === "bootstrap" ? JSON.parse(run.options_json ?? "{}") : {};
    return { files: group.files, policy: a.policy, outputDir: options.output_dir, generator: options.generator };
  }
  const patch = a.proposals.find(
    (v) => v.id === p.engine_id && v.proposal_digest === p.proposal_digest,
  );
  if (
    !patch ||
    (await digest(patch.before)) !== patch.preimage_digest ||
    (await digest(patch.after)) !== patch.postimage_digest
  )
    throw denied();
  return {
    files: [
      {
        path: patch.path,
        before: patch.before,
        after: patch.after,
      } satisfies Change,
    ],
    policy: a.policy,
  };
}
