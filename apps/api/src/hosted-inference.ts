import { focusedPageContext } from './focused-page-context'
import { pageNavigationEdges, type NavigationCoverage } from './hosted-navigation'
import { initialDisposition, receiptDispositions, type ReviewDisposition } from './review-dispositions'
import { allowPolicy, hostedEnabled as enabled, repositoryReviewDefaults, updateReviewDefaults, verifyReviewDefaults } from './review-defaults'
import { page, slicePage } from './pagination'
import { draftDisclosure, draftPolicy, draftQualification, queueScheduledDraft } from './scheduled-drafts'
import type { Hono } from 'hono'
import { authorizeRepo, requireMember, requireRepo } from './access'
import { repositoryClient } from './github'
import {
  hostedContext,
  hostedDisclosure,
  InvalidReviewOutput,
  hostedModels,
  presentFinding,
  readerTasks,
  runHostedReview,
  type ReaderTask,
  type HostedFinding,
  type HostedModel,
} from './hosted-model'
import {
  nativeModel,
  nativeModels,
  nativeMax,
  nativeDisclosureHash,
  nativeGeneration,
  readerCredential,
  readerKey,
  registerReaderCredentials,
  requireNative,
  nativeReviewRoute,
  type NativeModel,
} from './reader-providers'
import { readBudget, reserveUsage, settleUsage } from './metering'
import { prepareReview } from './review-preparation'
import { body } from './input'
import { currentAssessment, findRun, getArtifact, preparationPrefix } from './runs'
import { headSha, snapshots } from './snapshot'
import {
  audit,
  denied,
  digest,
  Fault,
  id,
  invalid,
  key,
  now,
  revision,
  sql,
  stale,
  unavailable,
  type Bindings,
  type Ctx,
  type Repository,
  type Run,
  type Service,
} from './types'
import { policyDigest, safePath, secretOrVendor } from '@doc-maintain/engine'

const route = '/api/v1/workspaces/:workspaceId/repos/:repoId/inference/hosted'
const requireEnabled = (env: Bindings) => {
  if (!enabled(env)) throw unavailable('Hosted AI review is unavailable on this deployment.')
}
const uuid = /^[0-9a-f-]{36}$/i
const hash = /^[a-f0-9]{64}$/
const conflict = () =>
  new Fault(
    409,
    'CONFLICT',
    'This review is processing or its outcome is uncertain. Check the repository before trying another review.',
  )
type Provider = 'cloudflare' | NativeModel['id']
type ModelId = NativeModel['id'] | HostedModel['id']
type Receipt = {
  page_path: string | null
  page_patch_allowed: number | null
  expires_at: number
  navigation_assessed: number | null
  navigation_total: number | null
  dispositions_json?: string
  provider: Provider
  cost_micro_usd: number
  reader_task: ReaderTask
  id: string
  run_id: string
  head_sha: string
  model_id: ModelId
  state: string
  created_at: string
  findings_json: string | null
  request_key: string
  context_digest: string
  disclosure_digest: string
}
export type HostedReview = {
  page_path?: string
  navigation_coverage?: NavigationCoverage
  provider: Provider
  billing_mode: 'included' | 'byok'
  cost_micro_usd: number
  reader_task: ReaderTask
  id: string
  run_id: string
  head_sha: string
  model_id: ModelId
  status: 'completed'
  created_at: string
  units: number
  findings: (ReturnType<typeof presentFinding> & {disposition: ReviewDisposition})[]
}
function presentReviewFindings(findings: HostedFinding[], decisions: Record<string, ReviewDisposition> = {}, allowPatches = true): HostedReview['findings'] {
  return findings.flatMap(finding => {
    const result = presentFinding(finding)
    if (!result) return []
    const disposition = Object.hasOwn(decisions, finding.id) ? decisions[finding.id] : initialDisposition
    return [{...result, disposition, can_prepare_patch: allowPatches && result.can_prepare_patch && disposition.status === 'open'}]
  })
}
function reviewFields(row: Receipt): HostedReview {
  if (row.provider === 'cloudflare' && ['failed','uncertain'].includes(row.state))
    throw new Fault(503, 'REVIEW_UNDELIVERED', 'This attempt did not return a verified review. It used no included credit. Gather fresh passages to try again.')
  if (row.state !== 'completed' || !row.findings_json) throw conflict()
  const decisions = JSON.parse(row.dispositions_json ?? '{}') as Record<string,ReviewDisposition>
  return {
    ...(row.navigation_assessed != null && row.navigation_total != null ? {navigation_coverage:{assessed:row.navigation_assessed,total:row.navigation_total}} : {}),
    ...(row.page_path ? {page_path:row.page_path} : {}),
    provider: row.provider,
    cost_micro_usd: row.cost_micro_usd,
    billing_mode: row.provider === 'cloudflare' ? 'included' : 'byok',
    id: row.id,
    reader_task: row.reader_task,
    run_id: row.run_id,
    head_sha: row.head_sha,
    model_id: row.model_id,
    status: 'completed',
    created_at: row.created_at,
    units: row.provider === 'cloudflare' ? 1 : 0,
    findings: presentReviewFindings(JSON.parse(row.findings_json), decisions, !row.page_path || row.page_patch_allowed===1),
  }
}
export type ReviewPosition = {created_at:string; id:string}
const reviewPageSize = 12

