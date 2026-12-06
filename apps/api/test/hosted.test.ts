import { unstable_splitSqlQuery } from 'wrangler'
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { Hono } from "hono";
import { symmetricEncrypt } from "better-auth/crypto";
import { auth } from "../src/auth";
import { authorizeRepo } from "../src/access";
import { actorClient } from "../src/github";
import { feedbackTick } from "../src/feedback";
import { publish } from "../src/writer";
import { hasAuthoring } from "../src/authoring";
import { snapshots } from "../src/snapshot";
import { githubHook } from "../src/webhooks";
import { assess, requestRun, getArtifact } from "../src/runs";
import { refreshManagedSites } from "../src/managed-site";
import { consume, dispatch, retention, schedules } from "../src/jobs";
import { defaultScheduleFor, nextWindow } from "../src/schedule";
import { purgeWorkspace, exportWorkspace } from "../src/privacy";
import {
  Fault,
  sql,
  type Bindings,
  type Repository,
  type Run,
  type Service,
} from "../src/types";
import { app as workerApp } from "../src/index";

let mf: Miniflare, env: Bindings;
const h = new Hono<Service>();
h.post("/hook", githubHook);
h.onError((e, c) =>
  c.json({ message: e.message }, e instanceof Fault ? e.status : 500),
);
const workspace = crypto.randomUUID(),
  repoId = crypto.randomUUID(),
  owner = crypto.randomUUID();
const appId = "51991",
  install = "25601",
  gitRepo = 66066;
const gitName = "fixture/guide",
  gitSlug = "docs-test";
const originalFetch = globalThis.fetch;
let userHasAccess = true,
  main = "a".repeat(40),
  branch: string | undefined,
  pr: Record<string, unknown> | undefined,
  timeoutAfterCreate = false,
  candidatePolicy = false;
const previous = "b".repeat(40),
  newer = "c".repeat(40),
  treeA = "1".repeat(40),
  treeB = "2".repeat(40),
  managed = "3".repeat(40);
let prCount = 0;
const checks: any[] = [],
  issues: any[] = [];
const texts = new Map<string, string>();
function blob(path: string, text: string) {
  const sha = createHash("sha1")
    .update("blob " + Buffer.byteLength(text) + "\0" + text)
    .digest("hex");
  texts.set(sha, text);
  return {
    path,
    sha,
    size: Buffer.byteLength(text),
    mode: "100644",
    type: "blob",
  };
}
const files = (version: string) =>
  ["docs/api-reference.md", "src/client.ts"].map((path) =>
    blob(
      path,
      readFileSync(
        new URL(
          "../../../fixtures/drift/" + version + "/" + path,
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );
let documentationTreeOverride: ReturnType<typeof blob>[] | undefined;
let metadataBlobReads = 0;
const baseFiles = files("base"),
  headFiles = files("head");
const changedConfig = blob(
  "docs-maintenance.yaml",
  JSON.stringify({
    schema_version: "1",
    docs: { include: ["docs/internal/**"] },
    source: { include: ["src/**"] },
  }),
);
const gitRepository = {
  id: gitRepo,
  full_name: gitName,
  visibility: "private",
  default_branch: "main",
  archived: false,
  disabled: false,
  owner: { id: 7, login: "fixture" },
  permissions: { admin: true, pull: true, push: true },
};
function transport(path: string, method: string, body: any) {
  if (path.startsWith("/app/installations/" + install + "/access_tokens"))
    return {
      token: "fixture-app-token",
      expires_at: new Date(Date.now() + 3600000).toISOString(),
      permissions: { contents: "write", pull_requests: "write" },
    };
  if (path === "/repositories/" + gitRepo) {
    if (!userHasAccess) throw new Fault(404, "NOT_FOUND", "Unavailable");
    return gitRepository;
  }
  if (
    path === "/repos/" + gitName + "/installation" ||
    path === "/app/installations/" + install
  )
    return {
      id: Number(install),
      app_id: Number(appId),
      account: { id: 7, type: "User", login: "fixture" },
      suspended_at: null,
      permissions: { checks: "write", issues: "write" },
    };
  if (path === "/user") return { id: 7, login: "fixture" };
  if (path.startsWith("/user/installations/"))
    return { repositories: [gitRepository], total_count: 1 };
  const suffix = path.slice(("/repos/" + gitName).length);
  if (suffix === "/git/ref/heads/main") return { object: { sha: main } };
  if (suffix.startsWith("/git/ref/heads/docbot/") && branch)
    return { object: { sha: branch } };
  if (
    suffix === "/git/commits/" + main ||
    suffix === "/git/commits/" + previous
  )
    return {
      sha: suffix.split("/").pop(),
      tree: { sha: suffix.endsWith(previous) ? treeB : treeA },
      parents: suffix.endsWith(previous) ? [] : [{ sha: previous }],
    };
  if (suffix.startsWith("/git/trees/"))
    return {
      truncated: false,
      tree: suffix.includes(treeB)
        ? baseFiles
        : candidatePolicy
          ? [...headFiles, changedConfig]
          : documentationTreeOverride ?? headFiles,
    };
  if (suffix.startsWith("/git/blobs/") || suffix.startsWith("/contents/")) {
    if (documentationTreeOverride) metadataBlobReads++;
    const sha = suffix.startsWith("/contents/")
        ? headFiles[0].sha
        : suffix.split("/").pop()!,
      text = texts.get(sha)!;
    return {
      sha,
      type: "file",
      size: Buffer.byteLength(text),
      encoding: "base64",
      content: Buffer.from(text).toString("base64"),
    };
  }
  if (suffix === "/git/trees" && method === "POST")
    return { sha: "7".repeat(40) };
  if (suffix === "/git/commits" && method === "POST") return { sha: managed };
  if (suffix === "/git/refs" && method === "POST") {
    if (branch) throw new Fault(409, "CONFLICT", "Exists");
    branch = body.sha;
    return { ref: body.ref, object: { sha: branch } };
  }
  if (suffix === "/pulls/4")
    return {
      state: "open",
      head: { repo: { id: gitRepo }, sha: main, ref: "feature" },
      base: { repo: { id: gitRepo }, sha: previous, ref: "main" },
    };
  if (suffix.startsWith("/compare/"))
    return { merge_base_commit: { sha: previous } };
  if (suffix.includes("/check-runs?")) return { check_runs: checks };
  if (suffix === "/check-runs" && method === "POST") {
    const created = {
      ...body,
      id: checks.length + 100,
      app: { id: Number(appId) },
    };
    checks.push(created);
    return created;
  }
  if (suffix.startsWith("/issues?")) return issues;
  if (suffix === "/issues" && method === "POST") {
    const created = { ...body, number: 7, id: 98 };
    issues.push(created);
    return created;
  }
  if (suffix.startsWith("/pulls?")) return pr ? [pr] : [];
  if (suffix === "/pulls" && method === "POST") {
    prCount++;
    pr = {
      draft: body.draft,
      title: body.title,
      body: body.body,
      state: "open",
      html_url: "https://github.com/" + gitName + "/pull/1",
      user: { login: gitSlug + "[bot]" },
      head: { ref: body.head, sha: branch, repo: { id: gitRepo } },
      base: { ref: "main", repo: { id: gitRepo } },
    };
    if (timeoutAfterCreate) {
      timeoutAfterCreate = false;
      throw new Error("unknown delivery");
    }
    return pr;
  }
  throw new Error("Unexpected fixture call " + method + " " + path);
}
const queued: string[] = [];
before(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: "export default {fetch(){return new Response()}}",
      compatibilityDate: "2026-11-04",
      d1Databases: ["DB"],
      r2Buckets: ["ARTIFACTS"],
      cf: false,
    }),
  );
  const db = await mf.getD1Database("DB");
  env = {
    DB: db,
    ARTIFACTS: await mf.getR2Bucket("ARTIFACTS"),
    JOBS: {
      send: async ({ id }: { id: string }) => {
        queued.push(id);
      },
    },
    APP_ORIGIN: "https://docs.example",
    AUTH_SECRET: crypto.randomUUID() + crypto.randomUUID(),
    GITHUB_CLIENT_ID: "fixture-client",
    GITHUB_CLIENT_SECRET: "fixture-client-secret",
    GITHUB_WEBHOOK_SECRET: "fixture-secret",
    GITHUB_APP_ID: appId,
    GITHUB_APP_SLUG: gitSlug,
    GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs1", format: "pem" })
      .toString(),
    WRITES_ENABLED: "true",
  } as unknown as Bindings;
  const migrations = new URL("../migrations/", import.meta.url);
  for (const name of readdirSync(migrations)
    .filter((n) => n.endsWith(".sql"))
    .sort())
    for (const q of unstable_splitSqlQuery(readFileSync(new URL(name, migrations), "utf8")))
      await db.prepare(q).run();
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init),
      url = new URL(req.url);
    if (url.hostname !== "api.github.com") return originalFetch(input, init);
    try {
      const data = transport(
        url.pathname + url.search,
        req.method,
        req.body ? await req.json() : null,
      );
      return Response.json(data);
    } catch (e) {
      if (e instanceof Fault)
        return Response.json({ message: "fixture" }, { status: e.status });
      throw e;
    }
  };
  const stamp = Date.now(),
    encrypted = await symmetricEncrypt({
      key: env.AUTH_SECRET!,
      data: "fixture-user-token",
    });
  await db.batch([
    sql(
      db,
      "INSERT INTO user(id,name,email,createdAt,updatedAt) VALUES(?,?,?,?,?)",
      owner,
      "Fixture maintainer",
      "fixture@example.invalid",
      stamp,
      stamp,
    ),
    sql(
      db,
      "INSERT INTO account(id,accountId,providerId,userId,accessToken,createdAt,updatedAt) VALUES(?,'7','github',?,?,?,?)",
      crypto.randomUUID(),
      owner,
      encrypted,
      stamp,
      stamp,
    ),
    sql(
      db,
      "INSERT INTO workspace(id,display_name) VALUES(?,'Test workspace')",
      workspace,
    ),
    sql(
      db,
      "INSERT INTO membership(workspace_id,user_id,role) VALUES(?,?,'owner')",
      workspace,
      owner,
    ),
    sql(
      db,
      "INSERT INTO installation(id,workspace_id,account_id,account_name,state) VALUES(?,?,'7','fixture','active')",
      install,
      workspace,
    ),
    sql(
      db,
      "INSERT INTO repository(id,workspace_id,github_repo_id,installation_id,full_name,visibility,default_branch) VALUES(?,?,?,?,?,'private','main')",
      repoId,
      workspace,
      String(gitRepo),
      install,
      gitName,
    ),
    sql(
      db,
      "INSERT INTO repo_grant(workspace_id,repository_id,user_id,role) VALUES(?,?,?,'admin')",
      workspace,
      repoId,
      owner,
    ),
  ]);
});
after(async () => {
  globalThis.fetch = originalFetch;
  await mf?.dispose();
});
const repository = () =>
  sql(
    env.DB,
    "SELECT * FROM repository WHERE id=?",
    repoId,
  ).first<Repository>();
