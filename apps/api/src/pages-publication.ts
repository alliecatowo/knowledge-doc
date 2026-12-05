import type { Hono } from 'hono'
import { safePath, secretOrVendor } from '@doc-maintain/engine'
import { requireRepo } from './access'
import { ghRepoPath, pagesPublisher, type Git } from './github'
import { body } from './input'
import { findProposal } from './runs'
import { headSha } from './snapshot'
import { denied, digest, Fault, id, now, sql, stale, type Ctx, type Repository, type Service } from './types'
import { rr } from './workspaces'

const branch = 'gh-pages'
const oid = /^[a-f0-9]{40}$/
const scope = ['Pages write', 'Administration write', 'Contents read']
const disclosure =
  'GitHub will publish every file at the root of gh-pages and automatically publish future pushes to this branch. Anyone on the internet can read the site. Public repositories can use GitHub Pages on GitHub Free. GitHub usage limits and your hosting plan apply. No workflow file will be changed.'
const manual = (message: string) => ({
  ready: false,
  requires_extra_permissions: scope,
  public_url: null,
  instructions: [
    message,
    'Review your hosting plan, source branch, visibility and build settings in GitHub repository Settings → Pages.',
  ],
})
type Entry = { path: string; mode: string; type: string; sha: string; size?: number }
export function publicationFiles(tree: { truncated: boolean; tree: Entry[] }) {
  if (tree.truncated !== false || !Array.isArray(tree.tree) || tree.tree.length > 300) return
  const files = tree.tree.filter((e) => e.type !== 'tree')
  if (
    !files.length ||
    files.length > 200 ||
    !files.some((e) => e.path === '.nojekyll' && e.size === 0) ||
    !files.some((e) => e.path === 'index.html' && (e.size ?? 0) > 0 && e.size! <= 256000)
  )
    return
  for (const e of files) {
    if (
      e.type !== 'blob' ||
      e.mode !== '100644' ||
      !oid.test(e.sha) ||
      !Number.isSafeInteger(e.size) ||
      !safePath(e.path) ||
      secretOrVendor(e.path) ||
      (e.path !== '.nojekyll' &&
        (e.path.split('/').some((p) => p.startsWith('.')) ||
          !/\.(?:html?|css|js|mjs|json|xml|txt|svg|png|jpe?g|gif|webp|ico|woff2?)$/i.test(e.path)))
    )
      return
  }
  return files.map(({ path, sha }) => ({ path, sha })).sort((a, b) => a.path.localeCompare(b.path))
}
export function canonicalSite(name: string) {
  const match = /^([a-z0-9-]+)\/([a-z0-9_.-]+)$/i.exec(name)
  if (!match || ['.', '..'].includes(match[2])) throw denied()
  const host = match[1].toLowerCase() + '.github.io'
  return 'https://' + host + '/' + (match[2].toLowerCase() === host ? '' : match[2] + '/')
}
type Receipt = {
  generation: number
  proposal_id: string
  plan_digest: string
  installation_id: string
  commit_sha: string
  index_sha: string
}
async function currentPublicRepository(git: Git, r: Repository) {
  const remote = await git<{
    id: number
    full_name: string
    visibility: string
    has_pages: boolean
    default_branch: string
  }>('/repositories/' + r.github_repo_id)
  if (
    String(remote.id) !== r.github_repo_id ||
    remote.full_name !== r.full_name ||
    remote.visibility !== 'public' ||
    remote.default_branch !== r.default_branch ||
    typeof remote.has_pages !== 'boolean'
  )
    throw stale()
  return remote
}

