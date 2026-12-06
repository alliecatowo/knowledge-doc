import { parser, Table } from "@lezer/markdown";
import type { SyntaxNode } from "@lezer/common";
import { markdownBodyStart, markdownDestinations } from "./parse.ts";
import { safePath, secretOrVendor } from "./policy.ts";

type Format = NonNullable<ReturnType<typeof siteConfiguration>>["format"] | "wiki" | "ambiguous";
type Publication = {format: Format; root: string};
type Destination = {path: string | null; anchor: string | null; status: "page" | "asset" | "missing" | "external" | "unverified"};
export type PublicationNavigation = {
  rootFor(source: string): Publication | null;
  resolve(source: string, rawTarget: string): Destination;
};
type NavigationOptions = {allowed?: (path: string) => boolean; complete?: boolean; opaquePaths?: Iterable<string>};
const unresolved = (): Destination => ({path:null, anchor:null, status:"unverified"});
const join = (dir: string, file: string) => dir ? dir + "/" + file : file;
const pageFile = /\.mdx?$/i;
// VitePress 1.6 treats other suffixes (including ".v1") as page routes by
// default. Deployments may register additional asset extensions.
const viteAssetExtensions = new Set((
  "3g2,3gp,aac,ai,apng,au,avif,bin,bmp,cer,class,conf,crl,css,csv,dll,doc,eps,epub,exe,gif,gz,ics,ief,jar,jpe,jpeg,jpg,js,json,jsonld," +
  "m4a,man,mid,midi,mjs,mov,mp2,mp3,mp4,mpe,mpeg,mpg,mpp,oga,ogg,ogv,ogx,opus,otf,p10,p7c,p7m,p7s,pdf,png,ps,qt,roff,rtf,rtx,ser," +
  "svg,t,tif,tiff,tr,ts,tsv,ttf,txt,vtt,wav,weba,webm,webp,woff,woff2,xhtml,xml,yaml,yml,zip"
).split(","));
const safeInput = (path: string) => safePath(path) && !secretOrVendor(path);
const fragmentAllowed = (value: string) => value.length <= 180 && !/[\p{Cc}\p{Cf}]/u.test(value);

export function publicationNavigation(files: Iterable<string>, options: NavigationOptions = {}): PublicationNavigation {
  return buildNavigation(files, options);
}

