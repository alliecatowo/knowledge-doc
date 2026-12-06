import type { Ctx, Repository, Run } from "./types";
import { denied, Fault, invalid, now, sql } from "./types";
import { authorizeRepo, requireMember } from "./access";
import { getArtifact } from "./runs";
import { hostedInboxReviews } from "./hosted-inference";

interface Reference {path: string; commit_sha:string; locator:string}
interface Item {
  id:string; repository_id:string; repository_name:string; run_id:string; review_id?:string; created_at:string;
  origin:"deterministic"|"hosted_ai"|"provider_ai"; status:string; severity:string|null; summary:string;
  detail:string; rule:string; evidence:Reference[];
}
// Each page covers complete repositories. A grant is rechecked with GitHub before any retained source is read.
export async function workspaceInbox(c:Ctx) {
  const m = await requireMember(c);
  if (m.role === "billing") throw denied();
  const cursor = c.req.query("cursor") ?? "0";
  if (!/^\d{1,7}$/.test(cursor)) throw invalid("Use a valid findings cursor.");
  const offset = Number(cursor), pageSize = 3;
  const grants = await sql(c.env.DB,
    "SELECT repository_id FROM repo_grant WHERE workspace_id=? AND user_id=? ORDER BY repository_id LIMIT ? OFFSET ?",
    m.workspace_id, m.user_id, pageSize + 1, offset).all<{repository_id:string}>();
  const data: Item[] = [];
  const repositories: {id:string; full_name:string; assessment:string; incomplete:boolean}[] = [];
  for (const grant of grants.results.slice(0, pageSize)) {
    let repo:Repository;
    try { repo = await authorizeRepo(c.env, m.workspace_id, grant.repository_id, m.user_id); }
    catch (error) {
      if (error instanceof Fault && [403,404].includes(error.status)) continue;
      throw error;
    }
    const latest = await sql(c.env.DB,
      "SELECT * FROM run WHERE workspace_id=? AND repository_id=? AND generation=? AND mode='check' AND status IN ('succeeded','incomplete') AND artifact_key IS NOT NULL ORDER BY created_at DESC,id DESC LIMIT 1",
      repo.workspace_id, repo.id, repo.generation).first<Run>();
    const recent = latest ? null : await sql(c.env.DB,
      "SELECT status FROM run WHERE workspace_id=? AND repository_id=? AND generation=? AND mode='check' ORDER BY created_at DESC,id DESC LIMIT 1",
      repo.workspace_id, repo.id, repo.generation).first<string>("status");
    const state = {id:repo.id, full_name:repo.full_name, assessment:latest ? "expired" : recent === "succeeded" ? "expired" : recent ?? "not_assessed", incomplete:false};
    repositories.push(state);
    if (!latest || !latest.expires_at || latest.expires_at <= Date.now()) continue;
    let artifact;
    try { artifact = await getArtifact(c.env, latest); } catch(error) {
      if (error instanceof Fault && error.status === 410) continue;
      throw error;
    }
    state.assessment = artifact.report.status;
    state.incomplete = !artifact.report.completed;
    const decisions = await sql(c.env.DB,
      "SELECT finding_id FROM finding_decision WHERE workspace_id=? AND repository_id=? AND decision!='reopen' AND (expires_at IS NULL OR expires_at>?)",
      repo.workspace_id, repo.id, now()).all<{finding_id:string}>();
    const suppressed = new Set(decisions.results.map(row => row.finding_id));
    const identity = {repository_id:repo.id, repository_name:repo.full_name, run_id:latest.id};
    for (const f of artifact.findings) if (!suppressed.has(f.id)) data.push({
      ...identity, id:f.id, origin:"deterministic", status:f.status, severity:f.severity, summary:f.summary,
      detail:f.confidence_basis, rule:f.rule_id, created_at:latest.completed_at ?? latest.created_at,
      evidence:f.evidence.flatMap(e => e.commit_sha ? [{path:e.path,commit_sha:e.commit_sha,locator:e.locator}] : []),
    });
    for (const review of await hostedInboxReviews(c.env, repo)) {
      for (const finding of review.findings) data.push({...identity, run_id:review.run_id, review_id:review.id, id:finding.id, origin:review.billing_mode==="byok"?"provider_ai":"hosted_ai", status:finding.kind,
        severity:null, summary:finding.summary, detail:finding.recommendation, rule:review.model_id, created_at:review.created_at,
        evidence:[finding.documentation, finding.source].map(e => ({path:e.path,commit_sha:review.head_sha,locator:"L"+e.line})),
      });
    }
  }
  return c.json({data, repositories, next_cursor:grants.results.length > pageSize ? String(offset+pageSize) : null});
}
