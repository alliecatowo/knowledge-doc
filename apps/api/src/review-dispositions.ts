import type { Hono } from 'hono'
import { requireRepo } from './access'
import { denied, Fault, id, invalid, now, sql, stale, type Service } from './types'
import { rr } from './workspaces'

export type ReviewDisposition = {status: 'open' | 'dismissed'; revision: number}
export const initialDisposition: ReviewDisposition = {status:'open', revision:0}

export const receiptDispositions = `(SELECT json_group_object(d.finding_id,json_object('status',d.status,'revision',d.revision))
  FROM hosted_finding_disposition d WHERE (d.workspace_id,d.repository_id,d.review_id)=(h.workspace_id,h.repository_id,h.id))`

// The caller binds workspace, repository, review and finding in that order.
export const findingIsOpen = `NOT EXISTS(SELECT 1 FROM hosted_finding_disposition
  WHERE workspace_id=? AND repository_id=? AND review_id=? AND finding_id=? AND status='dismissed')`
const proposalDecision = 'FROM hosted_finding_disposition d WHERE (d.workspace_id,d.repository_id,d.review_id,d.finding_id)=(proposal.workspace_id,proposal.repository_id,proposal.hosted_review_id,proposal.engine_id)'
export const proposalFindingOpen = `NOT EXISTS(SELECT 1 ${proposalDecision} AND d.status='dismissed')`
export const proposalDispositionRevision = `coalesce((SELECT d.revision ${proposalDecision}),0)`
export class ReviewDispositionChanged extends Fault {
  constructor() { super(409, 'CONFLICT', 'This finding changed. Reopen a dismissed finding before approving its patch.') }
}
export const dismissedFinding = () => new ReviewDispositionChanged()

// Restrict the *write* to exactly the source the caller is allowed to read, even if
// the assessment or local grant changed after the live GitHub permission check.
const target = `WITH target AS (
  SELECT h.workspace_id,h.repository_id,h.id AS review_id,json_extract(f.value,'$.id') AS finding_id,
    coalesce(d.status,'open') AS status,coalesce(d.revision,0) AS revision
  FROM hosted_review h
  JOIN run a ON (a.workspace_id,a.repository_id,a.id,a.generation)=(h.workspace_id,h.repository_id,h.run_id,h.generation)
  JOIN repository r ON (r.workspace_id,r.id,r.generation,r.source_sha,r.policy_digest)=(h.workspace_id,h.repository_id,h.generation,h.head_sha,h.policy_digest)
  JOIN workspace w ON w.id=r.workspace_id AND w.status='active'
  JOIN installation i ON (i.workspace_id,i.id)=(r.workspace_id,r.installation_id) AND i.state='active'
  JOIN repo_grant g ON (g.workspace_id,g.repository_id)=(r.workspace_id,r.id) AND g.role IN ('maintain','admin')
  JOIN membership m ON (m.workspace_id,m.user_id)=(g.workspace_id,g.user_id) AND m.status='active' AND m.role IN ('owner','admin','maintainer')
  JOIN json_each(h.findings_json) f ON json_extract(f.value,'$.id')=?
  LEFT JOIN hosted_finding_disposition d ON (d.workspace_id,d.repository_id,d.review_id,d.finding_id)=(h.workspace_id,h.repository_id,h.id,json_extract(f.value,'$.id'))
  WHERE h.workspace_id=? AND h.repository_id=? AND h.id=? AND h.generation=? AND m.user_id=? AND h.state='completed'
    AND r.state IN ('active','preview','paused') AND a.artifact_key IS NOT NULL AND h.expires_at>? AND a.expires_at>?
    AND NOT EXISTS(SELECT 1 FROM deletion_tombstone WHERE workspace_id=w.id)
)`

export function registerReviewDispositions(app: Hono<Service>) {
  app.put(rr + '/inference/reviews/:reviewId/findings/:findingId/disposition', async c => {
    const repo = await requireRepo(c, 'maintain')
    const body = await c.req.json<any>().catch(() => null)
    if (!body || Object.keys(body).length !== 1 || !['open','dismissed'].includes(body.status))
      throw invalid('Choose open or dismissed for this finding.')
    const match = /^(?:"(0|[1-9]\d*)"|(0|[1-9]\d*))$/.exec(c.req.header('If-Match') ?? '')
    const expected = Number(match?.[1] ?? match?.[2])
    if (!Number.isSafeInteger(expected)) throw stale()
    const actor = c.get('actor').id, review = c.req.param('reviewId'), finding = c.req.param('findingId')
    const current = Date.now(), change = id()
    const scope = [finding, repo.workspace_id, repo.id, review, repo.generation, actor, current, current]
    const result = await c.env.DB.batch([
      sql(c.env.DB, target + ` INSERT INTO hosted_finding_disposition(workspace_id,repository_id,review_id,finding_id,status,revision,last_change)
        SELECT workspace_id,repository_id,review_id,finding_id,?,revision+1,? FROM target WHERE revision=? AND status!=?
        ON CONFLICT(workspace_id,repository_id,review_id,finding_id) DO UPDATE SET status=excluded.status,revision=excluded.revision,last_change=excluded.last_change`,
        ...scope, body.status, change, expected, body.status),
      sql(c.env.DB, `INSERT INTO audit(id,workspace_id,actor_id,action,resource_id,at)
        SELECT ?,workspace_id,?,?,review_id,? FROM hosted_finding_disposition
        WHERE workspace_id=? AND repository_id=? AND review_id=? AND finding_id=? AND last_change=?`,
        change, actor, body.status==='open'?'reader_finding.reopened':'reader_finding.dismissed', now(),
        repo.workspace_id, repo.id, review, finding, change),
      sql(c.env.DB, `UPDATE proposal SET status='validated',revision=revision+1,actor_id=NULL WHERE status='approved'
        AND workspace_id=? AND repository_id=? AND hosted_review_id=? AND engine_id=? AND EXISTS (SELECT 1 FROM hosted_finding_disposition
          WHERE workspace_id=? AND repository_id=? AND review_id=? AND finding_id=? AND status='dismissed' AND last_change=?)`,
        repo.workspace_id,repo.id,review,finding,repo.workspace_id,repo.id,review,finding,change),
      sql(c.env.DB, target + ' SELECT status,revision FROM target', ...scope),
    ])
    const state = result[3].results[0] as ReviewDisposition | undefined
    if (!state) throw denied()
    // An immediate delivery retry returns the outcome. A later reopen/dismiss cycle
    // advances the revision and cannot be overwritten by an older tab.
    if (state.status !== body.status || !(state.revision === expected || state.revision === expected + 1)) throw stale()
    return c.json(state)
  })
}
