import type { Context } from "hono";
import type { BillingBindings } from "./billing";

import type { MarketplaceBindings } from "./marketplace";
import type { InferenceBindings } from "./inference-profile";

export interface Bindings extends BillingBindings, InferenceBindings, MarketplaceBindings {
  DB: D1Database;
  ARTIFACTS: R2Bucket;
  JOBS: Queue<{ id: string }>;
  ASSETS?: Fetcher;
  AI?: Ai;
  HOSTED_AI_ENABLED?: string;
  SCHEDULED_DRAFT_QUALIFICATION?: string;
  APP_ORIGIN?: string;
  PUBLIC_CRAWL?: string;
  RELEASE_SHA?: string;
  PAGES_PUBLISHER_APP_ID?: string;
  PAGES_PUBLISHER_PRIVATE_KEY?: string;
  GITHUB_APP_SLUG?: string;
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  AUTH_SECRET?: string;
  WRITES_ENABLED?: string;
  DEPLOYMENT_MODE?: string;
}
export type Service = {
  Bindings: Bindings;
  Variables: { actor: { id: string; name: string }; requestId: string };
};
export type Ctx = Context<Service>;
export type Role = "owner" | "admin" | "maintainer" | "viewer" | "billing";
export interface Member {
  workspace_id: string;
  user_id: string;
  role: Role;
}
export interface Repository {
  id: string;
  workspace_id: string;
  github_repo_id: string;
  installation_id: string;
  full_name: string;
  visibility: string;
  default_branch: string;
  state: string;
  revision: number;
  generation: number;
  maintenance_enabled: number;
  schedule_json?: string | null;
  review_enabled: number;
  policy_digest: string | null;
  source_sha: string | null;
  approved_policy_digest: string | null;
  approved_at: string | null;
  approved_by: string | null;
}
export interface Run {
  scheduled_ai_grant?: string | null;
  id: string;
  workspace_id: string;
  repository_id: string;
  actor_id: string;
  expected_head: string | null;
  status: string;
  revision: number;
  mode: string;
  created_at: string;
  completed_at: string | null;
  quality_gate: string | null;
  error_code: string | null;
  evaluation_id: string | null;
  artifact_key: string | null;
  expires_at: number | null;
  request_hash: string;
  request_key: string;
  options_json: string | null;
  generation: number;
  writer_until: number | null;
}
export interface Proposal {
  scheduled_draft_grant?: string | null;
  hosted_review_id?: string | null;
  id: string;
  repository_id: string;
  workspace_id: string;
  run_id: string;
  mode: string;
  file_count: number;
  engine_id: string;
  proposal_digest: string;
  expected_head_sha: string;
  policy_digest: string;
  summary: string;
  finding_ids: string;
  status: string;
  revision: number;
  actor_id: string | null;
  commit_sha: string | null;
  writer_until: number | null;
  pr_url: string | null;
}
export class Fault extends Error {
  constructor(
    public status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 422 | 429 | 503,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export const denied = () =>
  new Fault(
    404,
    "NOT_FOUND",
    "This resource is unavailable with your current access.",
  );
export const invalid = (message: string) =>
  new Fault(422, "INVALID_CONFIG", message);
export const stale = () =>
  new Fault(
    409,
    "STALE_REVISION",
    "This resource changed. Refresh and review the current revision.",
  );
export const unavailable = (message: string) =>
  new Fault(503, "PROVIDER_UNAVAILABLE", message);
export const list = <T>(data: T[], next_cursor: string | null = null) => ({
  data,
  next_cursor,
});
export const now = () => new Date().toISOString();
export const id = () => crypto.randomUUID();
export const sql = (db: D1Database, query: string, ...values: unknown[]) =>
  db.prepare(query).bind(...values);
export const digest = async (bytes: string | ArrayBuffer) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes,
      ),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
export function revision(c: Ctx, value: number) {
  if (
    !new Set([String(value), '"' + value + '"']).has(
      c.req.header("If-Match") ?? "",
    )
  )
    throw stale();
}
export function key(c: Ctx) {
  const value = c.req.header("Idempotency-Key");
  if (!value || !/^[\x21-\x7E]{8,200}$/.test(value))
    throw invalid("Supply an Idempotency-Key of 8 to 200 visible characters.");
  return value;
}
export function audit(
  db: D1Database,
  workspace: string,
  actor: string | null,
  action: string,
  resource: string,
) {
  return sql(
    db,
    "INSERT INTO audit VALUES (?,?,?,?,?,?)",
    id(),
    workspace,
    actor,
    action,
    resource,
    now(),
  );
}
export function enqueue(
  db: D1Database,
  kind: string,
  workspace: string,
  resource: string,
) {
  return sql(
    db,
    "INSERT OR IGNORE INTO job (id,kind,workspace_id,resource_id) VALUES (?,?,?,?)",
    id(),
    kind,
    workspace,
    resource,
  );
}
