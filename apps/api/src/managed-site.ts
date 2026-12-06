import type { Hono } from 'hono'
import { authorizeRepo, requireRepo } from './access'
import { auth } from './auth'
import { repositoryClient } from './github'
import { body } from './input'
import { protectedSiteSignIn, readerNotice } from './public-pages'
import { buildSite, type SiteScope } from './site-source'
import { headSha } from './snapshot'
import {
  Fault,
  id,
  invalid,
  now,
  sql,
  stale,
  type Bindings,
  type Ctx,
  type Repository,
  type Service,
} from './types'
import { rr } from './workspaces'

type Audience = 'private' | 'public'
type Site = {
  id: string
  version: string
  workspace_id: string
  repository_id: string
  generation: number
  actor_id: string | null
  visibility: Audience
  head_sha: string | null
  published_at: string | null
  page_count: number
  dirty: number
  scope_json: string | null
  plan_digest: string | null
}
const fields =
  's.id,s.version,s.workspace_id,s.repository_id,s.generation,s.actor_id,s.visibility,s.head_sha,s.published_at,s.page_count,s.dirty,s.scope_json,s.plan_digest'
const liveAuthority = (
  allowPaused = false,
) => `SELECT 1 FROM repository r JOIN installation i ON (i.id,i.workspace_id)=(r.installation_id,r.workspace_id)
  JOIN workspace w ON w.id=r.workspace_id WHERE (r.workspace_id,r.id,r.generation)=(?,?,?)
  AND r.state IN ('active','preview'${allowPaused ? ",'paused'" : ''}) AND w.status='active' AND i.state='active'
  AND NOT EXISTS(SELECT 1 FROM deletion_tombstone WHERE workspace_id=w.id)
  AND EXISTS(SELECT 1 FROM membership m JOIN repo_grant g
  ON (g.workspace_id,g.user_id)=(m.workspace_id,m.user_id) WHERE m.workspace_id=r.workspace_id AND m.status='active'
  AND m.user_id=? AND g.repository_id=r.id AND g.role='admin' AND m.role IN ('admin','owner')
  AND (?='private' OR m.role='owner'))`
const authority = liveAuthority()
const serving = `FROM managed_site s JOIN repository r ON (r.workspace_id,r.id,r.generation)=(s.workspace_id,s.repository_id,s.generation)
  JOIN workspace w ON w.id=r.workspace_id JOIN installation i ON (i.id,i.workspace_id)=(r.installation_id,r.workspace_id)
  JOIN membership m ON (m.workspace_id,m.user_id)=(w.id,s.actor_id) JOIN repo_grant g ON (g.repository_id,g.workspace_id,g.user_id)=(r.id,w.id,m.user_id)
  WHERE r.state IN ('active','preview') AND w.status='active' AND i.state='active' AND m.status='active'
  AND m.role IN ('owner','admin') AND g.role='admin' AND (s.visibility='private' OR m.role='owner')
  AND s.published_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM deletion_tombstone WHERE workspace_id=w.id)`
const identity = (r: Repository) => [r.workspace_id, r.id, r.generation]
function slot(env: Bindings, r: Repository) {
  return sql(
    env.DB,
    `SELECT ${fields} FROM managed_site s WHERE (s.workspace_id,s.repository_id,s.generation)=(?,?,?)`,
    ...identity(r),
  ).first<Site>()
}
function result(env: Bindings, s: Site | null) {
  return {
    site: s?.published_at
      ? {
          id: s.id,
          url: new URL('/sites/' + s.id + '/', env.APP_ORIGIN).href,
          visibility: s.visibility,
          head_sha: s.head_sha!,
          published_at: s.published_at,
          page_count: s.page_count,
          state: s.dirty ? ('refresh_pending' as const) : ('published' as const),
        }
      : null,
  }
}
const checkAudience = (repo: Awaited<ReturnType<typeof authorizeRepo>>, audience: Audience) => {
  if (!['active', 'preview'].includes(repo.state))
    throw invalid('Resume this repository before publishing a documentation site.')
  if (audience === 'public' && (repo.workspace_role !== 'owner' || repo.visibility !== 'public'))
    throw new Fault(
      403,
      'FORBIDDEN',
      'A workspace owner can publish publicly only from a current public GitHub repository.',
    )
}

