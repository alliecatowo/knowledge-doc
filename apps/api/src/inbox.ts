import { authorizeRepo, requireMember, requireRepo } from "./access";
import { retainedInboxReviews, type ReviewPosition } from "./hosted-inference";
import { currentAssessment } from "./runs";
import { denied, Fault, invalid, now, sql, type Ctx, type Repository } from "./types";

interface Reference { path:string; commit_sha:string; locator:string }
interface Item {
  id:string; repository_id:string; repository_name:string; run_id:string; review_id?:string; created_at:string;
  origin:"deterministic"|"hosted_ai"|"provider_ai"; status:string; severity:string|null; summary:string;
  detail:string; rule:string; evidence:Reference[];
}
type Cursor = {repoId:string; before?:ReviewPosition; offset?:number};
const repositoryPageSize = 3;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function cursorFor(c:Ctx, repository?:string):Cursor {
  const value = c.req.query("cursor");
  if (value === undefined) return {repoId:""};
  // The previous workspace cursor was a repository offset. Honor in-flight requests.
  if (!repository && /^\d{1,7}$/.test(value)) return {repoId:"", offset:Number(value)};
  const [repoId, created_at, id, ...rest] = value.split("~");
  if (uuid.test(repoId) && (!repository || repository===repoId) && !rest.length) {
    if (created_at===undefined && !repository) return {repoId};
    if (timestamp.test(created_at) && uuid.test(id)) return {repoId, before:{created_at,id}};
  }
  throw invalid("Use a valid findings cursor.");
}

function reviewCursor(repoId:string, position:ReviewPosition) {
  return [repoId,position.created_at,position.id].join("~");
}

async function findingsFor(c: Ctx, repo: Repository, before?:ReviewPosition) {
  const [assessment, ai] = await Promise.all([
    before ? null : currentAssessment(c.env, repo),
    retainedInboxReviews(c.env, repo, undefined, undefined, {before}),
  ]);
  const identity = { repository_id:repo.id, repository_name:repo.full_name };
  const repository = {id:repo.id, full_name:repo.full_name, assessment:"not_assessed", incomplete:false};
  const data: Item[] = [];
  if (assessment) {
    const {run, artifact} = assessment;
    repository.assessment = artifact.report.status;
    repository.incomplete = !artifact.report.completed;
    const decisions = await sql(c.env.DB,
      "SELECT finding_id FROM finding_decision WHERE workspace_id=? AND repository_id=? AND decision!='reopen' AND (expires_at IS NULL OR expires_at>?)",
      repo.workspace_id, repo.id, now()).all<{finding_id:string}>();
    const suppressed = new Set(decisions.results.map(row=>row.finding_id));
    for (const f of artifact.findings) {
      if (suppressed.has(f.id)) continue;
      data.push({
        ...identity, id:f.id, run_id:run.id, origin:"deterministic", status:f.status, severity:f.severity,
        summary:f.summary, detail:f.confidence_basis, rule:f.rule_id, created_at:run.completed_at ?? run.created_at,
        evidence:f.evidence.flatMap(e=>e.commit_sha ? [{path:e.path,commit_sha:e.commit_sha,locator:e.locator}] : []),
      });
    }
  } else if (!before) {
    const recent = await sql(c.env.DB,
      "SELECT status,artifact_key,expires_at FROM run WHERE workspace_id=? AND repository_id=? AND generation=? AND mode='check' ORDER BY created_at DESC,id DESC LIMIT 1",
      repo.workspace_id, repo.id, repo.generation).first<{status:string;artifact_key:string|null;expires_at:number|null}>();
    if (recent) {
      repository.assessment = recent.status;
      if (["succeeded","incomplete"].includes(recent.status)) {
        repository.assessment = recent.artifact_key && (recent.expires_at ?? 0)>Date.now() ? "unavailable" : "expired";
      }
    }
  }
  for (const review of ai.reviews) {
    for (const f of review.findings) {
      if (f.disposition.status === "dismissed") continue;
      data.push({
        ...identity, id:f.id, run_id:review.run_id, review_id:review.id,
        origin:review.billing_mode==="byok" ? "provider_ai" : "hosted_ai", status:f.kind,
        severity:null, summary:f.summary, detail:f.recommendation, rule:review.model_id, created_at:review.created_at,
        evidence:[f.documentation,f.source].map(e=>({path:e.path,commit_sha:review.head_sha,locator:"L"+e.line})),
      });
    }
  }
  // Live access was checked before reading evidence. A webhook or grant change can arrive during the R2 read.
  const current = await sql(c.env.DB, `SELECT 1 FROM repository r
    JOIN workspace w ON w.id=r.workspace_id AND w.status='active'
    JOIN installation i ON (i.workspace_id,i.id)=(r.workspace_id,r.installation_id) AND i.state='active'
    JOIN repo_grant g ON (g.workspace_id,g.repository_id)=(r.workspace_id,r.id)
    JOIN membership m ON (m.workspace_id,m.user_id)=(g.workspace_id,g.user_id) AND m.status='active' AND m.role!='billing'
    WHERE r.workspace_id=? AND r.id=? AND r.generation=? AND r.source_sha IS ? AND r.policy_digest IS ?
      AND r.state NOT IN ('revoked','deleting') AND g.user_id=?
      AND NOT EXISTS (SELECT 1 FROM deletion_tombstone t WHERE t.workspace_id=r.workspace_id)`,
    repo.workspace_id, repo.id, repo.generation, repo.source_sha, repo.policy_digest, c.get("actor").id).first();
  if (!current) throw denied();
  const checkedAt = Date.now();
  const retained = data.filter(f => {
    const expiry = f.review_id ? ai.sourceExpiry.get(f.review_id) : assessment?.run.expires_at;
    return (expiry ?? 0) > checkedAt;
  });
  if (assessment && (assessment.run.expires_at ?? 0) <= checkedAt) repository.assessment = "expired";
  return {data:retained, repositories:before ? [] : [repository], next:ai.next};
}