async function verifiedSite(git: Git, root: string, repo: Repository, receipt: Receipt) {
  const url = canonicalSite(repo.full_name)
  const site = await git<{
    html_url: string
    public: boolean
    cname: string | null
    source?: { branch: string; path: string }
  }>(root + '/pages')
  if (
    !site.public ||
    site.cname ||
    site.source?.branch !== branch ||
    site.source.path !== '/' ||
    site.html_url !== url
  )
    return manual('The Pages configuration differs from the approved public site.')
  const build = await git<{ status: string; commit: string }>(root + '/pages/builds/latest').catch(
    (error) => {
      if (error instanceof Fault && error.code === 'NOT_FOUND') return null
      throw error
    },
  )
  if (!build || build.commit !== receipt.commit_sha || build.status !== 'built')
    return manual(
      'GitHub has not reported a successful build of the approved commit. Check the Pages deployment log.',
    )
  if (!(await currentPublicRepository(git, repo)).has_pages) throw stale()
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10000) })
  if (!response.ok || !response.body)
    return manual('The approved public URL has not served the site yet.')
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.length
    if (size > 256000) {
      await reader.cancel()
      return manual('The deployed index differs from the approved file.')
    }
    chunks.push(value)
  }
  const prefix = new TextEncoder().encode('blob ' + size + '\0'),
    bytes = new Uint8Array(prefix.length + size)
  bytes.set(prefix)
  let offset = prefix.length
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', bytes)), (v) =>
    v.toString(16).padStart(2, '0'),
  ).join('')
  return sha === receipt.index_sha
    ? {
        ready: true,
        requires_extra_permissions: scope,
        public_url: url,
        instructions: [
          'GitHub built the approved commit. The public URL serves its reviewed index.html.',
        ],
      }
    : manual('The public URL has not served the approved index.html yet.')
}

async function inspect(c: Ctx, b: any) {
  const r = await requireRepo(c, 'admin'),
    p = await findProposal(c.env, r, b.proposal_id)
  if (p.mode !== 'bootstrap' || p.proposal_digest !== b.proposal_digest) throw stale()
  if (b.visibility !== 'public' || r.visibility !== 'public')
    return {
      report: manual(
        'For private repositories or restricted audiences, configure access directly on GitHub.',
      ),
    }
  if (
    r.workspace_role !== 'owner' ||
    c.env.WRITES_ENABLED !== 'true' ||
    !c.env.PAGES_PUBLISHER_APP_ID ||
    !c.env.PAGES_PUBLISHER_PRIVATE_KEY ||
    c.env.PAGES_PUBLISHER_APP_ID === c.env.GITHUB_APP_ID
  )
    return {
      report: manual(
        'Assisted publication requires a workspace owner and a separately installed Pages publisher.',
      ),
    }
  if (r.state === 'paused')
    return { report: manual('Resume this repository before authorizing a site publication.') }
  if (p.status !== 'merged')
    return {
      report: manual(
        'Merge the scaffold pull request and prepare the built static files on a dedicated gh-pages branch.',
      ),
    }
  const { git, installation } = await pagesPublisher(c.env, r.github_repo_id, r.full_name)
  const root = ghRepoPath(r.full_name)
  const remote = await currentPublicRepository(git, r)
  if (remote.default_branch === branch)
    return { report: manual('Prepare a dedicated deployment branch separate from the default branch.') }
  const receipt = await sql(
    c.env.DB,
    'SELECT * FROM pages_publication WHERE workspace_id=? AND repository_id=? AND generation=?',
    r.workspace_id,
    r.id,
    r.generation,
  ).first<Receipt>()
  if (receipt) {
    if (receipt.installation_id !== installation || receipt.proposal_id !== p.id)
      return {
        report: manual(
          'Another publication approval already exists for this repository. Review it in GitHub.',
        ),
      }
    return {
      report: remote.has_pages
        ? await verifiedSite(git, root, r, receipt)
        : manual(
            'An earlier request may still be processing. Check GitHub Pages settings before changing publication.',
          ),
    }
  }
  if (remote.has_pages)
    return {
      report: manual(
        'This repository already has a Pages site. Its existing configuration is managed on GitHub.',
      ),
    }
  const sha = await headSha(git, r.full_name, branch)
  const commit = await git<{ sha: string; tree: { sha: string } }>(root + '/git/commits/' + sha)
  if (commit.sha !== sha || !oid.test(commit.tree.sha)) throw stale()
  const files = publicationFiles(await git(root + '/git/trees/' + commit.tree.sha + '?recursive=1'))
  if (!files)
    return {
      report: manual(
        'Provide a prebuilt static site containing index.html and an empty .nojekyll on gh-pages. Custom domains, hidden files, symlinks and oversized sites require manual setup.',
      ),
    }
  const url = canonicalSite(r.full_name)
  const plan = await digest(
    JSON.stringify([
      disclosure,
      r.workspace_id,
      r.id,
      r.generation,
      r.github_repo_id,
      r.full_name,
      r.default_branch,
      installation,
      p.id,
      p.proposal_digest,
      sha,
      files,
      url,
    ]),
  )
  const report = {
    ready: true,
    requires_extra_permissions: scope,
    public_url: null,
    instructions: [disclosure],
    plan: { digest: plan, repository: r.full_name, commit: sha, files: files.map((e) => e.path), url },
  }
  return {
    report,
    operation: {
      r,
      p,
      sha,
      installation,
      root,
      plan,
      index: files.find((e) => e.path === 'index.html')!.sha,
    },
  }
}

