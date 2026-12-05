import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { app } from "../src/index";
import { marketplaceTick } from "../src/marketplace";
import { sql, type Bindings } from "../src/types";

const free = { id: 42, price_model: "FREE", monthly_price_in_cents: 0, yearly_price_in_cents: 0, has_free_trial: false, state: "published" };
const paid = { ...free, id: 55, price_model: "FLAT_RATE", monthly_price_in_cents: 500 };
const account = { id: 123, type: "Organization", login: "synthetic", email: "example@example.invalid" };
const at = () => Math.floor(Date.now() / 1000);
const ISO = (seconds: number) => new Date(seconds * 1000).toISOString();
const bought = { account, plan: free, on_free_trial: false };
const snapshot = { ...account, marketplace_purchase: bought };
let mf: Miniflare, env: Bindings;
const originalFetch = globalThis.fetch;
let plans: unknown = [free], lookup: () => Response | Promise<Response> = () => Response.json(snapshot);
let accountRequests = 0;
before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: "export default {fetch(){return new Response()}}",
    compatibilityDate: "2026-11-04", d1Databases: ["DB"], cf: false,
  }));
  env = {
    DB: await mf.getD1Database("DB"),
    GITHUB_APP_ID: "17",
    GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    GITHUB_WEBHOOK_SECRET: "ordinary-hook",
    GITHUB_MARKETPLACE_WEBHOOK_SECRET: "different-marketplace-secret",
    GITHUB_MARKETPLACE_FREE_PLAN_ID: "42",
    GITHUB_MARKETPLACE_MODE: "live",
  } as Bindings;
  for (const statement of readFileSync(new URL("../migrations/0019_marketplace_free.sql", import.meta.url), "utf8").split(";").map(s => s.trim()).filter(Boolean))
    await env.DB.prepare(statement).run();
  globalThis.fetch = async (input, options) => {
    const req = new Request(input, options);
    assert.match(req.headers.get("Authorization") ?? "", /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    assert.equal(req.redirect, "manual");
    const url = new URL(req.url);
    assert.equal(url.origin, "https://api.github.com");
    if (url.pathname === "/marketplace_listing/plans") return Response.json(plans);
    assert.equal(url.pathname, "/marketplace_listing/accounts/123");
    accountRequests++;
    return lookup();
  };
});
after(async () => {
  globalThis.fetch = originalFetch;
  await mf?.dispose();
});

const row = () => sql(env.DB, "SELECT * FROM marketplace_account WHERE scope='17:live:42'")
  .first<{ state: string; revision: number; attempt_count: number; checked_at: number | null; pending_at: number; next_check_at: number }>();
const due = () => sql(env.DB, "UPDATE marketplace_account SET next_check_at=0 WHERE scope='17:live:42'").run();
function hook(delivery: string, body: unknown, options: { binding?: Bindings; secret?: string; event?: string } = {}) {
  const raw = JSON.stringify(body);
  const binding = options.binding ?? env;
  const signature = createHmac("sha256", options.secret ?? env.GITHUB_MARKETPLACE_WEBHOOK_SECRET!).update(raw).digest("hex");
  return app.request("https://example.invalid/webhooks/github-marketplace", {
    method: "POST",
    headers: { "X-GitHub-Event": options.event ?? "marketplace_purchase", "X-GitHub-Delivery": delivery, "X-Hub-Signature-256": "sha256=" + signature },
    body: raw,
  }, binding);
}
const purchased = { action: "purchased", effective_date: "2026-12-04T04:00:00Z", marketplace_purchase: bought };