export async function repositoryInbox(c: Ctx) {
  const repo = await requireRepo(c);
  const cursor = cursorFor(c, repo.id);
  const {data,repositories,next} = await findingsFor(c, repo, cursor.before);
  return c.json({data,repositories,next_cursor:next ? reviewCursor(repo.id,next) : null});
}

export async function workspaceInbox(c: Ctx) {
  const member = await requireMember(c);
  if (member.role === "billing") throw denied();
  const cursor = cursorFor(c);
  // Resume at the same repository for its next page of AI reviews, otherwise move on.
  const grants = await sql(c.env.DB,
    `SELECT repository_id FROM repo_grant WHERE workspace_id=? AND user_id=? AND repository_id ${cursor.before ? ">=" : ">"} ?
     ORDER BY repository_id LIMIT ? OFFSET ?`,
    member.workspace_id, member.user_id, cursor.repoId, repositoryPageSize+1, cursor.offset ?? 0).all<{repository_id:string}>();
  const data:Item[] = [], repositories = [];
  let lastAuthorized:string | undefined;
  for (const grant of grants.results.slice(0,repositoryPageSize)) {
    try {
      const repo = await authorizeRepo(c.env, member.workspace_id, grant.repository_id, member.user_id);
      const inbox = await findingsFor(c, repo, repo.id === cursor.repoId ? cursor.before : undefined);
      lastAuthorized = repo.id;
      data.push(...inbox.data);
      repositories.push(...inbox.repositories);
      if (inbox.next) return c.json({data,repositories,next_cursor:reviewCursor(repo.id,inbox.next)});
    } catch(error) {
      if (!(error instanceof Fault && [403,404].includes(error.status))) throw error;
    }
  }
  let next:string|null = null;
  if (grants.results.length > repositoryPageSize) {
    const lastId = grants.results[repositoryPageSize-1].repository_id;
    if (lastId === lastAuthorized) next = lastId;
    else {
      // A stale local grant must not expose an inaccessible repository ID in a response cursor.
      const count = await sql(c.env.DB,
        "SELECT count(*) FROM repo_grant WHERE workspace_id=? AND user_id=? AND repository_id<=?",
        member.workspace_id, member.user_id, lastId).first<number>("count(*)");
      next = String(count);
    }
  }
  return c.json({data,repositories,next_cursor:next});
}
