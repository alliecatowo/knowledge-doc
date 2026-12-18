import type { Hono } from "hono";
import { requireMember, requireRepo, authorizeRepo } from "./access";
import { page, slicePage } from "./pagination";
import { body } from "./input";
import { verifyInstallation, type GitRepo } from "./github";
import { repoFields, requestRun } from "./runs";
import {
  sql,
  id,
  list,
  invalid,
  denied,
  digest,
  revision,
  stale,
  Fault,
  key,
  unavailable,
  type Service,
  type Ctx,
  type Repository,
} from "./types";
const root = "/api/v1/workspaces";
export const ws = root + "/:workspaceId";
export const rr = ws + "/repos/:repoId";
function projection(id: string, name: string, role: string, revision = 0) {
  return { id, slug: id, display_name: name, role, status: "active", revision };
}
function installId(s: unknown) {
  if (
    typeof s !== "string" ||
    !/^\d{1,16}$/.test(s) ||
    !Number.isSafeInteger(Number(s))
  )
    throw invalid("Invalid GitHub identifier.");
  return s;
}
async function grantList(c: Ctx, r: Repository) {
  return (
    await sql(
      c.env.DB,
      "SELECT user_id,role,revision FROM repo_grant WHERE workspace_id=? AND repository_id=?",
      r.workspace_id,
      r.id,
    ).all()
  ).results;
}
export function registerWorkspaces(app: Hono<Service>) {
  app.get("/api/v1/me", async (c) => {
    const u = c.get("actor"),
      github = await sql(
        c.env.DB,
        "SELECT accountId FROM account WHERE userId=? AND providerId='github'",
        u.id,
      ).first<string>("accountId");
    return c.json({ id: u.id, display_name: u.name, github_user_id: github });
  });
  app.get(root, async (c) => {
    const u = c.get("actor"),
      wid = id();
    await c.env.DB.batch([
      sql(
        c.env.DB,
        "INSERT OR IGNORE INTO workspace(id,display_name,personal_user_id) VALUES(?,?,?)",
        wid,
        u.name + "'s workspace",
        u.id,
      ),
      sql(
        c.env.DB,
        "INSERT OR IGNORE INTO membership(workspace_id,user_id,role) SELECT id,?,'owner' FROM workspace WHERE personal_user_id=? AND id=?",
        u.id,
        u.id,
        wid,
      ),
    ]);
    const { size, offset } = page(c);
    const rows = await sql(
      c.env.DB,
      `SELECT w.id,w.id AS slug,w.display_name,m.role,w.status,w.revision FROM workspace w JOIN membership m ON m.workspace_id=w.id
      WHERE m.user_id=? AND m.status='active' AND w.status='active' ORDER BY w.personal_user_id IS NULL,w.id LIMIT ? OFFSET ?`,
      u.id,
      size + 1,
      offset,
    ).all();
    return c.json(slicePage(rows.results, size, offset));
  });
  app.post(root, async (c) => {
    const u = c.get("actor"),
      b = await body(c, "WorkspaceCreate"),
      wid = id(),
      k = key(c),
      hash = await digest(b.display_name);
    await c.env.DB.batch([
      sql(
        c.env.DB,
        "INSERT OR IGNORE INTO creation_request VALUES(?,'workspace.create',?,?,?,?)",
        u.id,
        k,
        hash,
        wid,
        Date.now() + 86400000,
      ),
      sql(
        c.env.DB,
        "INSERT INTO workspace(id,display_name) SELECT resource_id,? FROM creation_request WHERE user_id=? AND operation='workspace.create' AND request_key=? AND resource_id=?",
        b.display_name,
        u.id,
        k,
        wid,
      ),
      sql(
        c.env.DB,
        "INSERT INTO membership(workspace_id,user_id,role) SELECT id,?,'owner' FROM workspace WHERE id=?",
        u.id,
        wid,
      ),
      sql(
        c.env.DB,
        "INSERT INTO audit(id,workspace_id,actor_id,action,resource_id,at) SELECT ?,id,?,'workspace.created',id,? FROM workspace WHERE id=?",
        id(),
        u.id,
        new Date().toISOString(),
        wid,
      ),
    ]);
    const stored = await sql(
      c.env.DB,
      "SELECT r.resource_id,r.request_hash,w.revision,w.display_name FROM creation_request r JOIN workspace w ON w.id=r.resource_id WHERE r.user_id=? AND r.operation='workspace.create' AND r.request_key=?",
      u.id,
      k,
    ).first<{
      resource_id: string;
      request_hash: string;
      display_name: string;
      revision: number;
    }>();
    if (!stored || stored.request_hash !== hash)
      throw new Fault(
        409,
        "CONFLICT",
        "This key identifies another workspace creation request.",
      );
    return c.json(
      projection(
        stored.resource_id,
        stored.display_name,
        "owner",
        stored.revision,
      ),
      201,
    );
  });
  app.get(ws, async (c) => {
    const m = await requireMember(c),
      w = await sql(
        c.env.DB,
        "SELECT display_name,revision FROM workspace WHERE id=?",
        m.workspace_id,
      ).first<{ display_name: string; revision: number }>();
    return c.json(
      projection(m.workspace_id, w!.display_name, m.role, w!.revision),
    );
  });
  app.patch(ws, async (c) => {
    const m = await requireMember(c, ["owner", "admin"]),
      b = await body(c, "WorkspacePatch");
    const r = await sql(
      c.env.DB,
      "SELECT revision FROM workspace WHERE id=?",
      m.workspace_id,
    ).first<number>("revision");
    revision(c, r!);
    const result = await sql(
      c.env.DB,
      "UPDATE workspace SET display_name=?,revision=revision+1 WHERE id=? AND revision=?",
      b.display_name,
      m.workspace_id,
      r,
    ).run();
    if (!result.meta.changes) throw stale();
    return c.json(projection(m.workspace_id, b.display_name, m.role, r! + 1));
  });
  app.get(ws + "/members", async (c) => {
    const m = await requireMember(c, ["owner", "admin"]);
    return c.json(
      list(
        (
          await sql(
            c.env.DB,
            `SELECT m.user_id,u.name display_name,m.role,m.status,m.revision FROM membership m JOIN user u ON u.id=m.user_id WHERE m.workspace_id=?`,
            m.workspace_id,
          ).all()
        ).results,
      ),
    );
  });
  app.post(ws + "/installation-flows", async (c) => {
    const m = await requireMember(c, ["owner", "admin"]),
      flow = id(),
      expires = Date.now() + 600000;
    if (!c.env.GITHUB_APP_SLUG || !/^[a-z0-9-]+$/.test(c.env.GITHUB_APP_SLUG))
      throw unavailable("Set the GitHub App slug to start installation.");
    await sql(
      c.env.DB,
      "INSERT INTO installation_flow(id,workspace_id,user_id,expires_at) VALUES (?,?,?,?)",
      flow,
      m.workspace_id,
      m.user_id,
      expires,
    ).run();
    return c.json(
      {
        flow_id: flow,
        url:
          "https://github.com/apps/" +
          c.env.GITHUB_APP_SLUG +
          "/installations/new?state=" +
          flow,
        expires_at: new Date(expires).toISOString(),
      },
      201,
    );
  });
  app.post(ws + "/installations", async (c) => {
    const m = await requireMember(c, ["owner", "admin"]),
      b = await body(c, "InstallationBind"),
      iid = installId(b.github_installation_id);
    const flow = await sql(
      c.env.DB,
      "SELECT 1 FROM installation_flow WHERE id=? AND workspace_id=? AND user_id=? AND expires_at>? AND consumed=0",
      b.flow_id,
      m.workspace_id,
      m.user_id,
      Date.now(),
    ).first();
    if (!flow) throw denied();
    const { info } = await verifyInstallation(c.env, m.user_id, iid).catch(
      (e) => {
        if (e instanceof Fault) throw e;
        throw unavailable("Could not verify the GitHub installation identity.");
      },
    );
    // Only the winning flow can create or refresh a binding. Never transfer an existing installation.
    const res = await c.env.DB.batch([
      sql(
        c.env.DB,
        `INSERT INTO installation(id,workspace_id,account_id,account_name,state)
        SELECT ?,?,?,?,'active' FROM installation_flow f WHERE f.id=? AND f.workspace_id=? AND f.user_id=? AND f.expires_at>? AND f.consumed=0 AND EXISTS (SELECT 1 FROM membership m JOIN workspace w ON m.workspace_id=w.id WHERE m.workspace_id=f.workspace_id AND m.user_id=f.user_id AND m.role IN ('admin','owner') AND m.status='active' AND w.status='active')
        ON CONFLICT(id) DO UPDATE SET state='active',account_name=excluded.account_name WHERE installation.workspace_id=excluded.workspace_id AND installation.account_id=excluded.account_id`,
        iid,
        m.workspace_id,
        String(info.account.id),
        info.account.login,
        b.flow_id,
        m.workspace_id,
        m.user_id,
        Date.now(),
      ),
      sql(
        c.env.DB,
        "UPDATE installation_flow SET consumed=1 WHERE id=? AND workspace_id=? AND user_id=? AND consumed=0",
        b.flow_id,
        m.workspace_id,
        m.user_id,
      ),
    ]).catch(() => {
      throw unavailable("Could not commit the verified installation binding.");
    });
    if (!res[0].meta.changes || !res[1].meta.changes)
      throw new Fault(
        409,
        "CONFLICT",
        "This installation cannot be bound with that setup flow.",
      );
    const count = await sql(
      c.env.DB,
      "SELECT COUNT(*) n FROM repository WHERE installation_id=?",
      iid,
    ).first<number>("n");
    return c.json(
      {
        github_installation_id: iid,
        github_account_id: String(info.account.id),
        account_name: info.account.login,
        status: "active",
        selected_repository_count: count,
      },
      201,
    );
  });
  app.get(ws + "/installations", async (c) => {
    const m = await requireMember(c, ["owner", "admin"]);
    return c.json(
      list(
        (
          await sql(
            c.env.DB,
            `SELECT i.id github_installation_id,i.account_id github_account_id,i.account_name,i.state status,
      (SELECT COUNT(*) FROM repository r WHERE r.installation_id=i.id) selected_repository_count FROM installation i WHERE workspace_id=?`,
            m.workspace_id,
          ).all()
        ).results,
      ),
    );
  });
  app.get(ws + "/installations/:installationId/repositories", async (c) => {
    const m = await requireMember(c, ["owner", "admin"]),
      iid = installId(c.req.param("installationId"));
    if (
      !(await sql(
        c.env.DB,
        "SELECT 1 FROM installation WHERE workspace_id=? AND id=? AND state='active'",
        m.workspace_id,
        iid,
      ).first())
    )
      throw denied();
    const { userGit } = await verifyInstallation(c.env, m.user_id, iid),
      page = Number(c.req.query("cursor") || "1");
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000)
      throw invalid("Invalid page cursor.");
    const result = await userGit<{
      repositories: GitRepo[];
      total_count: number;
    }>("/user/installations/" + iid + "/repositories?per_page=50&page=" + page);
    return c.json(
      list(
        result.repositories
          .filter((r) => r.permissions?.admin && !r.archived && !r.disabled)
          .map((r) => ({
            github_repo_id: String(r.id),
            full_name: r.full_name,
            visibility: r.visibility,
            default_branch: r.default_branch,
          })),
        page * 50 < result.total_count ? String(page + 1) : null,
      ),
    );
  });
  app.post(ws + "/repos", async (c) => {
    const m = await requireMember(c, ["owner", "admin"]),
      b = await c.req.json<any>(),
      iid = installId(b.github_installation_id),
      gid = installId(b.github_repo_id);
    const binding = await sql(
      c.env.DB,
      "SELECT account_id FROM installation WHERE workspace_id=? AND id=? AND state='active'",
      m.workspace_id,
      iid,
    ).first<string>("account_id");
    if (!binding) throw denied();
    const { userGit } = await verifyInstallation(c.env, m.user_id, iid),
      git = await userGit<GitRepo>("/repositories/" + gid);
    if (
      !git.permissions?.admin ||
      String(git.id) !== gid ||
      String(git.owner.id) !== binding ||
      git.archived ||
      git.disabled
    )
      throw denied();
    const { appClient, ghRepoPath } = await import("./github");
    const upstream = await (
      await appClient(c.env)
    )<{ id: number }>(ghRepoPath(git.full_name) + "/installation");
    if (String(upstream.id) !== iid) throw denied();
    const rid = id();
    await c.env.DB.batch([
      sql(
        c.env.DB,
        `INSERT OR IGNORE INTO repository(id,workspace_id,installation_id,github_repo_id,full_name,visibility,default_branch)
        SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM repository WHERE workspace_id=?)<100`,
        rid,
        m.workspace_id,
        iid,
        gid,
        git.full_name,
        git.visibility,
        git.default_branch,
        m.workspace_id,
      ),
      sql(
        c.env.DB,
        `INSERT OR IGNORE INTO repo_grant(workspace_id,repository_id,user_id,role) SELECT workspace_id,id,?,'admin' FROM repository
        WHERE workspace_id=? AND installation_id=? AND github_repo_id=?`,
        m.user_id,
        m.workspace_id,
        iid,
        gid,
      ),
      sql(
        c.env.DB,
        "UPDATE repository SET state='preview',revision=revision+1 WHERE workspace_id=? AND installation_id=? AND github_repo_id=? AND state='revoked'",
        m.workspace_id,
        iid,
        gid,
      ),
    ]);
    const repo = await sql(
      c.env.DB,
      "SELECT * FROM repository WHERE workspace_id=? AND installation_id=? AND github_repo_id=?",
      m.workspace_id,
      iid,
      gid,
    ).first<Repository>();
    if (!repo || repo.state === "deleting")
      throw new Fault(
        409,
        "CONFLICT",
        "Repository selection is unavailable or at capacity.",
      );
    const accessible = await authorizeRepo(c.env, m.workspace_id, repo.id, m.user_id);
    if (accessible.can_maintain) {
      await requestRun(c.env, accessible, m.user_id, "initial/" + accessible.generation + "/" + m.user_id, null, "initial");
    }
    return c.json(repoFields(accessible), 201);
  });
  app.get(ws + "/repos", async (c) => {
    const m = await requireMember(c);
    if (m.role === "billing") return c.json(list([]));
    const { size, offset } = page(c, 10);
    const rows = await sql(
      c.env.DB,
      "SELECT repository_id FROM repo_grant WHERE workspace_id=? AND user_id=? ORDER BY repository_id LIMIT ? OFFSET ?",
      m.workspace_id,
      m.user_id,
      size + 1,
      offset,
    ).all<{ repository_id: string }>();
    const output = [];
    for (const r of rows.results.slice(0, size))
      try {
        output.push(
          repoFields(
            await authorizeRepo(
              c.env,
              m.workspace_id,
              r.repository_id,
              m.user_id,
            ),
          ),
        );
      } catch (e) {
        if (!(e instanceof Fault) || ![403, 404].includes(e.status)) throw e;
      }
    return c.json(
      list(output, rows.results.length > size ? String(offset + size) : null),
    );
  });
  app.get(rr, async (c) => c.json(repoFields(await requireRepo(c))));
  app.get(rr + "/grants", async (c) => {
    const r = await requireRepo(c, "admin");
    return c.json(list(await grantList(c, r)));
  });
  app.post(rr + "/grants", async (c) => {
    const r = await requireRepo(c, "admin"),
      b = await body(c, "RepoGrantRequest");
    const updated = await sql(
      c.env.DB,
      `INSERT INTO repo_grant(workspace_id,repository_id,user_id,role)
      SELECT workspace_id,?,user_id,? FROM membership WHERE workspace_id=? AND user_id=? AND status='active' AND role!='billing'
      ON CONFLICT DO UPDATE SET role=excluded.role,revision=repo_grant.revision+1 RETURNING user_id,role,revision`,
      r.id,
      b.role,
      r.workspace_id,
      b.user_id,
    ).first();
    if (!updated) throw denied();
    return c.json(updated);
  });
  app.delete(rr + "/grants/:userId", async (c) => {
    const r = await requireRepo(c, "admin");
    await sql(
      c.env.DB,
      "DELETE FROM repo_grant WHERE workspace_id=? AND repository_id=? AND user_id=?",
      r.workspace_id,
      r.id,
      c.req.param("userId"),
    ).run();
    return c.body(null, 204);
  });
}
