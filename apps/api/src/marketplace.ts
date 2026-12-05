import { appClient } from "./github";
import { boundedBytes, verified } from "./webhooks";
import { denied, digest, Fault, invalid, sql, unavailable, type Bindings, type Ctx } from "./types";

export interface MarketplaceBindings {
  GITHUB_MARKETPLACE_MODE?: string;
  GITHUB_MARKETPLACE_FREE_PLAN_ID?: string;
  GITHUB_MARKETPLACE_WEBHOOK_SECRET?: string;
}

const numericId = /^[1-9]\d{0,19}$/;
const actions = new Set(["purchased", "changed", "cancelled", "pending_change", "pending_change_cancelled"]);
const day = 86400;
const epoch = () => Math.floor(Date.now() / 1000);
const retentionLimit = 14 * day;
const modeError = () => unavailable("GitHub Marketplace Free listing configuration is incomplete.");
type Mode = "draft" | "live";

function configuration(env: Bindings): { mode: Mode; plan: string; scope: string; secret: string } | null {
  const mode = env.GITHUB_MARKETPLACE_MODE;
  if (!mode) return null;
  const plan = env.GITHUB_MARKETPLACE_FREE_PLAN_ID ?? "";
  const app = env.GITHUB_APP_ID ?? "";
  const secret = env.GITHUB_MARKETPLACE_WEBHOOK_SECRET;
  if ((mode !== "draft" && mode !== "live") || !numericId.test(plan) || !numericId.test(app) ||
      !secret || secret === env.GITHUB_WEBHOOK_SECRET) throw modeError();
  return { mode, plan, scope: [app, mode, plan].join(":"), secret };
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function identifier(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : null;
}

function effectiveDate(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const millis = Date.parse(value);
  return Number.isFinite(millis) && millis > 0 ? Math.floor(millis / 1000) : null;
}

function freePlan(value: unknown, plan: string) {
  const row = object(value);
  return identifier(row.id) === plan && row.monthly_price_in_cents === 0 &&
    row.yearly_price_in_cents === 0 && row.price_model === "FREE" && row.has_free_trial === false;
}

function expectsFree(purchase: Record<string, unknown>, plan: string) {
  return freePlan(purchase.plan, plan) && purchase.on_free_trial === false;
}

function eventFields(body: unknown, event: string, mode: Mode, plan: string) {
  if (event === "ping") return { action: null, effective: null, account: null, type: null, disposition: "observed" };
  const payload = object(body);
  const action = typeof payload.action === "string" ? payload.action : "";
  const purchase = object(payload.marketplace_purchase);
  const account = object(purchase.account);
  const accountId = identifier(account.id);
  const type = account.type;
  const effective = effectiveDate(payload.effective_date);
  if (!action || !/^[a-z_]{1,48}$/.test(action) || !accountId || (type !== "User" && type !== "Organization") ||
      !effective || !identifier(object(purchase.plan).id)) throw invalid("Invalid GitHub Marketplace purchase event.");
  const recognized = actions.has(action) && (expectsFree(purchase, plan) ||
    (action !== "purchased" && expectsFree(object(payload.previous_marketplace_purchase), plan)));
  // Preserve unsupported events for diagnosis without creating active subscription state.
  return { action, effective, account: recognized ? accountId : null, type: recognized ? type : null,
    disposition: recognized ? mode === "live" ? "reconcile" : "observed" : "ignored" };
}

export async function marketplaceHook(c: Ctx) {
  const config = configuration(c.env);
  if (!config) throw denied();
  const bytes = await boundedBytes(c.req.raw, 128 * 1024);
  if (!(await verified(bytes, config.secret, c.req.header("X-Hub-Signature-256") ?? "")))
    throw new Fault(401, "UNAUTHENTICATED", "Invalid GitHub Marketplace webhook signature.");
  const delivery = (c.req.header("X-GitHub-Delivery") ?? "").toLowerCase();
  const event = c.req.header("X-GitHub-Event") ?? "";
  if (!/^[a-z0-9-]{8,100}$/.test(delivery) || (event !== "ping" && event !== "marketplace_purchase"))
    throw invalid("Invalid GitHub Marketplace webhook headers.");
  let body: unknown;
  try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)); }
  catch { throw invalid("Invalid GitHub Marketplace webhook JSON."); }
  const fields = eventFields(body, event, config.mode, config.plan);
  const hash = await digest(bytes.buffer);
  const ingest = crypto.randomUUID(), received = epoch();
  const statements = [sql(c.env.DB, `INSERT INTO marketplace_delivery
    (scope,delivery_id,body_hash,ingest_token,action,account_id,account_type,effective_at,disposition,received_at)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(scope,delivery_id) DO NOTHING`,
    config.scope, delivery, hash, ingest, fields.action, fields.account, fields.type, fields.effective, fields.disposition, received)];
  if (fields.disposition === "reconcile") statements.push(sql(c.env.DB, `INSERT INTO marketplace_account
    (scope,account_id,account_type,next_check_at,future_check_at)
    SELECT scope,account_id,account_type,received_at,CASE WHEN effective_at>received_at THEN effective_at END
    FROM marketplace_delivery WHERE scope=? AND delivery_id=? AND ingest_token=?
    ON CONFLICT(scope,account_id) DO UPDATE SET
      next_check_at=MIN(marketplace_account.next_check_at,excluded.next_check_at),
      future_check_at=CASE
        WHEN excluded.future_check_at IS NULL THEN marketplace_account.future_check_at
        WHEN marketplace_account.future_check_at IS NULL THEN excluded.future_check_at
        ELSE MIN(marketplace_account.future_check_at,excluded.future_check_at)
      END,
      revision=marketplace_account.revision+1,attempt_count=0,lease_until=0,lease_token=NULL`,
    config.scope, delivery, ingest));
  await c.env.DB.batch(statements);
  const receipt = await sql(c.env.DB,
    "SELECT body_hash,action FROM marketplace_delivery WHERE scope=? AND delivery_id=?", config.scope, delivery)
    .first<{ body_hash: string; action: string | null }>();
  if (!receipt || receipt.body_hash !== hash || receipt.action !== fields.action)
    throw new Fault(409, "CONFLICT", "This delivery ID identifies another Marketplace event.");
  return c.json({ receipt_id: delivery, accepted: true }, 202);
}

