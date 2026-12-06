import { authorizeRepo } from './access'
import { repositoryClient } from './github'
import {
  currentAssessment,
  findRun,
  getArtifact,
  preparationAuthority,
  preparationJobPrefix,
  preparationPrefix,
} from './runs'
import { headSha } from './snapshot'
import {
  denied,
  Fault,
  id,
  invalid,
  now,
  sql,
  stale,
  unavailable,
  type Bindings,
  type Repository,
  type Run,
} from './types'

const hour = 3_600_000
const maxPending = 30 * 60_000
const isReviewable = (repo: Repository) => repo.state === 'active' || repo.state === 'preview'
const preparationState = (run: Pick<Run, 'id'>, head: string, state: 'pending' | 'ready') => ({
  state,
  run_id: run.id,
  head_sha: head,
})
const eligibilityError = () =>
  invalid(
    'A new assessment is available after a delivered review uses the assessment allowance or an included review is confirmed undelivered.',
  )

async function recoveryAuthority(
  env: Bindings,
  repo: Repository,
  runId: string,
  head: string,
  actor: string,
) {
  const source = await findRun(env, repo, runId)
  if (source.mode !== 'check' || !['succeeded', 'incomplete'].includes(source.status))
    throw eligibilityError()
  const artifact = await getArtifact(env, source)
  if (
    repo.source_sha !== head ||
    artifact.report.head_sha !== head ||
    artifact.report.policy_digest !== repo.policy_digest ||
    artifact.policyComparisonOnly
  )
    throw eligibilityError()
  const maxUnits = artifact.policy.inference ? (artifact.policy.inference.max_units_per_run ?? 1) : 3
  // Uncertain paid/BYOK reservations must be reconciled; only settled units or a released
  // included reservation qualify an explicit user gesture to gather fresh passages.
  const eligibility = `EXISTS(SELECT 1 FROM run anchor JOIN repository repo ON (anchor.workspace_id,anchor.repository_id,anchor.generation)=(repo.workspace_id,repo.id,repo.generation)
      WHERE anchor.id=? AND anchor.workspace_id=? AND anchor.repository_id=? AND anchor.generation=? AND anchor.expires_at>?
      AND anchor.artifact_key=? AND repo.source_sha=? AND repo.policy_digest=?
      AND NOT EXISTS(SELECT 1 FROM usage_reservation u WHERE u.workspace_id=anchor.workspace_id AND u.run_id=anchor.id AND u.status='reserved')
      AND ((SELECT coalesce(sum(u.units),0) FROM usage_reservation u WHERE u.workspace_id=anchor.workspace_id AND u.run_id=anchor.id AND u.status='settled')>=?
      OR EXISTS(SELECT 1 FROM hosted_review h JOIN usage_reservation u
        ON (u.workspace_id,u.run_id,u.effect_id)=(h.workspace_id,h.run_id,h.id)
        WHERE (h.workspace_id,h.repository_id,h.run_id,h.generation,h.head_sha,h.policy_digest,h.actor_id)
        =(anchor.workspace_id,anchor.repository_id,anchor.id,anchor.generation,repo.source_sha,repo.policy_digest,?)
        AND h.provider='cloudflare' AND h.state IN ('failed','uncertain') AND h.scheduled_ai_grant IS NULL
        AND u.billing_kind='hosted' AND u.status='released')))`
  const values = [
    runId,
    repo.workspace_id,
    repo.id,
    repo.generation,
    Date.now(),
    source.artifact_key,
    head,
    repo.policy_digest,
    maxUnits,
    actor,
  ]
  if (!(await sql(env.DB, 'SELECT 1 WHERE ' + eligibility, ...values).first())) throw eligibilityError()
  return { sql: eligibility, values }
}

