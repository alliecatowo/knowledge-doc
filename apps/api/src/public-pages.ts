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

// Only reopen a reader page on this deployment. GitHub sign-in carries the
// approved documentation URL through the existing Better Auth state flow.
function siteReturn(raw: string, origin: string): string | null {
  if (raw.length > 2048 || !raw.startsWith("/sites/") || raw.includes("\\") || /[\p{Cc}\p{Cf}]/u.test(raw)) return null;
  const url = new URL(raw, origin);
  if (url.origin !== origin || !/^\/sites\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}(?:\/|$)/.test(url.pathname)) return null;
  return url.pathname + url.search;
}

export function readerNotice(title: string, detail: string, action = "") {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>:root{color-scheme:light dark;font:100%/1.55 system-ui,sans-serif}body{margin:0}main{max-width:33rem;margin:clamp(4rem,16vh,12rem) auto;padding:1.5rem}h1{font-size:clamp(1.8rem,5vw,2.4rem);line-height:1.15;letter-spacing:-.035em}button,a{display:inline-block;font:inherit;font-weight:600;padding:.55rem 1rem;color:ButtonText;background:ButtonFace;border:1px solid ButtonText;border-radius:.4rem;cursor:pointer}a{text-decoration:none}a:hover{text-decoration:underline}:is(button,a):focus-visible{outline:3px solid Highlight;outline-offset:3px}</style>
</head><body><main><h1>${title}</h1><p>${detail}</p>${action}</main></body></html>`;
}

export function protectedSiteSignIn(c: Ctx) {
  const current = new URL(c.req.url);
  const target = siteReturn(current.pathname + current.search, current.origin);
  if (!target) throw denied();
  c.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://github.com; base-uri 'none'; frame-ancestors 'none'");
  c.header("X-Robots-Tag", "noindex, nofollow");
  return c.html(readerNotice("Sign in to read this site", "Use a GitHub account with access to this repository in the workspace.",
    `<form method="post" action="/sign-in/github?return=${encodeURIComponent(target)}"><button type="submit">Sign in with GitHub</button></form>`), 401);
}

async function startSignIn(c: Ctx) {
  const origin = c.env.APP_ORIGIN;
  const submittedOrigin = c.req.header("Origin");
  const sameOriginNavigation = (submittedOrigin === undefined || submittedOrigin === "null") &&
    c.req.header("Sec-Fetch-Site") === "same-origin" && c.req.header("Sec-Fetch-Mode") === "navigate";
  if (!origin || new URL(c.req.url).origin !== origin || (submittedOrigin !== origin && !sameOriginNavigation))
    throw new Fault(403, "FORBIDDEN", "Start GitHub sign-in from this website.");
  const returnTo = c.req.query("return");
  const destination = returnTo === undefined ? "/workspace" : siteReturn(returnTo, origin);
  if (!destination) throw new Fault(422, "INVALID_CONFIG", "Choose a documentation site on this deployment.");

  const headers = new Headers({ "Content-Type": "application/json", Origin: origin });
  const cookie = c.req.header("Cookie");
  if (cookie) headers.set("Cookie", cookie);
  const signIn = await auth(c.env).handler(new Request(new URL("/api/auth/sign-in/social", origin), {
    method: "POST",
    headers,
    body: JSON.stringify({ provider: "github", callbackURL: origin + destination, disableRedirect: true }),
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
