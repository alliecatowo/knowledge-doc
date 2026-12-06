import { bodyLimit } from "hono/body-limit";
import { Hono } from "hono";
import { auth } from "./auth";
import { registerBilling, billingTick, processStripeReceipt } from "./billing";
import { reconcilePullRequests } from "./writer";
import { feedbackTick } from "./feedback";
import { consume, dispatch, retention, schedules } from "./jobs";
import { registerHostedInference } from "./hosted-inference";
import { registerInference } from "./inference";
import { registerPrivacy } from "./privacy";
import { registerReviews } from "./reviews";
import { registerWorkspaces } from "./workspaces";
import { registerTeam } from "./team";
import { githubHook } from "./webhooks";
import { marketplaceHook, marketplaceTick } from "./marketplace";
import { refreshManagedSites, registerManagedSites } from "./managed-site";
import { registerPublicPages } from "./public-pages";
import { denied, Fault, id, type Bindings, type Service } from "./types";

export const app = new Hono<Service>();
app.use("*", async (c, next) => {
  c.set("requestId", id());
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Cache-Control", "no-store");
  await next();
});
app.onError((e, c) => {
  if (e instanceof Fault)
    return c.json(
      {
        code: e.code,
        message: e.message,
        request_id: c.get("requestId"),
        retryable: e.status === 429 || e.status === 503,
      },
      e.status,
    );
  return c.json(
    {
      code: "INTERNAL_ERROR",
      message:
        "The operation could not be completed. Retry using the request ID.",
      request_id: c.get("requestId"),
      retryable: true,
    },
    500,
  );
});
app.get("/api/health", (c) => c.json({ status: "ok", release: c.env.RELEASE_SHA ?? null }));
app.get("/setup/github", (c) => {
  const url = new URL(c.req.url);
  url.pathname = "/connect";
  return c.redirect(url.pathname + url.search);
});
app.on(["GET", "POST"], "/api/auth/*", async (c) => {
  if (
    !/^\/api\/auth\/(sign-in\/social|callback\/github|sign-out|get-session)$/.test(
      c.req.path,
    )
  )
    throw denied();
  return auth(c.env).handler(c.req.raw);
});
app.use(
  "/api/v1/*",
  bodyLimit({
    maxSize: 131072,
    onError: () => {
      throw new Fault(413, "INVALID_CONFIG", "The request is too large.");
    },
  }),
);
app.use("/api/v1/*", async (c, next) => {
  if (c.req.path === "/api/v1/catalog" && c.req.method === "GET") return next();
  if (!["GET", "HEAD"].includes(c.req.method)) {
    const expected = c.env.APP_ORIGIN;
    if (!expected || c.req.header("Origin") !== expected)
      throw new Fault(
        403,
        "FORBIDDEN",
        "An authenticated same-origin request is required.",
      );
    if (Number(c.req.header("Content-Length") ?? 0) > 131072)
      throw new Fault(413, "INVALID_CONFIG", "The request is too large.");
    if (
      c.req.method !== "DELETE" &&
      !c.req.header("Content-Type")?.startsWith("application/json")
    )
      throw new Fault(
        422,
        "INVALID_CONFIG",
        "Use an application/json request body.",
      );
  }
  if (!c.req.header("Cookie"))
    throw new Fault(
      401,
      "UNAUTHENTICATED",
      "Sign in with GitHub to access your workspace.",
    );
  const session = await auth(c.env).api.getSession({
    headers: c.req.raw.headers,
  });
  if (!session)
    throw new Fault(
      401,
      "UNAUTHENTICATED",
      "Sign in with GitHub to access your workspace.",
    );
  c.set("actor", { id: session.user.id, name: session.user.name });
  await next();
  if (!["GET", "HEAD"].includes(c.req.method) && c.res.ok)
    c.executionCtx.waitUntil(dispatch(c.env));
});
registerManagedSites(app);
registerInference(app);
registerHostedInference(app);
registerBilling(app);
registerWorkspaces(app);
registerTeam(app);
registerReviews(app);
registerPrivacy(app);
app.post("/webhooks/github", async (c) => {
  const response = await githubHook(c);
  c.executionCtx.waitUntil(dispatch(c.env));
  return response;
});
app.post("/webhooks/github-marketplace", marketplaceHook);
app.all("/api/*", () => {
  throw denied();
});
app.all("/webhooks/*", () => {
  throw denied();
});
registerPublicPages(app);
app.on("GET", ["/demo", "/sample", "/check"], c => c.redirect("/", 301));
app.on("GET", ["/workspace", "/connect"], (c) =>
  c.env.ASSETS
    ? c.env.ASSETS.fetch(new Request(new URL("/app-shell", c.req.url), { method: c.req.method }))
    : c.notFound(),
);
app.all("*", (c) =>
  c.env.ASSETS ? c.env.ASSETS.fetch(c.req.raw) : c.notFound(),
);
export default {
  fetch: app.fetch,
  async queue(batch: MessageBatch<{ id: string }>, env: Bindings, ctx: ExecutionContext) {
    let completedTenantWork = false;
    for (const message of batch.messages) {
      try {
        const jobId = message.body?.id;
        if (typeof jobId === "string") {
          if (jobId.startsWith("stripe:"))
            await processStripeReceipt(env, jobId.slice(7));
          else if (jobId.startsWith("site:"))
            await refreshManagedSites(env, jobId.slice(5));
          else {
            await consume(env, jobId);
            completedTenantWork = true;
          }
        }
        message.ack();
      } catch {
        message.retry({ delaySeconds: 60 });
      }
    }
    if (completedTenantWork) {
      ctx.waitUntil(dispatch(env));
      ctx.waitUntil(feedbackTick(env));
    }
  },
  async scheduled(
    _: ScheduledController,
    env: Bindings,
    ctx: ExecutionContext,
  ) {
    // Independent tasks keep payment reconciliation available during an upstream GitHub outage.
    // Dispatch after newly due work is durable. Even a scheduler failure must allow earlier outbox rows to drain.
    ctx.waitUntil(schedules(env).finally(() => dispatch(env)));
    for (const task of [
      refreshManagedSites,
      billingTick,
      marketplaceTick,
      retention,
      feedbackTick,
      reconcilePullRequests,
    ])
      ctx.waitUntil(task(env));
  },
} satisfies ExportedHandler<Bindings, { id: string }>;