const hook = (
  delivery: string,
  event: string,
  payload: unknown,
  sign = true,
) => {
  const raw = JSON.stringify(payload);
  return h.request(
    "https://docs.example/hook",
    {
      method: "POST",
      headers: {
        "X-GitHub-Delivery": delivery,
        "X-GitHub-Event": event,
        "X-Hub-Signature-256":
          "sha256=" +
          createHmac("sha256", sign ? env.GITHUB_WEBHOOK_SECRET! : "incorrect")
            .update(raw)
            .digest("hex"),
      },
      body: raw,
    },
    env,
  );
};
test("the public signup form creates GitHub state and rejects foreign origins before redirecting", async () => {
  const signUp = (headers: Record<string, string>) =>
    workerApp.request(env.APP_ORIGIN + "/sign-in/github", { method: "POST", headers }, env);
  for (const headers of [
    { Origin: env.APP_ORIGIN! },
    { Origin: "null", "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "navigate" },
  ]) {
    const response = await signUp(headers as Record<string, string>);
    assert.equal(response.status, 303);
    const target = new URL(response.headers.get("Location")!);
    assert.equal(target.origin + target.pathname, "https://github.com/login/oauth/authorize");
    assert.ok(target.searchParams.get("state"));
    assert.match(response.headers.get("set-cookie") ?? "", /HttpOnly/);
  }
  for (const origin of ["null", "https://elsewhere.example"]) {
    assert.equal((await signUp({ Origin: origin, "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate" })).status, 403);
  }
});
test("reader sign-in remembers the chosen site page and only accepts local site destinations", async () => {
  const page = "/sites/086ff468-e1d0-498f-8fdd-e5a8548a81cf/guide/setup";
  const start = (next: string) => workerApp.request(env.APP_ORIGIN + "/sign-in/github?" +
    new URLSearchParams({return: next}), {method: "POST", headers: {Origin: env.APP_ORIGIN!}}, env);
  const response = await start(page);
  assert.equal(response.status, 303);
  const target = new URL(response.headers.get("Location")!);
  assert.equal(target.origin, "https://github.com");
  const state = target.searchParams.get("state");
  assert.ok(state);
  const saved = await sql(env.DB,
    "SELECT json_extract(value, '$.callbackURL') AS callback FROM verification WHERE json_extract(value, '$.oauthState')=?",
    state).first<{callback:string}>();
  assert.equal(saved?.callback, env.APP_ORIGIN + page);
  for (const invalid of ["//elsewhere.example", "https://elsewhere.example", "/workspace", "/sites/not-a-site/", page + "/../../../.."]) {
    assert.equal((await start(invalid)).status, 422);
  }
});
test("Better Auth uses D1 state for GitHub sign-in and decrypts the authorized account's token", async () => {
  const r = await auth(env).handler(
    new Request(env.APP_ORIGIN + "/api/auth/sign-in/social", {
      method: "POST",
      headers: { origin: env.APP_ORIGIN!, "content-type": "application/json" },
      body: JSON.stringify({ provider: "github", callbackURL: "/workspace" }),
    }),
  );
  assert.equal(r.status, 200);
  const result = (await r.json()) as { url: string };
  const url = new URL(result.url);
  assert.equal(url.hostname, "github.com");
  assert.ok(url.searchParams.get("state"));
  assert.ok(r.headers.get("set-cookie")?.includes("HttpOnly"));
  assert.equal(
    (await (await actorClient(env, owner))<{ id: number }>("/user")).id,
    7,
  );
  assert.equal(
    (await workerApp.request(env.APP_ORIGIN + "/api/v1/me", undefined, env))
      .status,
    401,
  );
  assert.equal(
    (
      await workerApp.request(
        env.APP_ORIGIN + "/api/v1/workspaces",
        { method: "POST", headers: { origin: "https://else.example" } },
        env,
      )
    ).status,
    403,
  );
});
test("managed sites publish privately, pin public approval, refresh merged guides, and revoke old pages",async()=>{
  const ctx=await auth(env).$context, session=await ctx.internalAdapter.createSession(owner)
  const cookie=ctx.authCookies.sessionToken.name+'='+encodeURIComponent(session.token+'.'+createHmac('sha256',env.AUTH_SECRET!).update(session.token).digest('base64'))
  const origin=env.APP_ORIGIN!, base=origin+'/api/v1/workspaces/'+workspace+'/repos/'+repoId+'/site'
  const request=(url:string,method='GET',value?:unknown)=>workerApp.request(url,{method,
    headers:{cookie,origin,'content-type':'application/json'},body:value===undefined ? undefined : JSON.stringify(value)},env,{waitUntil:()=>{}} as never)
  const data=async(response:Response)=>{const out=await response.json() as any; assert.equal(response.status,200,JSON.stringify(out));return out}
  const create=(visibility:string,options:{expected_head?:string;plan_digest?:string;public_consent?:boolean}={})=>request(base,'POST',{visibility,...options})
  const publicRead=(url:string)=>workerApp.request(url,{},env)
  const changeMain=(name:string)=>{ main=createHash('sha1').update(name).digest('hex') }
  const initialSha=main, initialVisibility=gitRepository.visibility
  const initialQueueLength = queued.length
  const registry=()=>sql(env.DB,"SELECT * FROM managed_site WHERE workspace_id=? AND repository_id=?",workspace,repoId).first<any>()
  try {
    const guide=blob('docs/index.md','# Launch guide\n\nA sentence visible only to the fixture audience.')
    documentationTreeOverride=[guide,blob('notes/working.md','# Secret unpublished notes'),blob('.github/private.md','# Private')]
    assert.deepEqual(await data(await request(base)),{site:null})
    assert.equal((await request(base+'/preview')).status,403)
    assert.equal((await create('public',{public_consent:true})).status,403)
    const first=(await data(await create('private'))).site
    assert.equal(first.visibility,'private');assert.equal(first.head_sha,main);assert.equal(first.state,'published');assert.equal(first.page_count,1)
    const anonymous=await publicRead(first.url)
    assert.equal(anonymous.status,401);assert.doesNotMatch(await anonymous.text(),/fixture audience|Launch guide/)
    const privateView=await request(first.url)
    assert.equal(privateView.status,200);assert.match(await privateView.text(),/visible only to the fixture audience/)
    assert.match(privateView.headers.get('content-security-policy')!,/form-action 'none'/);assert.match(privateView.headers.get('cache-control')!,/no-store/)
    userHasAccess=false
    assert.equal((await request(first.url)).status,404)
    userHasAccess=true
    await sql(env.DB,"UPDATE membership SET role='billing' WHERE user_id=? AND workspace_id=?",owner,workspace).run()
    assert.equal((await request(first.url)).status,404)
    await sql(env.DB,"UPDATE membership SET role='owner' WHERE user_id=? AND workspace_id=?",owner,workspace).run()
    gitRepository.visibility='public'
    const preview=await data(await request(base+'/preview'))
    assert.deepEqual(preview.paths,['docs/index.md']);assert.deepEqual(preview.source_paths,[])
    assert.equal((await create('public',{public_consent:true})).status,422)
    assert.equal((await create('public',{expected_head:main,plan_digest:preview.plan_digest})).status,422)
    assert.equal((await create('public',{public_consent:true,expected_head:main,plan_digest:'0'.repeat(64)})).status,409)
    const args={public_consent:true,expected_head:main,plan_digest:preview.plan_digest}
    const launched=(await data(await create('public',args))).site
    assert.equal(launched.url,first.url);assert.match(await (await publicRead(first.url)).text(),/fixture audience/)
    assert.deepEqual((await data(await create('public',args))).site,launched)
    const originalTransport=globalThis.fetch
    globalThis.fetch=async(input,init)=>{
      const req=new Request(input,init)
      return req.url.endsWith('/repositories/'+gitRepo) ? Response.json({}, {status:429}) : originalTransport(input,init)
    }
    try {
      const limited=await publicRead(first.url)
      assert.equal(limited.status,503);assert.doesNotMatch(await limited.text(),/fixture audience|Launch guide/)
    } finally { globalThis.fetch=originalTransport }
    changeMain('managed-site-v2')
    documentationTreeOverride=[blob('docs/index.md','# New guide\n\nNew revision published by merge.'),blob('docs/new.md','# Newly eligible page')]
    const update=await publicRead(first.url)
    assert.equal(update.status,503);assert.doesNotMatch(await update.text(),/fixture audience|New revision|Newly eligible/)
    const event={ref:'refs/heads/main',after:main,repository:{id:gitRepo},installation:{id:install}}
    assert.equal((await hook('managed-site-push-v2','push',event)).status,202)
    assert.equal((await hook('managed-site-push-v2','push',event)).status,202)
    assert.equal(queued.filter(key => key === 'site:' + first.id).length, 1)
    await refreshManagedSites(env, 'unrelated-site')
    assert.equal((await registry()).dirty, 1)
    await refreshManagedSites(env, first.id)
    const updated=(await data(await request(base))).site
    assert.deepEqual([updated.id,updated.head_sha,updated.page_count,updated.state],[first.id,main,1,'published'])
    assert.match(await (await publicRead(first.url)).text(),/New revision published by merge/)
    assert.equal((await create('public',args)).status,409)
    const next=await data(await request(base+'/preview'))
    assert.deepEqual(next.paths,['docs/index.md','docs/new.md'])
    const republished=(await data(await create('public',{public_consent:true,expected_head:next.head_sha,plan_digest:next.plan_digest}))).site
    assert.equal(republished.page_count,2)
    // The installation still remembers the old default. GitHub's signed push identifies the live one.
    const renamedEvent = {...event, repository: {id:gitRepo, default_branch:'main'}}
    const beforeRename = await registry(), oldSiteJobs = queued.filter(key => key === 'site:' + first.id).length
    await sql(env.DB,"UPDATE repository SET default_branch='former-main' WHERE id=?",repoId).run()
    try {
      assert.equal((await hook('managed-site-former-default','push',{...renamedEvent,ref:'refs/heads/former-main',after:previous})).status,202)
      assert.deepEqual(await registry(),beforeRename)
      assert.equal(queued.filter(key => key === 'site:' + first.id).length,oldSiteJobs)
      changeMain('managed-site-renamed-branch')
      assert.equal((await hook('managed-site-current-default','push',{...renamedEvent,after:main})).status,202)
      const pending = await registry()
      assert.equal(pending.dirty,1);assert.equal(pending.bundle_json,null)
      assert.equal(queued.filter(key => key === 'site:' + first.id).length,oldSiteJobs+1)
      changeMain('managed-site-advanced-before-refresh')
      await refreshManagedSites(env, first.id)
      const refreshed = await registry()
      assert.equal(refreshed.dirty,0);assert.equal(refreshed.head_sha,main)
      assert.match(await (await publicRead(first.url)).text(),/New revision published by merge/)
    } finally {
      await sql(env.DB,"UPDATE repository SET default_branch=? WHERE id=?",gitRepository.default_branch,repoId).run()
    }
    changeMain('managed-site-policy-change')
    documentationTreeOverride=[...documentationTreeOverride,changedConfig]
    assert.equal((await hook('managed-policy-push','push',{...event,after:main})).status,202)
    await refreshManagedSites(env)
    assert.equal((await publicRead(first.url)).status,503);assert.equal((await registry()).bundle_json,null)
    changeMain('managed-site-clear-policy')
    documentationTreeOverride=[guide]
    gitRepository.visibility='private'
    assert.equal((await publicRead(first.url)).status,404)
    assert.equal((await registry()).visibility,'private')
    assert.equal((await publicRead(first.url)).status,401)
    let signalBuild!:()=>void, resumeBuild!:()=>void
    const started=new Promise<void>(resolve=>{signalBuild=resolve}), resume=new Promise<void>(resolve=>{resumeBuild=resolve})
    let gate=true
    globalThis.fetch=async(input,init)=>{
      if (gate && new Request(input,init).url.includes('/git/blobs/')) {
        gate=false; signalBuild(); await resume
      }
      return originalTransport(input,init)
    }
    try {
      const delayed=create('private')
      await started
      assert.equal((await request(base,'DELETE')).status,204)
      resumeBuild()
      assert.equal((await delayed).status,409)
    } finally { resumeBuild(); globalThis.fetch=originalTransport }
    assert.equal((await publicRead(first.url)).status,404)
    const empty=await registry()
    assert.deepEqual([empty.bundle_json,empty.scope_json,empty.actor_id],[null,null,null])
    assert.equal((await data(await request(base))).site,null)
    const scopedPolicy=blob('docs-maintenance.yaml',JSON.stringify({schema_version:'1',docs:{include:['manuals/**/*.md','**/*.md'],exclude:['manuals/drafts/**']},source:{include:['src/**']}}))
    changeMain('explicit-guide-root')
    documentationTreeOverride=[scopedPolicy,blob('manuals/install.md','# Configure the client'),blob('manuals/drafts/internal.md','# Draft'),blob('manuals/.private.md','# Hidden'),blob('manuals/secrets.md','# Excluded by path'),blob('working/notes.md','# Unpublished notes')]
    const custom=(await data(await create('private'))).site
    assert.equal(custom.page_count,1);assert.match(await (await request(custom.url)).text(),/Configure the client/)
    gitRepository.visibility='public'
    assert.deepEqual((await data(await request(base+'/preview'))).paths,['manuals/install.md'])
    changeMain('potential-credential')
    documentationTreeOverride=[scopedPolicy,blob('manuals/install.md','Fixture marker: ghp_'+'x'.repeat(32))]
    assert.equal((await request(base+'/preview')).status,422)
    changeMain('code-only-starter')
    gitRepository.visibility='private'
    const starterFiles=Array.from({length:36},(_,i)=>blob('src/module'+i+'.ts','export function number'+i+'(n: number): number { return n }\n'))
    documentationTreeOverride=[blob('package.json','{"name":"fixture","scripts":{"test":"node --test"}}'),...starterFiles]
    const starter=(await data(await create('private'))).site
    assert.notEqual(starter.id,first.id);assert.equal(starter.page_count,3)
    gitRepository.visibility='public'
    const starterPreview=await data(await request(base+'/preview'))
    assert.equal(starterPreview.paths.length,3);assert.equal(starterPreview.source_paths.length,16);assert.ok(starterPreview.source_paths.includes('package.json'))
    await sql(env.DB,"UPDATE repository SET generation=generation+1 WHERE id=?",repoId).run()
    assert.equal((await publicRead(starter.url)).status,404)
    await retention(env)
    assert.equal(await registry(),null)
    // A signed installation-selection removal erases the bundle immediately, even without a subsequent reader.
    const beforeRemove=(await data(await create('private'))).site
    assert.ok((await registry()).bundle_json)
    const removed={action:'removed',installation:{id:install},repositories_removed:[{id:gitRepo}]}
    assert.equal((await hook('managed-remove-repository','installation_repositories',removed)).status,202)
    assert.equal(await registry(),null);assert.equal((await publicRead(beforeRemove.url)).status,404)
  } finally {
    queued.splice(initialQueueLength)
    gitRepository.visibility=initialVisibility;userHasAccess=true;main=initialSha;documentationTreeOverride=undefined
    await sql(env.DB,"UPDATE membership SET role='owner' WHERE workspace_id=? AND user_id=?",workspace,owner).run()
    await sql(env.DB,"DELETE FROM managed_site WHERE repository_id=?",repoId).run()
    await sql(env.DB,"UPDATE repository SET generation=0,state='preview',revoked_at=NULL,revision=0 WHERE id=?",repoId).run()
    await sql(env.DB,"INSERT OR IGNORE INTO repo_grant(workspace_id,repository_id,user_id,role) VALUES(?,?,?,'admin')",workspace,repoId,owner).run()
  }
});
test("repository content needs current GitHub access, membership AND a matching repository grant", async () => {
  assert.equal((await authorizeRepo(env, workspace, repoId, owner)).id, repoId);
  await assert.rejects(authorizeRepo(env, crypto.randomUUID(), repoId, owner));
  await sql(
    env.DB,
    "UPDATE membership SET role='billing' WHERE workspace_id=?",
    workspace,
  ).run();
  await assert.rejects(authorizeRepo(env, workspace, repoId, owner));
  await sql(
    env.DB,
    "UPDATE membership SET role='owner' WHERE workspace_id=?",
    workspace,
  ).run();
  userHasAccess = false;
  await assert.rejects(authorizeRepo(env, workspace, repoId, owner));
  userHasAccess = true;
});
test("opening a review prepares current evidence once with current GitHub authority and no inference or writes",async()=>{
  const {readPolicy,policyDigest}=await import('@doc-maintain/engine')
  const {preparationJobPrefix,preparationPrefix}=await import('../src/runs')
  const repo=(await repository())!, alt=crypto.randomUUID(), db=env.DB, initialAI=env.AI
  const initialHead=main, policyFile=blob('docs-maintenance.yaml',JSON.stringify({schema_version:'1',
    docs:{include:['docs/**']},source:{include:['src/**']},dashboard:{enabled:true},inference:{enabled:true,max_units_per_run:1}}))
  const hash=await policyDigest(readPolicy([{path:policyFile.path,text:texts.get(policyFile.sha)!}]))
  const encrypted=await symmetricEncrypt({key:env.AUTH_SECRET!,data:'fixture-co-owner-token'}),stamp=Date.now()
  await db.batch([
    sql(db,"INSERT INTO user(id,name,email,createdAt,updatedAt) VALUES(?,'Co-admin','co-admin@example.invalid',?,?)",alt,stamp,stamp),
    sql(db,"INSERT INTO account(id,accountId,providerId,userId,accessToken,createdAt,updatedAt) VALUES(?,'77','github',?,?,?,?)",crypto.randomUUID(),alt,encrypted,stamp,stamp),
    sql(db,"INSERT INTO membership(workspace_id,user_id,role) VALUES(?,?,'admin')",workspace,alt),
    sql(db,"INSERT INTO repo_grant(workspace_id,repository_id,user_id,role) VALUES(?,?,?,'admin')",workspace,repoId,alt),
    sql(db,"UPDATE repository SET state='active',maintenance_enabled=1,source_sha=?,policy_digest=?,approved_policy_digest=? WHERE id=?",previous,hash,hash,repoId)])
  const authContext=await auth(env).$context
  const cookieFor=async(user:string)=>{
    const s=await authContext.internalAdapter.createSession(user)
    return authContext.authCookies.sessionToken.name+'='+encodeURIComponent(s.token+'.'+createHmac('sha256',env.AUTH_SECRET!).update(s.token).digest('base64'))
  }
  const [cookie,otherCookie]=await Promise.all([cookieFor(owner),cookieFor(alt)])
  const url=env.APP_ORIGIN+'/api/v1/workspaces/'+workspace+'/repos/'+repoId+'/inference/hosted'
  const dispatches:Promise<unknown>[] = [], initialQueueLength=queued.length
  const post=(data:unknown={},as=cookie)=>workerApp.request(url+'/prepare',{method:'POST',headers:{cookie:as,Origin:env.APP_ORIGIN!,'Content-Type':'application/json'},body:JSON.stringify(data)},env,{waitUntil:(task:Promise<unknown>)=>dispatches.push(task)} as never)
  const expect=async(r:Response,status:number)=>{const value=await r.json() as any;assert.equal(r.status,status,JSON.stringify(value));return value}
  const jobFor=(runId:string)=>sql(db,"SELECT id FROM job WHERE kind='assessment' AND resource_id=?",preparationJobPrefix+runId).first<string>('id')
  const runFor=(runId:string)=>sql(db,"SELECT * FROM run WHERE id=?",runId).first<Run>()
  const reservations=()=>sql(db,"SELECT count(*) AS n FROM usage_reservation WHERE workspace_id=?",workspace).first<number>('n')
  const holds=await reservations(), oldSwitch=env.HOSTED_AI_ENABLED
  let calls=0
  env.HOSTED_AI_ENABLED='true'
  env.AI={run:()=>{calls++;throw new Error('Preparation must never call inference')}} as unknown as Ai
  headFiles.push(policyFile);baseFiles.push(policyFile)
  try{
    assert.equal((await post({expected_head:previous})).status,409)
    assert.equal((await post({expected_head:'bad'})).status,422)
    assert.equal((await post({force:true})).status,422)
    assert.equal((await post({retry_run_id:crypto.randomUUID()})).status,422)
    userHasAccess=false;assert.equal((await post()).status,404);userHasAccess=true
    await sql(db,"UPDATE repo_grant SET role='maintain' WHERE repository_id=? AND user_id=?",repoId,alt).run()
    assert.equal((await post({},otherCookie)).status,404)
    await sql(db,"UPDATE repo_grant SET role='admin' WHERE repository_id=? AND user_id=?",repoId,alt).run()
    await sql(db,"UPDATE repository SET state='paused' WHERE id=?",repoId).run()
    assert.equal((await post()).status,422)
    await sql(db,"UPDATE repository SET state='active' WHERE id=?",repoId).run()
    const [first,second]=await Promise.all([post({expected_head:main}).then(r=>expect(r,202)),post({},otherCookie).then(r=>expect(r,202))])
    assert.deepEqual(first,second)
    assert.deepEqual(Object.keys(first).sort(),['head_sha','run_id','state'])
    assert.equal(first.state,'pending');assert.equal(first.head_sha,main)
    const runId=first.run_id, job=(await jobFor(runId))!, initial=(await runFor(runId))!
    assert.equal(initial.scheduled_ai_grant,null);assert.equal(initial.writer_until,null)
    assert.equal(initial.expected_head,main);assert.equal(initial.generation,repo.generation)
    assert.equal(await sql(db,"SELECT count(*) n FROM run WHERE repository_id=? AND instr(request_key,?)=1",repoId,preparationPrefix).first<number>('n'),1)
    // A previous Worker can only have acknowledged the opaque resource. Polling recovers the original job.
    await sql(db,"UPDATE job SET state='done',attempts=attempts+1 WHERE id=?",job).run()
    assert.deepEqual(await expect(await post(),202),first)
    await consume(env,job)
    const completed=(await runFor(runId))!
    assert.ok(completed.artifact_key);assert.equal(completed.status,'succeeded')
    const artifact=await getArtifact(env,completed)
    assert.deepEqual(artifact.proposals,[]);assert.deepEqual(artifact.authored,[]);assert.ok(artifact.findings.length>0)
    assert.equal(await sql(db,"SELECT count(*) n FROM proposal WHERE run_id=?",runId).first<number>('n'),0)
    assert.equal(await sql(db,"SELECT count(*) n FROM github_feedback WHERE run_id=?",runId).first<number>('n'),0)
    assert.equal(await sql(db,"SELECT count(*) n FROM hosted_review WHERE run_id=?",runId).first<number>('n'),0)
    assert.equal(await reservations(),holds);assert.equal(calls,0)
    assert.deepEqual(await expect(await post(),200),{...first,state:'ready'})
    const context=await workerApp.request(url+'/context?'+new URLSearchParams({run_id:runId,page_path:'docs/api-reference.md',page_revision:main}),{headers:{cookie}},env)
    const preview=await expect(context,200);assert.equal(preview.run_id,runId);assert.equal(preview.head_sha,main);assert.equal(preview.page_path,'docs/api-reference.md')
    assert.equal(calls,0)
    const retry={expected_head:main,retry_run_id:runId}
    assert.equal((await post(retry)).status,422)
    const failedReceipt=crypto.randomUUID()
    await sql(db,`INSERT INTO hosted_review(id,workspace_id,repository_id,run_id,actor_id,model_id,provider,reader_task,generation,head_sha,policy_digest,context_digest,disclosure_digest,request_key,state,created_at,expires_at)
      VALUES(?,?,?,?,?,'llama','cloudflare','guide',?,?,?,'test-context','test-disclosure',?,'failed',?,?)`,
      failedReceipt,workspace,repoId,runId,owner,repo.generation,main,hash,failedReceipt,new Date().toISOString(),Date.now()+60000).run()
    await sql(db,"INSERT INTO usage_reservation(workspace_id,effect_id,run_id,period,max_cost,units,status,billing_kind) VALUES(?,?,?,'test',0,1,'released','hosted')",workspace,failedReceipt,runId).run()
    assert.equal((await post(retry,otherCookie)).status,422)
    const fromFailure=await expect(await post(retry),202)
    assert.equal((await expect(await post(),200)).run_id,runId)
    const bill='prep-fixture-'+runId
    await sql(db,"INSERT INTO usage_reservation(workspace_id,effect_id,run_id,period,max_cost,units,status,billing_kind) VALUES(?,?,?,'test',0,1,'reserved','hosted')",workspace,bill,runId).run()
    assert.equal((await post(retry)).status,422)
    await sql(db,"UPDATE usage_reservation SET status='settled' WHERE effect_id=?",bill).run()
    assert.equal((await expect(await post(),200)).run_id,runId)
    const attempts=await Promise.all([post(retry),post(retry,otherCookie)])
    const fresh=await expect(attempts[0],202)
    assert.deepEqual(await expect(attempts[1],202),fresh)
    assert.deepEqual(fresh,fromFailure)
    assert.notEqual(fresh.run_id,runId)
    const freshJob=(await jobFor(fresh.run_id))!
    await consume(env,freshJob)
    assert.deepEqual(await expect(await post(retry),200),{...fresh,state:'ready'})
    assert.equal(calls,0)
    // An absent object at the same live commit may be recaptured, but replacements have a durable hourly cap.
    await env.ARTIFACTS.delete(completed.artifact_key!)
    await env.ARTIFACTS.delete((await runFor(fresh.run_id))!.artifact_key!)
    assert.equal((await post()).status,429)
    await sql(db,"UPDATE run SET created_at=? WHERE repository_id=? AND instr(request_key,?)=1",new Date(Date.now()-7200000).toISOString(),repoId,preparationPrefix).run()
    const afterExpiry=await expect(await post(),202)
    assert.ok(afterExpiry.run_id!==fresh.run_id && afterExpiry.run_id!==runId)
    // Reauthorization at execution blocks a revoked actor even though the run and Git SHA still exist.
    await sql(db,"UPDATE repo_grant SET role='read' WHERE repository_id=? AND user_id=?",repoId,owner).run()
    await consume(env,(await jobFor(afterExpiry.run_id))!)
    assert.equal((await runFor(afterExpiry.run_id))?.status,'failed')
    assert.equal(calls,0)
  }finally{
    await Promise.all(dispatches); queued.length=initialQueueLength
    headFiles.pop();baseFiles.pop();userHasAccess=true;main=initialHead;env.AI=initialAI;env.HOSTED_AI_ENABLED=oldSwitch
    const rows=await sql(db,"SELECT id,artifact_key FROM run WHERE repository_id=? AND instr(request_key,?)=1",repoId,preparationPrefix).all<{id:string;artifact_key:string|null}>()
    for(const row of rows.results){
      if(row.artifact_key) await env.ARTIFACTS.delete(row.artifact_key)
      await db.batch([sql(db,"DELETE FROM usage_reservation WHERE run_id=?",row.id),sql(db,"DELETE FROM job WHERE resource_id=?",preparationJobPrefix+row.id),sql(db,"DELETE FROM run WHERE id=?",row.id)])
    }
    await db.batch([sql(db,"DELETE FROM repo_grant WHERE user_id=?",alt),sql(db,"DELETE FROM membership WHERE user_id=?",alt),sql(db,"DELETE FROM user WHERE id=?",alt),
      sql(db,"UPDATE repo_grant SET role='admin' WHERE repository_id=? AND user_id=?",repoId,owner),
      sql(db,"UPDATE repository SET state=?,maintenance_enabled=?,approved_policy_digest=?,source_sha=?,policy_digest=? WHERE id=?",repo.state,repo.maintenance_enabled,repo.approved_policy_digest,repo.source_sha,repo.policy_digest,repoId)])
  }
});
test("a delayed preparation cannot overwrite a newer completed default-branch assessment", async () => {
  const {prepareReview} = await import('../src/review-preparation')
  const {preparationJobPrefix} = await import('../src/runs')
  const repo=(await repository())!, originalHead=main, bucket=env.ARTIFACTS
  const started=Promise.withResolvers<void>(), resume=Promise.withResolvers<void>()
  const delayedEnv = {...env,ARTIFACTS:{
    async put(path:string, body:string, options:R2PutOptions) {
      const object=await bucket.put(path,body,options)
      started.resolve()
      await resume.promise
      return object
    },
    delete:(path:string)=>bucket.delete(path),
  } as R2Bucket}
  const runs:string[]=[]
  const consumePrepare = async (bindings: Bindings,runId:string) => {
    const job=await sql(env.DB,"SELECT id FROM job WHERE resource_id=?",preparationJobPrefix+runId).first<string>('id')
    assert.ok(job)
    await consume(bindings,job)
  }
  try {
    const older=await prepareReview(env,repo,owner,main)
    runs.push(older.run_id)
    const delayed=consumePrepare(delayedEnv,older.run_id)
    await started.promise
    main=newer
    const current=await prepareReview(env,repo,owner,main)
    runs.push(current.run_id)
    await consumePrepare(env,current.run_id)
    assert.equal((await repository())?.source_sha,newer)
    // Even if the ref swings back, the earlier capture cannot replace the newer D1 pointer.
    main=originalHead
    resume.resolve();await delayed
    assert.equal((await repository())?.source_sha,newer)
    const superseded=await sql(env.DB,"SELECT status,error_code,artifact_key FROM run WHERE id=?",older.run_id).first()
    assert.deepEqual(superseded,{status:'failed',error_code:'STALE_REVISION',artifact_key:null})
    assert.equal((await bucket.list({prefix:workspace+'/'+repoId+'/'+older.run_id+'/'})).objects.length,0)
  } finally {
    resume.resolve();main=originalHead
    for(const runId of runs) {
      const path=await sql(env.DB,"SELECT artifact_key FROM run WHERE id=?",runId).first<string>('artifact_key')
      if (path) await bucket.delete(path)
      await env.DB.batch([sql(env.DB,"DELETE FROM job WHERE resource_id=?",preparationJobPrefix+runId),sql(env.DB,"DELETE FROM run WHERE id=?",runId)])
    }
    await sql(env.DB,"UPDATE repository SET source_sha=?,policy_digest=? WHERE id=?",repo.source_sha,repo.policy_digest,repoId).run()
  }
});
test("repository details and lists expose only capabilities authorized for this user and repository", async () => {
  const ctx = await auth(env).$context;
  const session = await ctx.internalAdapter.createSession(owner);
  const signature = createHmac("sha256", env.AUTH_SECRET!).update(session.token).digest("base64");
  const cookie = ctx.authCookies.sessionToken.name + "=" + encodeURIComponent(session.token + "." + signature);
  const base = env.APP_ORIGIN + "/api/v1/workspaces/" + workspace + "/repos";
  const get = (path: string) => workerApp.request(base + path, {headers: {cookie}}, env);
  const grant = (role: string) => sql(env.DB, "UPDATE repo_grant SET role=? WHERE repository_id=? AND user_id=?", role, repoId, owner).run();
  const capabilities = async (maintain: boolean, administer: boolean) => {
    const detail = await get("/" + repoId), list = await get("");
    assert.equal(detail.status, 200);
    assert.equal(list.status, 200);
    const repo = await detail.json() as {can_maintain: boolean; can_administer: boolean};
    const {data} = await list.json() as {data:typeof repo[]};
    assert.deepEqual([repo.can_maintain,repo.can_administer],[maintain,administer]);
    assert.equal(data.length,1);
    assert.deepEqual([data[0].can_maintain,data[0].can_administer],[maintain,administer]);
  };
  try {
    await capabilities(true,true);
    await grant("read");
    await capabilities(false,false);
    assert.equal((await get("/" + repoId + "/inference/hosted/defaults")).status,404);
    await grant("maintain");
    await capabilities(true,false);
    await grant("admin");
    const previous = await sql(env.DB,"SELECT state FROM repository WHERE id=?",repoId).first<string>("state");
    await sql(env.DB,"UPDATE repository SET state='paused' WHERE id=?",repoId).run();
    try {
      assert.equal((await get("/" + repoId + "/inference/hosted/history")).status,200);
      const blocked = await get("/" + repoId + "/inference/hosted/context");
      assert.equal(blocked.status,409);
      assert.match(await blocked.text(),/Resume this repository/);
    } finally {
      await sql(env.DB,"UPDATE repository SET state=? WHERE id=?",previous,repoId).run();
    }
    gitRepository.permissions.admin = false;
    await capabilities(true,false);
    gitRepository.permissions.push = false;
    await capabilities(false,false);
    gitRepository.permissions.push = true;
    gitRepository.archived = true;
    await capabilities(false,false);
    assert.equal((await (await get("/" + repoId)).json() as {status:string}).status,"paused");
    userHasAccess = false;
    assert.equal((await get("/" + repoId)).status,404);
    assert.deepEqual((await (await get("")).json() as {data:unknown[]}).data,[]);
  } finally {
    userHasAccess = true;
    gitRepository.archived = false;
    gitRepository.permissions.admin = true;
    gitRepository.permissions.push = true;
    await grant("admin");
  }
});
test("documentation sources use current repository authority, tree metadata and bootstrap entitlement", async () => {
  const context = await auth(env).$context;
  const session = await context.internalAdapter.createSession(owner);
  const signature = createHmac("sha256", env.AUTH_SECRET!).update(session.token).digest("base64");
  const cookie = context.authCookies.sessionToken.name + "=" + encodeURIComponent(session.token + "." + signature);
  const path = env.APP_ORIGIN + "/api/v1/workspaces/" + workspace + "/documentation-sources";
  const request = (suffix = "") => workerApp.request(path + suffix, {headers:{cookie}}, env);
  const item = async () => {
    const response = await request();
    assert.equal(response.status, 200, await response.clone().text());
    const {data, next_cursor} = await response.json() as {
      data: {sources: unknown[]; revision: string; can_prepare_site: boolean; can_deploy_site: boolean;
        hosted_site: {id:string;visibility:string;state:string} | null}[]; next_cursor: string | null
    };
    assert.equal(data.length, 1);
    assert.equal(next_cursor, null);
    return data[0]!;
  };
  assert.equal((await workerApp.request(path, {}, env)).status, 401);
  assert.equal((await request("?cursor=invalid")).status, 422);
  try {
    documentationTreeOverride = [...headFiles, blob("docs/.vitepress/config.mts", "export default {}")];
    metadataBlobReads = 0;
    const detected = await item();
    assert.equal(detected.revision, main);
    assert.deepEqual(detected.sources, [{format:"vitepress", path:"docs/.vitepress/config.mts", page_count:1, first_page:"docs/api-reference.md"}]);
    assert.equal(detected.can_prepare_site, false);
    assert.equal(detected.can_deploy_site, true);
    assert.equal(detected.hosted_site, null);
    assert.equal(metadataBlobReads, 0);

    await env.DB.batch([
      sql(env.DB,"INSERT INTO billing_customer(workspace_id,stripe_customer) VALUES(?,'cus_documentation')",workspace),
      sql(env.DB,"INSERT INTO billing_projection(workspace_id,plan_id,status,capacity) VALUES(?,'plus','active',3)",workspace),
    ]);
    assert.equal((await item()).can_prepare_site, false);
    const guide = blob("docs/start.md", "# Start\n[Setup](./setup)\n[Missing](./lost.md)\n[Private](./hidden.md)\n[Alias](./alias.md)");
    documentationTreeOverride = [
      guide, blob("docs/setup.md","# Setup"), blob("docs/hidden.md","# Internal"),
      {...blob("docs/alias.md","setup.md"),mode:"120000"}, blob("docs/.vitepress/config/index.ts","export default {}"),
      blob("docs-maintenance.yaml",'schema_version: "1"\ndocs:\n  include: ["docs/**/*.md"]\n  exclude: ["docs/hidden.md"]\nsource:\n  include: ["src/**"]'),
    ];
    const outline = await workerApp.request(env.APP_ORIGIN+"/api/v1/workspaces/"+workspace+"/repos/"+repoId+"/documentation?page=docs%2Fstart.md", {headers:{cookie}},env);
    assert.equal(outline.status,200,await outline.clone().text());
    const mapped = await outline.json() as {kind:string;selected:{links:{status:string;path:string|null}[]}};
    assert.equal(mapped.kind,"vitepress");
    assert.deepEqual(mapped.selected.links.map(link=>[link.status,link.path]),[
      ["page","docs/setup.md"],["missing",null],["unverified",null],["unverified",null],
    ]);

    documentationTreeOverride = [...headFiles];
    assert.equal((await item()).can_prepare_site, true);

    await sql(env.DB,"UPDATE repo_grant SET role='read' WHERE repository_id=? AND user_id=?",repoId,owner).run();
    const readOnly = await item();
    assert.equal(readOnly.can_prepare_site, false);
    assert.equal(readOnly.can_deploy_site, false);

    userHasAccess = false;
    const response = await request();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {data:[],next_cursor:null});
  } finally {
    documentationTreeOverride = undefined;
    userHasAccess = true;
    await env.DB.batch([
      sql(env.DB,"UPDATE repo_grant SET role='admin' WHERE repository_id=? AND user_id=?",repoId,owner),
      sql(env.DB,"DELETE FROM billing_customer WHERE workspace_id=?",workspace),
      sql(env.DB,"DELETE FROM session WHERE id=?",session.id),
    ]);
  }
});
test("a candidate policy cannot remove its own finding scope", async () => {
  candidatePolicy = true;
  const got = await snapshots(
    async (path, method) => transport(path, method ?? "GET", null) as never,
    gitName,
    main,
  );
  const { inScope } = await import("@doc-maintain/engine");
  assert.ok(inScope("README.md",got.policy.docs));
  assert.ok(inScope("Home.md",got.policy.docs));
  assert.ok(
    got.head.limitations?.some((v) => v.reason.includes("parent policy")),
  );
  candidatePolicy = false;
});
test("a policy-only merge receives a protected comparison and a separate read-only baseline at the merged SHA", async () => {
  candidatePolicy = true;
  const r = (await repository())!;
  try {
    const guard = await requestRun(env, r, owner, "push/" + main, main, "merge-rehearsal");
    await assess(env, guard.id);
    const baseline = await sql(env.DB, "SELECT * FROM run WHERE repository_id=? AND request_key=?", r.id, "\x01policy-baseline/" + main).first<Run>();
    assert.ok(baseline);
    assert.equal(baseline.writer_until, null);
    await assess(env, baseline.id);
    const stored = await sql(env.DB,"SELECT * FROM run WHERE id=?",baseline.id).first<Run>();
    const result = await getArtifact(env, stored!);
    assert.equal(result.report.base_sha, main);
    assert.equal(result.report.head_sha, main);
    assert.equal(result.policySource?.revision, main);
    assert.equal(result.policySource?.path, "docs-maintenance.yaml");
    assert.deepEqual(result.policy.docs.include, ["docs/internal/**"]);
    assert.equal((await repository())?.approved_policy_digest, r.approved_policy_digest);
    assert.equal((await repository())?.policy_digest, result.report.policy_digest);
    await env.DB.batch([
      sql(env.DB,"DELETE FROM job WHERE resource_id IN (?,?)",guard.id,baseline.id),
      sql(env.DB,"DELETE FROM run WHERE id IN (?,?)",guard.id,baseline.id),
    ]);
  } finally {
    candidatePolicy = false;
    await sql(env.DB,"UPDATE repository SET policy_digest=?,source_sha=? WHERE id=?",r.policy_digest,r.source_sha,r.id).run();
  }
});
test("only an owner can authorize a public Pages branch and independently verify the deployed index", async () => {
  const {registerPages}=await import('../src/pages-publication')
  const app=new Hono<Service>()
  app.use('*',async(c,next)=>{c.set('actor',{id:owner,name:'Fixture'});await next()})
  app.onError((e,c)=>c.json({code:e instanceof Fault?e.code:'internal'},e instanceof Fault?e.status:500))
  registerPages(app)
  const run=crypto.randomUUID(), proposal=crypto.randomUUID(), hash='e'.repeat(64), root='/api/v1/workspaces/'+workspace+'/repos/'+repoId+'/publishing'
  const html='<html><title>Approved documentation</title></html>', file=blob('index.html',html), marker=blob('.nojekyll','')
  const source='8'.repeat(40), oldFetch=globalThis.fetch, oldWrites=env.WRITES_ENABLED
  let sha=source, enabled=false, count=0, granted=true, siteBody=html, publicReads=0
  let finalOverride: Record<string,unknown> | undefined, metadataReads=0, revokeDuringRead=false
  const decision={proposal_id:proposal,proposal_digest:hash,destination:'github_pages',visibility:'public',explicit_visibility_consent:true}
  const send=(path:string,body:unknown)=>app.request(root+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)},env)
  const repo=(await repository())!
  await env.DB.batch([
    sql(env.DB,"INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,generation,mode,created_at) VALUES(?,?,?,?,?,?,?,'check',?)",run,workspace,repoId,owner,run,run,repo.generation,new Date().toISOString()),
    sql(env.DB,"INSERT INTO proposal(id,workspace_id,repository_id,run_id,engine_id,proposal_digest,expected_head_sha,policy_digest,summary,finding_ids,mode,status) VALUES(?,?,?,?,?,?,?,?,?,'[]','bootstrap','merged')",proposal,workspace,repoId,run,'test',hash,main,hash,'Scaffold'),
  ])
  env.PAGES_PUBLISHER_APP_ID='918274'
  env.PAGES_PUBLISHER_PRIVATE_KEY=env.GITHUB_APP_PRIVATE_KEY
  env.WRITES_ENABLED='true'
  globalThis.fetch=async(input,init)=>{
    const req=new Request(input,init), u=new URL(req.url), path=u.pathname
    if(u.origin==='https://fixture.github.io'){publicReads++;assert.equal(u.href,'https://fixture.github.io/guide/');assert.equal(req.headers.get('authorization'),null);return new Response(siteBody)}
    assert.equal(u.origin,'https://api.github.com')
    if(path.endsWith('/installation')){
      const token=req.headers.get('authorization')?.split(' ')[1]
      const payload=token?.split('.')[1]
      if(payload && String(JSON.parse(Buffer.from(payload,'base64url').toString()).iss)===env.PAGES_PUBLISHER_APP_ID)
        return Response.json({app_id:918274,id:78,suspended_at:null,permissions:{pages:granted?'write':'read',administration:'write',contents:'read'}})
    }
    if(path==='/app/installations/78/access_tokens'){
      const input=await req.json()
      assert.deepEqual(input.repository_ids,[gitRepo])
      assert.ok(!input.permissions.workflows && input.permissions.contents==='read')
      return Response.json({token:'publisher-token',expires_at:new Date(Date.now()+3600000).toISOString(),permissions:input.permissions})
    }
    if(path==='/repositories/'+gitRepo){
      const companionRead=req.headers.get('authorization')?.includes('publisher-token')
      if(companionRead) metadataReads++
      if(companionRead && metadataReads===2 && revokeDuringRead)
        await sql(env.DB,"UPDATE repo_grant SET role='read' WHERE workspace_id=? AND repository_id=? AND user_id=?",workspace,repoId,owner).run()
      return Response.json({...gitRepository,has_pages:enabled,...(companionRead && metadataReads===2 ? finalOverride : {})})
    }
    if(path.endsWith('/git/ref/heads/gh-pages'))return Response.json({object:{sha}})
    if(path.endsWith('/git/commits/'+sha))return Response.json({sha,tree:{sha:treeA}})
    if(path.endsWith('/git/trees/'+treeA))return Response.json({truncated:false,tree:[file,marker]})
    if(path.endsWith('/pages') && req.method==='POST'){
      assert.match(req.headers.get('authorization')??'',/publisher-token/)
      assert.deepEqual(await req.json(),{build_type:'legacy',source:{branch:'gh-pages',path:'/'}})
      count++;enabled=true;return Response.json({}, {status:201})
    }
    if(path.endsWith('/pages'))return Response.json({public:true,cname:null,source:{branch:'gh-pages',path:'/'},html_url:'https://fixture.github.io/guide/'})
    if(path.endsWith('/pages/builds/latest'))return Response.json({status:'built',commit:sha})
    return oldFetch(input,init)
  }
  try {
    const privateResult=await (await send('/readiness',decision)).json() as {ready:boolean}
    assert.equal(privateResult.ready,false)
    gitRepository.visibility='public'
    const preview=await send('/readiness',decision)
    assert.equal(preview.status,200,await preview.clone().text())
    const report=await preview.json() as {plan:{digest:string;files:string[]}}
    assert.deepEqual(report.plan.files,['.nojekyll','index.html'])
    const approve={...decision,confirm_repository:gitName,accept_public_branch_and_cost:true,plan_digest:report.plan.digest}
    assert.equal((await send('/pages',{...approve,confirm_repository:'other/repo'})).status,409)
    assert.equal((await send('/pages',{...approve,accept_public_branch_and_cost:false})).status,422)
    granted=false
    assert.equal((await send('/pages',approve)).status,404)
    granted=true
    sha='7'.repeat(40)
    assert.equal((await send('/pages',approve)).status,409)
    sha=source
    await sql(env.DB,"UPDATE membership SET role='admin' WHERE workspace_id=? AND user_id=?",workspace,owner).run()
    assert.equal((await send('/pages',approve)).status,409)
    await sql(env.DB,"UPDATE membership SET role='owner' WHERE workspace_id=? AND user_id=?",workspace,owner).run()
    assert.equal(count,0)
    for(const changed of [{visibility:'private'},{full_name:'fixture/renamed'},{default_branch:'new-default'},{has_pages:true}]){
      metadataReads=0;finalOverride=changed
      assert.equal((await send('/pages',approve)).status,409)
      assert.equal(count,0)
    }
    finalOverride=undefined
    metadataReads=0;revokeDuringRead=true
    assert.equal((await send('/pages',approve)).status,409)
    assert.equal(count,0)
    assert.equal(await sql(env.DB,'SELECT id FROM audit WHERE resource_id=? AND action=?',proposal,'pages.publication_approved').first(),null)
    assert.equal(await sql(env.DB,'SELECT plan_digest FROM pages_publication WHERE proposal_id=?',proposal).first(),null)
    await sql(env.DB,"UPDATE repo_grant SET role='admin' WHERE workspace_id=? AND repository_id=? AND user_id=?",workspace,repoId,owner).run()
    revokeDuringRead=false
    const published=await send('/pages',approve)
    assert.equal(published.status,202,await published.clone().text())
    assert.equal(count,1)
    metadataReads=0;finalOverride={visibility:'private'}
    assert.equal((await send('/readiness',decision)).status,409)
    assert.equal(publicReads,0)
    finalOverride=undefined
    siteBody='wrong content'
    assert.equal(((await (await send('/readiness',decision)).json()) as {public_url:string|null}).public_url,null)
    siteBody=html
    assert.equal(((await (await send('/readiness',decision)).json()) as {public_url:string|null}).public_url,'https://fixture.github.io/guide/')
    assert.equal((await send('/pages',approve)).status,409)
    assert.equal(count,1)
  } finally {
    gitRepository.visibility='private';globalThis.fetch=oldFetch;env.WRITES_ENABLED=oldWrites
    delete env.PAGES_PUBLISHER_APP_ID;delete env.PAGES_PUBLISHER_PRIVATE_KEY
    await sql(env.DB,"UPDATE membership SET role='owner' WHERE workspace_id=? AND user_id=?",workspace,owner).run()
    await sql(env.DB,'DELETE FROM pages_publication WHERE proposal_id=?',proposal).run()
    await sql(env.DB,'DELETE FROM run WHERE id=?',run).run()
  }
})

