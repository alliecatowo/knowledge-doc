import type { Hono } from "hono";
import { documentPage, inScope, POLICY_PATHS, readPolicy, safePath, secretOrVendor } from "@doc-maintain/engine";
import { requireRepo } from "./access";
import { ghRepoPath, repositoryClient, type Git } from "./github";
import { headSha } from "./snapshot";
import { Fault, denied, invalid, stale, type Service } from "./types";
import { rr } from "./workspaces";

type Entry = {path:string;mode:string;type:string;sha:string;size:number};
const oid=/^[0-9a-f]{40}$/;
export async function boundedBlob(git:Git, root:string, entry:Entry, limit:number) {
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
export function registerDocumentation(app:Hono<Service>) {
  app.get(rr+"/documentation",async c=>{
    const r=await requireRepo(c), git=await repositoryClient(c.env,r.installation_id,r.github_repo_id), root=ghRepoPath(r.full_name)+"/git";
    const sha=await headSha(git,r.full_name,r.default_branch);
    if(c.req.query("revision") && c.req.query("revision")!==sha)throw stale();
    const commit=await git<{sha:string;tree:{sha:string}}>(root+"/commits/"+sha);
    if(commit.sha!==sha || !oid.test(commit.tree.sha))throw stale();
    const tree=await git<{tree:Entry[];truncated:boolean}>(root+"/trees/"+commit.tree.sha+"?recursive=1");
    if(tree.truncated)throw new Fault(422,"ANALYSIS_INCOMPLETE","GitHub returned a partial repository tree, so its page and policy boundaries could not be confirmed.");
    const config=tree.tree.filter(e=>POLICY_PATHS.includes(e.path));
    if(config.length>1)throw invalid("Keep exactly one repository policy file to open the documentation map.");
    const policy=readPolicy(await Promise.all(config.map(async e=>({path:e.path,text:await boundedBlob(git,root,e,65536)}))));
    const files=tree.tree.filter(e=>e.type==="blob"&&["100644","100755"].includes(e.mode)&&safePath(e.path)&&!secretOrVendor(e.path));
    const allPages=files.filter(e=>/\.mdx?$/i.test(e.path)&&inScope(e.path,policy.docs)&&(!policy.docs.formats || policy.docs.formats.includes(e.path.endsWith(".mdx")?"mdx":"markdown")));
    const roots=files.flatMap(e=>/^(?:.*\/)?\.vitepress\/config\.(?:[cm]?[jt]s|mts)$/.test(e.path)?[e.path.split(".vitepress/")[0]!.replace(/\/$/,"")]:[]);
    const pages=allPages.map(e=>e.path).sort();
    const pageSet=new Set(pages);
    const start=pages.find(p=>/^home\.md$/i.test(p))??pages.find(p=>/^(?:docs\/)?index\.md$/i.test(p))??pages.find(p=>/^readme\.md$/i.test(p))??pages[0]??null;
    const asked=c.req.query("page"), chosen=allPages.find(e=>e.path===(asked??start));
    if(asked&&!chosen)throw denied();
    const cap=2000, selectedPaths=pages.slice(0,cap);
    if(chosen && !selectedPaths.includes(chosen.path))selectedPaths.push(chosen.path);
    const siteRoots=roots.filter(p=>!p || chosen?.path.startsWith(p+"/")).sort((a,b)=>b.length-a.length);
    const kind=roots.length?"vitepress":pages.some(p=>/^home\.md$/i.test(p))?"wiki":"markdown";
    const data={revision:sha,kind,default_page:start,pages:selectedPaths,total_pages:pages.length,limited:pages.length>cap};
    if(!chosen)return c.json({...data,selected:null});
    const limit=Math.min(65536,policy.limits?.max_file_bytes??65536,policy.limits?.max_fetched_bytes??65536);
    if(chosen.size>limit)return c.json({...data,selected:{path:chosen.path,title:chosen.path,headings:[],links:[],dynamic:false,truncated:true,limitation:"This page exceeds the configured size limit."}});
    const text=await boundedBlob(git,root,chosen,limit);
    const selected={path:chosen.path,...documentPage(chosen.path,text,files.filter(e=>!(/\.mdx?$/i.test(e.path))||pageSet.has(e.path)).map(e=>e.path),siteRoots[0]??""),limitation:null};
    return c.json({...data,selected});
  });
}
