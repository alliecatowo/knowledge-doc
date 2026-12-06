import { findingIsOpen } from './review-dispositions'
import { classify, type Policy } from '@doc-maintain/engine'
import { authorizeRepo } from './access'
import { hostedModels, type HostedFinding } from './hosted-model'
import { retainedGuideEdit } from './review-edits'
import { getArtifact } from './runs'
import {
  denied,
  digest,
  Fault,
  id,
  now,
  sql,
  type Bindings,
  type Proposal,
  type Repository,
  type Run,
} from './types'

export const draftDisclosure =
  'On a scheduled assessment, the editor may open one draft GitHub pull request for one validated how-to guide correction, without a separate approval for that edit. Your team reviews and merges it. Questions, protected text and ambiguous edits stay in Findings.'
const qualifies = (rate: unknown, floor: number) => {
  const v = rate as { numerator?: number; denominator?: number } | null
  return (
    !!v &&
    Number.isSafeInteger(v.numerator) &&
    Number.isSafeInteger(v.denominator) &&
    v.denominator! > 0 &&
    v.numerator! <= v.denominator! &&
    v.numerator! / v.denominator! >= floor
  )
}
// The deployment operator binds an independent, held-out evaluation of this precise release and model.
export async function draftQualification(env: Bindings, r: Repository) {
  if (!env.SCHEDULED_DRAFT_QUALIFICATION || !env.RELEASE_SHA || env.WRITES_ENABLED !== 'true') return null
  let q
  try {
    q = JSON.parse(env.SCHEDULED_DRAFT_QUALIFICATION)
  } catch {
    return null
  }
  const model = hostedModels.find((m) => m.model === q?.model)
  if (
    !model ||
    !/^[a-f0-9]{40}$/.test(env.RELEASE_SHA) ||
    q.release !== env.RELEASE_SHA ||
    q.category !== 'semantic/how_to' ||
    !/^[a-f0-9]{64}$/.test(q.report_sha256 ?? '') ||
    q.independent_holdout !== true ||
    !qualifies(q.finding_precision, 0.95) ||
    !qualifies(q.introduced_claim_support, 0.98) ||
    ![q.protected_edits, q.tenant_leaks, q.instruction_attacks].every(
      (v) => v?.failures === 0 && Number.isSafeInteger(v.cases) && v.cases > 0,
    )
  )
    return null
  return {
    model: model.id,
    digest: await digest(
      JSON.stringify([
        draftDisclosure,
        r.workspace_id,
        r.id,
        r.generation,
        r.default_branch,
        r.policy_digest,
        env.RELEASE_SHA,
        model.model,
        q.report_sha256,
      ]),
    ),
  }
}
export const draftPolicy = (policy: Policy) =>
  policy.enabled !== false &&
  policy.inference?.enabled === true &&
  policy.pull_requests?.maintenance === true &&
  policy.pull_requests.scheduled_ai_drafts === true