async function publish(
  env: Bindings,
  r: Awaited<ReturnType<typeof authorizeRepo>>,
  actor: string,
  s: Site,
  audience: Audience,
  expected?: string,
  approved?: SiteScope,
  consentDigest?: string,
  background = false,
) {
  checkAudience(r, audience)
  const git = await repositoryClient(env, r.installation_id, r.github_repo_id)
  const build = await buildSite(env, r, git, expected, approved, audience === 'public')
  if (audience === 'public' && !background && build.preview.plan_digest !== consentDigest) throw stale()
  const current = await authorizeRepo(env, r.workspace_id, r.id, actor, 'admin')
  checkAudience(current, audience)
  if (
    current.generation !== r.generation ||
    current.default_branch !== r.default_branch ||
    current.full_name !== r.full_name ||
    current.installation_id !== r.installation_id ||
    (await headSha(git, r.full_name, r.default_branch)) !== build.sha
  )
    throw stale()
  const approvedScope = audience === 'public' ? JSON.stringify(approved ?? build.scope) : null
  if (
    !s.dirty &&
    s.plan_digest === build.preview.plan_digest &&
    s.actor_id === actor &&
    s.visibility === audience &&
    s.scope_json === approvedScope
  ) {
    const existing = await sql(
      env.DB,
      `SELECT ${fields} ${serving} AND s.id=? AND s.version=? AND s.dirty=0`,
      s.id,
      s.version,
    ).first<Site>()
    if (!existing) throw stale()
    return existing
  }
  const version = id()
  const write = sql(
    env.DB,
    `UPDATE managed_site SET version=?,actor_id=?,visibility=?,head_sha=?,published_at=?,page_count=?,
    bundle_json=?,scope_json=?,plan_digest=?,dirty=0,retry_at=0 WHERE id=? AND version=? AND EXISTS(${authority})`,
    version,
    actor,
    audience,
    build.sha,
    now(),
    build.pageCount,
    build.json,
    approvedScope,
    build.preview.plan_digest,
    s.id,
    s.version,
    ...identity(r),
    actor,
    audience,
  )
  const receipt = sql(
    env.DB,
    `INSERT INTO audit(id,workspace_id,actor_id,action,resource_id,at)
    SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM managed_site WHERE id=? AND version=?)`,
    id(),
    r.workspace_id,
    actor,
    background ? 'site.refreshed' : 'site.published',
    s.id,
    now(),
    s.id,
    version,
  )
  const [change] = await env.DB.batch([write, receipt])
  const saved = await slot(env, r)
  if (
    !change.meta.changes &&
    !(
      saved?.id === s.id &&
      !saved.dirty &&
      saved.head_sha === build.sha &&
      saved.actor_id === actor &&
      saved.visibility === audience &&
      saved.plan_digest === build.preview.plan_digest &&
      saved.scope_json === approvedScope
    )
  )
    throw stale()
  if (saved?.id !== s.id || !saved.published_at || saved.visibility !== audience || saved.dirty)
    throw stale()
  return saved
}

async function makePrivate(env: Bindings, s: Site, actor: string, version: string) {
  return sql(
    env.DB,
    `UPDATE managed_site SET visibility='private',actor_id=?,version=?,dirty=1,retry_at=0,bundle_json=NULL,scope_json=NULL
    WHERE id=? AND version=? AND visibility='public' AND EXISTS(${authority})`,
    actor,
    version,
    s.id,
    s.version,
    s.workspace_id,
    s.repository_id,
    s.generation,
    actor,
    'private',
  ).run()
}
async function markPending(env: Bindings, s: Site) {
  await sql(
    env.DB,
    'UPDATE managed_site SET dirty=1,retry_at=0,bundle_json=NULL,version=? WHERE id=? AND version=? AND dirty=0',
    id(),
    s.id,
    s.version,
  ).run()
}

