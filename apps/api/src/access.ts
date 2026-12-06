import {
  sql,
  denied,
  type Ctx,
  type Member,
  type Role,
  type Bindings,
  type Repository,
} from "./types";
import {
  actorClient,
  appClient,
  ghRepoPath,
  type GitRepo,
  type Installation,
} from "./github";

export async function requireMember(
  c: Ctx,
  roles?: readonly Role[],
): Promise<Member> {
  const workspace = c.req.param("workspaceId");
  const member = await sql(
    c.env.DB,
    `SELECT m.workspace_id,m.user_id,m.role FROM membership m
    JOIN workspace w ON w.id=m.workspace_id WHERE m.workspace_id=? AND m.user_id=? AND m.status='active'
    AND w.status='active' AND NOT EXISTS (SELECT 1 FROM deletion_tombstone WHERE workspace_id=w.id)`,
    workspace,
    c.get("actor").id,
  ).first<Member>();
  if (!member || (roles && !roles.includes(member.role))) throw denied();
  return member;
}
export async function authorizeRepo(
  env: Bindings,
  workspace: string,
  repository: string,
  user: string,
  level: "read" | "maintain" | "admin" = "read",
) {
  const repo = await sql(
    env.DB,
    `SELECT r.*,g.role AS grant_role,m.role AS workspace_role,i.account_id
    FROM repository r JOIN installation i ON i.id=r.installation_id AND i.workspace_id=r.workspace_id
    JOIN workspace w ON w.id=r.workspace_id JOIN repo_grant g ON g.repository_id=r.id AND g.workspace_id=w.id
    JOIN membership m ON m.workspace_id=w.id AND m.user_id=g.user_id
    WHERE r.id=? AND w.id=? AND m.user_id=? AND m.status='active' AND m.role!='billing'
    AND r.state NOT IN ('revoked','deleting') AND w.status='active' AND i.state='active'
    AND NOT EXISTS (SELECT 1 FROM deletion_tombstone WHERE workspace_id=w.id)`,
    repository,
    workspace,
    user,
  ).first<
    Repository & {
      grant_role: string;
      workspace_role: Role;
      account_id: string;
    }
  >();
  if (
    !repo ||
    (level !== "read" &&
      (repo.grant_role === "read" || repo.workspace_role === "viewer")) ||
    (level === "admin" &&
      (repo.grant_role !== "admin" ||
        !["owner", "admin"].includes(repo.workspace_role)))
  )
    throw denied();
  const [actor, app] = await Promise.all([
    actorClient(env, user),
    appClient(env),
  ]);
  const current = await actor<GitRepo>("/repositories/" + repo.github_repo_id);
  if (
    String(current.id) !== repo.github_repo_id ||
    String(current.owner.id) !== repo.account_id ||
    current.full_name !== repo.full_name ||
    current.disabled ||
    !current.permissions?.pull ||
    (level !== "read" && (current.archived || !current.permissions.push)) ||
    (level === "admin" && !current.permissions.admin)
  )
    throw denied();
  const installed = await app<Installation>(
    ghRepoPath(current.full_name) + "/installation",
  );
  if (
    String(installed.id) !== repo.installation_id ||
    String(installed.app_id) !== env.GITHUB_APP_ID ||
    installed.suspended_at
  )
    throw denied();
  const canMaintain = repo.grant_role !== "read" && repo.workspace_role !== "viewer" &&
    !current.archived && current.permissions.push === true;
  return {
    ...repo,
    github_permissions: installed.permissions ?? {},
    github_archived: current.archived,
    can_maintain: canMaintain,
    can_administer: canMaintain && repo.grant_role === "admin" && ["owner", "admin"].includes(repo.workspace_role) && current.permissions.admin === true,
    default_branch: current.default_branch,
    visibility: current.visibility,
  };
}
export async function requireRepo(
  c: Ctx,
  level: "read" | "maintain" | "admin" = "read",
) {
  return authorizeRepo(
    c.env,
    c.req.param("workspaceId")!,
    c.req.param("repoId")!,
    c.get("actor").id,
    level,
  );
}