// Callers must already hold current repository read access. Join the immutable run and both tenant keys.
export async function retainedInboxReviews(
  env: Bindings,
  repo: Repository,
  runId?: string,
  reviewId?: string,
  page?: {before?:ReviewPosition},
) {
  const before = page?.before
  const current = Date.now()
  const result = await sql(
    env.DB,
    `SELECT h.*,${receiptDispositions} AS dispositions_json,min(h.expires_at,r.expires_at) AS source_expires FROM hosted_review h JOIN run r ON
    (h.workspace_id,h.repository_id,h.run_id)=(r.workspace_id,r.repository_id,r.id)
    JOIN repository live ON (live.workspace_id,live.id,live.generation)=(h.workspace_id,h.repository_id,h.generation)
    WHERE h.workspace_id=? AND h.repository_id=? AND h.generation=? AND h.head_sha=? AND h.policy_digest=?
    AND live.source_sha=h.head_sha AND live.policy_digest=h.policy_digest AND live.state NOT IN ('revoked','deleting')
    AND h.state='completed' AND h.findings_json IS NOT NULL AND h.expires_at>? AND r.expires_at>? AND r.generation=h.generation
    AND r.artifact_key IS NOT NULL AND (? IS NULL OR h.run_id=?) AND (? IS NULL OR h.id=?)
    ${before ? "AND (h.created_at,h.id)<(?,?)" : ""}
    ORDER BY h.created_at DESC,h.id DESC LIMIT ?`,
    repo.workspace_id,
    repo.id,
    repo.generation,
    repo.source_sha,
    repo.policy_digest,
    current,
    current,
    runId ?? null,
    runId ?? null,
    reviewId ?? null,
    reviewId ?? null,
    ...(before ? [before.created_at, before.id] : []),
    page ? reviewPageSize+1 : reviewPageSize,
  ).all<Receipt & {source_expires: number}>()
  const retained = result.results.slice(0, reviewPageSize)
  const last = retained.at(-1)
  const next = result.results.length > reviewPageSize && last ? {created_at:last.created_at, id:last.id} : null
  return {
    reviews: retained.map(reviewFields),
    expires: retained.length ? Math.min(...retained.map(row => row.source_expires)) : null,
    sourceExpiry: new Map(retained.map(row=>[row.id,row.source_expires])),
    next,
  }
}
export async function hostedInboxReviews(env: Bindings, repo: Repository, runId?: string): Promise<HostedReview[]> {
  return (await retainedInboxReviews(env, repo, runId)).reviews
}
export function reviewHistoryCutoff(time: number) {
  return new Date(time - 31 * 86400000).toISOString()
}
async function planId(env: Bindings, ws: string) {
  return (
    (await sql(
      env.DB,
      "SELECT plan_id FROM billing_projection WHERE workspace_id=? AND status IN ('active','trialing')",
      ws,
    ).first<string>('plan_id')) ?? 'free'
  )
}
function readerTask(value: unknown): ReaderTask {
  if (value === undefined) return 'guide'
  const selected = readerTasks.find((t) => t === value)
  if (!selected) throw invalid('Choose one of the available reader tasks.')
  return selected
}
type PageScope = { path:string; revision?:string }

function selectedPage(path:unknown, revision:unknown):PageScope | undefined {
  if (path === undefined && revision === undefined) return
  if (typeof path !== 'string' || !safePath(path) || path.length > 190 || secretOrVendor(path) || !/\.mdx?$/i.test(path))
    throw invalid('Choose a repository-relative Markdown or MDX page.')
  if (revision !== undefined && (typeof revision !== 'string' || !/^[a-f0-9]{40}$/.test(revision)))
    throw invalid('Choose a page at a valid repository revision.')
  return {path, revision}
}

