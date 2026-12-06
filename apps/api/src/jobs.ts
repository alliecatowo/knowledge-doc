import { ReviewDispositionChanged } from "./review-dispositions";
import { reviewHistoryCutoff, scheduledHostedReview } from "./hosted-inference";
import { assess, preparationJobPrefix, requestRun } from "./runs";
import { publish } from "./writer";
import { exportWorkspace, purgeWorkspace } from "./privacy";
import { nextWindow, planIntervalHours, type Schedule } from "./schedule";
import { Fault, id, now, sql, type Bindings, type Repository } from "./types";
type Job = {
  id: string;
  kind: "assessment" | "publish" | "export" | "deletion";
  workspace_id: string;
  resource_id: string;
  attempts: number;
};
export async function dispatch(env: Bindings) {
  const due = await sql(
    env.DB,
    "SELECT id FROM job WHERE state IN ('pending','sent','working') AND next_at<=? ORDER BY next_at,id LIMIT 10",
    Date.now(),
  ).all<{ id: string }>();
  for (const { id } of due.results) {
    const sent = await sql(
      env.DB,
      "UPDATE job SET state='sent',next_at=? WHERE id=? AND state IN ('pending','sent','working') AND next_at<=?",
      Date.now() + 300000,
      id,
      Date.now(),
    ).run();
    if (sent.meta.changes) await env.JOBS.send({ id });
  }
}
export async function consume(env: Bindings, jobId: string) {
  const lease = id();
  const j = await sql(
    env.DB,
    `UPDATE job SET state='working',lease_id=?,attempts=attempts+1,next_at=?
    WHERE id=? AND (state IN ('pending','sent') OR state='working' AND next_at<=?) RETURNING *`,
    lease,
    Date.now() + 300000,
    jobId,
    Date.now(),
  ).first<Job>();
  if (!j) return;
  const prepareOnly = j.kind === "assessment" && j.resource_id.startsWith(preparationJobPrefix);
  const runId = prepareOnly ? j.resource_id.slice(preparationJobPrefix.length) : j.resource_id;
  try {
    if (j.kind === "assessment") {
      await assess(env, runId, prepareOnly);
      if (!prepareOnly) await scheduledHostedReview(env, runId);
    }
    if (j.kind === "publish") await publish(env, j.resource_id);
    if (j.kind === "export") await exportWorkspace(env, j.resource_id);
    if (j.kind === "deletion") await purgeWorkspace(env, j.workspace_id);
    await sql(
      env.DB,
      "UPDATE job SET state='done',lease_id=NULL WHERE id=? AND lease_id=?",
      j.id,
      lease,
    ).run();
  } catch (e) {
    const fault = e instanceof Fault ? e : null;
    const terminal =
      j.kind !== "deletion" &&
      ((fault && ![429, 503].includes(fault.status)) ||
        (j.kind !== "publish" && j.attempts >= 5));
    const code = fault?.code ?? "PROVIDER_UNAVAILABLE";
    const owned =
      " AND EXISTS (SELECT 1 FROM job WHERE id=? AND lease_id=? AND state='working')";
    const updates: D1PreparedStatement[] = [];
    if (terminal && j.kind === "assessment")
      updates.push(
        sql(
          env.DB,
          "UPDATE run SET status=?,error_code=?,completed_at=?,revision=revision+1,options_json=CASE WHEN mode='configuration' THEN NULL ELSE options_json END WHERE id=? AND status IN ('queued','running')" +
            owned,
          code === "ANALYSIS_INCOMPLETE" ? "incomplete" : "failed",
          code,
          now(),
          runId,
          j.id,
          lease,
        ),
      );
    if (terminal && j.kind === "publish")
      updates.push(
        sql(
          env.DB,
          (fault instanceof ReviewDispositionChanged
            ? "UPDATE proposal SET status='validated',revision=revision+1,actor_id=NULL,writer_until=NULL,scheduled_draft_grant=NULL WHERE id=? AND status='publishing'"
            : "UPDATE proposal SET status='superseded',revision=revision+1 WHERE id=? AND status='publishing'") +
            owned,
          j.resource_id,
          j.id,
          lease,
        ),
      );
    if (terminal && j.kind === "export")
      updates.push(
        sql(
          env.DB,
          "UPDATE data_job SET status='failed' WHERE id=?" + owned,
          j.resource_id,
          j.id,
          lease,
        ),
      );
    updates.push(
      sql(
        env.DB,
        "UPDATE job SET state=?,next_at=?,lease_id=NULL WHERE id=? AND lease_id=?",
        terminal ? "failed" : "pending",
        Date.now() + Math.min(3600000, 15000 * 2 ** Math.min(8, j.attempts)),
        j.id,
        lease,
      ),
    );
    await env.DB.batch(updates);
  }
}
export async function schedules(env: Bindings) {
  const rows = await sql(
    env.DB,
    `SELECT r.*,COALESCE(b.plan_id,'free') plan_id FROM repository r LEFT JOIN billing_projection b ON b.workspace_id=r.workspace_id AND b.status='active' WHERE r.state='active' AND r.maintenance_enabled=1 AND schedule_json IS NOT NULL AND next_schedule_at<=?
    ORDER BY next_schedule_at LIMIT 5`,
    Date.now(),
  ).all<
    Repository & {
      schedule_json: string;
      plan_id: string;
      next_schedule_at: number;
      last_schedule_at: number;
    }
  >();
  for (const r of rows.results) {
    if (!r.approved_by) continue;
    const schedule = JSON.parse(r.schedule_json) as Schedule,
      until = r.next_schedule_at + (schedule.window_minutes ?? 180) * 60000;
    const planHours = planIntervalHours(env.DEPLOYMENT_MODE, r.plan_id);
    const minGap =
      Math.max(planHours, schedule.minimum_interval_hours ?? 24) * 3600000;
    let last = r.last_schedule_at;
    if (until > Date.now() && r.next_schedule_at - last >= minGap) {
      const k = "scheduled/" + r.next_schedule_at;
      try {
        await requestRun(env, r, r.approved_by, k, null, k, until, "check", null, true);
        last = r.next_schedule_at;
      } catch (e) {
        if (e instanceof Fault && e.status === 429) continue;
        throw e;
      }
    }
    await sql(
      env.DB,
      "UPDATE repository SET next_schedule_at=?,last_schedule_at=? WHERE id=? AND next_schedule_at=?",
      nextWindow(schedule, Date.now()),
      last,
      r.id,
      r.next_schedule_at,
    ).run();
  }
}
export async function retention(env: Bindings) {
  const current = Date.now();
  const historyCutoff = reviewHistoryCutoff(current);
  await env.DB.batch([
    sql(env.DB, `DELETE FROM managed_site WHERE NOT EXISTS (SELECT 1 FROM repository r
      JOIN installation i ON (r.installation_id,r.workspace_id)=(i.id,i.workspace_id) JOIN workspace w ON w.id=r.workspace_id
      WHERE (r.id,r.workspace_id,r.generation)=(managed_site.repository_id,managed_site.workspace_id,managed_site.generation)
      AND r.state NOT IN ('revoked','deleting') AND i.state='active' AND w.status!='deleting'
      AND NOT EXISTS(SELECT 1 FROM deletion_tombstone WHERE workspace_id=w.id))`),
    // A stopped Worker cannot deliver a review after its retained source expires.
    // Retire its dispatch identity and release only undelivered included units.
    sql(env.DB, "UPDATE hosted_review SET state='uncertain' WHERE expires_at<=? AND state IN ('prepared','dispatched')", current),
    sql(env.DB, `UPDATE usage_reservation SET status='released',actual_cost=NULL
      WHERE (workspace_id,effect_id) IN (
        SELECT u.workspace_id,u.effect_id FROM usage_reservation u
        LEFT JOIN run r ON r.id=u.run_id AND r.workspace_id=u.workspace_id
        LEFT JOIN hosted_review h ON h.id=u.effect_id AND h.workspace_id=u.workspace_id AND h.run_id=u.run_id
        WHERE u.billing_kind='hosted' AND u.status='reserved' AND u.run_id IS NOT NULL
          AND (r.id IS NULL OR r.expires_at<=? OR h.expires_at<=?)
          AND (h.state IS NULL OR h.state!='completed')
        LIMIT 500)`, current, current),
    // Older Workers can deliver a review between the migration and deployment.
    // Preserve only the count when those valid, previously uncounted results expire.
    sql(env.DB, `DELETE FROM hosted_finding_disposition WHERE (workspace_id,repository_id,review_id) IN (
      SELECT h.workspace_id,h.repository_id,h.id FROM hosted_review h JOIN run a ON (h.workspace_id,h.repository_id,h.run_id)=(a.workspace_id,a.repository_id,a.id)
      JOIN repository r ON (h.workspace_id,h.repository_id)=(r.workspace_id,r.id)
      WHERE h.expires_at<=? OR a.expires_at<=? OR a.artifact_key IS NULL OR h.generation!=r.generation OR r.state IN ('revoked','deleting'))`,current,current),
    sql(env.DB, `UPDATE hosted_review SET finding_count=coalesce(finding_count, CASE
      WHEN state='completed' AND json_valid(findings_json) THEN CASE WHEN json_type(findings_json)='array'
      AND json_array_length(findings_json) BETWEEN 0 AND 3 THEN json_array_length(findings_json) END END),
      findings_json=NULL,navigation_assessed=NULL,navigation_total=NULL WHERE findings_json IS NOT NULL AND
      (expires_at<=? OR (page_path IS NOT NULL AND NOT EXISTS (SELECT 1 FROM run a
        WHERE (a.workspace_id,a.repository_id,a.id,a.generation)=(hosted_review.workspace_id,hosted_review.repository_id,hosted_review.run_id,hosted_review.generation)
        AND a.artifact_key IS NOT NULL AND a.expires_at>?)))`, current,current),
    sql(env.DB, `DELETE FROM hosted_review WHERE created_at<=? AND NOT EXISTS (
      SELECT 1 FROM scheduled_review_grant g WHERE (g.id,g.workspace_id,g.repository_id)=
        (hosted_review.scheduled_ai_grant,hosted_review.workspace_id,hosted_review.repository_id) AND g.active=1 AND g.expires_at>?)`, historyCutoff, current),
    // Active grants still need their dispatch and budget receipts until the grant ends.
    sql(env.DB, "UPDATE hosted_review SET finding_count=NULL WHERE created_at<=? AND finding_count IS NOT NULL", historyCutoff),
  ]);
  const expired = await sql(
    env.DB,
    "SELECT id,artifact_key FROM run WHERE artifact_key IS NOT NULL AND expires_at<=? LIMIT 50",
    current,
  ).all<{ id: string; artifact_key: string }>();
  for (const r of expired.results) {
    await env.ARTIFACTS.delete([r.artifact_key, r.artifact_key + ".index"]);
    await sql(
      env.DB,
      "UPDATE run SET artifact_key=NULL,options_json=NULL WHERE id=?",
      r.id,
    ).run();
  }
  const exports = await sql(
    env.DB,
    "SELECT workspace_id,id FROM data_job WHERE kind='export' AND expires_at<=? LIMIT 50",
    current,
  ).all<{ workspace_id: string; id: string }>();
  for (const j of exports.results) {
    await env.ARTIFACTS.delete(j.workspace_id + "/exports/" + j.id);
    await sql(env.DB, "DELETE FROM data_job WHERE id=?", j.id).run();
  }
  const due = await sql(
    env.DB,
    "SELECT id,workspace_id FROM repository WHERE (state='revoked' AND revoked_at<?) OR state='deleting' LIMIT 5",
    current - 86400000,
  ).all<{ id: string; workspace_id: string }>();
  for (const repo of due.results) {
    const claimed = await sql(
      env.DB,
      "UPDATE repository SET state='deleting' WHERE id=? AND state IN ('revoked','deleting')",
      repo.id,
    ).run();
    if (!claimed.meta.changes) continue;
    const page = await env.ARTIFACTS.list({
      prefix: repo.workspace_id + "/" + repo.id + "/",
      limit: 500,
    });
    if (page.objects.length)
      await env.ARTIFACTS.delete(page.objects.map((o) => o.key));
    if (!page.truncated)
      await sql(
        env.DB,
        "DELETE FROM repository WHERE id=? AND state='deleting'",
        repo.id,
      ).run();
  }
  const monthAgo = current - 30 * 86400000;
  await env.DB.batch([
    sql(
      env.DB,
      "DELETE FROM job WHERE state IN ('done','failed') AND next_at<?",
      monthAgo,
    ),
    sql(
      env.DB,
      `DELETE FROM github_feedback WHERE kind='check' AND state IN ('done','blocked') AND run_id IN (SELECT id FROM run WHERE created_at<?)`,
      new Date(monthAgo).toISOString(),
    ),
    sql(
      env.DB,
      `UPDATE run SET options_json=NULL WHERE options_json IS NOT NULL AND status IN ('canceled','failed') AND created_at<?`,
      new Date(current - 86400000).toISOString(),
    ),
    sql(
      env.DB,
      `UPDATE proposal SET summary='The retained proposal has expired.',finding_ids='[]' WHERE summary!='The retained proposal has expired.'
      AND run_id IN (SELECT id FROM run WHERE expires_at IS NOT NULL AND expires_at<?)`,
      current - 6 * 86400000,
    ),
    sql(
      env.DB,
      "DELETE FROM audit WHERE at < ?",
      new Date(current - 90 * 86400000).toISOString(),
    ),
    sql(
      env.DB,
      "DELETE FROM webhook_receipt WHERE received_at<?",
      current - 7 * 86400000,
    ),
    sql(env.DB, "DELETE FROM installation_flow WHERE expires_at<?", current),
    sql(env.DB, "DELETE FROM creation_request WHERE expires_at<?", current),
    sql(env.DB, "DELETE FROM verification WHERE expiresAt<?", current),
    sql(env.DB, "DELETE FROM session WHERE expiresAt<?", current),
  ]);
}
