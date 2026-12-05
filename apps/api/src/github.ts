import { createPrivateKey } from "node:crypto";
import { createAppAuth } from "@octokit/auth-app";
import { auth } from "./auth";
import { Fault, sql, unavailable, denied, type Bindings } from "./types";

export interface GitRepo {
  id: number;
  full_name: string;
  visibility: "public" | "private" | "internal";
  default_branch: string;
  archived: boolean;
  disabled: boolean;
  owner: { id: number; login: string };
  permissions?: { pull: boolean; push: boolean; admin: boolean };
}
export interface Installation {
  id: number;
  app_id: number;
  suspended_at: string | null;
  permissions?: Record<string, string>;
  account: { id: number; login: string; type: string };
}
export type Git = <T>(
  path: string,
  method?: "GET" | "POST",
  body?: unknown,
) => Promise<T>;
export function client(token: string, options?: { exposeTrueNotFound: boolean }): Git {
  return async <T>(
    path: string,
    method: "GET" | "POST" = "GET",
    body?: unknown,
  ) => {
    const response = await fetch("https://api.github.com" + path, {
      method,
      redirect: "manual",
      headers: {
        Authorization: "Bearer " + token,
        "User-Agent": "repository-maintenance-service",
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    }).catch(() => {
      throw unavailable("GitHub could not be reached from this deployment.");
    });
    if (
      response.status === 429 ||
      (response.headers.get("x-ratelimit-remaining") === "0" && !response.ok)
    ) {
      throw new Fault(
        429,
        "RATE_LIMITED",
        "GitHub rate limited this request. Retry after the rate limit resets.",
      );
    }
    if (options?.exposeTrueNotFound && [401, 403].includes(response.status))
      throw unavailable("GitHub rejected application authentication.");
    if ([401, 403, 404].includes(response.status)) throw denied();
    if (response.status === 409 || response.status === 422)
      throw new Fault(
        409,
        "CONFLICT",
        "GitHub reports a resource conflict. Refresh the assessment.",
      );
    if (!response.ok) throw unavailable("GitHub is temporarily unavailable.");
    return (await response.json()) as T;
  };
}
export async function actorClient(env: Bindings, userId: string) {
  // This server-only invocation binds the token to the reauthorized session/job actor.
  const accountId = await sql(
    env.DB,
    "SELECT id FROM account WHERE userId=? AND providerId='github'",
    userId,
  ).first<string>("id");
  if (!accountId) throw denied();
  const token = await auth(env)
    .api.getAccessToken({ body: { accountId, userId } })
    .catch(() => null);
  if (!token?.accessToken)
    throw new Fault(
      403,
      "PERMISSION_REVOKED",
      "Reconnect your GitHub account to continue.",
    );
  return client(token.accessToken);
}
function appAuth(env: Bindings) {
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY)
    throw unavailable(
      "Set the GitHub App ID and private key for installation access.",
    );
  try {
    const source = env.GITHUB_APP_PRIVATE_KEY.replace(/\\n/g, "\n");
    const privateKey = source.includes("-----BEGIN RSA PRIVATE KEY-----")
      ? createPrivateKey(source)
          .export({ type: "pkcs8", format: "pem" })
          .toString()
      : source;
    return createAppAuth({ appId: env.GITHUB_APP_ID, privateKey });
  } catch {
    throw unavailable(
      "The GitHub App private key could not be imported. Bind a valid RSA PEM key.",
    );
  }
}
export async function appClient(env: Bindings, options?: { exposeTrueNotFound: boolean }) {
  let creds;
  try {
    creds = await appAuth(env)({ type: "app" });
  } catch (e) {
    if (e instanceof Fault) throw e;
    throw unavailable(
      "GitHub App JWT creation failed. Verify the App ID and RSA private key.",
    );
  }
  return client(creds.token, options);
}
export async function repositoryClient(
  env: Bindings,
  installation: string,
  repo: string,
  writes: boolean | "check" | "dashboard" | "review-read" = false,
) {
  const creds = await appAuth(env)({
    type: "installation",
    installationId: installation,
    repositoryIds: [Number(repo)],
    permissions:
      writes === "review-read"
        ? { contents: "read", pull_requests: "read" }
        : writes === "check"
          ? { checks: "write", contents: "read", pull_requests: "read" }
          : writes === "dashboard"
            ? { issues: "write", contents: "read" }
            : writes
              ? { contents: "write", pull_requests: "write" }
              : { contents: "read" },
  }).catch(() => {
    throw new Fault(
      403,
      "PERMISSION_REVOKED",
      "GitHub installation access could not be confirmed.",
    );
  });
  return client(creds.token);
}
// A distinct App signs this token. The core installation can never supply Pages permissions.
export async function pagesPublisher(env: Bindings, repo: string, name: string, write = false) {
  if (!env.PAGES_PUBLISHER_APP_ID || !env.PAGES_PUBLISHER_PRIVATE_KEY ||
      env.PAGES_PUBLISHER_APP_ID === env.GITHUB_APP_ID) throw denied()
  const companion = {...env, GITHUB_APP_ID: env.PAGES_PUBLISHER_APP_ID, GITHUB_APP_PRIVATE_KEY: env.PAGES_PUBLISHER_PRIVATE_KEY}
  const app = await appClient(companion)
  const installation = await app<Installation>(ghRepoPath(name) + "/installation")
  if (installation.suspended_at || String(installation.app_id) !== companion.GITHUB_APP_ID ||
      installation.permissions?.pages !== "write" || installation.permissions?.administration !== "write" ||
      !installation.permissions?.contents) throw denied()
  const token = await appAuth(companion)({
    type: "installation", installationId: installation.id, repositoryIds: [Number(repo)],
    permissions: write ? {pages:"write",administration:"write",contents:"read"} : {pages:"read",contents:"read"},
  }).catch(() => { throw denied() })
  return {git:client(token.token), installation:String(installation.id)}
}

export async function verifyInstallation(
  env: Bindings,
  userId: string,
  installationId: string,
) {
  const app = await appClient(env);
  const info = await app<Installation>("/app/installations/" + installationId);
  if (!info?.account)
    throw unavailable("GitHub did not return an installation account.");
  if (
    String(info.app_id) !== env.GITHUB_APP_ID ||
    info.suspended_at ||
    String(info.id) !== installationId
  )
    throw denied();
  const userGit = await actorClient(env, userId);
  const user = await userGit<{ id: number }>("/user");
  if (info.account.type === "Organization") {
    const membership = await userGit<{
      state: string;
      role: string;
      organization: { id: number };
    }>("/user/memberships/orgs/" + encodeURIComponent(info.account.login));
    if (
      membership.role !== "admin" ||
      membership.state !== "active" ||
      membership.organization.id !== info.account.id
    )
      throw denied();
  } else if (info.account.type !== "User" || info.account.id !== user.id)
    throw denied();
  // This endpoint additionally requires a user token issued to this very installation's app.
  await userGit(
    "/user/installations/" + installationId + "/repositories?per_page=1",
  );
  return { info, userGit };
}
export const ghRepoPath = (name: string) =>
  "/repos/" + name.split("/").map(encodeURIComponent).join("/");
