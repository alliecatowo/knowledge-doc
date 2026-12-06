import { needsCorroboration } from "@doc-maintain/engine/reader-review";
import { inScope, replaceGuideProse, safePath, secretOrVendor } from "@doc-maintain/engine";
import type { Hono } from "hono";
import { presentFinding, type HostedFinding } from "./hosted-model";
import { requireRepo } from "./access";
import { allowedProposal } from "./authoring";
import { boundedBlob } from "./documentation";
import { ghRepoPath, repositoryClient } from "./github";
import { findRun, getArtifact, proposalFields, type Artifact } from "./runs";
import { headSha } from "./snapshot";
import { audit, denied, digest, Fault, id, key, sql, stale, type Bindings, type Repository, type Run, type Service, type Proposal } from "./types";
import { rr } from "./workspaces";

const ineligible = () => new Fault(422,"UNSUPPORTED_SCOPE","This suggestion cannot be prepared as a unique, policy-allowed edit to ordinary Markdown prose. Review the guide manually.");
export async function retainedGuideEdit(env:Bindings,repo:Repository,run:Run,artifact:Artifact,reviewId:string,findingId:string) {
  const head=artifact.report.head_sha, policy=artifact.policy;
  if (!head || repo.source_sha!==head || !artifact.report.completed || artifact.policyComparisonOnly ||
    policy.enabled===false || policy.pull_requests?.maintenance===false || repo.policy_digest!==artifact.report.policy_digest)throw stale();
  const receipt=await sql(env.DB,`SELECT findings_json FROM hosted_review WHERE workspace_id=? AND repository_id=? AND id=?
    AND run_id=? AND head_sha=? AND policy_digest=? AND generation=? AND state='completed' AND expires_at>?`,
    repo.workspace_id,repo.id,reviewId,run.id,head,repo.policy_digest,repo.generation,Date.now()).first<string>("findings_json");
  if(!receipt)throw denied();
  const finding=(JSON.parse(receipt) as HostedFinding[]).find(f=>f.id===findingId);
  if(!finding)throw denied();
  if(finding.kind!=="supported_edit" || needsCorroboration(finding) || !finding.original || !finding.replacement || !/\.md$/i.test(finding.documentation.path))throw ineligible();
  const doc=finding.documentation,ref=finding.source;
  if(!inScope(doc.path,policy.docs) || !inScope(ref.path,ref.kind==="documentation"?policy.docs:policy.source) ||
    [doc,ref].some(e=>!safePath(e.path)||secretOrVendor(e.path)))throw ineligible();
  const git=await repositoryClient(env,repo.installation_id,repo.github_repo_id),root=ghRepoPath(repo.full_name)+"/git";
  if(await headSha(git,repo.full_name,repo.default_branch)!==head)throw stale();
  const commit=await git<{sha:string;tree:{sha:string}}>(root+"/commits/"+head);
  if(commit.sha!==head || !/^[0-9a-f]{40}$/.test(commit.tree.sha))throw stale();
  const tree=await git<{truncated:boolean;tree:{path:string;mode:string;sha:string;type:string;size:number}[]}>(root+"/trees/"+commit.tree.sha+"?recursive=1");
  if(tree.truncated)throw stale();
  const entry=tree.tree.find(e=>e.path===doc.path && e.sha===doc.blob_id);
  if(!entry || !tree.tree.some(e=>e.path===ref.path && e.sha===ref.blob_id && e.type==="blob" && ["100644","100755"].includes(e.mode)))throw stale();
  const before=await boundedBlob(git,root,entry,Math.min(65536,policy.limits?.max_file_bytes??65536,policy.limits?.max_fetched_bytes??65536));
  const after=replaceGuideProse(before,doc.line,doc.excerpt,finding.original,finding.replacement);
  if(!after)throw ineligible();
  const change={path:doc.path,before,after};
  if(!allowedProposal("maintenance",[change],policy))throw ineligible();
  return {change, citations: [presentFinding(finding).documentation, ref].map(({path, line}) => ({path, line})), proposal_digest:await digest(JSON.stringify(["reader-edit",repo.id,run.id,reviewId,finding.id,repo.policy_digest,head,doc.path,doc.blob_id,await digest(after)]))};
}
export function registerReviewEdits(app:Hono<Service>) {
  app.post(rr+"/inference/reviews/:reviewId/findings/:findingId/proposal",async c=>{
    const repo=await requireRepo(c,"maintain"),reviewId=c.req.param("reviewId"),finding=c.req.param("findingId");
    if (!reviewId || !finding) throw denied();
    key(c);
    const b=await c.req.json().catch(()=>null);
    if(!b || Object.keys(b).length!==2 || typeof b.run_id!=="string" || !/^[0-9a-f]{40}$/.test(b.expected_head_sha??""))throw stale();
    const run=await findRun(c.env,repo,b.run_id),artifact=await getArtifact(c.env,run);
    if(artifact.report.head_sha!==b.expected_head_sha)throw stale();
    const patch=await retainedGuideEdit(c.env,repo,run,artifact,reviewId,finding);
    const current=await requireRepo(c,"maintain");
    if(current.generation!==repo.generation || current.source_sha!==repo.source_sha || current.policy_digest!==repo.policy_digest)throw stale();
    const result=await sql(c.env.DB,`INSERT INTO proposal(id,workspace_id,repository_id,run_id,engine_id,hosted_review_id,proposal_digest,expected_head_sha,policy_digest,summary,finding_ids)
      SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM hosted_review h JOIN repository r ON r.id=h.repository_id AND r.workspace_id=h.workspace_id
      WHERE h.id=? AND h.workspace_id=? AND h.repository_id=? AND h.run_id=? AND h.generation=r.generation AND h.head_sha=r.source_sha AND h.policy_digest=r.policy_digest AND h.state='completed' AND h.expires_at>?)
      ON CONFLICT(workspace_id,repository_id,proposal_digest) DO NOTHING RETURNING *`,
      id(),repo.workspace_id,repo.id,run.id,finding,reviewId,patch.proposal_digest,repo.source_sha,repo.policy_digest,"Update " + patch.change.path + ".",JSON.stringify([finding]),
      reviewId,repo.workspace_id,repo.id,run.id,Date.now()).first<Proposal>();
    if(result){await audit(c.env.DB,repo.workspace_id,c.get("actor").id,"reader_proposal.prepared",result.id).run();return c.json(proposalFields(result),201)}
    const existing=await sql(c.env.DB,"SELECT * FROM proposal WHERE workspace_id=? AND repository_id=? AND proposal_digest=?",repo.workspace_id,repo.id,patch.proposal_digest).first<Proposal>();
    if(!existing)throw stale();
    return c.json(proposalFields(existing));
  });
}
