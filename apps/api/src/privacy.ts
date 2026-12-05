import type { Hono } from "hono";
import { authorizeRepo, requireMember } from "./access";
import { body } from "./input";
import { retainedInboxReviews } from "./hosted-inference";
import { getArtifact } from "./runs";
import { cancelBillingForDeletion } from "./billing";
import {
  denied,
  Fault,
  key,
  sql,
  id,
  now,
  list,
  type Bindings,
  type Service,
  type Run,
} from "./types";
const ws = "/api/v1/workspaces/:workspaceId";
const expiredExport = () => new Fault(410, "ARTIFACT_EXPIRED", "Request a fresh export.");
type DataJob = {
  id: string;
  workspace_id: string;
  actor_id: string;
  kind: string;
  status: string;
  created_at: string;
  expires_at: number | null;
  request_key: string;
  include_source: number;
};
const jobFields = (j: DataJob) => ({
  id: j.id,
  kind: j.kind,
  status: j.status,
  created_at: j.created_at,
  error_code: j.status === "failed" ? "PROVIDER_UNAVAILABLE" : null,
});
export async function exportWorkspace(env: Bindings, jobId: string) {
  const j = await sql(
    env.DB,
    `SELECT d.* FROM data_job d JOIN membership m ON m.workspace_id=d.workspace_id AND m.user_id=d.actor_id
    JOIN workspace w ON w.id=d.workspace_id WHERE d.id=? AND d.kind='export' AND m.role='owner' AND m.status='active' AND w.status='active'`,
    jobId,
  ).first<DataJob>();
  if (!j) throw denied();
  if (j.status === "succeeded") return;
  const ws = await sql(
    env.DB,
    "SELECT id,display_name,revision FROM workspace WHERE id=?",
    j.workspace_id,
  ).first();
  const repos = await sql(
    env.DB,
    "SELECT id FROM repository WHERE workspace_id=? ORDER BY id LIMIT 101",
    j.workspace_id,
  ).all<{ id: string }>();
  const included: string[] = [],
    records: unknown[] = [];
  let expires = Date.now() + 3600000;
  if (j.include_source) {
    for (const row of repos.results) {
      const r = await authorizeRepo(env, j.workspace_id, row.id, j.actor_id);
      const recent = await sql(
        env.DB,
        "SELECT * FROM run WHERE workspace_id=? AND repository_id=? AND generation=? AND expires_at>? AND artifact_key IS NOT NULL ORDER BY created_at DESC,id DESC LIMIT 1",
        r.workspace_id, r.id, r.generation,
        Date.now(),
      ).first<Run>();
      const ai = await retainedInboxReviews(env, r);
      expires = Math.min(expires, recent?.expires_at ?? expires, ai.expires ?? expires);
      included.push(r.id);
      records.push({
        repository: { id: r.id, full_name: r.full_name, generation: r.generation },
        latest_assessment: recent ? await getArtifact(env, recent) : null,
        ai_reviews: ai.reviews,
      });
      if (JSON.stringify(records).length > 2_000_000)
        throw new Fault(
          422,
          "UNSUPPORTED_SCOPE",
          "The export exceeds its source-artifact limit.",
        );
    }
  }
  if (expires <= Date.now()) throw expiredExport();
  const exportKey = j.workspace_id + "/exports/" + j.id;
  await env.ARTIFACTS.put(
    exportKey,
    JSON.stringify({
      schema_version: 1,
      created_at: now(),
      workspace: ws,
      repository_ids: included,
      repositories: records,
    }),
    { customMetadata: { expires: String(expires) } },
  );
  const saved = await sql(
    env.DB,
    `UPDATE data_job SET status='succeeded',expires_at=? WHERE id=? AND workspace_id=? AND ?>?
    AND EXISTS(SELECT 1 FROM workspace w JOIN membership m ON w.id=m.workspace_id WHERE w.id=data_job.workspace_id
      AND w.status='active' AND m.user_id=data_job.actor_id AND m.role='owner' AND m.status='active'
      AND NOT EXISTS (SELECT 1 FROM deletion_tombstone t WHERE t.workspace_id=w.id))`,
    expires, j.id, j.workspace_id, expires, Date.now(),
  ).run();
  if (!saved.meta.changes) {
    await env.ARTIFACTS.delete(exportKey);
    throw expiredExport();
  }
}
export async function purgeWorkspace(env: Bindings, workspace: string) {
  const tombstone = await sql(
    env.DB,
    "SELECT 1 FROM deletion_tombstone WHERE workspace_id=? AND purged_at IS NULL",
    workspace,
  ).first();
  if (!tombstone) throw denied();
  await cancelBillingForDeletion(env, workspace);
  const objects = await env.ARTIFACTS.list({
    prefix: workspace + "/",
    limit: 500,
  });
  if (objects.objects.length)
    await env.ARTIFACTS.delete(objects.objects.map((o) => o.key));
  if (objects.truncated)
    throw new Fault(503, "PROVIDER_UNAVAILABLE", "Deletion is continuing.");
  await env.DB.batch([
    sql(
      env.DB,
      "DELETE FROM workspace WHERE id=? AND status='deleting'",
      workspace,
    ),
    sql(
      env.DB,
      "UPDATE deletion_tombstone SET purged_at=? WHERE workspace_id=?",
      Date.now(),
      workspace,
    ),
  ]);
}
export function registerPrivacy(app: Hono<Service>) {
  app.get(ws + "/audit", async (c) => {
    const m = await requireMember(c, ["owner", "admin"]),
      rows = await sql(
        c.env.DB,
        "SELECT id,at,actor_id,action,resource_id,action summary FROM audit WHERE workspace_id=? ORDER BY at DESC LIMIT 100",
        m.workspace_id,
      ).all();
    return c.json(list(rows.results));
  });
  app.post(ws + "/exports", async (c) => {
    const m = await requireMember(c, ["owner"]),
      b = await body(c, "ExportRequest"),
      rid = id(),
      k = key(c);
    await c.env.DB.batch([
      sql(
        c.env.DB,
        `INSERT OR IGNORE INTO data_job(id,workspace_id,actor_id,kind,request_key,created_at,include_source)
        VALUES(?,?,?,'export',?,?,?)`,
        rid,
        m.workspace_id,
        m.user_id,
        k,
        now(),
        b.include_source_artifacts ? 1 : 0,
      ),
      sql(
        c.env.DB,
        "INSERT OR IGNORE INTO job(id,kind,workspace_id,resource_id) SELECT ?,'export',workspace_id,id FROM data_job WHERE id=?",
        id(),
        rid,
      ),
    ]);
    const j = await sql(
      c.env.DB,
      "SELECT * FROM data_job WHERE workspace_id=? AND kind='export' AND request_key=?",
      m.workspace_id,
      k,
    ).first<DataJob>();
    if (
      !j ||
      j.actor_id !== m.user_id ||
      !!j.include_source !== b.include_source_artifacts
    )
      throw new Fault(
        409,
        "CONFLICT",
        "This key identifies another export request.",
      );
    return c.json(jobFields(j), 202);
  });
  app.get(ws + "/jobs/:jobId", async (c) => {
    const m = await requireMember(c, ["owner", "admin"]),
      j = await sql(
        c.env.DB,
        "SELECT * FROM data_job WHERE workspace_id=? AND actor_id=? AND id=?",
        m.workspace_id,
        m.user_id,
        c.req.param("jobId"),
      ).first<DataJob>();
    if (!j) {
      const run = await sql(
        c.env.DB,
        "SELECT * FROM run WHERE workspace_id=? AND id=? AND mode IN ('bootstrap','configuration')",
        m.workspace_id,
        c.req.param("jobId"),
      ).first<Run>();
      if (!run) throw denied();
      await authorizeRepo(c.env, m.workspace_id, run.repository_id, m.user_id);
      return c.json({
        id: run.id,
        kind: run.mode === "bootstrap" ? "bootstrap" : "config_proposal",
        status: run.status,
        created_at: run.created_at,
        error_code: run.error_code,
      });
    }
    if (m.role !== "owner") throw denied();
    return c.json(jobFields(j));
  });
  app.get(ws + "/exports/:jobId/download", async (c) => {
    const m = await requireMember(c, ["owner"]),
      j = await sql(
        c.env.DB,
        "SELECT * FROM data_job WHERE workspace_id=? AND actor_id=? AND kind='export' AND id=?",
        m.workspace_id,
        m.user_id,
        c.req.param("jobId"),
      ).first<DataJob>();
    if (!j) throw denied();
    if (j.status !== "succeeded" || !j.expires_at || j.expires_at <= Date.now()) throw expiredExport();
    const obj = await c.env.ARTIFACTS.get(m.workspace_id + "/exports/" + j.id);
    if (!obj) throw denied();
    const data = await obj.json<{
      repository_ids: string[];
      repositories: { repository: { id: string; generation?: number } }[];
    }>();
    const grants = new Map(data.repositories.map(({ repository }) => [repository.id, repository.generation]));
    if ((!j.include_source && grants.size > 0) || grants.size !== data.repository_ids.length) throw expiredExport();
    for (const id of data.repository_ids) {
      const fresh = await authorizeRepo(c.env, m.workspace_id, id, m.user_id);
      if (fresh.generation !== grants.get(id)) throw expiredExport();
    }
    if (grants.size) await requireMember(c, ["owner"]);
    if (j.expires_at <= Date.now()) throw expiredExport();
    c.header(
      "Content-Disposition",
      'attachment; filename="workspace-export.json"',
    );
    return c.json(data);
  });
  app.post(ws + "/deletion", async (c) => {
    const m = await requireMember(c, ["owner"]),
      b = await body(c, "DeleteRequest"),
      job = id(),
      k = key(c);
    if (b.confirm_workspace_id !== m.workspace_id)
      throw new Fault(422, "INVALID_CONFIG", "Confirm the exact workspace ID.");
    const at = now();
    await c.env.DB.batch([
      sql(
        c.env.DB,
        "INSERT OR IGNORE INTO deletion_tombstone(workspace_id,requested_at) VALUES(?,?)",
        m.workspace_id,
        Date.now(),
      ),
      sql(
        c.env.DB,
        "UPDATE workspace SET status='deleting',revision=revision+1 WHERE id=?",
        m.workspace_id,
      ),
      sql(
        c.env.DB,
        "INSERT INTO data_job(id,workspace_id,actor_id,kind,created_at,request_key) VALUES(?,?,?,'deletion',?,?)",
        job,
        m.workspace_id,
        m.user_id,
        at,
        k,
      ),
      sql(
        c.env.DB,
        "INSERT INTO job(id,kind,workspace_id,resource_id) VALUES(?,'deletion',?,?)",
        id(),
        m.workspace_id,
        m.workspace_id,
      ),
    ]);
    return c.json(
      {
        id: job,
        kind: "deletion",
        created_at: at,
        status: "queued",
        error_code: null,
      },
      202,
    );
  });
}