async function pendingPreparation(env: Bindings, run: Run) {
  if (
    !['queued', 'running'].includes(run.status) ||
    Date.parse(run.created_at) <= Date.now() - maxPending
  )
    return false
  const resource = preparationJobPrefix + run.id
  // A preceding release can acknowledge the unknown opaque resource as a no-op during a rollback.
  // It cannot read the actual run. A subsequent authenticated poll can rearm the same bounded job.
  await sql(
    env.DB,
    `UPDATE job SET state='pending',next_at=0,lease_id=NULL WHERE kind='assessment'
    AND resource_id=? AND state='done' AND attempts<5 AND EXISTS(SELECT 1 FROM run WHERE id=? AND status IN ('queued','running'))`,
    resource,
    run.id,
  ).run()
  return !!(await sql(
    env.DB,
    `SELECT 1 FROM job WHERE kind='assessment' AND resource_id=?
    AND state IN ('pending','sent','working')`,
    resource,
  ).first())
}

export async function prepareReview(
  env: Bindings,
  scope: Pick<Repository, 'workspace_id' | 'id'>,
  actor: string,
  expected?: string,
  retryRunId?: string,
) {
  const repo = await authorizeRepo(env, scope.workspace_id, scope.id, actor, 'admin')
  if (!isReviewable(repo)) throw invalid('Resume this repository before preparing a review.')
  const git = await repositoryClient(env, repo.installation_id, repo.github_repo_id)
  const head = await headSha(git, repo.full_name, repo.default_branch)
  if (expected !== undefined && expected !== head) throw stale()
  const scopeValues = [repo.workspace_id, repo.id, repo.generation, head]
  const prefix = preparationPrefix + repo.generation + '/' + head + '/'
  const runScope = `workspace_id=? AND repository_id=? AND generation=? AND expected_head=? AND mode='check'`
  const requestedAt = Date.now()
  const recoveryKey = retryRunId ? prefix + 'retry/' + retryRunId : null
  const previousPreparation = recoveryKey
    ? await sql(
        env.DB,
        `SELECT * FROM run WHERE ${runScope} AND request_key=?`,
        ...scopeValues,
        recoveryKey,
      ).first<Run>()
    : await sql(
        env.DB,
        `SELECT * FROM run WHERE ${runScope} AND request_key>=? AND request_key<?
      ORDER BY created_at DESC,id DESC LIMIT 1`,
        ...scopeValues,
        prefix,
        prefix + '~',
      ).first<Run>()

  const pointers = await sql(
    env.DB,
    preparationAuthority,
    repo.workspace_id,
    repo.id,
    repo.generation,
    actor,
  ).first<Pick<Repository, 'source_sha' | 'policy_digest'>>()
  if (!pointers) throw denied()
  const currentRepo = { ...repo, ...pointers }
  const recovery = retryRunId ? await recoveryAuthority(env, currentRepo, retryRunId, head, actor) : null
  if (retryRunId) {
    if (
      previousPreparation &&
      ['succeeded', 'incomplete'].includes(previousPreparation.status) &&
      previousPreparation.artifact_key
    ) {
      const artifact = await getArtifact(env, previousPreparation)
      if (
        artifact.report.head_sha === head &&
        artifact.report.policy_digest === currentRepo.policy_digest &&
        !artifact.policyComparisonOnly
      )
        return preparationState(previousPreparation, head, 'ready')
      throw invalid('The recovery assessment is no longer available for this revision.')
    }
  } else if (currentRepo.source_sha === head) {
    // Automatic preparation never examines credits, provider outcomes or assessment allowances.
    const assessment = await currentAssessment(env, currentRepo)
    if (assessment) return preparationState(assessment.run, head, 'ready')
  }
  if (previousPreparation && (await pendingPreparation(env, previousPreparation)))
    return preparationState(previousPreparation, head, 'pending')
  if (
    previousPreparation?.error_code === 'INVALID_CONFIG' ||
    previousPreparation?.error_code === 'ANALYSIS_INCOMPLETE' ||
    previousPreparation?.error_code === 'UNSUPPORTED_SCOPE'
  )
    throw new Fault(
      422,
      previousPreparation.error_code,
      'A complete repository inventory and a valid committed policy are required to prepare this revision.',
    )
  if (recoveryKey && previousPreparation)
    throw unavailable(
      'This recovery assessment could not be completed. Open the repository to run a new assessment.',
    )
  // An already authorized ordinary pinned check may satisfy automatic preparation, without changing its effects.
  if (!recoveryKey) {
    const inProgress = await sql(
      env.DB,
      `SELECT id FROM run WHERE ${runScope} AND status IN ('queued','running')
      AND created_at>? AND EXISTS(SELECT 1 FROM job WHERE kind='assessment' AND resource_id=run.id AND state IN ('pending','sent','working'))
      ORDER BY created_at DESC,id DESC LIMIT 1`,
      ...scopeValues,
      new Date(requestedAt - maxPending).toISOString(),
    ).first<{ id: string }>()
    if (inProgress) return preparationState(inProgress, head, 'pending')
  }
  const runId = id(),
    request = recoveryKey ?? prefix + (previousPreparation?.id ?? 'first')
  const statements: D1PreparedStatement[] = []
  if (
    previousPreparation &&
    ['queued', 'running'].includes(previousPreparation.status) &&
    Date.parse(previousPreparation.created_at) <= requestedAt - maxPending
  ) {
    statements.push(
      sql(
        env.DB,
        `UPDATE run SET status='canceled',completed_at=?,revision=revision+1 WHERE id=?
      AND status IN ('queued','running') AND request_key=?`,
        now(),
        previousPreparation.id,
        previousPreparation.request_key,
      ),
    )
  }
  // Shared server-owned keys coalesce concurrent callers. Limit captures to two per hour at this head.
  // Legacy consumers interpret the opaque job resource as an unknown run and cannot perform any effects.
  statements.push(
    sql(
      env.DB,
      `INSERT OR IGNORE INTO run(id,workspace_id,repository_id,generation,expected_head,actor_id,request_key,request_hash,created_at,mode)
    SELECT ?,?,?,?,?,?,?,?,?,'check' WHERE EXISTS(${preparationAuthority})
    AND (SELECT COUNT(*) FROM run WHERE repository_id=? AND status IN ('queued','running'))<3
    AND (SELECT COUNT(*) FROM run WHERE ${runScope} AND request_key>=? AND request_key<? AND created_at>?)<2
    AND (${recovery?.sql ?? '1'})`,
      runId,
      ...scopeValues,
      actor,
      request,
      request,
      now(),
      repo.workspace_id,
      repo.id,
      repo.generation,
      actor,
      repo.id,
      ...scopeValues,
      prefix,
      prefix + '~',
      new Date(requestedAt - hour).toISOString(),
      ...(recovery?.values ?? []),
    ),
    sql(
      env.DB,
      `INSERT OR IGNORE INTO job(id,kind,workspace_id,resource_id)
      SELECT ?,'assessment',workspace_id,?||id FROM run WHERE id=?`,
      id(),
      preparationJobPrefix,
      runId,
    ),
  )
  await env.DB.batch(statements)
  const queued = await sql(
    env.DB,
    `SELECT id FROM run WHERE ${runScope} AND request_key=?`,
    ...scopeValues,
    request,
  ).first<{ id: string }>()
  if (!queued) {
    if (
      !(await sql(
        env.DB,
        preparationAuthority,
        repo.workspace_id,
        repo.id,
        repo.generation,
        actor,
      ).first())
    )
      throw denied()
    if (recovery && !(await sql(env.DB, 'SELECT 1 WHERE ' + recovery.sql, ...recovery.values).first()))
      throw eligibilityError()
    throw new Fault(
      429,
      'RATE_LIMITED',
      'Repository preparation is busy or has reached its retry limit. Try again later.',
    )
  }
  return preparationState(queued, head, 'pending')
}
