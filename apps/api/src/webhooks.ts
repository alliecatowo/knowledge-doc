import {
  type Ctx,
  sql,
  unavailable,
  Fault,
  invalid,
  digest,
  id,
  now,
} from "./types";
import { sitePush } from "./managed-site";
export async function boundedBytes(req: Request, max: number) {
  const reader = req.body?.getReader();
  if (!reader) throw invalid("The request body is required.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Fault(
        413,
        "INVALID_CONFIG",
        "Request exceeds the supported size.",
      );
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let pos = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return bytes;
}
export async function verified(
  bytes: Uint8Array<ArrayBuffer>,
  secret: string,
  signature: string,
) {
  if (!/^sha256=[\da-f]{64}$/.test(signature)) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const mac = Uint8Array.from(signature.slice(7).match(/../g)!, (s) =>
    parseInt(s, 16),
  );
  return crypto.subtle.verify("HMAC", key, mac, bytes);
}
export async function githubHook(c: Ctx) {
  const env = c.env;
  if (!env.GITHUB_WEBHOOK_SECRET)
    throw unavailable("GitHub webhook verification needs a signing secret.");
  const bytes = await boundedBytes(c.req.raw, 1024 * 1024);
  if (
    !(await verified(
      bytes,
      env.GITHUB_WEBHOOK_SECRET,
      c.req.header("X-Hub-Signature-256") ?? "",
    ))
  )
    throw new Fault(401, "UNAUTHENTICATED", "Invalid webhook signature.");
  const delivery = c.req.header("X-GitHub-Delivery"),
    event = c.req.header("X-GitHub-Event");
  if (
    !delivery ||
    !/^[\da-z-]{8,100}$/i.test(delivery) ||
    !event ||
    !/^[a-z_]{1,64}$/.test(event)
  )
    throw invalid("Invalid webhook routing headers.");
  let data;
  try {
    data = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw invalid("Invalid GitHub event.");
  }
  if (!data || typeof data !== "object") throw invalid("Invalid GitHub event.");
  const hash = await digest(bytes.buffer),
    expected = await sql(
      env.DB,
      "SELECT body_hash,event FROM webhook_receipt WHERE delivery=?",
      delivery,
    ).first<{ body_hash: string; event: string }>();
  if (expected) {
    if (expected.body_hash !== hash || expected.event !== event)
      throw new Fault(
        409,
        "CONFLICT",
        "This delivery ID identifies another event.",
      );
    return c.json({ receipt_id: delivery, accepted: true }, 202);
  }
  const install = String(data.installation?.id ?? ""),
    repo = String(data.repository?.id ?? "");
  let siteUpdateIndex: number | undefined;
  const statements = [
    sql(
      env.DB,
      "INSERT INTO webhook_receipt VALUES(?,?,?,?)",
      delivery,
      event,
      hash,
      Date.now(),
    ),
  ];
  if (
    event === "installation" &&
    ["suspend", "deleted"].includes(data.action)
  ) {
    statements.push(
      sql(
        env.DB,
        "UPDATE installation SET state=? WHERE id=?",
        data.action === "deleted" ? "deleted" : "suspended",
        install,
      ),
      sql(
        env.DB,
        "UPDATE repository SET state='revoked',revoked_at=unixepoch()*1000,generation=generation+1,maintenance_enabled=0,review_enabled=0,revision=revision+1 WHERE installation_id=?",
        install,
      ),
    );
  } else if (
    event === "installation_repositories" &&
    data.action === "removed"
  ) {
    const removed = (
      Array.isArray(data.repositories_removed) ? data.repositories_removed : []
    ).map((r: { id: number }) => String(r.id));
    statements.push(
      sql(
        env.DB,
        `UPDATE repository SET state='revoked',revoked_at=unixepoch()*1000,generation=generation+1,maintenance_enabled=0,review_enabled=0,revision=revision+1
      WHERE installation_id=? AND github_repo_id IN (SELECT value FROM json_each(?))`,
        install,
        JSON.stringify(removed),
      ),
    );
  } else if (
    event === "pull_request" &&
    data.action === "closed" &&
    data.pull_request?.head?.repo?.id === data.repository?.id
  ) {
    statements.push(
      sql(
        env.DB,
        `UPDATE proposal SET status=?,revision=revision+1 WHERE status='open' AND pr_url=? AND
      'docbot/maintenance-'||id=? AND repository_id IN (SELECT id FROM repository WHERE github_repo_id=? AND installation_id=?)`,
        data.pull_request.merged ? "merged" : "closed",
        String(data.pull_request.html_url),
        String(data.pull_request.head.ref),
        repo,
        install,
      ),
    );
  } else if (
    event === "pull_request" &&
    [
      "opened",
      "synchronize",
      "reopened",
      "ready_for_review",
      "edited",
    ].includes(data.action) &&
    Number.isSafeInteger(data.number) &&
    data.number > 0 &&
    data.pull_request?.head?.repo?.id === data.repository?.id &&
    data.pull_request?.base?.repo?.id === data.repository?.id &&
    /^[a-f0-9]{40}$/.test(data.pull_request.head.sha) &&
    /^[a-f0-9]{40}$/.test(data.pull_request.base.sha) &&
    !String(data.pull_request.head.ref).startsWith("docbot/")
  ) {
    const runId = id(),
      head = data.pull_request.head.sha,
      base = data.pull_request.base.sha,
      options = JSON.stringify({ number: data.number, base });
    statements.push(
      sql(
        env.DB,
        `INSERT OR IGNORE INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,expected_head,created_at,generation,mode,options_json)
      SELECT ?,r.workspace_id,r.id,r.approved_by,?,?,?, ?,r.generation,'pr_review',? FROM repository r JOIN installation i ON i.id=r.installation_id
      JOIN workspace w ON w.id=r.workspace_id WHERE r.github_repo_id=? AND i.id=? AND r.state='active' AND r.review_enabled=1
      AND i.state='active' AND w.status='active' AND r.default_branch=? AND
      (SELECT COUNT(*) FROM run q WHERE q.repository_id=r.id AND q.status IN ('queued','running'))<3`,
        runId,
        "pr/" + data.number + "/" + base + "/" + head,
        hash,
        head,
        now(),
        options,
        repo,
        install,
        String(data.pull_request.base.ref),
      ),
      sql(
        env.DB,
        "INSERT OR IGNORE INTO job(id,kind,workspace_id,resource_id) SELECT ?,'assessment',workspace_id,id FROM run WHERE id=?",
        id(),
        runId,
      ),
    );
  } else if (
    event === "push" &&
    !data.deleted &&
    /^[0-9a-f]{40}$/.test(data.after) &&
    typeof data.ref === "string"
  ) {
    const defaultBranch = data.repository?.default_branch;
    if (defaultBranch === undefined || (typeof defaultBranch === "string" && defaultBranch.length > 0)) {
      siteUpdateIndex = statements.length;
      statements.push(sitePush(env, install, repo, data.ref, data.after, defaultBranch));
    }
    const runId = id(),
      key = "push/" + data.after;
    statements.push(
      sql(
        env.DB,
        `INSERT OR IGNORE INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,expected_head,created_at,generation)
      SELECT ?,r.workspace_id,r.id,r.approved_by,?,?,?,?,r.generation FROM repository r JOIN installation i ON i.id=r.installation_id
      JOIN workspace w ON w.id=r.workspace_id WHERE r.github_repo_id=? AND i.id=? AND r.state='active' AND i.state='active'
      AND w.status='active' AND r.maintenance_enabled=1 AND 'refs/heads/'||r.default_branch=?
      AND (SELECT COUNT(*) FROM run WHERE repository_id=r.id AND status='queued')<3`,
        runId,
        key,
        hash,
        data.after,
        now(),
        repo,
        install,
        data.ref,
      ),
      sql(
        env.DB,
        "INSERT OR IGNORE INTO job(id,kind,workspace_id,resource_id) SELECT ?,'assessment',workspace_id,id FROM run WHERE id=?",
        id(),
        runId,
      ),
    );
  }
  if (event === "repository" && data.action === "privatized")
    statements.push(sql(env.DB, `UPDATE managed_site SET visibility='private',version=lower(hex(randomblob(16))),bundle_json=NULL,scope_json=NULL,dirty=1,retry_at=0
      WHERE visibility='public' AND (workspace_id,repository_id) IN (SELECT workspace_id,id FROM repository WHERE installation_id=? AND github_repo_id=?)`,install,repo));
  if (event === "installation" || event === "installation_repositories")
    statements.push(
      sql(env.DB, `DELETE FROM managed_site WHERE (workspace_id,repository_id) IN
        (SELECT workspace_id,id FROM repository WHERE installation_id=? AND state='revoked')`,install),
      sql(
        env.DB,
        `DELETE FROM repo_grant WHERE repository_id IN (SELECT id FROM repository WHERE installation_id=? AND state='revoked')`,
        install,
      ),
    );
  try {
    const committed = await env.DB.batch<{ id: string }>(statements);
    if (siteUpdateIndex !== undefined) {
      // The dirty row is durable. The scheduler picks it up if queue delivery fails.
      for (const site of committed[siteUpdateIndex].results)
        await env.JOBS.send({ id: "site:" + site.id }).catch(() => {});
    }
  } catch (e) {
    const receipt = await sql(
      env.DB,
      "SELECT body_hash FROM webhook_receipt WHERE delivery=? AND event=?",
      delivery,
      event,
    ).first<string>("body_hash");
    if (receipt !== hash) throw e;
  }
  return c.json({ receipt_id: delivery, accepted: true }, 202);
}