export function registerPages(app: Hono<Service>) {
  app.post(rr + '/publishing/readiness', async (c) => {
    const b = await body(c, 'PublishingDecision')
    try {
      return c.json((await inspect(c, b)).report)
    } catch (e) {
      // Missing companion installations and source branches have the same GitHub 404.
      if (e instanceof Fault && e.code === 'NOT_FOUND') {
        const repo = await requireRepo(c, 'admin')
        await findProposal(c.env, repo, b.proposal_id)
        return c.json(
          manual(
            'Check that the companion App is installed for this repository and that the gh-pages branch exists.',
          ),
        )
      }
      throw e
    }
  })
  app.post(rr + '/publishing/pages', async (c) => {
    const b = await body(c, 'PagesPublishApproval')
    const { operation } = await inspect(c, b)
    if (!operation || operation.plan !== b.plan_digest || b.confirm_repository !== operation.r.full_name)
      throw stale()
    const { r, p, sha, index, installation, root, plan } = operation
    const writer = await pagesPublisher(c.env, r.github_repo_id, r.full_name, true)
    if (writer.installation !== installation) throw stale()
    const fresh = await requireRepo(c, 'admin')
    if (
      fresh.state === 'paused' ||
      fresh.workspace_role !== 'owner' ||
      fresh.visibility !== 'public' ||
      fresh.generation !== r.generation ||
      fresh.full_name !== r.full_name ||
      fresh.default_branch !== r.default_branch ||
      (await headSha(writer.git, r.full_name, branch)) !== sha
    )
      throw stale()
    const actor = c.get('actor').id
    const authority = `SELECT 1 FROM repository r JOIN workspace w ON w.id=r.workspace_id
      JOIN installation i ON i.workspace_id=w.id AND i.id=r.installation_id
      JOIN membership m ON m.workspace_id=w.id JOIN repo_grant g ON (g.repository_id,g.workspace_id,g.user_id)=(r.id,w.id,m.user_id)
      WHERE r.workspace_id=? AND r.id=? AND r.generation=? AND w.status='active' AND i.state='active'
      AND r.state IN ('active','preview') AND m.user_id=? AND m.status='active' AND m.role='owner' AND g.role='admin'
      AND NOT EXISTS (SELECT 1 FROM deletion_tombstone WHERE workspace_id=w.id)`
    const authorityArgs = [r.workspace_id, r.id, r.generation, actor]
    const claimed = await sql(
      c.env.DB,
      `INSERT OR IGNORE INTO pages_publication
      (workspace_id,repository_id,generation,proposal_id,plan_digest,installation_id,actor_id,commit_sha,index_sha,created_at)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(${authority})`,
      r.workspace_id,
      r.id,
      r.generation,
      p.id,
      plan,
      installation,
      actor,
      sha,
      index,
      now(),
      ...authorityArgs,
    ).run()
    if (!claimed.meta.changes) throw stale()
    // Every failure in this block precedes dispatch. Retire only this attempt's claim.
    try {
      if ((await currentPublicRepository(writer.git, r)).has_pages) throw stale()
      const approved = await sql(c.env.DB,`INSERT INTO audit(id,workspace_id,actor_id,action,resource_id,at)
        SELECT ?,?,?, 'pages.publication_approved',?,? WHERE EXISTS(${authority})
        AND EXISTS(SELECT 1 FROM pages_publication WHERE workspace_id=? AND repository_id=? AND generation=? AND plan_digest=?)`,
        id(), r.workspace_id, actor, p.id, now(), ...authorityArgs, r.workspace_id, r.id, r.generation, plan).run()
      if (!approved.meta.changes) throw stale()
    } catch (error) {
      await sql(c.env.DB,
        'DELETE FROM pages_publication WHERE workspace_id=? AND repository_id=? AND generation=? AND plan_digest=?',
        r.workspace_id, r.id, r.generation, plan).run()
      throw error
    }
    await writer.git(root + '/pages', 'POST', { build_type: 'legacy', source: { branch, path: '/' } })
    return c.json(
      manual(
        'GitHub accepted the Pages setup. Check publication requirements again to verify the build and public URL.',
      ),
      202,
    )
  })
}
