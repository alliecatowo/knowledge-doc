import {
  inScope,
  planBootstrap,
  POLICY_PATHS,
  siteConfiguration,
  type Snapshot,
} from '@doc-maintain/engine'
import { boundedBlob, documentationTree, type DocumentationEntry } from './documentation'
import type { Git } from './github'
import { orderSitePages, renderSiteBundle } from './site-renderer'
import { digest, Fault, type Bindings, type Repository } from './types'

export type SiteScope = { source: 'guides' | 'starter'; paths: string[]; starterPolicy?: string }
const pageCap = 16
const byteLength = (text: string) => new TextEncoder().encode(text).length
const unsupported = (message: string) => new Fault(422, 'UNSUPPORTED_SCOPE', message)
const visible = (path: string) => !path.split('/').some((segment) => segment.startsWith('.'))
const readme = (path: string) => /^readme\.md$/i.test(path)

export async function buildSite(
  env: Bindings,
  repo: Repository,
  git: Git,
  expected?: string,
  previous?: SiteScope,
  publicSite = false,
) {
  const { root, sha, policy, entries, files, allPages, policyBytes } = await documentationTree(
    env,
    repo,
    expected,
    git,
  )
  if (policy.enabled === false)
    throw unsupported('The repository policy has disabled documentation maintenance.')
  if (entries.length > 50000)
    throw unsupported('The repository inventory exceeds the managed hosting limit.')
  const allowed = previous ? new Set(previous.paths) : null
  const siteRoots = files.flatMap((entry) => {
    const marker = siteConfiguration(entry.path)
    return marker ? [marker] : []
  })
  const explicitIncludes = policy.docs.include.filter((glob) =>
    glob.split('/').some((segment) => segment.replace(/\.mdx?$/i, '').replace(/[*?]/g, '').length > 0),
  )
  const wiki = allPages.some((entry) => /^home\.md$/i.test(entry.path))
  const markdown = allPages.filter(
    (entry) => /\.md$/i.test(entry.path) && visible(entry.path) && (!allowed || allowed.has(entry.path)),
  )
  const guides = markdown
    .filter(
      ({ path }) =>
        (explicitIncludes.length > 0 && inScope(path, { include: explicitIncludes })) ||
        readme(path) ||
        /^index\.md$/i.test(path) ||
        /^(?:docs|documentation|handbook|wiki|guides?)\//i.test(path) ||
        (wiki && !path.includes('/')) ||
        siteRoots.some(({ root, format }) =>
          root
            ? path.startsWith(root + '/')
            : format === 'vitepress' || !path.includes('/') || /^(?:content|source)\//.test(path),
        ),
    )
    .sort(orderSitePages)
  const fileBytes = Math.min(65536, policy.limits?.max_file_bytes ?? 65536)
  const byteLimit = Math.min(384 * 1024, policy.limits?.max_fetched_bytes ?? 384 * 1024)
  // The selected paths are the scope a public owner approved for future rebuilds.
  // A missing/removed guide never changes a public guide site into a source-derived starter.
  const starter = previous ? previous.source === 'starter' : !guides.length
  const policyFile = starter ? files.find((entry) => POLICY_PATHS.includes(entry.path)) : undefined
  const starterPolicy = starter
    ? await digest(JSON.stringify([policyFile?.path ?? null, policy.bootstrap ?? null]))
    : undefined
  if (previous && previous.starterPolicy !== starterPolicy)
    throw unsupported(
      'The starter configuration has changed. Review the updated sources before publishing publicly.',
    )
  const fileLimit = Math.min(
    pageCap - (policyFile ? 1 : 0),
    policy.limits?.max_candidate_files ?? pageCap,
  )
  let candidates = guides
  if (starter) {
    candidates = files
      .filter(
        ({ path }) =>
          visible(path) &&
          inScope(path, policy.source) &&
          (!allowed || allowed.has(path)) &&
          /(?:^|\/)package\.json$|\.(?:[cm]?[jt]sx?|py|graphql|gql)$/i.test(path),
      )
      .sort((a, b) =>
        a.path === 'package.json'
          ? -1
          : b.path === 'package.json'
            ? 1
            : Number(b.path.startsWith('src/')) - Number(a.path.startsWith('src/')) || (a.path<b.path?-1:a.path>b.path?1:0),
      )
  }
  let usedBytes = policyBytes
  const selected: DocumentationEntry[] = []
  for (const entry of candidates) {
    if (selected.length >= fileLimit) break
    if (
      !Number.isSafeInteger(entry.size) ||
      entry.size <= 0 ||
      entry.size > fileBytes ||
      entry.size + usedBytes > byteLimit
    )
      continue
    usedBytes += entry.size
    selected.push(entry)
  }
  if (!selected.length)
    throw unsupported(
      'No eligible Markdown guides or supported source files fit the repository policy and hosting limits.',
    )
  const sources = await Promise.all(
    selected.map(async (entry) => ({
      path: entry.path,
      text: await boundedBlob(git, root, entry, fileBytes),
      blobId: entry.sha,
    })),
  )
  const publicText = starter
    ? [...sources.map((file) => file.text), JSON.stringify(policy.bootstrap ?? {})]
    : sources.map((file) => file.text)
  if (
    publicSite &&
    publicText.some((text) =>
      /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{30,}|sk_(?:live|test)_[a-zA-Z0-9]{16,}|sk-(?:proj|svcacct|ant)-[a-zA-Z0-9_-]{12,}|AKIA[A-Z0-9]{16})\b/i.test(
        text,
      ),
    )
  )
    throw unsupported(
      'A selected file contains a possible credential. Remove it from the public scope before publishing.',
    )
  let pages = sources.map(({ path, text }) => ({ path, text }))
  if (starter) {
    const snapshot: Snapshot = {
      origin: 'commit',
      sha,
      paths: files.map((entry) => entry.path),
      opaquePaths: entries
        .filter(
          (entry) =>
            entry.type !== 'tree' &&
            !(entry.type === 'blob' && ['100644', '100755'].includes(entry.mode)),
        )
        .map((entry) => entry.path),
      pathsComplete: true,
      files: sources,
    }
    try {
      pages = planBootstrap(snapshot, policy).files.filter((file) => file.path.endsWith('.md'))
    } catch {
      throw unsupported(
        'A starter could not be generated from the allowed source. Add a Markdown guide under docs/ or adjust the repository policy.',
      )
    }
  }
  let bundle: ReturnType<typeof renderSiteBundle>
  try {
    bundle = renderSiteBundle(repo.full_name.split('/').at(-1)!, pages, {
      paths: files.map((entry) => entry.path),
      generated: starter,
    })
  } catch {
    throw unsupported(
      'A selected page cannot be rendered as bounded, static Markdown. Adjust the documentation scope and try again.',
    )
  }
  const json = JSON.stringify(bundle)
  if (!bundle.pages.length || bundle.pages.length > pageCap || byteLength(json) > 768 * 1024)
    throw unsupported(
      'The rendered site exceeds the managed hosting limit. Narrow the documentation scope in the repository policy.',
    )
  const paths = pages.map((page) => page.path),
    scope: SiteScope = {
      source: starter ? 'starter' : 'guides',
      paths: selected.map((entry) => entry.path),
      ...(starterPolicy ? { starterPolicy } : {}),
    }
  const sourcePaths = starter ? [...scope.paths, ...(policyFile ? [policyFile.path] : [])] : []
  const planDigest = await digest(
    JSON.stringify([repo.workspace_id, repo.id, repo.generation, sha, scope, paths, await digest(json)]),
  )
  return {
    sha,
    json,
    pageCount: bundle.pages.length,
    scope,
    preview: { head_sha: sha, paths, source_paths: sourcePaths, plan_digest: planDigest },
  }
}
