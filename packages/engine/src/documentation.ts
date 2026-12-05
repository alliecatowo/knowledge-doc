import { parser } from "@lezer/markdown";
import { safePath } from "./policy.ts";

const safeFragment = (value:string) => value.length <= 180 && !/\p{Cc}/u.test(value);
export function documentPage(path:string, text:string, files:readonly string[], root:string) {
  const paths = new Set(files);
  const headings:{title:string; level:number; line:number; anchor:string}[] = [];
  const links:{offset:number;label:string; target:string; line:number; path:string|null; anchor:string|null; status:"page"|"asset"|"missing"|"external"|"unverified"}[]=[];
  const slugs = new Set<string>();
  const starts = [0];
  for (let i=0; i<text.length; i++) if (text[i]==="\n") starts.push(i+1);
  function line(offset:number) { let lo=0,hi=starts.length; while(lo+1<hi){const m=(lo+hi)>>>1; if(starts[m]!<=offset)lo=m;else hi=m} return lo+1; }
  // Front matter is configuration. Its values do not describe headings or reader navigation.
  const front = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)/.exec(text)?.[0].length ?? 0;
  const body=text.slice(front);
  let truncated=false;
  function destination(raw:string) {
    const none={path:null,anchor:null};
    if (/^https?:\/\//i.test(raw) || /^mailto:/i.test(raw)) return {...none,status:"external" as const};
    if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(raw)) return {...none,status:"unverified" as const};
    const hash=raw.indexOf("#");
    try {
      const anchor=hash<0?null:decodeURIComponent(raw.slice(hash+1));
      const local=decodeURIComponent((hash<0?raw:raw.slice(0,hash)).split("?")[0]!);
      if ((anchor && !safeFragment(anchor)) || /[\\\p{Cc}]/u.test(local)) return {...none,status:"unverified" as const};
      if (!local) return {path,anchor,status:"page" as const};
      const parts=local.startsWith("/") ? root.split("/").filter(Boolean) : path.split("/").slice(0,-1);
      for (const part of local.split("/")) {
        if(part===".."){if(!parts.length)return {...none,status:"unverified" as const};parts.pop()}
        else if(part && part!==".")parts.push(part);
      }
      const base=parts.join("/").replace(/\.html$/i,"");
      const candidates=[base,base+".md",base+".mdx",...[ "index.md","README.md","Home.md"].map(p=>base?base+"/"+p:p)];
      const match=candidates.find(candidate=>safePath(candidate)&&paths.has(candidate));
      if(!match)return {path:null,anchor,status:"missing" as const};
      return {path:match,anchor,status:/\.mdx?$/i.test(match)?"page" as const:"asset" as const};
    } catch { return {...none,status:"unverified" as const}; }
  }
  parser.parse(body).iterate({enter(n){
    const raw=body.slice(n.from,n.to);
    const h=/^(?:ATX|Setext)Heading([1-6])$/.exec(n.name);
    if(h) {
      if(headings.length>=180){truncated=true;return false}
      const title=raw.replace(/^#{1,6}[ \t]+/,"").replace(/\n[=-]+\s*$/,"").replace(/\s+#+\s*$/,"").trim();
      const explicit=/\s*\{#([\w.-]+)\}\s*$/.exec(title);
      const clean=title.slice(0,explicit?.index??title.length).replace(/!?(?:\[([^\]]+)\])\([^)]*\)/g,"$1").replace(/[`*_~]/g,"").trim();
      const base=explicit?.[1]??clean.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu,"").trim().replace(/\s+/g,"-");
      let anchor=base, index=0;while(slugs.has(anchor))anchor=base+"-"+(++index);slugs.add(anchor);
      headings.push({title:clean.slice(0,240),level:Number(h[1]),line:line(front+n.from),anchor});
    } else if(n.name==="URL" && n.node.parent?.name==="Link") {
      if(links.length>=300){truncated=true;return false}
      const target=raw.replace(/^<|>$/g,"");
      const parent=n.node.parent, label=body.slice(parent.from,n.from).match(/^\[([^\]]*)\]/)?.[1]??target;
      links.push({offset:n.from,label:label.slice(0,240),target:target.slice(0,500),line:line(front+n.from),...destination(target)});
    } else if(n.name==="Paragraph") {
      // GitHub Wiki's bracket syntax is plain text to CommonMark. Ignore code and standard links.
      const protectedRanges:{from:number;to:number}[]=[];
      n.node.toTree().iterate({enter(v){if(["InlineCode","Link","Image","Escape"].includes(v.name))protectedRanges.push({from:v.from,to:v.to})}});
      for(const match of raw.matchAll(/(?<!\\)\[\[([^\]\n]{1,240})\]\]/g)){
        if(protectedRanges.some(r=>match.index>=r.from&&match.index<r.to))continue;
        if(links.length>=300){truncated=true;break}
        const [label,dest] = match[1]!.split("|");const target=(dest??label)!.trim().replaceAll(" ","-");
        links.push({offset:n.from+match.index,label:label!.trim(),target,line:line(front+n.from+match.index),...destination(target)});
      }
    }
  }});
  return {title:headings.find(h=>h.level===1)?.title??path.split("/").at(-1)!.replace(/\.mdx?$/i,""),headings,links:links.sort((a,b)=>a.offset-b.offset).map(({offset:_offset,...link})=>link),truncated,
    dynamic:/\.mdx$/i.test(path)&&/(^\s*(?:import|export)\s|\{|<[A-Za-z])/m.test(body)};
}

const siteMarkers = [
  ["vitepress", /(?:^|\/)\.vitepress\/config\.[cm]?[jt]s$/],
  ["zola", /(?:^|\/)zola\.toml$/],
  ["sphinx", /(?:^|\/)conf\.py$/],
  ["mkdocs", /(?:^|\/)mkdocs\.ya?ml$/],
  ["docusaurus", /(?:^|\/)docusaurus\.config\.[cm]?[jt]s$/],
] as const;
export function siteConfiguration(path: string) {
  for (const [format, marker] of siteMarkers) {
    const match = marker.exec(path);
    if (match) return { format, root: path.slice(0, match.index) };
  }
}

export function documentationSources(files: readonly string[], pages: readonly string[]) {
  type Source = { format: NonNullable<ReturnType<typeof siteConfiguration>>["format"] | "wiki" | "markdown";
    path: string | null; page_count: number; first_page: string | null };
  const byRoot = new Map<string, Source[]>();
  for (const file of files) {
    const marker = siteConfiguration(file);
    if (!marker) continue;
    const sources = byRoot.get(marker.root) ?? [];
    if (sources.some(source => source.format === marker.format)) continue;
    sources.push({format:marker.format,path:file,page_count:0,first_page:null});
    byRoot.set(marker.root, sources);
  }
  const other: Source = {format:"markdown", path:null, page_count:0, first_page:null};
  for (const path of [...pages].sort()) {
    const parts = path.split("/");
    parts.pop();
    let sources = byRoot.get(parts.join("/"));
    while (!sources && parts.length) {
      parts.pop();
      sources = byRoot.get(parts.join("/"));
    }
    if (!sources && /^home\.md$/i.test(path)) other.format = "wiki";
    for (const source of sources ?? [other]) {
      source.page_count++;
      const entryPage = /(?:^|\/)(?:index|_index|home)\.md$/i;
      if (!source.first_page || (entryPage.test(path) && !entryPage.test(source.first_page))) source.first_page = path;
    }
  }
  const detected = [...byRoot.values()].flat();
  if (other.page_count) detected.push(other);
  const limit = 24;
  return { sources: detected.slice(0,limit), limited: detected.length > limit, has_site: byRoot.size > 0 };
}