function buildNavigation(files: Iterable<string>, {allowed = () => true, complete = true, opaquePaths = []}: NavigationOptions, legacyRoot?: string): PublicationNavigation {
  const opaque = new Set(opaquePaths);
  function blocked(path: string) {
    while (path) {
      if (opaque.has(path)) return true;
      const separator = path.lastIndexOf("/");
      if (separator < 0) break;
      path = path.slice(0,separator);
    }
    return false;
  }
  const paths = new Set<string>();
  const directories = new Set<string>();
  const wikiHomePages: string[] = [];
  const roots = new Map<string, Publication>();
  for (const path of files) {
    if (!safeInput(path) || blocked(path)) continue;
    paths.add(path);
    let slash = path.lastIndexOf("/");
    while (slash > 0) {
      const directory = path.slice(0,slash);
      if (directories.has(directory)) break;
      directories.add(directory);
      slash = directory.lastIndexOf("/");
    }
    if (/^home\.md$/i.test(path)) wikiHomePages.push(path);
    const site = siteConfiguration(path);
    if (!site) continue;
    const prior = roots.get(site.root);
    roots.set(site.root, prior && prior.format !== site.format ? {root:site.root, format:"ambiguous"} : site);
  }
  if (legacyRoot && safeInput(legacyRoot) && !roots.has(legacyRoot)) roots.set(legacyRoot, {root:legacyRoot,format:"vitepress"});
  if (wikiHomePages.length && !roots.has("")) roots.set("", {root:"", format:"wiki"});

  const directoryRoots = new Map<string,Publication | null>();
  function rootFor(source: string): Publication | null {
    const directory = source.split("/").slice(0,-1).join("/");
    if (directoryRoots.has(directory)) return directoryRoots.get(directory)!;
    let dir = directory;
    while (!roots.has(dir) && dir) {
      const separator = dir.lastIndexOf("/");
      dir = separator < 0 ? "" : dir.slice(0,separator);
    }
    const publication = roots.get(dir) ?? null;
    directoryRoots.set(directory, publication);
    return publication;
  }

  function resolve(source: string, rawTarget: string): Destination {
    if (!paths.has(source) || !allowed(source)) return unresolved();
    const target = rawTarget.replace(/^<([^<>]*)>$/, "$1");
    if (target.length > 500 || target !== target.trim() || /[\\\p{Cc}\p{Cf}]/u.test(target)) return unresolved();
    if (/^(?:https?:\/\/|mailto:)/i.test(target)) return {path:null,anchor:null,status:"external"};
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) return unresolved();
    const hash = target.indexOf("#");
    const encodedPath = (hash < 0 ? target : target.slice(0,hash)).split("?")[0]!;
    // Encoded separators, controls or a second layer of escaping have no single file interpretation.
    if (/%(?:2f|5c|25)/i.test(encodedPath)) return unresolved();
    let anchor: string | null, local: string;
    try {
      anchor = hash < 0 ? null : decodeURIComponent(target.slice(hash+1));
      local = decodeURIComponent(encodedPath);
    } catch { return unresolved(); }
    if ((anchor !== null && !fragmentAllowed(anchor)) || /[\\:\p{Cc}\p{Cf}<>]/u.test(local)) return unresolved();
    if (!local) return {path:source, anchor, status:"page"};
    const publication = rootFor(source);
    const root = publication?.root ?? "";
    const absolute = local.startsWith("/");
    if (absolute && publication?.format !== "vitepress" && publication?.format !== "wiki") return unresolved();
    const segments = absolute ? root.split("/").filter(Boolean) : source.split("/").slice(0,-1);
    const floor = root ? root.split("/").length : 0;
    for (const part of local.split("/")) {
      if (part === "..") {
        if (segments.length <= floor) return unresolved();
        segments.pop();
      } else if (part && part !== ".") segments.push(part);
    }
    const base = segments.join("/");
    if (base && !safeInput(base)) return unresolved();
    if (publication?.format === "vitepress" && /[{}[\]*]/.test(base)) return unresolved();
    // A site's public URL space cannot establish a route into an independent nested site.
    if (publication && rootFor(join(base,"_")) !== publication) return unresolved();
    const directory = /(?:\/|(?:^|\/)\.{1,2})$/.test(local);
    const extensionless = !/\.[^./]+$/.test(base.split("/").at(-1) ?? "");
    const html = /\.html$/i.test(base);
    const suffix = base.split("/").at(-1)?.split(".").at(-1)?.toLowerCase() ?? "";
    const knownAsset = !extensionless && viteAssetExtensions.has(suffix);
    const dottedRoute = publication?.format === "vitepress" && !extensionless && !knownAsset && !html && !pageFile.test(base);
    const publicPath = join(join(root,"public"),base.slice(root ? root.length+1 : 0));
    const candidates = new Set<string>();
    if (base && !directory) candidates.add(base);
    if (publication?.format === "vitepress") {
      if (directory || extensionless) candidates.add(join(base,"index.md"));
      if (!directory && (extensionless || dottedRoute)) candidates.add(base + ".md");
      if (!directory && html) candidates.add(base.slice(0,-5) + ".md");
      if (!directory && (absolute || knownAsset || html || dottedRoute)) candidates.add(publicPath);
      if (!directory && dottedRoute) candidates.add(publicPath + ".html");
    } else if (publication?.format === "wiki") {
      if (!directory && extensionless) candidates.add(base + ".md");
      if (!base && directory) for (const home of wikiHomePages) candidates.add(home);
    }
    if ([...candidates].some(blocked)) return unresolved();
    const matches = [...candidates].filter(candidate => paths.has(candidate));
    if (matches.length > 1 || (!complete && candidates.size > 1)) return unresolved();
    if (matches.length === 1) {
      const path = matches[0]!;
      if (!allowed(path) || (publication && rootFor(path) !== publication)) return unresolved();
      // A bare dotted source asset may require a custom extension registration.
      if (dottedRoute && (path === base || path === publicPath)) return unresolved();
      const publicAsset = publication?.format === "vitepress" && path.startsWith(join(root,"public/"));
      return {path, anchor, status: pageFile.test(path) && !publicAsset ? "page" : "asset"};
    }
    // Clean, deployed and directory URLs may be served by static hosting or framework rewrites.
    // Only an explicit, allowed relative file in a complete Git tree can be called missing.
    if (!complete || absolute || directory || directories.has(base) || extensionless || dottedRoute || html || !allowed(base) || !base) return unresolved();
    return {path:null, anchor, status:"missing"};
  }
  return {rootFor, resolve};
}

type PageLink = Destination & {label: string; target: string; line: number};

function linkLabel(node: SyntaxNode, text: string) {
  const [start,end] = node.getChildren("LinkMark");
  return start && end ? text.slice(start.to,end.from) : "";
}