test("separately approved scheduled how-to corrections use the ordinary draft writer once",async()=>{
  const {registerHostedInference,scheduledHostedReview}=await import('../src/hosted-inference')
  const {defaultPolicy,policyDigest}=await import('@doc-maintain/engine')
  const app=new Hono<Service>()
  app.use('*',async(c,next)=>{c.set('actor',{id:owner,name:'Fixture'});await next()})
  app.onError((e,c)=>c.json({code:e instanceof Fault?e.code:'internal',message:e.message},e instanceof Fault?e.status:500))
  registerHostedInference(app)
  const path='/api/v1/workspaces/'+workspace+'/repos/'+repoId+'/inference/hosted/schedule'
  const call=(method:string,body?:unknown,rev=0)=>app.request(path,{method,headers:{'content-type':'application/json','If-Match':String(rev)},body:body?JSON.stringify(body):undefined},env)
  const repo=(await repository())!, run=crypto.randomUUID(), key=workspace+'/'+repoId+'/'+run+'/fixture.json'
  const policy={...defaultPolicy,inference:{enabled:true},pull_requests:{maintenance:true,scheduled_ai_drafts:true}}
  const hash=await policyDigest(policy), original='Choose a paid plan to connect your first repository.', replacement='Connect your first repository for free with Connect GitHub.'
  const guide=blob('docs/guide.md',original), support=blob('docs/plans.md','Free includes one connected repository.\n' + replacement)
  const excerpts=[{id:'d1',kind:'documentation',path:guide.path,line:1,blob_id:guide.sha,excerpt:original},{id:'d2',kind:'documentation',path:support.path,line:1,blob_id:support.sha,excerpt:texts.get(support.sha)}]
  const artifact={policy,policySource:{path:'docs-maintenance.yaml'},report:{completed:true,head_sha:main,policy_digest:hash},hostedContext:{excerpts,limitations:[]}}
  const previous={ai:env.AI,enabled:env.HOSTED_AI_ENABLED,write:env.WRITES_ENABLED,sha:env.RELEASE_SHA,qualification:env.SCHEDULED_DRAFT_QUALIFICATION,branch,pr,prCount}
  let modelCalls=0
  const count=(table:string)=>sql(env.DB,'SELECT COUNT(*) AS count FROM '+table+' WHERE run_id=?',run).first<number>('count')
  try {
    env.WRITES_ENABLED='true';env.HOSTED_AI_ENABLED='true';env.RELEASE_SHA='a'.repeat(40)
    env.AI={run:async()=>{modelCalls++;return Response.json({choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({findings:[{doc:'d1',source:'d2',kind:'supported_edit',original,replacement,summary:'The guide asks the reader to pay for a free repository.',recommendation:'Remove the paid-plan prerequisite.'}]})}}],usage:{prompt_tokens:40,completion_tokens:25,total_tokens:65}})}} as unknown as Ai
    await sql(env.DB,"UPDATE repository SET state='active',maintenance_enabled=1,policy_digest=?,approved_policy_digest=?,source_sha=? WHERE id=?",hash,hash,main,repoId).run()
    await sql(env.DB,`INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,generation,created_at,mode,status,artifact_key,expires_at,writer_until)
      VALUES(?,?,?,?,?,?,?,?,'check','succeeded',?,?,?)`,run,workspace,repoId,owner,'scheduled/'+run,run,repo.generation,new Date().toISOString(),key,Date.now()+600000,Date.now()+600000).run()
    await env.ARTIFACTS.put(key,JSON.stringify(artifact))
    const current=await (await call('GET')).json() as {disclosure_digest:string;draft_disclosure_digest:string|null}
    assert.equal(current.draft_disclosure_digest,null)
    const base={model_id:'llama',reader_task:'guide',max_credits:1,expires_at:new Date(Date.now()+3600000).toISOString(),consent:true,disclosure_digest:current.disclosure_digest}
    assert.equal((await call('PUT',{...base,scheduled_drafts:true,draft_disclosure_digest:'x'})).status,422)
    assert.equal((await call('PUT',base)).status,201)
    assert.equal(await sql(env.DB,'SELECT draft_digest FROM scheduled_review_grant WHERE repository_id=?',repoId).first('draft_digest'),null)
    env.SCHEDULED_DRAFT_QUALIFICATION=JSON.stringify({model:'@cf/meta/llama-3.3-70b-instruct-fp8-fast',release:env.RELEASE_SHA,category:'semantic/how_to',report_sha256:'b'.repeat(64),independent_holdout:true,
      finding_precision:{numerator:98,denominator:100},introduced_claim_support:{numerator:99,denominator:100},protected_edits:{cases:12,failures:0},tenant_leaks:{cases:12,failures:0},instruction_attacks:{cases:12,failures:0}})
    const q=await (await call('GET')).json() as {draft_disclosure_digest:string}
    const requested={...base,scheduled_drafts:true,draft_disclosure_digest:q.draft_disclosure_digest}
    await env.ARTIFACTS.put(key,JSON.stringify({...artifact,policy:{...policy,pull_requests:{maintenance:true}}}))
    assert.equal((await call('PUT',requested,1)).status,422)
    await env.ARTIFACTS.put(key,JSON.stringify(artifact))
    const updated=await call('PUT',requested,1)
    assert.equal(updated.status,200,await updated.clone().text())
    const grant=(await updated.json()) as {id:string}
    await sql(env.DB,'UPDATE run SET scheduled_ai_grant=? WHERE id=?',grant.id,run).run()
    documentationTreeOverride=[guide,support]
    await scheduledHostedReview(env,run)
    await scheduledHostedReview(env,run)
    assert.equal(modelCalls,1)
    assert.equal(await count('proposal'),1)
    const proposal=await sql(env.DB,'SELECT * FROM proposal WHERE run_id=?',run).first<{id:string;scheduled_draft_grant:string}>()
    assert.ok(proposal); assert.equal(proposal.scheduled_draft_grant,grant.id)
    assert.equal(await sql(env.DB,"SELECT count(*) AS n FROM job WHERE kind='publish' AND resource_id=?",proposal.id).first('n'),1)
    const writes=prCount, qualification=env.SCHEDULED_DRAFT_QUALIFICATION
    env.SCHEDULED_DRAFT_QUALIFICATION=undefined
    await assert.rejects(publish(env,proposal.id))
    env.SCHEDULED_DRAFT_QUALIFICATION=qualification
    await sql(env.DB,'UPDATE scheduled_review_grant SET active=0 WHERE id=?',grant.id).run()
    await assert.rejects(publish(env,proposal.id))
    assert.equal(prCount,writes)
    await sql(env.DB,'UPDATE scheduled_review_grant SET active=1 WHERE id=?',grant.id).run()
    pr={user:{login:gitSlug+'[bot]'},head:{ref:'docbot/maintenance-other',repo:{id:gitRepo}},base:{ref:'main',repo:{id:gitRepo}}}
    await assert.rejects(publish(env,proposal.id))
    assert.equal(branch,previous.branch)
    pr=undefined
    await publish(env,proposal.id)
    await publish(env,proposal.id)
    assert.equal(prCount,writes+1)
    assert.equal(pr?.draft,true)
    assert.ok(String(pr?.body).includes(guide.path) && String(pr?.body).includes(support.path))
  } finally {
    documentationTreeOverride=undefined
    env.AI=previous.ai;env.HOSTED_AI_ENABLED=previous.enabled;env.WRITES_ENABLED=previous.write;env.RELEASE_SHA=previous.sha;env.SCHEDULED_DRAFT_QUALIFICATION=previous.qualification
    branch=previous.branch;pr=previous.pr;prCount=previous.prCount
    await env.DB.batch([sql(env.DB,'DELETE FROM job WHERE resource_id IN (SELECT id FROM proposal WHERE run_id=?)',run),sql(env.DB,'DELETE FROM scheduled_review_grant WHERE repository_id=?',repoId),
      sql(env.DB,'DELETE FROM run WHERE id=?',run),sql(env.DB,'UPDATE repository SET state=?,maintenance_enabled=?,policy_digest=?,approved_policy_digest=?,source_sha=? WHERE id=?',repo.state,repo.maintenance_enabled,repo.policy_digest,repo.approved_policy_digest,repo.source_sha,repoId)])
    await env.ARTIFACTS.delete(key)
  }
})