test("authentic receiver persists exact receipts, rejects collisions and keeps draft events off the live path", async () => {
  assert.equal((await hook("disabled-01", purchased, { binding: { ...env, GITHUB_MARKETPLACE_MODE: undefined } })).status, 404);
  assert.equal((await hook("bad-signer", purchased, { secret: env.GITHUB_WEBHOOK_SECRET })).status, 401);
  assert.equal((await hook("bad-event-01", purchased, { event: "push" })).status, 422);
  assert.equal((await hook("draft-ping-1", { zen: "event" }, { event: "ping", binding: { ...env,GITHUB_MARKETPLACE_MODE:"draft" } })).status, 202);
  const draft = { ...env, GITHUB_MARKETPLACE_MODE: "draft" };
  assert.equal((await hook("delivery-01", purchased, { binding: draft })).status, 202);
  await marketplaceTick(draft);
  assert.equal(accountRequests, 0);
  assert.equal(await row(), null);

  const deliveries = await Promise.all([hook("delivery-01", purchased), hook("DELIVERY-01", purchased)]);
  assert.deepEqual(deliveries.map(response => response.status), [202,202]);
  assert.equal((await row())?.revision, 0);
  assert.equal((await hook("delivery-01", { ...purchased, action: "cancelled" })).status, 409);
  assert.equal((await hook("paid-event-1", { ...purchased, marketplace_purchase: { ...bought, plan: paid } })).status, 202);
  const receipts = await sql(env.DB, "SELECT disposition,account_id FROM marketplace_delivery ORDER BY scope,delivery_id").all();
  assert.deepEqual(receipts.results, [
    { disposition:"observed", account_id:"123" },
    { disposition:"observed", account_id:null },
    { disposition:"reconcile", account_id:"123" },
    { disposition:"ignored", account_id:null },
  ]);
});

test("live jobs reconcile the Free listing, preserve a pending state, and never treat failed authentication as cancellation", async () => {
  plans = [free, paid];
  await assert.rejects(marketplaceTick(env), /exactly the configured Free plan/);
  assert.equal((await row())?.state, "unknown");
  plans = [free];
  await marketplaceTick(env);
  assert.equal((await row())?.state, "free");

  const future = at() + 900;
  const pending = { ...purchased, action:"pending_change", effective_date:ISO(future) };
  assert.equal((await hook("pending-001", pending)).status, 202);
  lookup = () => Response.json({ ...snapshot, marketplace_pending_change: { effective_date:ISO(future) } });
  await marketplaceTick(env);
  assert.equal((await row())?.pending_at, future);
  assert.equal((await row())?.state, "free");
  assert.equal((await row())?.next_check_at, future);

  assert.equal((await hook("pending-002", { ...pending, action:"pending_change_cancelled" })).status, 202);
  lookup = () => Response.json(snapshot);
  await marketplaceTick(env);
  assert.equal((await row())?.pending_at, null);

  assert.equal((await hook("cancelled-001", { ...purchased, action:"cancelled" })).status, 202);
  lookup = () => Response.json({ message:"fixture" }, {status:403});
  await marketplaceTick(env);
  assert.equal((await row())?.state, "free");
  assert.equal((await row())?.attempt_count, 1);

  await due();
  lookup = () => Response.json({ message:"fixture" }, {status:404});
  await marketplaceTick(env);
  assert.equal((await row())?.state, "not_subscribed");
  assert.equal((await row())?.checked_at !== null, true);
  assert.equal((await row())?.attempt_count, 0);
});

test("a newer delivery invalidates an in-flight reconciliation lease and safe redelivery is repeatable", async () => {
  await due();
  let release!: (response: Response) => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  lookup = () => new Promise<Response>(resolve => { release = resolve; entered(); });
  const previous = marketplaceTick(env);
  await started;
  assert.equal((await hook("repurchased-01", purchased)).status, 202);
  lookup = () => Response.json(snapshot);
  await marketplaceTick(env);
  release(Response.json({ message:"older response" }, {status:404}));
  await previous;
  assert.equal((await row())?.state, "free");
  const initial = await row();
  assert.equal((await hook("repurchased-01", purchased)).status, 202);
  assert.deepEqual(await row(), initial);
});