function headingText(node: SyntaxNode, text: string): string {
  let result = "", cursor = node.from;
  for (let child=node.firstChild; child; child=child.nextSibling) {
    result += text.slice(cursor,child.from);
    if (child.name === "Link" || child.name === "Image") result += linkLabel(child,text);
    else if (!["HeaderMark","EmphasisMark","CodeMark"].includes(child.name)) result += headingText(child,text);
    cursor = child.to;
  }
  return result + text.slice(cursor,node.to);
}

function headingAnchor(title: string, format?: Format) {
  if (format === "vitepress") {
    const normalized = title.normalize("NFKD").replace(/[\u0300-\u036f]/g,"").replace(/\p{Cc}/gu,"");
    return normalized.trim().toLowerCase().replace(/[\s~`!@#$%^&*()_+=[\]{}|\\;:"'“”‘’<>,.?/-]+/g,"-")
      .replace(/^-+|-+$/g,"").replace(/^(\d)/,"_$1");
  }
  return title.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu,"").trim().replace(/\s+/g,"-");
}

const tableMarkdown=parser.configure(Table)
export function publicationMarkdown(text:string, wiki=false, tables=false) {
  const front=markdownBodyStart(text), body=text.slice(front), tree=(tables?tableMarkdown:parser).parse(body)
  return {front,body,tree,destination:markdownDestinations(tree,body,wiki)}
}

export function documentPage(path: string, text: string, input: PublicationNavigation | readonly string[], root?: string) {
  const navigation = "resolve" in input ? input : buildNavigation(input,{},root);
  const headings: {title:string; level:number; line:number; anchor:string}[] = [];
  const links: (PageLink & {offset:number})[] = [];
  const slugs = new Set<string>();
  const starts = [0];
  for (let i=0; i<text.length; i++) if (text[i]==="\n") starts.push(i+1);
  function line(offset: number) {
    let lo=0,hi=starts.length;
    while (lo+1<hi) {const mid=(lo+hi)>>>1; if(starts[mid]!<=offset)lo=mid;else hi=mid}
    return lo+1;
  }
  const wiki = navigation.rootFor(path)?.format === "wiki";
  const {front,body,tree,destination} = publicationMarkdown(text,wiki);
  let truncated=false;
  function addLink(offset:number,label:string,raw:string) {
    if (links.length >= 300) {truncated=true;return}
    const target=raw.replace(/^<([^<>]*)>$/,"$1");
    links.push({offset,label:label.slice(0,240),target:target.slice(0,500),line:line(front+offset),...navigation.resolve(path,target)});
  }
  tree.iterate({enter(n) {
    const h=/^(?:ATX|Setext)Heading([1-6])$/.exec(n.name);
    if (h) {
      if (headings.length>=180) {truncated=true;return false}
      const title=headingText(n.node,body).trim();
      const explicit=/\s*\{#([\w.-]+)\}\s*$/.exec(title);
      const clean=title.slice(0,explicit?.index??title.length).trim();
      const base=explicit?.[1]??headingAnchor(clean,navigation.rootFor(path)?.format);
      let anchor=base,index=0;
      while(slugs.has(anchor)) anchor=base+"-"+(++index);
      slugs.add(anchor);
      headings.push({title:clean.slice(0,240),level:Number(h[1]),line:line(front+n.from),anchor});
    }
    if (n.name === "LinkReference" || n.name === "Image") return false;
    if (n.name === "Link") {
      const target=destination(n.node);
      if (target) addLink(n.from,linkLabel(n.node,body),target.value);
      return false;
    }
    if (n.name==="Paragraph" && wiki) {
      const raw=body.slice(n.from,n.to);
      if (!raw.includes("[[")) return;
      const protectedRanges:{from:number;to:number}[]=[];
      n.node.toTree().iterate({enter(v){if(["InlineCode","Link","Image","Escape"].includes(v.name))protectedRanges.push({from:v.from,to:v.to})}});
      for(const match of raw.matchAll(/(?<!\\)\[\[([^\]\n]{1,240})\]\]/g)) {
        if(protectedRanges.some(r=>match.index>=r.from&&match.index<r.to))continue;
        const [page,label] = match[1]!.split("|");
        addLink(n.from+match.index,(label??page)!.trim(),page!.trim().replaceAll(" ","-"));
      }
    }
  }});
  return {title:headings.find(h=>h.level===1)?.title??path.split("/").at(-1)!.replace(/\.mdx?$/i,""),
    headings,links:links.sort((a,b)=>a.offset-b.offset).map(({offset:_offset,...link})=>link),truncated,
    dynamic:/\.mdx$/i.test(path)&&/(^\s*(?:import|export)\s|\{|<[A-Za-z])/m.test(body)};
}

const siteMarkers = [
  ["vitepress", /(?:^|\/)\.vitepress\/config(?:\/index)?\.[cm]?[jt]s$/],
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