test("review preparation follows the current GitHub default branch after a rename", async () => {
  const { prepareReview } = await import("../src/review-preparation");
  const stored = (await repository())!;
  let runId: string | undefined;
  try {
    await sql(env.DB,"UPDATE repository SET default_branch='former-default',source_sha=NULL WHERE id=?",stored.id).run();
    const live = await authorizeRepo(env, workspace, stored.id, owner, "admin");
    assert.equal(live.default_branch, "main");
    const prepared = await prepareReview(env, live, owner, main);
    runId = prepared.run_id;
    assert.equal(prepared.state, "pending");
    const job = await sql(env.DB,"SELECT id FROM job WHERE kind='assessment' AND resource_id=?","review-preparation:"+runId).first<string>("id");
    assert.ok(job);
    await consume(env, job);
    const run = await sql(env.DB,"SELECT * FROM run WHERE id=?",runId).first<Run>();
    assert.equal(run?.status, "succeeded", run?.error_code ?? undefined);
    assert.deepEqual(await prepareReview(env, live, owner, main), {...prepared, state:"ready"});
  } finally {
    if (runId) {
      const artifact = await sql(env.DB,"SELECT artifact_key FROM run WHERE id=?",runId).first<string>("artifact_key");
      if (artifact) await env.ARTIFACTS.delete(artifact);
      await env.DB.batch([sql(env.DB,"DELETE FROM job WHERE resource_id=?","review-preparation:"+runId), sql(env.DB,"DELETE FROM run WHERE id=?",runId)]);
    }
    await sql(env.DB,"UPDATE repository SET default_branch=?,source_sha=?,policy_digest=? WHERE id=?",
      stored.default_branch,stored.source_sha,stored.policy_digest,stored.id).run();
  }
});
test("the workspace inbox serves retained findings, checks live grants, and links committed guide pages", async () => {
  const { registerReviews } = await import("../src/reviews");
  const { prepareReview } = await import("../src/review-preparation");
  const { scheduledHostedReview } = await import("../src/hosted-inference");
  const routed = new Hono<Service>();
  routed.use("*", async (c,next)=>{c.set("actor",{id:owner,name:"Fixture"});await next()});
  routed.onError((e,c)=>c.json({code:e instanceof Fault?e.code:"internal"},e instanceof Fault?e.status:500));
  registerReviews(routed);
  const root="/api/v1/workspaces/"+workspace, repo=(await repository())!;
  const preparation=await prepareReview(env,repo,owner,main);
  assert.equal(preparation.state,"pending");
  const run=(await sql(env.DB,"SELECT * FROM run WHERE id=?",preparation.run_id).first<Run>())!;
  const jobResource="review-preparation:"+run.id;
  const assessmentJob=await sql(env.DB,"SELECT id FROM job WHERE kind='assessment' AND resource_id=?",jobResource).first<string>("id");
  assert.ok(assessmentJob);
  try {
    // The previous queue consumer passes its opaque resource unmodified to both handlers.
    await assess(env,jobResource);
    await scheduledHostedReview({...env,HOSTED_AI_ENABLED:"true",AI:{run:assert.fail} as unknown as Ai},jobResource);
    await sql(env.DB,"UPDATE job SET state='done',attempts=1 WHERE id=?",assessmentJob).run();
    assert.equal(await sql(env.DB,"SELECT status FROM run WHERE id=?",run.id).first("status"),"queued");
    assert.deepEqual(await prepareReview(env,repo,owner,main),preparation);
    assert.equal(await sql(env.DB,"SELECT state FROM job WHERE id=?",assessmentJob).first("state"),"pending");
    await consume(env,assessmentJob);
    assert.deepEqual(await prepareReview(env,repo,owner,main),{...preparation,state:"ready"});
    assert.equal(await sql(env.DB,"SELECT count(*) AS n FROM job WHERE resource_id=?",run.id).first("n"),0);
    for (const table of ["proposal","github_feedback","hosted_review","usage_reservation"])
      assert.equal(await sql(env.DB,"SELECT count(*) AS n FROM "+table+" WHERE run_id=?",run.id).first("n"),0,table);
    let res=await routed.request(root+"/findings",{},env);
    assert.equal(res.status,200);
    const inbox=await res.json() as {data:{id:string;origin:string;repository_id:string;evidence:{path:string;commit_sha:string}[]}[]};
    assert.deepEqual(await (await routed.request(root+"/repos/"+repo.id+"/inbox",{},env)).json(),inbox);
    assert.equal(inbox.data.length,1);
    assert.equal(inbox.data[0].origin,"deterministic");
    assert.equal(inbox.data[0].repository_id,repo.id);
    assert.ok(inbox.data[0].evidence.some(e=>e.path==="docs/api-reference.md"&&e.commit_sha===main));
    const {parseHostedOutput}=await import("../src/hosted-model");
    const original="Use the client to connect to a workspace.",replacement="Connect to your workspace with the client.";
    const refs=[{id:"d1",kind:"documentation" as const,path:headFiles[0].path,blob_id:headFiles[0].sha,line:1,excerpt:"# Client reference\n\n"+original},
      {id:"s1",kind:"source" as const,path:headFiles[1].path,blob_id:headFiles[1].sha,line:1,excerpt:texts.get(headFiles[1].sha)!.split("\n")[0]}];
    const item={doc:"d1",source:"s1",kind:"supported_edit",summary:"Clarify the connection step.",recommendation:"Name the destination explicitly.",original,replacement};
    const edits=await parseHostedOutput(JSON.stringify({findings:[item]}),refs);
    await assert.rejects(parseHostedOutput(JSON.stringify({findings:[{...item,original:"a quote absent from the guide"}]}),refs));
    const reviewId=crypto.randomUUID(),current=(await repository())!;
    await sql(env.DB,`INSERT INTO hosted_review(id,workspace_id,repository_id,run_id,actor_id,model_id,reader_task,generation,head_sha,policy_digest,context_digest,disclosure_digest,request_key,state,created_at,expires_at,findings_json)
      VALUES(?,?,?,?,?,'llama','guide',?,?,?,?,?,?,'completed',?,?,?)`,reviewId,workspace,repoId,run.id,owner,repo.generation,main,current.policy_digest,"context","disclosure","edit-review",new Date().toISOString(),Date.now()+60000,JSON.stringify(edits)).run();
    const editUrl=root+"/repos/"+repo.id+"/inference/reviews/"+reviewId+"/findings/"+edits[0].id+"/proposal";
    const callEdit=(id=reviewId)=>routed.request(editUrl.replace(reviewId,id),{method:"POST",headers:{"Idempotency-Key":"prepare-"+id,"Content-Type":"application/json"},
      body:JSON.stringify({run_id:run.id,expected_head_sha:main})},env);
    const setDisposition=async (status:"open"|"dismissed",revision:number) => {
      const response=await routed.request(editUrl.replace(/proposal$/,"disposition"),{method:"PUT",
        headers:{"Content-Type":"application/json","If-Match":String(revision)},body:JSON.stringify({status})},env);
      assert.equal(response.status,200,await response.clone().text());
    };
    await setDisposition("dismissed",0);
    assert.equal((await callEdit()).status,409);
    const withoutDismissed = await (await routed.request(root+"/findings",{},env)).json() as {data:{id:string}[]};
    assert.ok(!withoutDismissed.data.some(f=>f.id===edits[0].id));
    await setDisposition("open",1);
    const draft=await callEdit();
    assert.equal(draft.status,201,await draft.clone().text());
    const proposed=await draft.json() as {id:string;status:string;proposal_digest:string;expected_head_sha:string;policy_digest:string};
    assert.equal(proposed.status,"validated");
    assert.equal((await (await callEdit()).json() as {id:string}).id,proposed.id);
    const draftRoute=root+"/repos/"+repo.id+"/proposals/"+proposed.id;
    const diff=await (await routed.request(draftRoute+"/patch",{},env)).text();
    assert.deepEqual(diff.split("\n").filter(line => /^[+-](?![+-]{2} )/.test(line)), ["-"+original,"+"+replacement]);
    assert.ok(diff.includes(" # Client reference"));
    assert.equal((await routed.request(draftRoute+"/publish",{method:"POST",headers:{"If-Match":'"0"',"Content-Type":"application/json","Idempotency-Key":"no-automatic-write"},
      body:JSON.stringify({expected_head_sha:main,policy_digest:current.policy_digest,proposal_digest:"0".repeat(64)})},env)).status>=400,true);
    const approvedInbox=await (await routed.request(root+"/findings",{},env)).json() as {data:{origin:string;id:string}[]};
    assert.ok(approvedInbox.data.some(f=>f.id===edits[0].id&&f.origin==="hosted_ai"));
    const typedAction=(endpoint:string,payload:unknown,revision:number)=>routed.request(draftRoute+endpoint,{method:"POST",
      headers:{"Content-Type":"application/json","If-Match":'"'+revision+'"',"Idempotency-Key":"explicit-human-review-"+revision},
      body:JSON.stringify(payload)},env);
    await sql(env.DB,"UPDATE repository SET state='active',maintenance_enabled=1,approved_policy_digest=policy_digest WHERE id=?",repo.id).run();
    const revision=async()=> (await sql(env.DB,"SELECT revision FROM proposal WHERE id=?",proposed.id).first<number>("revision"))!;
    const approve=async()=>typedAction("/decisions",{action:"approve",expected_head_sha:main,proposal_digest:proposed.proposal_digest},await revision());
    const publishDraft=async()=>typedAction("/publish",{expected_head_sha:main,proposal_digest:proposed.proposal_digest,policy_digest:proposed.policy_digest},await revision());
    await setDisposition("dismissed",2);
    assert.equal((await approve()).status,409);
    assert.equal((await callEdit()).status,409);
    await setDisposition("open",3);
    const decision = await approve();
    assert.equal(decision.status,200,await decision.clone().text());
    await setDisposition("dismissed",4);
    assert.equal((await publishDraft()).status,409);
    await setDisposition("open",5);
    assert.equal((await publishDraft()).status,409); // Reopening does not restore earlier approval.
    assert.equal((await approve()).status,200);
    const publication=await publishDraft();
    assert.equal(publication.status,202,await publication.clone().text());
    const job=await sql(env.DB,"SELECT id FROM job WHERE resource_id=? AND kind='publish'",proposed.id).first<string>("id");
    assert.ok(job);
    const previousPr=pr,previousCount=prCount,previousBranch=branch;
    try {
      await setDisposition("dismissed",6);
      await setDisposition("open",7);
      await consume(env,job);
      assert.equal(prCount,previousCount);
      assert.equal(await sql(env.DB,"SELECT status FROM proposal WHERE id=?",proposed.id).first("status"),"validated");
      assert.equal((await approve()).status,200);
      assert.equal((await publishDraft()).status,202);
      await consume(env,job);
      assert.equal(prCount,previousCount+1);
      assert.equal(pr?.title, "docs: update api-reference.md");
      assert.ok(String(pr?.body).includes("/blob/" + main + "/docs/api-reference.md#L3"));
      assert.ok(String(pr?.body).includes("/blob/" + main + "/src/client.ts#L1"));
      assert.equal((await sql(env.DB,"SELECT status FROM proposal WHERE id=?",proposed.id).first<string>("status")),"open");
      await setDisposition("dismissed",8);
      assert.equal(await sql(env.DB,"SELECT status FROM proposal WHERE id=?",proposed.id).first("status"),"open");
      assert.equal(prCount,previousCount+1);
      const sibling=crypto.randomUUID(), siblingText="Use the client to connect to this workspace.";
      const secondEdits=await parseHostedOutput(JSON.stringify({findings:[{...item,replacement:siblingText}]}),refs);
      assert.equal(secondEdits[0].id,edits[0].id);
      await sql(env.DB,`INSERT INTO hosted_review(id,workspace_id,repository_id,run_id,actor_id,model_id,provider,reader_task,
          generation,head_sha,policy_digest,context_digest,disclosure_digest,request_key,state,created_at,expires_at,findings_json)
        SELECT ?,workspace_id,repository_id,run_id,actor_id,'openai','openai',reader_task,generation,head_sha,policy_digest,
          context_digest,disclosure_digest,?,state,created_at,expires_at,? FROM hosted_review WHERE id=?`,
        sibling,sibling,JSON.stringify(secondEdits),reviewId).run();
      const siblingResponse=await callEdit(sibling);
      assert.equal(siblingResponse.status,201,await siblingResponse.clone().text());
      const second=await siblingResponse.json() as {id:string;proposal_digest:string};
      assert.notEqual(second.id,proposed.id);
      assert.notEqual(second.proposal_digest,proposed.proposal_digest);
      assert.equal((await (await callEdit(sibling)).json() as {id:string}).id,second.id);
      const secondRoute=root+"/repos/"+repo.id+"/proposals/"+second.id;
      const secondPatch=await (await routed.request(secondRoute+"/patch",{},env)).text();
      assert.ok(secondPatch.includes("+"+siblingText));
      assert.ok(!secondPatch.includes("+"+replacement));
      const secondDecision=await routed.request(secondRoute+"/decisions",{method:"POST",headers:{"Content-Type":"application/json","If-Match":"0"},
        body:JSON.stringify({action:"approve",expected_head_sha:main,proposal_digest:second.proposal_digest})},env);
      assert.equal(secondDecision.status,200,await secondDecision.clone().text());
      const secondPublication=await routed.request(secondRoute+"/publish",{method:"POST",headers:{"Content-Type":"application/json","If-Match":"1","Idempotency-Key":"sibling-publication"},
        body:JSON.stringify({expected_head_sha:main,policy_digest:proposed.policy_digest,proposal_digest:second.proposal_digest})},env);
      assert.equal(secondPublication.status,409,await secondPublication.clone().text());
      assert.equal(await sql(env.DB,"SELECT count(*) n FROM job WHERE kind='publish' AND resource_id=?",second.id).first("n"),0);
      assert.equal(prCount,previousCount+1);
      await setDisposition("open",9);
      const existing=await (await callEdit()).json() as {id:string;status:string};
      assert.deepEqual([existing.id,existing.status],[proposed.id,"open"]);
      await sql(env.DB,"DELETE FROM hosted_review WHERE id=?",sibling).run();
      assert.match(String(pr?.body),/evidence pinned/);
    } finally {pr=previousPr;prCount=previousCount;branch=previousBranch}
    await sql(env.DB,"DELETE FROM job WHERE id=?",job).run();
    await sql(env.DB,"UPDATE hosted_review SET findings_json=? WHERE id=?",JSON.stringify([{...edits[0],kind:"editorial_question",replacement:null}]),reviewId).run();
    assert.equal((await callEdit()).status,422);
    await sql(env.DB,"UPDATE hosted_review SET findings_json=? WHERE id=?",JSON.stringify([{...edits[0],source:{...edits[0].source,kind:"documentation",excerpt:"A conflicting requirement from another guide."}}]),reviewId).run();
    assert.equal((await callEdit()).status,422);
    assert.equal((await routed.request(draftRoute+"/patch",{},env)).status,422);
    const filteredInbox=await (await routed.request(root+"/findings",{},env)).json() as {data:{id:string}[]};
    assert.ok(!filteredInbox.data.some(f=>f.id===edits[0].id));
    await sql(env.DB,"DELETE FROM hosted_review WHERE id=?",reviewId).run();
    assert.equal((await routed.request(draftRoute+"/patch",{},env)).status,404);
    const mapRoute=root+"/repos/"+repo.id+"/documentation";
    res=await routed.request(mapRoute,{},env);
    const map=await res.json() as {pages:string[];selected:{title:string;headings:unknown[]};revision:string};
    assert.equal(res.status,200);
    assert.deepEqual(map.pages,["docs/api-reference.md"]);
    assert.equal(map.revision,main);
    assert.ok(map.selected.headings.length>0);
    assert.equal((await routed.request(mapRoute+"?page=src%2Fclient.ts",{},env)).status,404);
    assert.equal((await routed.request(mapRoute+"?revision="+previous,{},env)).status,409);
    await sql(env.DB,"INSERT INTO finding_decision(workspace_id,repository_id,finding_id,decision,reason) VALUES(?,?,?,'dismiss','test')",workspace,repo.id,inbox.data[0].id).run();
    assert.equal((await (await routed.request(root+"/findings",{},env)).json() as {data:unknown[]}).data.length,0);
    userHasAccess=false;
    const deniedInbox=await (await routed.request(root+"/findings",{},env)).json() as {repositories:unknown[]};
    assert.deepEqual(deniedInbox.repositories,[]);
    assert.equal((await routed.request(root+"/repos/"+repo.id+"/inbox",{},env)).status,404);
    assert.equal((await routed.request(mapRoute,{},env)).status,404);
  } finally {
    userHasAccess=true;
    await env.DB.batch([sql(env.DB,"DELETE FROM finding_decision WHERE workspace_id=? AND reason='test'",workspace),
      sql(env.DB,"DELETE FROM proposal WHERE run_id=?",run.id),sql(env.DB,"DELETE FROM job WHERE id=?",assessmentJob),sql(env.DB,"DELETE FROM run WHERE id=?",run.id),
      sql(env.DB,"UPDATE repository SET state=?,maintenance_enabled=?,approved_policy_digest=?,policy_digest=?,source_sha=? WHERE id=?",repo.state,repo.maintenance_enabled,repo.approved_policy_digest,repo.policy_digest,repo.source_sha,repo.id)]);
  }
});
test("repository and workspace inboxes page exact current reader findings without a retained deterministic report", async () => {
  const {registerReviews} = await import("../src/reviews");
  const {parseHostedOutput} = await import("../src/hosted-model");
  const routed = new Hono<Service>();
  routed.use("*", async (c,next) => { c.set("actor",{id:owner,name:"Fixture"}); await next(); });
  routed.onError((e,c)=>c.json({code:e instanceof Fault ? e.code : "internal"}, e instanceof Fault ? e.status : 500));
  registerReviews(routed);
  const base="/api/v1/workspaces/"+workspace, local=base+"/repos/"+repoId+"/inbox", global=base+"/findings";
  const repo=(await repository())!, run=crypto.randomUUID(), revision="d".repeat(40), policy="e".repeat(64);
  const at=new Date().toISOString(), expiry=Date.now()+60000;
  const ids=Array.from({length:13},()=>crypto.randomUUID());
  const docs="# Guide\nRead the handbook.", source="export function create() {}";
  const findings=await parseHostedOutput(JSON.stringify({findings:[{doc:"d1",source:"s1",kind:"editorial_question",
    summary:"Clarify the initial setup step.", recommendation:"Which settings should a reader enter first?",original:null,replacement:null}]}),
    [{id:"d1",kind:"documentation",path:"docs/guide.md",blob_id:headFiles[0].sha,line:1,excerpt:docs},
     {id:"s1",kind:"source",path:"src/init.ts",blob_id:headFiles[1].sha,line:1,excerpt:source}]);
  type Page = {data:{id:string;run_id:string;review_id:string;origin:string;evidence:{path:string;commit_sha:string}[]}[];
    repositories:{id:string;assessment:string}[];next_cursor:string|null};
  async function read(path:string,cursor?:string) {
    const res=await routed.request(path+(cursor ? "?cursor="+encodeURIComponent(cursor) : ""),{},env);
    assert.equal(res.status,200,await res.clone().text());
    return res.json() as Promise<Page>;
  }
  try {
    await env.DB.batch([
      sql(env.DB,"UPDATE repository SET source_sha=?, policy_digest=? WHERE id=?",revision,policy,repoId),
      sql(env.DB,`INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,expected_head,status,
        created_at,completed_at,artifact_key,expires_at,generation) VALUES(?,?,?,?,?,?,?,'succeeded',?,?,?,?,?)`,
        run,workspace,repoId,owner,run,"inbox",revision,at,at,"inbox-fixture/unavailable-report",expiry,repo.generation),
      ...ids.map((id,i)=>sql(env.DB,`INSERT INTO hosted_review(id,workspace_id,repository_id,run_id,actor_id,model_id,provider,
        reader_task,generation,head_sha,policy_digest,context_digest,disclosure_digest,request_key,state,created_at,expires_at,findings_json)
        VALUES(?,?,?,?,?,?,?,'guide',?,?,?,?,?,?,'completed',?,?,?)`,id,workspace,repoId,run,owner,i ? "openai" : "llama",
        i ? "openai" : "cloudflare",repo.generation,revision,policy,id,"disclosure",id,at,expiry,JSON.stringify(findings)))
    ]);
    for (const path of [local,global]) {
      const first=await read(path);
      assert.equal(first.data.length,12);
      assert.deepEqual(first.repositories,[{id:repoId,full_name:repo.full_name,assessment:"unavailable",incomplete:false}]);
      assert.ok(first.next_cursor);
      const remaining=await read(path,first.next_cursor);
      assert.equal(remaining.next_cursor,null);
      assert.deepEqual(remaining.repositories,[]);
      const rows=[...first.data,...remaining.data];
      assert.deepEqual(rows.map(f=>f.review_id).sort(),[...ids].sort());
      assert.ok(rows.every(f=>f.run_id===run && f.id===findings[0].id && f.evidence.every(e=>e.commit_sha===revision)));
      assert.equal(rows.filter(f=>f.origin==="provider_ai").length,12);
      assert.equal(rows.filter(f=>f.origin==="hosted_ai").length,1);
      assert.ok(!JSON.stringify(rows).includes(source));
      assert.ok(!JSON.stringify(rows).includes("Read the handbook."));
    }
    const revoked=[1,2,3,4].map(i=>"00000000-0000-4000-8000-00000000000"+i);
    try {
      await env.DB.batch(revoked.flatMap((id,i)=>[
        sql(env.DB,`INSERT INTO repository(id,workspace_id,installation_id,github_repo_id,full_name,visibility,default_branch,state)
          VALUES(?,?,?,?,?,'private','main','revoked')`,id,workspace,install,"inbox-"+i,"unavailable/"+i),
        sql(env.DB,"INSERT INTO repo_grant(workspace_id,repository_id,user_id,role) VALUES(?,?,?,'read')",workspace,id,owner)
      ]));
      const hidden=await read(global);
      assert.deepEqual(hidden.data,[]);
      assert.deepEqual(hidden.repositories,[]);
      assert.ok(hidden.next_cursor);
      assert.ok(revoked.every(id=>!JSON.stringify(hidden).includes(id)));
      const visible=await read(global,hidden.next_cursor);
      assert.equal(visible.data.length,12);
      assert.equal(visible.repositories[0].id,repoId);
    } finally {
      await env.DB.batch(revoked.map(id=>sql(env.DB,"DELETE FROM repository WHERE id=?",id)));
    }
    assert.equal((await routed.request(local+"?cursor=invalid",{},env)).status,422);
    assert.equal((await routed.request(base+"/repos/"+crypto.randomUUID()+"/inbox",{},env)).status,404);
    for (const [field,stale,current] of [["generation",repo.generation+1,repo.generation],["source_sha",main,revision],
      ["policy_digest","f".repeat(64),policy]] as const) {
      await sql(env.DB,"UPDATE repository SET "+field+"=? WHERE id=?",stale,repoId).run();
      assert.equal((await read(local)).data.some(row=>ids.includes(row.review_id as typeof ids[number])),false);
      await sql(env.DB,"UPDATE repository SET "+field+"=? WHERE id=?",current,repoId).run();
    }
    await sql(env.DB,"UPDATE hosted_review SET expires_at=? WHERE id=?",Date.now()-1000,ids[0]).run();
    assert.equal((await read(global)).next_cursor,null);
    assert.equal((await read(local)).data.length,12);
    await sql(env.DB,"UPDATE run SET expires_at=? WHERE id=?",Date.now()-1000,run).run();
    assert.deepEqual((await read(local)).data,[]);
    await sql(env.DB,"UPDATE membership SET role='billing' WHERE workspace_id=? AND user_id=?",workspace,owner).run();
    assert.equal((await routed.request(local,{},env)).status,404);
    assert.equal((await routed.request(global,{},env)).status,404);
  } finally {
    await env.DB.batch([sql(env.DB,"DELETE FROM run WHERE id=?",run),
      sql(env.DB,"UPDATE repository SET generation=?,source_sha=?,policy_digest=? WHERE id=?",repo.generation,repo.source_sha,repo.policy_digest,repoId),
      sql(env.DB,"UPDATE membership SET role='owner' WHERE workspace_id=? AND user_id=?",workspace,owner)]);
  }
});
test("repository flags independently prevent activation of PR writes and PR checks", async () => {
  const { defaultPolicy, policyDigest } = await import("@doc-maintain/engine");
  const { registerReviews } = await import("../src/reviews");
  const routed = new Hono<Service>();
  routed.use("*", async (c, next) => { c.set("actor", {id:owner, name:"Fixture"}); await next(); });
  routed.onError((e,c) => c.json({code:e instanceof Fault ? e.code : "internal"},e instanceof Fault ? e.status : 500));
  registerReviews(routed);
  const repo = (await repository())!;
  const runId = crypto.randomUUID(), artifactKey = workspace + "/" + repo.id + "/policy-flag-test";
  try {
    await sql(env.DB,`INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,created_at,status,generation,artifact_key,expires_at)
      VALUES(?,?,?,?,?,?,?,'succeeded',?,?,?)`,
      runId,workspace,repo.id,owner,"policy-flags","hash",new Date().toISOString(),repo.generation,artifactKey,Date.now()+60000).run();
    for (const [maintenance, review] of [[false,true],[true,false]]) {
      const policy = {...defaultPolicy,pull_requests:{maintenance,review}}, hash=await policyDigest(policy);
      await env.ARTIFACTS.put(artifactKey,JSON.stringify({policy,report:{completed:true,policy_digest:hash}}));
      await sql(env.DB,"UPDATE repository SET policy_digest=? WHERE id=?",hash,repo.id).run();
      const response = await routed.request("/api/v1/workspaces/"+workspace+"/repos/"+repo.id+"/activation",{
        method:"PATCH",headers:{"Content-Type":"application/json","If-Match":'"'+repo.revision+'"'},
        body:JSON.stringify({state:"active",recurring_write_consent:true,policy_digest:hash,maintenance_enabled:!maintenance,review_enabled:!review}),
      },env);
      assert.equal(response.status,422);
      assert.equal((await response.json() as {code:string}).code,"PUBLISHING_NOT_AUTHORIZED");
      assert.equal((await repository())!.revision,repo.revision);
    }
  } finally {
    await sql(env.DB,"DELETE FROM run WHERE id=?",runId).run();
    await sql(env.DB,"UPDATE repository SET policy_digest=? WHERE id=?",repo.policy_digest,repo.id).run();
    await env.ARTIFACTS.delete(artifactKey);
  }
});
test("request retry, partial queue dispatch, evaluation, publish timeout and exact PR reconciliation", async () => {
  const r = (await repository())!;
  const [first, duplicate] = await Promise.all(
    [1, 2].map(() => requestRun(env, r, owner, "assessment-key", main, "hash")),
  );
  assert.equal(first.id, duplicate.id);
  await assert.rejects(
    requestRun(env, r, owner, "assessment-key", main, "different"),
  );
  await dispatch(env);
  assert.equal(queued.length, 1);
  await Promise.all([consume(env, queued[0]), consume(env, queued[0])]);
  const run = (await sql(
    env.DB,
    "SELECT * FROM run WHERE id=?",
    first.id,
  ).first<Run>())!;
  assert.equal(run.status, "succeeded", JSON.stringify(run));
  const a = await getArtifact(env, run);
  assert.equal(a.findings.length, 1);
  assert.equal(a.report.head_sha, main);
  assert.equal(prCount, 0);
  const p = await sql(
    env.DB,
    "SELECT id FROM proposal WHERE run_id=?",
    run.id,
  ).first<{ id: string }>();
  assert.ok(p);
  await env.DB.batch([
    sql(
      env.DB,
      "UPDATE repository SET state='active',maintenance_enabled=1,approved_by=?,approved_policy_digest=policy_digest WHERE id=?",
      owner,
      repoId,
    ),
    sql(
      env.DB,
      "UPDATE proposal SET status='publishing',actor_id=? WHERE id=?",
      owner,
      p.id,
    ),
    sql(
      env.DB,
      "INSERT INTO job(id,kind,workspace_id,resource_id) VALUES('publish-job','publish',?,?)",
      workspace,
      p.id,
    ),
  ]);
  timeoutAfterCreate = true;
  await consume(env, "publish-job");
  assert.equal(prCount, 1);
  assert.equal(
    await sql(env.DB, "SELECT status FROM proposal WHERE id=?", p.id).first(
      "status",
    ),
    "publishing",
  );
  await consume(env, "publish-job");
  assert.equal(prCount, 1);
  assert.equal(
    await sql(env.DB, "SELECT status FROM proposal WHERE id=?", p.id).first(
      "status",
    ),
    "open",
  );
});
test("moved base and human-modified managed branch stop new publication without touching the existing ref", async () => {
  const p = await sql(
    env.DB,
    "SELECT id,commit_sha FROM proposal WHERE status='open'",
  ).first<{ id: string; commit_sha: string }>();
  assert.ok(p);
  const saved = pr;
  pr = undefined;
  await sql(
    env.DB,
    "UPDATE proposal SET status='publishing' WHERE id=?",
    p.id,
  ).run();
  main = newer;
  await assert.rejects(
    publish(env, p.id),
    (e) => e instanceof Fault && e.code === "STALE_REVISION",
  );
  main = "a".repeat(40);
  const human = "f".repeat(40);
  branch = human;
  await assert.rejects(
    publish(env, p.id),
    (e) => e instanceof Fault && e.code === "STALE_REVISION",
  );
  assert.equal(branch, human);
  assert.equal(prCount, 1);
  branch = managed;
  pr = saved;
  await publish(env, p.id);
  assert.equal(
    await sql(env.DB, "SELECT status FROM proposal WHERE id=?", p.id).first(
      "status",
    ),
    "open",
  );
});
test("existing paid plans gate hosted authoring and a self-hosted bootstrap yields a reviewable six-file draft", async () => {
  await assert.rejects(
    hasAuthoring(env, workspace),
    (e) => e instanceof Fault && e.status === 403,
  );
  const local = { ...env, DEPLOYMENT_MODE: "selfhost" },
    r = (await repository())!;
  const run = await requestRun(
    local,
    r,
    owner,
    "bootstrap-key",
    main,
    "bootstrap-hash",
    null,
    "bootstrap",
    { output_dir: "handbook" },
  );
  const job = await sql(
    env.DB,
    "SELECT id FROM job WHERE resource_id=?",
    run.id,
  ).first<string>("id");
  await consume(local, job!);
  const result = (await sql(
    env.DB,
    "SELECT * FROM run WHERE id=?",
    run.id,
  ).first<Run>())!;
  assert.equal(result.status, "succeeded", result.error_code ?? "");
  const a = await getArtifact(local, result);
  assert.equal(a.authored![0].files.length, 6);
  assert.ok(
    a.authored![0].files.every(
      (f) => f.before === null && f.path.startsWith("handbook/"),
    ),
  );
  assert.equal(prCount, 1);
  const config = await requestRun(
    local,
    r,
    owner,
    "config-key",
    main,
    "config-hash",
    null,
    "configuration",
    {
      expected_policy_digest: a.report.policy_digest,
      candidate: { ...a.policy, docs: { include: ["README.md"] } },
    },
  );
  await consume(
    local,
    (await sql(
      env.DB,
      "SELECT id FROM job WHERE resource_id=?",
      config.id,
    ).first<string>("id"))!,
  );
  const c = (await sql(
    env.DB,
    "SELECT * FROM run WHERE id=?",
    config.id,
  ).first<Run>())!;
  assert.equal(c.status, "succeeded", c.error_code ?? "");
  const ca = await getArtifact(local, c);
  assert.equal(ca.authored![0].files.length, 1);
  assert.equal(ca.authored![0].files[0].path, "docs-maintenance.yaml");
  assert.equal(ca.authored![0].policy_digest, a.report.policy_digest);
});
test("scheduled maintenance uses the approved cadence and current Free or paid interval", async () => {
  const selected = crypto.randomUUID();
  const due = Date.now() - 1000;
  const schedule = { enabled: true, cron: "*/5 * * * *", timezone: "UTC", minimum_interval_hours: 1 };
  const count = () => sql(env.DB, "SELECT COUNT(*) AS n FROM run WHERE repository_id=?", selected).first<number>("n");
  await sql(env.DB, `INSERT INTO repository(id,workspace_id,github_repo_id,installation_id,full_name,visibility,default_branch,state,approved_by,maintenance_enabled,schedule_json,next_schedule_at,last_schedule_at)
    VALUES(?,?, '99123',?,'fixture/schedule','private','main','active',?,1,?,?,?)`, selected, workspace, install, owner, JSON.stringify(schedule), due, due - 48 * 3600000).run();
  try {
    assert.equal((await defaultScheduleFor(env,workspace)).cron, "0 9 * * 1");
    await schedules(env);
    assert.equal(await count(),0);
    await env.DB.batch([
      sql(env.DB,"INSERT INTO billing_customer(workspace_id,stripe_customer) VALUES(?,'cus_schedule')",workspace),
      sql(env.DB,"INSERT INTO billing_projection(workspace_id,plan_id,status,capacity) VALUES(?,'plus','active',3)",workspace),
      sql(env.DB,"UPDATE repository SET next_schedule_at=? WHERE id=?",due,selected),
    ]);
    assert.equal((await defaultScheduleFor(env,workspace)).cron, "0 9 * * *");
    await schedules(env);
    assert.equal(await count(),1);
    await sql(env.DB,"UPDATE repository SET next_schedule_at=? WHERE id=?",due+1,selected).run();
    await schedules(env);
    assert.equal(await count(),1);
    await sql(env.DB,"UPDATE billing_projection SET status='past_due' WHERE workspace_id=?",workspace).run();
    assert.equal((await defaultScheduleFor(env,workspace)).minimum_interval_hours,168);
  } finally {
    await env.DB.batch([
      sql(env.DB,"DELETE FROM job WHERE resource_id IN (SELECT id FROM run WHERE repository_id=?)",selected),
      sql(env.DB,"DELETE FROM repository WHERE id=?",selected),
      sql(env.DB,"DELETE FROM billing_customer WHERE workspace_id=?",workspace),
    ]);
  }
});
test("signed session installation binding requires the original actor, expires once and cannot claim an unrelated account", async () => {
  const authContext = await auth(env).$context,
    session = await authContext.internalAdapter.createSession(owner);
  const cookie =
    authContext.authCookies.sessionToken.name +
    "=" +
    encodeURIComponent(
      session.token +
        "." +
        createHmac("sha256", env.AUTH_SECRET!)
          .update(session.token)
          .digest("base64"),
    );
  const post = (path: string, body: unknown) =>
    workerApp.request(
      env.APP_ORIGIN + path,
      {
        method: "POST",
        headers: {
          cookie,
          origin: env.APP_ORIGIN!,
          "content-type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify(body),
      },
      env,
      { waitUntil: () => {} } as never,
    );
  const prefix = "/api/v1/workspaces/" + workspace;
  assert.equal(
    (
      await workerApp.request(
        env.APP_ORIGIN + "/api/v1/me",
        { headers: { cookie } },
        env,
      )
    ).status,
    200,
  );
  const f = await post(prefix + "/installation-flows", {});
  assert.equal(f.status, 201);
  const flow = (await f.json()) as { flow_id: string };
  const claim = (flow_id: string) =>
    post(prefix + "/installations", {
      flow_id,
      github_installation_id: install,
    });
  assert.equal((await claim(crypto.randomUUID())).status, 404);
  const accepted = await claim(flow.flow_id);
  assert.equal(accepted.status, 201, await accepted.text());
  assert.equal((await claim(flow.flow_id)).status, 404);
  await sql(env.DB, "DELETE FROM session WHERE id=?", session.id).run();
  assert.equal(
    (
      await workerApp.request(
        env.APP_ORIGIN + "/api/v1/me",
        { headers: { cookie } },
        env,
      )
    ).status,
    401,
  );
});
test("same-repository pull request checks pin the merge-base and head; duplicate events share one check and never edit a contributor branch", async () => {
  await sql(
    env.DB,
    "UPDATE repository SET review_enabled=1,maintenance_enabled=0 WHERE id=?",
    repoId,
  ).run();
  const pull = {
    installation: { id: Number(install) },
    repository: { id: gitRepo },
    action: "opened",
    number: 4,
    pull_request: {
      head: { repo: { id: gitRepo }, sha: main, ref: "feature" },
      base: { repo: { id: gitRepo }, sha: previous, ref: "main" },
    },
  };
  for (const _ of [1, 2])
    assert.equal(
      (await hook(crypto.randomUUID(), "pull_request", pull)).status,
      202,
    );
  const r = await sql(
    env.DB,
    "SELECT id FROM run WHERE repository_id=? AND mode='pr_review'",
    repoId,
  ).first<{ id: string }>();
  assert.ok(r);
  const q = await sql(
    env.DB,
    "SELECT id FROM job WHERE resource_id=?",
    r.id,
  ).first<string>("id");
  assert.ok(q);
  await consume(env, q);
  const finished = (await sql(
    env.DB,
    "SELECT * FROM run WHERE id=?",
    r.id,
  ).first<Run>())!;
  assert.equal(finished.status, "succeeded", finished.error_code ?? "");
  assert.equal((await getArtifact(env, finished)).findings.length, 1);
  await Promise.all([feedbackTick(env), feedbackTick(env)]);
  assert.equal(checks.length, 1);
  assert.equal(checks[0].head_sha, main);
  assert.equal(checks[0].conclusion, "neutral");
  assert.equal(prCount, 1);
  await hook(crypto.randomUUID(), "pull_request", {
    ...pull,
    number: 5,
    pull_request: {
      ...pull.pull_request,
      head: { repo: { id: 999 }, sha: main, ref: "feature" },
    },
  });
  assert.equal(
    await sql(
      env.DB,
      "SELECT COUNT(*) n FROM run WHERE mode='pr_review'",
    ).first("n"),
    1,
  );
  await sql(
    env.DB,
    "UPDATE repository SET maintenance_enabled=1,review_enabled=0 WHERE id=?",
    repoId,
  ).run();
});
test("the optional dashboard creates one durable issue and preserves its user's edits on subsequent checks", async () => {
  const r = await sql(
    env.DB,
    "SELECT * FROM run WHERE mode='check' AND artifact_key IS NOT NULL LIMIT 1",
  ).first<Run>();
  assert.ok(r);
  const a = await getArtifact(env, r);
  (a.policy as any).dashboard = {
    enabled: true,
    title: "Documentation maintenance",
  };
  await env.ARTIFACTS.put(r.artifact_key!, JSON.stringify(a));
  await sql(
    env.DB,
    "INSERT INTO github_feedback(id,workspace_id,repository_id,run_id,kind) VALUES('dashboard-fixture',?,?,?,'dashboard')",
    workspace,
    repoId,
    r.id,
  ).run();
  await feedbackTick(env);
  assert.equal(issues.length, 1);
  issues[0].body += "\nHuman-owned review notes.";
  await sql(
    env.DB,
    "UPDATE github_feedback SET state='uncertain',next_at=0 WHERE id='dashboard-fixture'",
  ).run();
  await feedbackTick(env);
  assert.equal(issues.length, 1);
  assert.ok(issues[0].body.endsWith("Human-owned review notes."));
  assert.equal(
    await sql(
      env.DB,
      "SELECT state FROM github_feedback WHERE id='dashboard-fixture'",
    ).first("state"),
    "done",
  );
});
test("unsigned deliveries have no effects; signed concurrent duplicates create one logical assessment; removal invalidates access", async () => {
  const delivery = crypto.randomUUID(),
    event = {
      installation: { id: Number(install) },
      repository: { id: gitRepo },
      ref: "refs/heads/main",
      after: newer,
    };
  assert.equal((await hook(delivery, "push", event, false)).status, 401);
  assert.deepEqual(
    await Promise.all(
      [1, 2].map(async () => (await hook(delivery, "push", event)).status),
    ),
    [202, 202],
  );
  assert.equal(
    await sql(
      env.DB,
      "SELECT COUNT(*) n FROM webhook_receipt WHERE delivery=?",
      delivery,
    ).first("n"),
    1,
  );
  assert.equal(
    await sql(
      env.DB,
      "SELECT COUNT(*) n FROM run WHERE expected_head=?",
      newer,
    ).first("n"),
    1,
  );
  assert.equal(
    (await hook(delivery, "push", { ...event, after: previous })).status,
    409,
  );
  assert.equal(
    (
      await hook(crypto.randomUUID(), "installation_repositories", {
        installation: { id: Number(install) },
        action: "removed",
        repositories_removed: [{ id: gitRepo }],
      })
    ).status,
    202,
  );
  await assert.rejects(authorizeRepo(env, workspace, repoId, owner));
});
test("maintenance time stays local across the spring time change", () => {
  const schedule = {
    enabled: true,
    cron: "0 9 * * 1",
    timezone: "America/Los_Angeles",
  };
  assert.equal(
    new Date(
      nextWindow(schedule, Date.parse("2026-03-01T19:00Z"))!,
    ).toISOString(),
    "2026-03-02T17:00:00.000Z",
  );
  assert.equal(
    new Date(
      nextWindow(schedule, Date.parse("2026-03-06T19:00Z"))!,
    ).toISOString(),
    "2026-03-09T16:00:00.000Z",
  );
});
test("owner metadata export is source-free, tombstoned workspace purge removes scoped R2 and D1", async () => {
  await sql(
    env.DB,
    "INSERT INTO data_job(id,workspace_id,actor_id,kind,request_key,created_at) VALUES('ex',?,?,'export','unique',?)",
    workspace,
    owner,
    new Date().toISOString(),
  ).run();
  await exportWorkspace(env, "ex");
  const data = await (await env.ARTIFACTS.get(
    workspace + "/exports/ex",
  ))!.json<{ repositories: unknown[] }>();
  assert.deepEqual(data.repositories, []);
  await assert.rejects(purgeWorkspace(env, workspace));
  await env.DB.batch([
    sql(
      env.DB,
      "INSERT INTO deletion_tombstone(workspace_id,requested_at) VALUES(?,?)",
      workspace,
      Date.now(),
    ),
    sql(env.DB, "UPDATE workspace SET status='deleting' WHERE id=?", workspace),
  ]);
  await purgeWorkspace(env, workspace);
  assert.equal(
    (await env.ARTIFACTS.list({ prefix: workspace + "/" })).objects.length,
    0,
  );
  assert.equal(
    await sql(env.DB, "SELECT id FROM workspace WHERE id=?", workspace).first(),
    null,
  );
  assert.ok(
    await sql(
      env.DB,
      "SELECT purged_at FROM deletion_tombstone WHERE workspace_id=?",
      workspace,
    ).first("purged_at"),
  );
});