// A signed default-branch event invalidates the old bundle in the same transaction
// as its delivery receipt. A worker always reads the current ref, never the event's ref value.
export function sitePush(
  env: Bindings,
  installation: string,
  githubRepo: string,
  ref: string,
  after: string,
  defaultBranch?: string,
) {
  return sql(
    env.DB,
    `UPDATE managed_site SET dirty=1,retry_at=0,version=lower(hex(randomblob(16))),bundle_json=NULL
    WHERE published_at IS NOT NULL AND head_sha!=? AND (workspace_id,repository_id,generation) IN
    (SELECT workspace_id,id,generation FROM repository WHERE installation_id=? AND github_repo_id=?
     AND 'refs/heads/'||coalesce(?,default_branch)=? AND state IN ('active','preview')) RETURNING id`,
    after,
    installation,
    githubRepo,
    defaultBranch ?? null,
    ref,
  )
}
export async function refreshManagedSites(env: Bindings, onlySite?: string) {
  const at = Date.now()
  const pending = await sql(
    env.DB,
    `SELECT ${fields} ${serving} AND s.dirty=1 AND s.retry_at<=? AND (? IS NULL OR s.id=?) ORDER BY s.retry_at,s.id LIMIT 2`,
    at,
    onlySite ?? null,
    onlySite ?? null,
  ).all<Site>()
  for (const s of pending.results) {
    const claimed = await sql(
      env.DB,
      'UPDATE managed_site SET retry_at=? WHERE id=? AND version=? AND dirty=1 AND retry_at<=?',
      at + 300000,
      s.id,
      s.version,
      at,
    ).run()
    if (!claimed.meta.changes || !s.actor_id) continue
    try {
      const r = await authorizeRepo(env, s.workspace_id, s.repository_id, s.actor_id, 'admin')
      if (r.generation !== s.generation) continue
      if (s.visibility === 'public' && r.visibility !== 'public') {
        await makePrivate(env, s, s.actor_id, id())
        continue
      }
      const scope = s.scope_json ? (JSON.parse(s.scope_json) as SiteScope) : undefined
      if (s.visibility === 'public' && !scope) continue
      await publish(
        env,
        r,
        s.actor_id,
        s,
        s.visibility,
        undefined,
        s.visibility === 'public' ? scope : undefined,
        undefined,
        true,
      )
    } catch {
      /* The receipt remains pending and the next scheduled run retries the live checks. */
    }
  }
}

const siteId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const slug = /^[a-z0-9][a-z0-9-]{0,99}$/
const siteHeaders = (c: Ctx) => {
  c.header('Cache-Control', 'private, no-store')
  c.header('Vary', 'Cookie')
  c.header('X-Robots-Tag', 'noindex, nofollow, noarchive')
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Referrer-Policy', 'no-referrer')
  c.header(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox allow-same-origin",
  )
  c.header('X-Frame-Options', 'DENY')
}
function siteMessage(c: Ctx, reason: 'unavailable' | 'updating' | 'verification' = 'unavailable') {
  const title = reason === 'updating' ? 'Updating this site' : 'Site unavailable'
  const detail =
    reason === 'updating'
      ? 'The current revision is being prepared. Try again shortly.'
      : reason === 'verification'
        ? 'Repository access could not be verified. Try again shortly.'
        : 'This page is unavailable with your current access.'
  const retryable = reason !== 'unavailable'
  if (retryable) c.header('Retry-After', '60')
  return c.html(readerNotice(title, detail, retryable ? '<a href="">Try again</a>' : ''), retryable ? 503 : 404)
}
async function serve(c: Ctx) {
  siteHeaders(c)
  const site = c.req.param('siteId') ?? '',
    path = c.req.path.split('/').slice(3).join('/')
  if (!siteId.test(site) || (path && !slug.test(path))) return siteMessage(c)
  try {
    const s = await sql(c.env.DB, `SELECT ${fields} ${serving} AND s.id=?`, site).first<Site>()
    if (!s || !s.actor_id) return siteMessage(c)
    let r: Awaited<ReturnType<typeof authorizeRepo>>
    if (s.visibility === 'private') {
      const session =
        c.req.header('Cookie') && (await auth(c.env).api.getSession({ headers: c.req.raw.headers }))
      if (!session) return protectedSiteSignIn(c)
      r = await authorizeRepo(c.env, s.workspace_id, s.repository_id, session.user.id)
    } else {
      r = await authorizeRepo(c.env, s.workspace_id, s.repository_id, s.actor_id, 'admin')
      if (r.visibility !== 'public') {
        await makePrivate(c.env, s, s.actor_id, id())
        return siteMessage(c)
      }
    }
    if (r.generation !== s.generation || !['active', 'preview'].includes(r.state)) return siteMessage(c)
    if (s.dirty) return siteMessage(c, 'updating')
    const git = await repositoryClient(c.env, r.installation_id, r.github_repo_id)
    if ((await headSha(git, r.full_name, r.default_branch)) !== s.head_sha) {
      await markPending(c.env, s)
      return siteMessage(c, 'updating')
    }
    // Recheck consent/version after live lookups. Extract only the requested document.
    const html = await sql(
      c.env.DB,
      `SELECT (SELECT json_extract(p.value,'$.html') FROM json_each(s.bundle_json,'$.pages') p
      WHERE json_extract(p.value,'$.slug')=coalesce(?,json_extract(s.bundle_json,'$.home'))) AS html ${serving}
      AND s.id=? AND s.version=? AND s.dirty=0`,
      path || null,
      s.id,
      s.version,
    ).first<string>('html')
    if (!html) return siteMessage(c)
    if (!path && !c.req.path.endsWith('/')) return c.redirect('/sites/' + s.id + '/', 308)
    return c.html(html)
  } catch (e) {
    const status = e instanceof Fault ? e.status : 503
    if (status === 429 || status >= 500) return siteMessage(c, 'verification')
    return siteMessage(c)
  }
}