async function preview(env: Bindings, r: Repository, runId: string, task: ReaderTask, native?: NativeModel, indexed = false, scope?: PageScope) {
  if (!uuid.test(runId)) throw invalid('Select a current repository assessment.')
  const run = await findRun(env, r, runId),
    artifact = await getArtifact(env, run)
  const head = artifact.report.head_sha
  if (
    run.mode !== 'check' ||
    !head ||
    r.source_sha !== head ||
    (scope?.revision !== undefined && scope.revision !== head) ||
    artifact.policyComparisonOnly ||
    artifact.report.policy_digest !== r.policy_digest ||
    !['succeeded', 'incomplete'].includes(run.status)
  )
    throw stale()
  allowPolicy(artifact.policy, undefined, native)
  if (indexed && artifact.policy.inference?.repository_index === false)
    throw invalid('The committed inference.repository_index policy disables repository indexing.')
  const git = await repositoryClient(env, r.installation_id, r.github_repo_id)
  if ((await headSha(git, r.full_name, r.default_branch)) !== head) throw stale()
  let context = artifact.hostedContext
  if (scope) {
    context = await focusedPageContext(env, r, run, artifact.policy, scope.path, indexed, git, artifact.hostedContext, task)
  } else if (!context || indexed) {
    // Assessments made before this release have no excerpt cache. Read the same committed objects.
    const snapshot = await snapshots(git, r.full_name, head, undefined, !run.request_key.startsWith('push/'))
    if (snapshot.policyChanged || (await policyDigest(snapshot.policy)) !== r.policy_digest) throw stale()
    context = hostedContext(snapshot.head, snapshot.base, snapshot.policy, indexed)
  }
  const context_digest = await digest(
    JSON.stringify([
      'hosted-context-v1',
      r.workspace_id,
      r.id,
      run.id,
      head,
      r.policy_digest,
      native?.id ?? 'cloudflare',
      task,
      ...(scope ? [{page_path:scope.path, index_repository:indexed}] : []),
      context,
    ]),
  )
  const graph = context.graph ?? []
  if (scope && !context.excerpts.some(ref=>ref.kind==='documentation' && ref.path===scope.path))
    throw invalid('No eligible committed passages were found on the selected page.')
  const reviewGraph = scope && task==='navigation' ? pageNavigationEdges(context.excerpts,graph,scope.path) : graph
  const hasLinks = reviewGraph.some(edge=>edge.relation==='links')
  const limitations = task === 'navigation' && !hasLinks
    ? [...context.limitations, scope ? 'No outgoing link from the selected page to another supplied guide could be verified.' :
      'No link between two guide passages could be verified in this selection.']
    : context.limitations
  return {
    run,
    policy: artifact.policy,
    data: { reader_task: task, run_id: run.id, head_sha: head, context_digest, excerpts: context.excerpts, limitations,
      ...(scope ? {page_path:scope.path} : {}),
      ...(scope && task==='navigation' ? {can_review_navigation:hasLinks} : {}) },
    hasLinks, graph: reviewGraph,
    allowPagePatch: artifact.report.completed === true && artifact.policy.enabled !== false && artifact.policy.pull_requests?.maintenance !== false,
  }
}
async function prior(
  env: Bindings,
  r: Repository,
  run: string,
  model: string,
  context: string,
  request: string,
) {
  const cols = `SELECT h.*,${receiptDispositions} AS dispositions_json FROM hosted_review h WHERE workspace_id=? AND repository_id=?`
  const exact = await sql(env.DB, cols + ' AND request_key=?', r.workspace_id, r.id, request).first<Receipt>()
  if (exact && (exact.run_id !== run || exact.model_id !== model || exact.context_digest !== context))
    throw new Fault(409, 'CONFLICT', 'This request key already identifies a different review.')
  const found =
    exact ??
    (await sql(
      env.DB,
      cols + ' AND run_id=? AND model_id=? AND context_digest=?',
      r.workspace_id,
      r.id,
      run,
      model,
      context,
    ).first<Receipt>())
  if (found && found.expires_at <= Date.now()) throw stale()
  return found ? reviewFields(found) : null
}
async function requireReviewableRepo(c: Ctx) {
  const r = await requireRepo(c, 'admin')
  if (r.state !== 'active' && r.state !== 'preview')
    throw new Fault(409, 'CONFLICT', 'Resume this repository before starting a review.')
  return r
}
async function review(c: Ctx, native?: NativeModel) {
  const r = await requireReviewableRepo(c),
    request = key(c),
    body = await c.req.json<any>().catch(() => null)
  const response = await performReview(c.env, r, c.get('actor').id, request, body, native)
  return c.json(response.review, response.status)
}
async function performReview(
  env: Bindings,
  r: Repository,
  actor: string,
  request: string,
  b: any,
  native?: NativeModel,
  grant?: ScheduleGrant,
) {
  if (native) requireNative(env)
  else requireEnabled(env)
  const disclosureDigest = native ? await nativeDisclosureHash(native) : await digest(hostedDisclosure)
  const fields = [
    'consent',
    'run_id',
    'context_digest',
    'disclosure_digest',
    'reader_task',
    'defaults_revision',
    ...(grant ? [] : ['page_path','page_revision']),
    ...(native ? ['credential_id', 'credential_revision', 'max_cost_micro_usd'] : ['model_id', 'index_repository']),
  ]
  if (
    !b ||
    Object.keys(b).some((k) => !fields.includes(k)) ||
    b.consent !== true ||
    typeof b.run_id !== 'string' ||
    !uuid.test(b.run_id) ||
    typeof b.context_digest !== 'string' ||
    !hash.test(b.context_digest) ||
    b.disclosure_digest !== disclosureDigest
  )
    throw invalid(
      'Preview the current excerpts and approve the displayed disclosure before running a review.',
    )
  if (b.index_repository !== undefined && (b.index_repository !== true || native || grant)) throw invalid('Repository indexing requires an interactive hosted review.')
  const hosted = hostedModels.find((m) => m.id === b.model_id)
  if (!native && !hosted) throw invalid('Select an available hosted model.')
  const modelId = native?.id ?? hosted!.id,
    provider = native?.id ?? 'cloudflare'
  const maxCost = native ? nativeMax(native) : 0
  if (
    native &&
    (!Number.isSafeInteger(b.max_cost_micro_usd) ||
      b.max_cost_micro_usd < maxCost ||
      !uuid.test(b.credential_id ?? '') ||
      !Number.isSafeInteger(b.credential_revision))
  )
    throw invalid('Approve the disclosed operation cap and current credential.')
  const scope = selectedPage(b.page_path, b.page_revision)
  const { run, policy, data, graph, hasLinks, allowPagePatch } = await preview(env, r, b.run_id, readerTask(b.reader_task), native, b.index_repository === true, scope)
  allowPolicy(policy, hosted, native, b.credential_id)
  if (b.defaults_revision !== undefined)
    await verifyReviewDefaults(env, r, policy, b.defaults_revision, modelId, b.index_repository === true)
  if (native) {
    const k = await readerCredential(env, r, native)
    if (!k || k.id !== b.credential_id || k.revision !== b.credential_revision) throw stale()
  }
  if (
    grant &&
    (!run.scheduled_ai_grant ||
      run.scheduled_ai_grant !== grant.id ||
      run.status !== 'succeeded' ||
      !run.writer_until ||
      run.writer_until <= Date.now() ||
      policy.inference?.enabled !== true ||
      !run.request_key.startsWith('scheduled/'))
  )
    throw stale()
  if (b.context_digest !== data.context_digest) throw stale()
  if (scope && data.reader_task === 'navigation' && !hasLinks)
    throw invalid('No outgoing link from this page to another supplied guide could be verified. Choose a different reader task.')
  if (hosted?.paid && (await planId(env, r.workspace_id)) === 'free')
    throw new Fault(403, 'PLAN_REQUIRED', 'This model requires a paid workspace plan.')
  if (!data.excerpts.some((e) => e.kind === 'documentation'))
    throw invalid('There are no eligible committed guide excerpts in this assessment.')
  const cached = await prior(env, r, run.id, modelId, data.context_digest, request)
  if (cached) return { review: cached, status: 200 as const }
  const reviewId = id(),
    time = now(),
    day = time.slice(0, 10),
    hour = time.slice(0, 13)
  // One atomic claim checks both aggregate dispatch ceilings and all current local entitlements.
  const claimed = await sql(
    env.DB,
    `INSERT OR IGNORE INTO hosted_review
    (id,workspace_id,repository_id,run_id,actor_id,model_id,provider,credential_id,credential_revision,scheduled_ai_grant,reader_task,generation,head_sha,policy_digest,context_digest,disclosure_digest,request_key,state,created_at,expires_at)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'dispatched',?,? WHERE
    (? IS NULL OR coalesce((SELECT revision FROM repository_review_defaults WHERE workspace_id=? AND repository_id=? AND generation=?),0)=?) AND
    (? IS NULL OR EXISTS (SELECT 1 FROM scheduled_review_grant s JOIN repository r ON r.id=s.repository_id AND r.workspace_id=s.workspace_id
      WHERE s.id=? AND s.active=1 AND s.expires_at>? AND s.policy_digest=r.policy_digest AND r.approved_policy_digest=s.policy_digest
      AND s.generation=r.generation AND s.default_branch=? AND r.maintenance_enabled=1 AND r.state='active'
      AND (SELECT COUNT(*) FROM hosted_review h WHERE h.scheduled_ai_grant=s.id)<s.max_credits
      AND NOT EXISTS(SELECT 1 FROM hosted_review h WHERE h.scheduled_ai_grant=s.id AND (h.state IN ('dispatched','uncertain') OR h.head_sha=?)))) AND
    (?!='cloudflare' OR (SELECT count(*) FROM hosted_review WHERE provider='cloudflare' AND created_at>=?)<200) AND
    (SELECT count(*) FROM hosted_review WHERE actor_id=? AND created_at>=?)<20 AND
    (?=0 OR EXISTS(SELECT 1 FROM billing_projection WHERE workspace_id=? AND plan_id!='free' AND status IN ('active','trialing')))
    AND EXISTS(SELECT 1 FROM repository r JOIN run a ON a.workspace_id=r.workspace_id AND a.repository_id=r.id
      JOIN membership m ON m.workspace_id=r.workspace_id JOIN repo_grant g ON (g.repository_id,g.workspace_id,g.user_id)=(r.id,r.workspace_id,m.user_id)
      WHERE r.id=? AND r.workspace_id=? AND m.user_id=? AND m.status='active' AND m.role IN ('owner','admin') AND g.role='admin' AND r.state IN ('active','preview')
      AND r.generation=? AND r.source_sha=? AND r.policy_digest=? AND a.id=? AND a.expires_at>?) RETURNING id`,
    reviewId,
    r.workspace_id,
    r.id,
    run.id,
    actor,
    modelId,
    provider,
    b.credential_id ?? null,
    b.credential_revision ?? null,
    grant?.id ?? null,
    data.reader_task,
    r.generation,
    data.head_sha,
    r.policy_digest,
    data.context_digest,
    b.disclosure_digest,
    request,
    time,
    run.expires_at,
    b.defaults_revision ?? null, r.workspace_id, r.id, r.generation, b.defaults_revision ?? null,
    grant?.id ?? null,
    grant?.id ?? null,
    Date.now(),
    r.default_branch,
    data.head_sha,
    provider,
    day,
    actor,
    hour,
    Number(!!hosted?.paid),
    r.workspace_id,
    r.id,
    r.workspace_id,
    actor,
    r.generation,
    data.head_sha,
    r.policy_digest,
    run.id,
    Date.now(),
  ).first()
  if (!claimed) {
    const repeated = await prior(env, r, run.id, modelId, data.context_digest, request)
    if (repeated) return { review: repeated, status: 200 as const }
    throw new Fault(
      429,
      'QUOTA_EXCEEDED',
      'Hosted review capacity or repository authorization changed. Try again later.',
    )
  }
  let reserved = false,
    dispatched = false
  try {
    const maxUnits = policy.inference ? (policy.inference.max_units_per_run ?? 1) : 3
    const runCost =
      policy.inference?.max_cost_usd_per_run === undefined
        ? Math.max(...nativeModels.map(nativeMax)) * maxUnits
        : Math.floor(policy.inference.max_cost_usd_per_run * 1_000_000)
    if (
      (await reserveUsage(env, r.workspace_id, reviewId, maxCost, 1, native ? 'byok' : 'hosted', {
        id: run.id,
        maxCost: runCost,
        maxUnits,
      })) !== 'reserved'
    )
      throw conflict()
    reserved = true
    const recheck = async () => {
      const fresh = await authorizeRepo(env, r.workspace_id, r.id, actor, 'admin')
      if (
        fresh.generation !== r.generation ||
        fresh.source_sha !== data.head_sha ||
        fresh.policy_digest !== r.policy_digest ||
        run.expires_at! <= Date.now()
      )
        throw stale()
      if (scope) {
        const live = await findRun(env, fresh, run.id)
        if (live.artifact_key!==run.artifact_key || !live.expires_at || live.expires_at<=Date.now() ||
            !['succeeded','incomplete'].includes(live.status)) throw stale()
      }
      if (grant) {
        const current = await loadScheduleGrant(env, fresh)
        if (
          fresh.workspace_role !== 'owner' ||
          !current ||
          current.id !== grant.id ||
          !current.active ||
          !validGrant(current, fresh) ||
          run.writer_until! <= Date.now() ||
          current.disclosure_digest !== (await scheduleDigest(fresh))
        )
          throw stale()
      }
      const git = await repositoryClient(env, r.installation_id, r.github_repo_id)
      if ((await headSha(git, fresh.full_name, fresh.default_branch)) !== data.head_sha) throw stale()
      if (hosted?.paid && (await planId(env, r.workspace_id)) === 'free') throw denied()
      if (native) return readerKey(env, r, native, b.credential_id, b.credential_revision)
      requireEnabled(env)
      return ''
    }
    let coverage: NavigationCoverage | undefined
    let findings: HostedFinding[],
      cost = 0
    if (native) {
      const result = await nativeGeneration(native, data.excerpts, data.reader_task, recheck, () => {
        dispatched = true
      }, graph, scope?.path)
      findings = result.findings
      cost = result.cost
    } else {
      const cache = b.index_repository === true ? {
        bucket: env.ARTIFACTS,
        key: run.artifact_key! + '.index',
        expires: run.expires_at!,
        identity: await digest(JSON.stringify([
          'bge-base-en-v1.5-v1', r.workspace_id, r.id, r.generation, run.id,
          data.head_sha, r.policy_digest, disclosureDigest, data.excerpts, graph, ...(scope ? [scope.path] : []),
        ])),
      } : undefined
      const result = await runHostedReview(env.AI!, hosted!, data.excerpts, data.reader_task, async () => {
        await recheck()
        dispatched = true
      }, {graph, pagePath:scope?.path, index: cache ? {cache, authorize: async () => { await recheck() }} : undefined})
      findings = result.findings
      coverage = result.navigation_coverage
    }
    // Native providers may already have incurred an actual charge. Included units pay
    // for a retained result, so their settlement belongs in the same transaction.
    if (native) await settleUsage(env, r.workspace_id, reviewId, cost)
    const results = await env.DB.batch([
      sql(
        env.DB,
        `UPDATE hosted_review SET state='completed',cost_micro_usd=?,findings_json=?,finding_count=?,navigation_assessed=?,navigation_total=?,page_path=?,page_patch_allowed=? WHERE id=? AND state='dispatched'
        AND expires_at>? AND EXISTS(SELECT 1 FROM repository WHERE id=? AND workspace_id=? AND generation=? AND source_sha=? AND policy_digest=? AND state IN ('active','preview'))
        AND EXISTS(SELECT 1 FROM run a WHERE (a.workspace_id,a.repository_id,a.id,a.generation)=(hosted_review.workspace_id,hosted_review.repository_id,hosted_review.run_id,hosted_review.generation)
          AND a.artifact_key=? AND a.expires_at>? AND a.status IN ('succeeded','incomplete'))
        AND EXISTS(SELECT 1 FROM usage_reservation u WHERE u.workspace_id=hosted_review.workspace_id
          AND u.effect_id=hosted_review.id AND u.status=? AND u.billing_kind=?)`,
        cost,
        JSON.stringify(findings),
        findings.length,
        coverage?.assessed ?? null,
        coverage?.total ?? null,
        scope?.path ?? null,
        scope ? Number(allowPagePatch) : null,
        reviewId,
        Date.now(),
        r.id,
        r.workspace_id,
        r.generation,
        data.head_sha,
        r.policy_digest,
        run.artifact_key,
        Date.now(),
        native ? 'settled' : 'reserved',
        native ? 'byok' : 'hosted',
      ),
      sql(env.DB, `UPDATE usage_reservation SET status='settled',actual_cost=0
        WHERE workspace_id=? AND effect_id=? AND billing_kind='hosted' AND status='reserved'
        AND EXISTS(SELECT 1 FROM hosted_review h WHERE h.id=usage_reservation.effect_id
          AND h.workspace_id=usage_reservation.workspace_id AND h.state='completed')`, r.workspace_id, reviewId),
      sql(env.DB, `INSERT INTO audit(id,workspace_id,actor_id,action,resource_id,at)
        SELECT ?,workspace_id,?,'hosted_review.completed',id,? FROM hosted_review
        WHERE workspace_id=? AND id=? AND state='completed'`, id(), actor, now(), r.workspace_id, reviewId),
    ])
    if (!results[0].meta.changes) throw stale()
    await authorizeRepo(env, r.workspace_id, r.id, actor, 'read')
    return {
      review: {
        provider,
        billing_mode: native ? 'byok' : 'included',
        cost_micro_usd: cost,
        id: reviewId,
        reader_task: data.reader_task,
        run_id: run.id,
        head_sha: data.head_sha,
        model_id: modelId,
        status: 'completed',
        created_at: time,
        units: native ? 0 : 1,
        findings: presentReviewFindings(findings, {}, !scope || allowPagePatch),
        ...(coverage ? {navigation_coverage:coverage} : {}),
        ...(scope ? {page_path:scope.path} : {}),
      } satisfies HostedReview,
      status: 201 as const,
    }
  } catch (error) {
    if (!dispatched) {
      if (reserved) await settleUsage(env, r.workspace_id, reviewId, null)
      await sql(env.DB, "DELETE FROM hosted_review WHERE id=? AND state='dispatched'", reviewId).run()
      throw error
    }
    const endState = error instanceof InvalidReviewOutput ? 'failed' : 'uncertain'
    // A provider may have accepted the request. Keep the receipt to prevent a replay.
    // Included credits pay for delivered reviews. BYOK keeps the financial hold until reconciled.
    await env.DB.batch([
      sql(env.DB, "UPDATE hosted_review SET state=? WHERE id=? AND state='dispatched'", endState, reviewId),
      sql(env.DB, `UPDATE usage_reservation SET status='released',actual_cost=NULL
        WHERE workspace_id=? AND effect_id=? AND billing_kind='hosted' AND status='reserved' AND NOT EXISTS
        (SELECT 1 FROM hosted_review h WHERE h.id=usage_reservation.effect_id AND h.workspace_id=usage_reservation.workspace_id
         AND h.state='completed')`, r.workspace_id, reviewId),
    ])
    if (error instanceof Fault && [403, 404, 409].includes(error.status)) throw error
    if (native) throw unavailable('The provider outcome could not be confirmed. The operation cap remains reserved. This request will not be sent again.')
    throw new Fault(503, 'REVIEW_UNDELIVERED', 'The editor could not deliver a verified review. This attempt used no included credit. Gather fresh passages to try again.')
  }
}
type ScheduleGrant = {
  draft_digest: string | null
  id: string
  revision: number
  approved_by: string
  generation: number
  default_branch: string
  policy_digest: string
  disclosure_digest: string
  model_id: HostedModel['id']
  reader_task: ReaderTask
  max_credits: number
  used_credits: number
  attempts_used: number
  expires_at: number
  active: number
}
const scheduleDisclosure =
  'After a scheduled assessment of the default branch, Cloudflare Workers AI may read selected committed guide and source excerpts for this task. Each delivered review uses one included credit. An unsuccessful attempt counts toward the attempt limit and costs zero included credits. The schedule stops at the attempt limit or expiry and skips unchanged revisions. Publishing an edit requires separate approval.'
