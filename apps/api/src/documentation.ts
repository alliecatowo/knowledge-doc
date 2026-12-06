import type { Hono } from "hono";
import { documentPage, documentationSources, publicationNavigation, inScope, POLICY_PATHS, readPolicy, safePath, secretOrVendor } from "@doc-maintain/engine";
import { authorizeRepo, requireMember, requireRepo } from "./access";
import { ghRepoPath, repositoryClient, type Git } from "./github";
import { headSha } from "./snapshot";
import { Fault, denied, invalid, sql, stale, type Bindings, type Repository, type Service } from "./types";
import { hasAuthoring } from "./authoring";
import { rr, ws } from "./workspaces";

export type DocumentationEntry = {path:string;mode:string;type:string;sha:string;size:number};
const oid=/^[0-9a-f]{40}$/;
export async function boundedBlob(git:Git, root:string, entry:DocumentationEntry, limit:number) {
  if(!oid.test(entry.sha) || !["100644","100755"].includes(entry.mode) || entry.type!=="blob" ||
    !Number.isSafeInteger(entry.size) || entry.size<0 || entry.size>limit)
    throw new Fault(422,"ANALYSIS_INCOMPLETE","This page exceeds the configured size limit or is not a regular text file.");
  const blob=await git<{sha:string;size:number;encoding:string;content:string}>(root+"/blobs/"+entry.sha);
  if(blob.sha!==entry.sha || blob.size!==entry.size || blob.encoding!=="base64" || blob.content.length>2*limit+1024) throw stale();
  const bytes=Uint8Array.from(atob(blob.content),char=>char.charCodeAt(0));
  const header=new TextEncoder().encode("blob "+bytes.byteLength+"\0"), preimage=new Uint8Array(header.length+bytes.length);
  preimage.set(header);preimage.set(bytes,header.length);
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-1",preimage)),b=>b.toString(16).padStart(2,"0")).join("");
  if(bytes.length!==entry.size || hash!==entry.sha) throw stale();
  try{const text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);if(!text.includes("\0"))return text}catch{/* binary */}
  throw new Fault(422,"UNSUPPORTED_SCOPE","This page is not UTF-8 Markdown.");
}
export async function pinnedDocumentationTree(git:Git, root:string, sha:string) {
  const commit = await git<{sha:string;tree:{sha:string}}>(root+"/commits/"+sha);
  if (commit.sha !== sha || !oid.test(commit.tree.sha)) throw stale();
  const tree = await git<{sha?:string;tree:DocumentationEntry[];truncated:boolean}>(root+"/trees/"+commit.tree.sha+"?recursive=1");
  if (tree.sha && tree.sha !== commit.tree.sha) throw stale();
  if (tree.truncated !== false) throw new Fault(422,"ANALYSIS_INCOMPLETE","GitHub returned a partial repository tree, so its page and policy boundaries could not be confirmed.");
  return tree;
}
export async function documentationTree(env: Bindings, repo: Repository, expected?: string, client?: Git) {
  const git = client ?? await repositoryClient(env, repo.installation_id, repo.github_repo_id);
  const root = ghRepoPath(repo.full_name) + "/git";
  const sha = await headSha(git, repo.full_name, repo.default_branch);
  if (expected && expected !== sha) throw stale();
  const tree = await pinnedDocumentationTree(git,root,sha);
  const config = tree.tree.filter(e => POLICY_PATHS.includes(e.path));
  if (config.length > 1) throw invalid("Keep exactly one repository policy file to browse documentation.");
  const policyFiles = await Promise.all(config.map(async e => ({path:e.path,text:await boundedBlob(git,root,e,65536)})));
  let policy:ReturnType<typeof readPolicy>;
  try { policy=readPolicy(policyFiles); } catch { throw invalid("The current default branch has an invalid documentation policy. Validate the policy and try again."); }
  const entries = tree.tree.filter(entry => entry.type !== "tree" && safePath(entry.path) && !secretOrVendor(entry.path));
  const files = entries.filter(e => e.type === "blob" && ["100644","100755"].includes(e.mode));
  const allowedPage = (path:string) => inScope(path,policy.docs) &&
    (!policy.docs.formats || policy.docs.formats.includes(/\.mdx$/i.test(path) ? "mdx" : "markdown"));
  const allPages = files.filter(entry => /\.mdx?$/i.test(entry.path) && allowedPage(entry.path));
  return {git, root, sha, policy, files, allPages, entries, allowedPage, policyBytes:config.reduce((sum,e)=>sum+e.size,0)};
}

