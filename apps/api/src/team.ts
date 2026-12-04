import type { Hono } from "hono";
import { requireMember, authorizeRepo } from "./access";
import { body } from "./input";
import {
  audit,
  denied,
  Fault,
  id,
  invalid,
  revision,
  sql,
  type Service,
} from "./types";
const ws = "/api/v1/workspaces/:workspaceId";
type Grant = { repo_id: string; role: string };
type Invite = {
  id: string;
  workspace_id: string;
  github_user_id: string;
  role: string;
  repo_grants: string;
  status: string;
  expires_at: number;
};
export function registerTeam(app: Hono<Service>) {
  app.post(ws + "/invitations", async (c) => {
    const m = await requireMember(c, ["owner"]),
      b = await body(c, "InvitationCreate"),
      grants = b.repo_grants as Grant[];
    if (grants.length > 25 || (b.role === "billing" && grants.length))
      throw invalid(
        "Billing members have no repository grants. Invitations support up to 25 explicit grants.",
      );
    for (const g of grants)
      await authorizeRepo(c.env, m.workspace_id, g.repo_id, m.user_id, "admin");
    const record = id(),
      expires = Date.now() + 7 * 86400000;
    await sql(
      c.env.DB,
      "INSERT INTO invitation(id,workspace_id,github_user_id,role,repo_grants,expires_at) VALUES(?,?,?,?,?,?)",
      record,
      m.workspace_id,
      b.github_user_id,
      b.role,
      JSON.stringify(grants),
      expires,
    ).run();
    return c.json(
      {
        id: record,
        invitation_url: c.env.APP_ORIGIN + "/workspace?invitation=" + record,
        status: "pending",
        expires_at: new Date(expires).toISOString(),
      },
      201,
    );
  });
  app.get("/api/v1/invitations", async (c) => {
    const u = c.get("actor"),
      rows = await sql(
        c.env.DB,
        `SELECT i.id,i.workspace_id,w.display_name,i.role,i.expires_at FROM invitation i
     JOIN account a ON a.accountId=i.github_user_id AND a.providerId='github' JOIN workspace w ON w.id=i.workspace_id
     WHERE w.status='active' AND a.userId=? AND i.status='pending' AND i.expires_at>? ORDER BY i.expires_at LIMIT 100`,
        u.id,
        Date.now(),
      ).all();
    return c.json({ data: rows.results, next_cursor: null });
  });
  app.post("/api/v1/invitations/:invitationId/accept", async (c) => {
    const u = c.get("actor"),
      invite = await sql(
        c.env.DB,
        `SELECT i.* FROM invitation i JOIN account a ON a.accountId=i.github_user_id AND a.providerId='github'
     JOIN workspace w ON w.id=i.workspace_id WHERE w.status='active' AND i.status='pending' AND i.expires_at>? AND i.id=? AND a.userId=?`,
        Date.now(),
        c.req.param("invitationId"),
        u.id,
      ).first<Invite>();
    if (!invite) throw denied();
    const has = await sql(
      c.env.DB,
      "SELECT 1 FROM membership WHERE workspace_id=? AND user_id=?",
      invite.workspace_id,
      u.id,
    ).first();
    if (has)
      throw new Fault(
        409,
        "CONFLICT",
        "An existing membership must be updated by the workspace owner.",
      );
    await c.env.DB.batch([
      sql(
        c.env.DB,
        "INSERT INTO membership(workspace_id,user_id,role) SELECT workspace_id,?,role FROM invitation WHERE id=? AND status='pending' AND expires_at>?",
        u.id,
        invite.id,
        Date.now(),
      ),
      ...JSON.parse(invite.repo_grants).map((g: Grant) =>
        sql(
          c.env.DB,
          `INSERT OR IGNORE INTO repo_grant(workspace_id,repository_id,user_id,role)
        SELECT workspace_id,id,?,? FROM repository WHERE workspace_id=? AND id=? AND state!='revoked'`,
          u.id,
          g.role,
          invite.workspace_id,
          g.repo_id,
        ),
      ),
      sql(
        c.env.DB,
        "UPDATE invitation SET status='accepted' WHERE id=?",
        invite.id,
      ),
      audit(
        c.env.DB,
        invite.workspace_id,
        u.id,
        "invitation.accepted",
        invite.id,
      ),
    ]);
    return c.json({ workspace_id: invite.workspace_id });
  });
  app.patch(ws + "/members/:userId", async (c) => {
    const m = await requireMember(c, ["owner"]),
      b = await body(c, "MemberPatch"),
      target = c.req.param("userId");
    if (target === m.user_id || b.role === "owner")
      throw invalid("Owner transfer requires a separate ownership review.");
    const found = await sql(
      c.env.DB,
      "SELECT revision,role,status FROM membership WHERE workspace_id=? AND user_id=?",
      m.workspace_id,
      target,
    ).first<{ revision: number; role: string; status: string }>();
    if (!found || found.role === "owner") throw denied();
    revision(c, found.revision);
    const updated = await sql(
      c.env.DB,
      "UPDATE membership SET role=?,status=?,revision=revision+1 WHERE workspace_id=? AND user_id=? AND revision=? RETURNING role,status,revision",
      b.role ?? found.role,
      b.status ?? found.status,
      m.workspace_id,
      target,
      found.revision,
    ).first();
    if (!updated) throw new Fault(409, "STALE_REVISION", "Refresh the member.");
    const name = await sql(
      c.env.DB,
      "SELECT name FROM user WHERE id=?",
      target,
    ).first<string>("name");
    return c.json({ user_id: target, display_name: name, ...updated });
  });
}