const scheduleDigest = (r: Repository) =>
  digest(
    JSON.stringify([
      scheduleDisclosure,
      hostedDisclosure,
      r.id,
      r.generation,
      r.default_branch,
      r.policy_digest,
      hostedModels.map((m) => m.model),
    ]),
  )
const scheduleWithUsage = `SELECT g.*,
  (SELECT COUNT(*) FROM hosted_review h WHERE h.scheduled_ai_grant=g.id) AS attempts_used,
  (SELECT coalesce(SUM(u.units),0) FROM hosted_review h JOIN usage_reservation u
    ON u.workspace_id=h.workspace_id AND u.effect_id=h.id
    WHERE h.scheduled_ai_grant=g.id AND u.billing_kind='hosted' AND u.status='settled') AS used_credits
  FROM scheduled_review_grant g`
const loadScheduleGrant = (env: Bindings, r: Repository) =>
  sql(
    env.DB,
    scheduleWithUsage + ' WHERE g.workspace_id=? AND g.repository_id=?',
    r.workspace_id,
    r.id,
  ).first<ScheduleGrant>()
function validGrant(g: ScheduleGrant, r: Repository) {
  return (
    g.active === 1 &&
    g.generation === r.generation &&
    g.default_branch === r.default_branch &&
    g.policy_digest === r.policy_digest &&
    r.approved_policy_digest === r.policy_digest &&
    r.maintenance_enabled === 1 &&
    r.state === 'active' &&
    g.expires_at > Date.now()
  )
}
function grantFields(g: ScheduleGrant, r: Repository, disclosure: string) {
  return {
    id: g.id,
    revision: g.revision,
    model_id: g.model_id,
    reader_task: g.reader_task,
    max_credits: g.max_credits,
    scheduled_drafts: !!g.draft_digest,
    used_credits: g.used_credits,
    attempts_used: g.attempts_used,
    expires_at: new Date(g.expires_at).toISOString(),
    policy_digest: g.policy_digest,
    default_branch: g.default_branch,
    active: validGrant(g, r) && g.disclosure_digest === disclosure && g.attempts_used < g.max_credits,
  }
}
function registerSchedule(app: Hono<Service>) {
  const path = route + '/schedule'
  app.get(path, async (c) => {
    const r = await requireRepo(c, 'admin'),
      g = await loadScheduleGrant(c.env, r),
      disclosure = await scheduleDigest(r)
    const qualification=await draftQualification(c.env,r)
    return c.json({
      draft_model: qualification?.model ?? null,
      draft_disclosure: draftDisclosure,
      draft_disclosure_digest: qualification?.digest ?? null,
      disclosure: scheduleDisclosure,
      disclosure_digest: disclosure,
      grant: g ? grantFields(g, r, disclosure) : null,
    })
  })
  app.put(path, async (c) => {
    await requireMember(c, ['owner'])
    const r = await requireRepo(c, 'admin'),
      old = await loadScheduleGrant(c.env, r)
    requireEnabled(c.env)
    revision(c, old?.revision ?? 0)
    const b = await c.req.json<any>().catch(() => null),
      disclosure = await scheduleDigest(r)
    const model = hostedModels.find((m) => m.id === b?.model_id),
      expires = Date.parse(b?.expires_at)
    const qualifiesDraft = b?.scheduled_drafts === true ? await draftQualification(c.env,r) : null
    if (
      !b ||
      Object.keys(b).some(key=>!['consent','disclosure_digest','model_id','reader_task','expires_at','max_credits','scheduled_drafts','draft_disclosure_digest'].includes(key)) ||
      (b.scheduled_drafts !== undefined || b.draft_disclosure_digest !== undefined ? !qualifiesDraft || qualifiesDraft.model!==model?.id || b.draft_disclosure_digest!==qualifiesDraft.digest : false) ||
      b.consent !== true ||
      b.disclosure_digest !== disclosure ||
      !model ||
      !readerTasks.includes(b.reader_task) ||
      !Number.isInteger(b.max_credits) ||
      b.max_credits < 1 ||
      b.max_credits > 20 ||
      !Number.isFinite(expires) ||
      expires <= Date.now() ||
      expires > Date.now() + 90 * 86400000
    )
      throw invalid(
        'Approve the disclosure and choose a task, model, one to twenty review attempts, and an expiry within 90 days.',
      )
    if (
      r.state !== 'active' ||
      !r.maintenance_enabled ||
      !r.policy_digest ||
      r.approved_policy_digest !== r.policy_digest
    )
      throw invalid('Activate the current repository maintenance policy and schedule first.')
    if (model.paid && (await planId(c.env, r.workspace_id)) === 'free')
      throw new Fault(403, 'PLAN_REQUIRED', 'This model requires a paid workspace plan.')
    const run = await findRun(c.env, r),
      artifact = await getArtifact(c.env, run)
    if (
      run.status !== 'succeeded' ||
      artifact.report.head_sha !== r.source_sha ||
      artifact.report.policy_digest !== r.policy_digest ||
      artifact.policyComparisonOnly ||
      !artifact.policySource?.path ||
      artifact.policy.inference?.enabled !== true
    )
      throw invalid(
        'Approve a completed assessment with inference.enabled set to true in the committed repository policy.',
      )
    if (qualifiesDraft && !draftPolicy(artifact.policy)) throw invalid('Set pull_requests.maintenance and pull_requests.scheduled_ai_drafts to true in the committed policy first.')
    allowPolicy(artifact.policy, model)
    const git = await repositoryClient(c.env, r.installation_id, r.github_repo_id)
    if ((await headSha(git, r.full_name, r.default_branch)) !== r.source_sha) throw stale()
    const approvedBy = c.get('actor').id,
      grantId = id()
    const created = await sql(
      c.env.DB,
      `INSERT INTO scheduled_review_grant(id,workspace_id,repository_id,approved_by,approved_at,revision,generation,default_branch,policy_digest,disclosure_digest,model_id,reader_task,max_credits,expires_at,draft_digest,active)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1 FROM repository r JOIN membership m ON m.workspace_id=r.workspace_id
      WHERE r.id=? AND r.workspace_id=? AND m.user_id=? AND m.role='owner' AND m.status='active' AND r.generation=? AND r.policy_digest=r.approved_policy_digest
      AND r.policy_digest=? AND r.maintenance_enabled=1 AND r.state='active'
      AND coalesce((SELECT revision FROM scheduled_review_grant WHERE workspace_id=r.workspace_id AND repository_id=r.id),0)=?
      ON CONFLICT(workspace_id,repository_id) DO UPDATE SET id=excluded.id,approved_by=excluded.approved_by,approved_at=excluded.approved_at,
      revision=excluded.revision,generation=excluded.generation,default_branch=excluded.default_branch,policy_digest=excluded.policy_digest,disclosure_digest=excluded.disclosure_digest,
      model_id=excluded.model_id,reader_task=excluded.reader_task,max_credits=excluded.max_credits,expires_at=excluded.expires_at,draft_digest=excluded.draft_digest,active=1 RETURNING id`,
      grantId,
      r.workspace_id,
      r.id,
      approvedBy,
      now(),
      (old?.revision ?? 0) + 1,
      r.generation,
      r.default_branch,
      r.policy_digest,
      disclosure,
      model.id,
      b.reader_task,
      b.max_credits,
      expires,
      qualifiesDraft?.digest ?? null,
      r.id,
      r.workspace_id,
      approvedBy,
      r.generation,
      r.policy_digest,
      old?.revision ?? 0,
    ).first()
    if (!created) throw stale()
    await audit(c.env.DB, r.workspace_id, approvedBy, 'scheduled_review.approved', grantId).run()
    const g = await loadScheduleGrant(c.env, r)
    if (g?.id !== grantId) throw stale()
    return c.json(grantFields(g, r, disclosure), old ? 200 : 201)
  })
  app.delete(path, async (c) => {
    const r = await requireRepo(c, 'admin'),
      old = await loadScheduleGrant(c.env, r)
    if (!old) throw stale()
    revision(c, old.revision)
    const revoked = await sql(
      c.env.DB,
      'UPDATE scheduled_review_grant SET active=0,revision=revision+1 WHERE id=? AND revision=? AND active=1',
      old.id,
      old.revision,
    ).run()
    if (!revoked.meta.changes) throw stale()
    await audit(c.env.DB, r.workspace_id, c.get('actor').id, 'scheduled_review.revoked', old.id).run()
    return c.body(null, 204)
  })
}
export async function scheduledHostedReview(env: Bindings, runId: string) {
  if (!enabled(env)) return
  // Only the scheduler stamps this field at run creation. Client-supplied request keys cannot opt a run in.
  const run = await sql(
    env.DB,
    "SELECT * FROM run WHERE id=? AND mode='check' AND status='succeeded' AND scheduled_ai_grant IS NOT NULL AND writer_until>? AND expires_at>? AND instr(request_key,?)!=1",
    runId,
    Date.now(),
    Date.now(),
    preparationPrefix,
  ).first<Run>()
  if (!run) return
  const grant = await sql(
    env.DB,
    scheduleWithUsage + ' WHERE g.id=? AND g.workspace_id=? AND g.repository_id=? AND g.active=1 AND g.expires_at>?',
    run.scheduled_ai_grant,
    run.workspace_id,
    run.repository_id,
    Date.now(),
  ).first<ScheduleGrant>()
  if (!grant) return
  const r = await authorizeRepo(env, run.workspace_id, run.repository_id, grant.approved_by, 'admin')
  if (
    r.workspace_role !== 'owner' ||
    !validGrant(grant, r) ||
    grant.disclosure_digest !== (await scheduleDigest(r))
  )
    return
  if (grant.draft_digest) {
    const receipt=await sql(env.DB,`SELECT id,findings_json FROM hosted_review WHERE workspace_id=? AND repository_id=? AND run_id=? AND scheduled_ai_grant=?
      AND head_sha=? AND generation=? AND policy_digest=? AND state='completed' AND expires_at>?`,r.workspace_id,r.id,run.id,grant.id,
      r.source_sha,r.generation,r.policy_digest,Date.now()).first<{id:string;findings_json:string}>()
    if(receipt) {
      await queueScheduledDraft(env,r,run,grant,{id:receipt.id,findings:JSON.parse(receipt.findings_json)})
      return
    }
  }
  if (grant.attempts_used>=grant.max_credits) return
  const previous = await sql(
    env.DB,
    `SELECT id FROM hosted_review WHERE scheduled_ai_grant=? AND (head_sha=? OR state IN ('dispatched','uncertain')) LIMIT 1`,
    grant.id,
    r.source_sha,
  ).first()
  if (previous) return
  const { data } = await preview(env, r, runId, grant.reader_task)
  if (!data.excerpts.some((e) => e.kind === 'documentation')) return
  const result = await performReview(
    env,
    r,
    grant.approved_by,
    'scheduled-ai/' + grant.id + '/' + runId,
    {
      run_id: runId,
      model_id: grant.model_id,
      reader_task: grant.reader_task,
      context_digest: data.context_digest,
      consent: true,
      disclosure_digest: await digest(hostedDisclosure),
    },
    undefined,
    grant,
  )
  await queueScheduledDraft(env,r,run,grant,result.review)
}
export function registerHostedInference(app: Hono<Service>) {
  registerSchedule(app)
  for (const method of ['get', 'put'] as const) {
    app[method](route + '/defaults', async (c) => {
      const r = await requireRepo(c, 'admin')
      const [assessment, plan] = await Promise.all([currentAssessment(c.env, r), planId(c.env, r.workspace_id)])
      const policy = assessment?.artifact.policy ?? null
      return c.json(method === 'get'
        ? await repositoryReviewDefaults(c.env, r, policy, plan)
        : await updateReviewDefaults(c, r, policy, plan))
    })
  }
  app.get(route, async (c) => {
    const r = await requireRepo(c),
      ws = r.workspace_id
    const [plan, budget, reviews, assessment] = await Promise.all([
      planId(c.env, ws),
      readBudget(c.env, ws),
      hostedInboxReviews(c.env, r),
      currentAssessment(c.env, r),
    ])
    return c.json({
      assessment_run_id: assessment?.run.id ?? null,
      enabled: enabled(c.env),
      provider: 'cloudflare',
      plan_id: plan,
      monthly_units: budget.allowance,
      remaining_units: budget.budget.analysis_units_remaining,
      models: hostedModels.map((m) => ({
        id: m.id,
        label: m.label,
        units: m.units,
        available: !m.paid || plan !== 'free',
      })),
      disclosure: hostedDisclosure,
      disclosure_digest: await digest(hostedDisclosure),
      reviews,
    })
  })
  app.get(route + '/history', async (c) => {
    const repo = await requireRepo(c)
    const { size, offset } = page(c)
    const current = Date.now()
    // History may span revisions. Keep source text behind the current head and policy check.
    const rows = await sql(c.env.DB, `SELECT id,head_sha,reader_task,created_at,state,finding_count,scheduled,readable,
      CASE WHEN readable THEN findings_json END AS current_findings FROM (
      SELECT h.id,h.head_sha,h.reader_task,h.created_at,h.state,h.findings_json,
      h.finding_count,
      h.scheduled_ai_grant IS NOT NULL AS scheduled,
      (h.head_sha=live.source_sha AND h.policy_digest=live.policy_digest AND h.state='completed' AND h.findings_json IS NOT NULL
        AND h.expires_at>? AND r.expires_at>? AND r.artifact_key IS NOT NULL) AS readable
      FROM hosted_review h JOIN run r ON (r.workspace_id,r.repository_id,r.id)=(h.workspace_id,h.repository_id,h.run_id)
      JOIN repository live ON (live.workspace_id,live.id,live.generation)=(h.workspace_id,h.repository_id,h.generation)
      WHERE h.workspace_id=? AND h.repository_id=? AND h.generation=? AND r.generation=h.generation
        AND h.created_at>? AND live.state NOT IN ('revoked','deleting'))
      ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`,
      current, current, repo.workspace_id, repo.id, repo.generation,
      reviewHistoryCutoff(current), size + 1, offset,
    ).all<{id:string;head_sha:string;reader_task:ReaderTask;created_at:string;state:string;finding_count:number|null;scheduled:number;readable:number;current_findings:string|null}>()
    return c.json(slicePage(rows.results.map(({current_findings, ...row}) => ({...row,
      finding_count: current_findings === null ? row.finding_count : presentReviewFindings(JSON.parse(current_findings)).length,
      scheduled:!!row.scheduled, readable:!!row.readable})), size, offset))
  })
  app.get(route + '/history/:reviewId', async (c) => {
    const repo = await requireRepo(c)
    const {reviews} = await retainedInboxReviews(c.env, repo, undefined, c.req.param('reviewId'))
    if (!reviews[0]) throw new Fault(404, 'NOT_FOUND', 'The findings are no longer available for this revision.')
    return c.json(reviews[0])
  })
  app.post(route + '/prepare', async (c) => {
    const input = await body(c, 'HostedReviewPreparationRequest')
    if (input.retry_run_id && !input.expected_head)
      throw invalid('Select the current commit before gathering fresh passages for a previous review.')
    const scope = {workspace_id:c.req.param('workspaceId')!, id:c.req.param('repoId')!}
    const result = await prepareReview(c.env,scope,c.get('actor').id,input.expected_head,input.retry_run_id)
    return c.json(result,result.state==='ready' ? 200 : 202)
  })
  app.get(route + '/context', async (c) => {
    const r = await requireReviewableRepo(c)
    const vendor = c.req.query('provider'),
      native = vendor && vendor !== 'cloudflare' ? nativeModel(vendor) : undefined
    if (native) requireNative(c.env)
    else requireEnabled(c.env)
    const { data } = await preview(
      c.env,
      r,
      c.req.query('run_id') ?? '',
      readerTask(c.req.query('reader_task')),
      native, !native && c.req.query('index_repository') === 'true',
      selectedPage(c.req.query('page_path'),c.req.query('page_revision')),
    )
    return c.json(data)
  })
  app.post(route + '/reviews', (c) => review(c))
  registerReaderCredentials(app)
  app.post(nativeReviewRoute, (c) => review(c, nativeModel(c.req.param('provider'))))
}
