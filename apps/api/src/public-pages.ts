import { publicPage, publicPages } from "../../web/src/lib/public-pages";
import { auth } from "./auth";
import { denied, Fault, unavailable, type Ctx, type Service } from "./types";
import type { Hono } from "hono";

function crawlOrigin(c: Ctx) {
  if (c.env.PUBLIC_CRAWL !== "on") return null;
  try {
    const configured = new URL(c.env.APP_ORIGIN ?? "");
    return configured.protocol === "https:" && !configured.username && !configured.password &&
      configured.href === configured.origin + "/" && configured.origin === new URL(c.req.url).origin
      ? configured.origin : null;
  } catch { return null; }
}

async function marketing(c: Ctx) {
  const path = new URL(c.req.url).pathname;
  if (!publicPage(path) || !c.env.ASSETS) throw denied();
  // Fetch only the built document. Cookies and query strings never enter its contents or asset key.
  const asset = await c.env.ASSETS.fetch(new Request(new URL(path, c.req.url), { method: c.req.method }));
  const origin = crawlOrigin(c);
  if (!origin || !asset.ok) {
    const result = new Response(asset.body, asset);
    result.headers.set("X-Robots-Tag", "noindex");
    return result;
  }
  return new HTMLRewriter()
    .on("head", { element(element) {
      element.append('<link rel="canonical" href="' + origin + path + '">', { html: true });
    } })
    .transform(asset);
}

async function startSignIn(c: Ctx) {
  const origin = c.env.APP_ORIGIN;
  const submittedOrigin = c.req.header("Origin");
  const sameOriginNavigation = (submittedOrigin === undefined || submittedOrigin === "null") &&
    c.req.header("Sec-Fetch-Site") === "same-origin" && c.req.header("Sec-Fetch-Mode") === "navigate";
  if (!origin || new URL(c.req.url).origin !== origin || (submittedOrigin !== origin && !sameOriginNavigation))
    throw new Fault(403, "FORBIDDEN", "Start GitHub sign-in from this website.");

  const headers = new Headers({ "Content-Type": "application/json", Origin: origin });
  const cookie = c.req.header("Cookie");
  if (cookie) headers.set("Cookie", cookie);
  const signIn = await auth(c.env).handler(new Request(new URL("/api/auth/sign-in/social", origin), {
    method: "POST",
    headers,
    body: JSON.stringify({ provider: "github", callbackURL: origin + "/workspace", disableRedirect: true }),
  }));
  if (!signIn.ok) return signIn;
  const result = await signIn.json<{ url?: string }>();
  let authorization: URL;
  try { authorization = new URL(result.url ?? ""); }
  catch { throw unavailable("GitHub sign-in did not return an authorization URL."); }
  if (authorization.origin !== "https://github.com" || authorization.pathname !== "/login/oauth/authorize" ||
      authorization.username || authorization.password)
    throw unavailable("GitHub sign-in returned an unexpected authorization URL.");
  const redirectHeaders = new Headers({ Location: authorization.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  for (const state of signIn.headers.getSetCookie()) redirectHeaders.append("Set-Cookie", state);
  return new Response(null, { status: 303, headers: redirectHeaders });
}

export function registerPublicPages(app: Hono<Service>) {
  app.on("GET", Object.keys(publicPages), marketing);
  app.post("/sign-in/github", startSignIn);
  app.get("/robots.txt", c => {
    const origin = crawlOrigin(c);
    return c.text(origin
      ? "User-agent: *\nDisallow: /workspace\nDisallow: /connect\nDisallow: /app-shell\nDisallow: /setup/\nDisallow: /api/\nDisallow: /webhooks/\nSitemap: " + origin + "/sitemap.xml\n"
      : "User-agent: *\nDisallow: /\n");
  });
  app.get("/sitemap.xml", async c => {
    const origin = crawlOrigin(c);
    if (!origin) throw denied();
    const index = await c.env.ASSETS?.fetch(new Request(new URL("/sitemap-pages.json", origin)));
    if (!index?.ok) throw unavailable("The public sitemap is unavailable.");
    const urls = await index.json<string[]>();
    if (!Array.isArray(urls) || urls.some(path => !publicPage(path) && !/^\/docs\/(?:[a-zA-Z0-9_/-]*)$/.test(path)))
      throw unavailable("The public sitemap contains an invalid page.");
    return c.body('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      urls.map(path => "<url><loc>" + origin + path + "</loc></url>").join("") + "</urlset>\n",
    200, { "Content-Type": "application/xml; charset=utf-8" });
  });
}