type Account = { account_id: string; account_type: string; revision: number; future_check_at: number | null };
type Status = { state: "free" | "not_subscribed" | "unsupported"; pending: number | null };

async function reconcileAccount(get: Awaited<ReturnType<typeof appClient>>, account: Account, plan: string): Promise<Status> {
  let result;
  try { result = object(await get("/marketplace_listing/accounts/" + account.account_id)); }
  catch (error) {
    if (error instanceof Fault && error.status === 404) return { state: "not_subscribed", pending: null };
    throw error;
  }
  if (identifier(result.id) !== account.account_id || result.type !== account.account_type ||
      !identifier(object(object(result.marketplace_purchase).plan).id))
    throw unavailable("GitHub Marketplace returned an unexpected subscription record.");
  const pendingChange = object(result.marketplace_pending_change);
  const pending = effectiveDate(pendingChange.effective_date);
  if (result.marketplace_pending_change && !pending)
    throw unavailable("GitHub Marketplace returned an invalid pending date.");
  return { state: expectsFree(object(result.marketplace_purchase), plan) ? "free" : "unsupported", pending };
}

export async function marketplaceTick(env: Bindings) {
  const config = configuration(env);
  if (!config) return;
  const stamp = epoch();
  // Audit records are intentionally separate from tenant data and exclude payloads, logins and emails.
  await sql(env.DB,`DELETE FROM marketplace_delivery WHERE (scope,delivery_id) IN
    (SELECT scope,delivery_id FROM marketplace_delivery WHERE received_at<? ORDER BY received_at LIMIT 100)`,
    stamp - retentionLimit).run();
  await sql(env.DB,`DELETE FROM marketplace_account WHERE (scope,account_id) IN
    (SELECT scope,account_id FROM marketplace_account WHERE state='not_subscribed' AND state_since<? AND
      lease_until<=? ORDER BY state_since LIMIT 100)`, stamp - retentionLimit, stamp).run();
  if (config.mode !== "live") return;
  const rows = await sql(env.DB, `SELECT account_id,account_type,revision,future_check_at FROM marketplace_account
    WHERE scope=? AND next_check_at<=? AND lease_until<=? ORDER BY next_check_at,account_id LIMIT 4`,
    config.scope, stamp, stamp).all<Account>();
  if (!rows.results.length) return;
  const client = await appClient(env, { exposeTrueNotFound: true });
  const plans = await client<unknown>("/marketplace_listing/plans?per_page=2");
  if (!Array.isArray(plans) || plans.length !== 1 || !freePlan(plans[0],config.plan) || object(plans[0]).state !== "published")
    throw unavailable("GitHub Marketplace must publish exactly the configured Free plan.");
  for (const account of rows.results) {
    const token = crypto.randomUUID(), key = [config.scope, account.account_id, account.revision];
    const lease = await sql(env.DB, `UPDATE marketplace_account SET lease_until=?,lease_token=?
      WHERE scope=? AND account_id=? AND revision=? AND next_check_at<=? AND lease_until<=?`,
      stamp + 60, token, ...key, stamp, stamp).run();
    if (!lease.meta.changes) continue;
    const claim = [...key, token];
    try {
      const { state, pending } = await reconcileAccount(client, account, config.plan);
      const checked = epoch();
      const future = account.future_check_at && account.future_check_at > checked ? account.future_check_at : null;
      const checkAt = Math.min(checked + day, future ?? Infinity, pending ? Math.max(pending, checked + 300) : Infinity);
      await sql(env.DB, `UPDATE marketplace_account SET state_since=CASE WHEN state<>? THEN ? ELSE state_since END,
        state=?,pending_at=?,future_check_at=?,checked_at=?,next_check_at=?,attempt_count=0,lease_until=0,lease_token=NULL
        WHERE scope=? AND account_id=? AND revision=? AND lease_token=?`,
        state, checked, state, pending, future, checked, checkAt, ...claim).run();
    } catch {
      await sql(env.DB, `UPDATE marketplace_account SET attempt_count=attempt_count+1,
        next_check_at=?+MIN(3600,300*(attempt_count+1)),lease_until=0,lease_token=NULL
        WHERE scope=? AND account_id=? AND revision=? AND lease_token=?`, epoch(), ...claim).run();
    }
  }
}