export function registerDocumentation(app:Hono<Service>) {
  app.get(ws + "/documentation-sources", async c => {
    const member = await requireMember(c);
    if (member.role === "billing") throw denied();
    const cursor = c.req.query("cursor") ?? "0";
    if (!/^\d{1,7}$/.test(cursor)) throw invalid("Use a valid documentation sources cursor.");
    const offset = Number(cursor), pageSize = 3;
    const grants = await sql(c.env.DB,
      "SELECT repository_id FROM repo_grant WHERE workspace_id=? AND user_id=? ORDER BY repository_id LIMIT ? OFFSET ?",
      member.workspace_id, member.user_id, pageSize + 1, offset).all<{repository_id:string}>();
    let authoringAllowed = false;
    if (["owner","admin"].includes(member.role)) {
      try {
        await hasAuthoring(c.env, member.workspace_id);
        authoringAllowed = true;
      } catch (error) {
        if (!(error instanceof Fault && error.status === 403)) throw error;
      }
    }
    const data = [];
    for (const grant of grants.results.slice(0, pageSize)) {
      let repo;
      try { repo = await authorizeRepo(c.env, member.workspace_id, grant.repository_id, member.user_id); }
      catch(error) {
        if (error instanceof Fault && [403,404].includes(error.status)) continue;
        throw error;
      }
      const repoInfo = {repository_id:repo.id, full_name:repo.full_name, branch:repo.default_branch};
      const assessment = await sql(c.env.DB,
        "SELECT status FROM run WHERE workspace_id=? AND repository_id=? AND generation=? AND mode='check' ORDER BY created_at DESC,id DESC LIMIT 1",
        repo.workspace_id, repo.id, repo.generation).first<string>("status");
      try {
        const {sha, policy, files, allPages} = await documentationTree(c.env,repo);
        const {sources, limited, has_site} = documentationSources(files.map(file => file.path),allPages.map(page => page.path));
        const outputDir = policy.bootstrap?.output_dir;
        const occupied = outputDir && files.some(file => file.path === outputDir || file.path.startsWith(outputDir+"/"));
        const active = repo.state === 'active' || repo.state === 'preview';
        const hosted = await sql(c.env.DB,
          'SELECT id, visibility, head_sha, dirty FROM managed_site WHERE workspace_id=? AND repository_id=? AND generation=? AND published_at IS NOT NULL',
          repo.workspace_id,repo.id,repo.generation).first<{id:string;visibility:'private'|'public';head_sha:string;dirty:number}>();
        const audienceChanged = hosted?.visibility === 'public' && repo.visibility !== 'public';
        data.push({...repoInfo, revision:sha, assessment, sources, limited,
          can_deploy_site:active && repo.can_administer && policy.enabled !== false,
          hosted_site:hosted ? {id:hosted.id,visibility:audienceChanged ? 'private' : hosted.visibility,
            state:active && policy.enabled !== false && !audienceChanged && !hosted.dirty && hosted.head_sha === sha ? 'published' : 'refresh_pending'} : null,
          can_prepare_site:authoringAllowed && repo.can_administer && policy.enabled !== false && !has_site && !occupied});
      } catch {
        data.push({...repoInfo, revision:null, assessment, sources:[], limited:false, can_prepare_site:false, can_deploy_site:false, hosted_site:null});
      }
    }
    return c.json({data,next_cursor:grants.results.length>pageSize ? String(offset+pageSize) : null});
  });
  app.get(rr+"/documentation",async c=>{
    const r = await requireRepo(c);
    const {git,root,sha,policy,files,allPages,entries,allowedPage} = await documentationTree(c.env,r,c.req.query("revision"));
    const pages=allPages.map(e=>e.path).sort();
    const start=pages.find(p=>/^home\.md$/i.test(p))??pages.find(p=>/^(?:docs\/)?index\.md$/i.test(p))??pages.find(p=>/^readme\.md$/i.test(p))??pages[0]??null;
    const asked=c.req.query("page"), chosen=allPages.find(e=>e.path===(asked??start));
    if(asked&&!chosen)throw denied();
    const cap=2000, selectedPaths=pages.slice(0,cap);
    if(chosen && !selectedPaths.includes(chosen.path))selectedPaths.push(chosen.path);
    const opaque = new Set(entries.filter(entry => entry.type !== "blob" || !["100644","100755"].includes(entry.mode)).map(entry => entry.path));
    const navigation = publicationNavigation(files.map(file => file.path), {
      opaquePaths: opaque,
      allowed: path => !secretOrVendor(path) && (!/\.mdx?$/i.test(path) || allowedPage(path)),
      complete: true,
    });
    const format = chosen && navigation.rootFor(chosen.path)?.format;
    const kind = format === "vitepress" || format === "wiki" ? format : "markdown";
    const data={revision:sha,kind,default_page:start,pages:selectedPaths,total_pages:pages.length,limited:pages.length>cap};
    if(!chosen)return c.json({...data,selected:null});
    const limit=Math.min(65536,policy.limits?.max_file_bytes??65536,policy.limits?.max_fetched_bytes??65536);
    if(chosen.size>limit)return c.json({...data,selected:{path:chosen.path,title:chosen.path,headings:[],links:[],dynamic:false,truncated:true,limitation:"This page exceeds the configured size limit."}});
    const text=await boundedBlob(git,root,chosen,limit);
    const selected={path:chosen.path,...documentPage(chosen.path,text,navigation),limitation:null};
    return c.json({...data,selected});
  });
}