// Used both before claiming the outbox slot and immediately before GitHub writer effects.
export async function liveDraftGrant(
  env: Bindings,
  repo: Repository,
  proposal: Pick<
    Proposal,
    | 'run_id'
    | 'hosted_review_id'
    | 'scheduled_draft_grant'
    | 'actor_id'
    | 'expected_head_sha'
    | 'policy_digest'
  >,
) {
  const qualification = await draftQualification(env, repo)
  if (
    !qualification ||
    !proposal.actor_id ||
    repo.state !== 'active' ||
    !repo.maintenance_enabled ||
    repo.source_sha !== proposal.expected_head_sha ||
    repo.policy_digest !== proposal.policy_digest ||
    repo.approved_policy_digest !== repo.policy_digest
  )
    throw denied()
  const valid = await sql(
    env.DB,
    `SELECT 1 FROM scheduled_review_grant g JOIN run a ON a.scheduled_ai_grant=g.id
    JOIN hosted_review h ON h.run_id=a.id AND h.scheduled_ai_grant=g.id
    JOIN membership m ON m.workspace_id=g.workspace_id AND m.user_id=g.approved_by
    JOIN repo_grant t ON (t.workspace_id,t.repository_id,t.user_id)=(g.workspace_id,g.repository_id,m.user_id)
    WHERE (h.workspace_id,h.repository_id)=(g.workspace_id,g.repository_id) AND (a.workspace_id,a.repository_id)=(g.workspace_id,g.repository_id)
    AND g.workspace_id=? AND g.repository_id=? AND g.id=? AND g.active=1 AND g.approved_by=? AND g.expires_at>?
    AND g.generation=? AND g.policy_digest=? AND g.default_branch=? AND g.draft_digest=? AND g.model_id=?
    AND h.model_id=g.model_id AND h.state='completed' AND h.generation=g.generation AND h.head_sha=? AND h.policy_digest=g.policy_digest
    AND EXISTS(SELECT 1 FROM usage_reservation u WHERE u.workspace_id=h.workspace_id AND u.effect_id=h.id AND u.billing_kind='hosted' AND u.status='settled')
    AND h.expires_at>? AND h.id=? AND a.id=? AND a.mode='check' AND a.status='succeeded' AND a.generation=g.generation
    AND a.request_key LIKE 'scheduled/%' AND a.writer_until>? AND m.role='owner' AND m.status='active' AND t.role='admin'
    AND (SELECT COUNT(*) FROM hosted_review s WHERE s.scheduled_ai_grant=g.id)<=g.max_credits`,
    repo.workspace_id,
    repo.id,
    proposal.scheduled_draft_grant,
    proposal.actor_id,
    Date.now(),
    repo.generation,
    repo.policy_digest,
    repo.default_branch,
    qualification.digest,
    qualification.model,
    proposal.expected_head_sha,
    Date.now(),
    proposal.hosted_review_id,
    proposal.run_id,
    Date.now(),
  ).first()
  if (!valid) throw denied()
}
export async function queueScheduledDraft(
  env: Bindings,
  repo: Repository,
  run: Run,
  grant: { id: string; approved_by: string; draft_digest: string | null },
  review: { id: string; findings: HostedFinding[] },
) {
  if (!grant.draft_digest || !run.writer_until || run.writer_until <= Date.now()) return
  const edits = review.findings.filter((f) => f.kind === 'supported_edit')
  if (edits.length !== 1) return
  const artifact = await getArtifact(env, run)
  if (!artifact.policySource?.path || !draftPolicy(artifact.policy)) return
  const current = await authorizeRepo(env, repo.workspace_id, repo.id, grant.approved_by, 'admin')
  if (current.workspace_role !== 'owner') return
  const finding = edits[0]
  const proposed = {
    run_id: run.id,
    hosted_review_id: review.id,
    scheduled_draft_grant: grant.id,
    actor_id: grant.approved_by,
    expected_head_sha: repo.source_sha!,
    policy_digest: repo.policy_digest!,
  }
  let edit
  try {
    await liveDraftGrant(env, current, proposed)
    edit = await retainedGuideEdit(env, current, run, artifact, review.id, finding.id)
  } catch (e) {
    if (e instanceof Fault && [403, 404, 409, 410, 422].includes(e.status)) return
    throw e
  }
  const doc = classify({ path: edit.change.path, text: edit.change.before }, artifact.policy)
  if (!doc.editable || doc.doc_kind !== 'how_to') return
  const proposalId = id()
  await env.DB.batch([
    sql(
      env.DB,
      `INSERT OR IGNORE INTO proposal(id,workspace_id,repository_id,run_id,engine_id,hosted_review_id,scheduled_draft_grant,
      proposal_digest,expected_head_sha,policy_digest,summary,finding_ids,status,actor_id,writer_until,review_disposition_revision)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,'publishing',?,?,coalesce((SELECT revision FROM hosted_finding_disposition WHERE workspace_id=? AND repository_id=? AND review_id=? AND finding_id=?),0)
      WHERE EXISTS(SELECT 1 FROM scheduled_review_grant WHERE id=? AND active=1 AND expires_at>? AND draft_digest=?)
      AND NOT EXISTS(SELECT 1 FROM proposal p WHERE p.repository_id=? AND p.status IN ('publishing','open'))
      AND NOT EXISTS(SELECT 1 FROM proposal prior WHERE prior.repository_id=? AND prior.hosted_review_id IS NOT NULL
        AND prior.engine_id=? AND prior.status IN ('rejected','closed','merged'))
      AND ${findingIsOpen}`,
      proposalId,
      repo.workspace_id,
      repo.id,
      run.id,
      finding.id,
      review.id,
      grant.id,
      edit.proposal_digest,
      repo.source_sha,
      repo.policy_digest,
      'Update ' + edit.change.path + '.',
      JSON.stringify([finding.id]),
      grant.approved_by,
      run.writer_until,
      repo.workspace_id,repo.id,review.id,finding.id,
      grant.id,
      Date.now(),
      grant.draft_digest,
      repo.id,
      repo.id,
      finding.id,
      repo.workspace_id, repo.id, review.id, finding.id,
    ),
    sql(
      env.DB,
      `INSERT OR IGNORE INTO job(id,kind,workspace_id,resource_id) SELECT ?,'publish',workspace_id,id FROM proposal WHERE id=? AND status='publishing'`,
      id(),
      proposalId,
    ),
    sql(
      env.DB,
      `INSERT INTO audit(id,workspace_id,actor_id,action,resource_id,at) SELECT ?,workspace_id,actor_id,'scheduled_draft.queued',id,? FROM proposal WHERE id=?`,
      id(),
      now(),
      proposalId,
    ),
  ])
}