export function registerManagedSites(app: Hono<Service>) {
  app.get(rr + '/site', async (c) => {
    const r = await requireRepo(c)
    return c.json(result(c.env, await slot(c.env, r)))
  })
  app.get(rr + '/site/preview', async (c) => {
    const r = await requireRepo(c, 'admin')
    checkAudience(r, 'public')
    const git = await repositoryClient(c.env, r.installation_id, r.github_repo_id)
    return c.json((await buildSite(c.env, r, git, undefined, undefined, true)).preview)
  })
  app.post(rr + '/site', async (c) => {
    const b = await body(c, 'ManagedSitePublish'),
      r = await requireRepo(c, 'admin'),
      actor = c.get('actor').id
    checkAudience(r, b.visibility)
    if (b.visibility === 'public' && b.public_consent !== true)
      throw invalid(
        'Confirm that anyone on the internet may read these published pages and their future updates.',
      )
    if (b.visibility === 'public' && (!b.expected_head || !b.plan_digest))
      throw invalid('Preview the current public site and confirm its exact publication plan.')
    const newId = id(),
      version = id()
    await sql(
      c.env.DB,
      `INSERT OR IGNORE INTO managed_site(workspace_id,repository_id,generation,id,version)
      SELECT ?,?,?,?,? WHERE EXISTS(${authority})`,
      ...identity(r),
      newId,
      version,
      ...identity(r),
      actor,
      b.visibility,
    ).run()
    let s = await slot(c.env, r)
    if (!s) throw stale()
    if (s.published_at && s.visibility === 'public' && b.visibility === 'private') {
      const next = id()
      if (!(await makePrivate(c.env, s, actor, next)).meta.changes) throw stale()
      s = { ...s, visibility: 'private', version: next, dirty: 1 }
    }
    return c.json(
      result(
        c.env,
        await publish(c.env, r, actor, s, b.visibility, b.expected_head, undefined, b.plan_digest),
      ),
    )
  })
  app.delete(rr + '/site', async (c) => {
    const r = await requireRepo(c, 'admin'),
      actor = c.get('actor').id,
      s = await slot(c.env, r)
    if (s) {
      const next = id()
      const [change] = await c.env.DB.batch([
        sql(
          c.env.DB,
          `UPDATE managed_site SET id=?,version=?,actor_id=NULL,visibility='private',head_sha=NULL,published_at=NULL,
          page_count=0,bundle_json=NULL,scope_json=NULL,plan_digest=NULL,dirty=0,retry_at=0 WHERE id=? AND version=?
          AND EXISTS(${liveAuthority(true)})`,
          next,
          id(),
          s.id,
          s.version,
          ...identity(r),
          actor,
          'private',
        ),
        sql(
          c.env.DB,
          `INSERT INTO audit(id,workspace_id,actor_id,action,resource_id,at) SELECT ?,?,?,'site.unpublished',?,?
          WHERE EXISTS(SELECT 1 FROM managed_site WHERE id=? AND published_at IS NULL)`,
          id(),
          r.workspace_id,
          actor,
          s.id,
          now(),
          next,
        ),
      ])
      if (!change.meta.changes) throw stale()
    }
    return c.body(null, 204)
  })
  app.get('/sites/:siteId', serve)
  app.get('/sites/:siteId/*', serve)
  app.all('/sites/*', (c) => {
    siteHeaders(c)
    return siteMessage(c)
  })
}
