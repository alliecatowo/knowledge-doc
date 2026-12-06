import { siteConfiguration } from "./documentation.ts";
import { declarations, markdownFacts, selectedSourceLanguage } from "./parse.ts";
import { inScope, safePath } from "./policy.ts";
import { reservedWritePath, withinProposalLimits } from "./write-policy.ts";
import type { Policy, Snapshot } from "./types.ts";
import { suspicious, containsControl } from "./reader-review.ts";

export const scaffoldNames: Record<string, readonly string[]> = {
  zola: ["zola.toml","content/_index.md","content/getting-started.md","content/reference.md","templates/index.html","templates/page.html"],
  vitepress: ["package.json",".vitepress/config.mts","index.md","getting-started.md","reference.md"],
  sphinx: ["conf.py","requirements.txt","index.md","getting-started.md","reference.md"],
};
const vitePackage = JSON.stringify({
  name: "project-documentation", private: true, type: "module",
  scripts: { dev: "vitepress dev .", build: "vitepress build .", preview: "vitepress preview ." },
  devDependencies: { vitepress: "1.6.4" },
  overrides: { vitepress: { vite: "6.4.6" } },
}, null, 2) + "\n";
const viteConfig = `export default {
  title: "Developer documentation",
  themeConfig: {
    search: { provider: "local" },
    sidebar: [
      { text: "Overview", link: "/" },
      { text: "Get started", link: "/getting-started" },
      { text: "Public interface", link: "/reference" }
    ]
  }
}
`;
const sphinxConfig = `project = "Developer documentation"
extensions = ["myst_parser"]
exclude_patterns = ["_build", ".venv"]
html_theme = "alabaster"
`;
export const fixedScaffoldFiles: Record<string, Record<string,string>> = {
  vitepress: {"package.json": vitePackage, ".vitepress/config.mts": viteConfig},
  sphinx: {"conf.py": sphinxConfig, "requirements.txt": "sphinx==8.2.3\nmyst-parser==4.0.1\n"},
};
export function planBootstrap(snapshot: Snapshot, policy: Policy) {
  const prefix = policy.bootstrap?.output_dir ?? "site";
  if (!safePath(prefix) || prefix.split("/").some((p) => p.startsWith(".")))
    throw new Error("invalid_bootstrap_directory");
  const generator = policy.bootstrap?.generator ?? "zola";
  if (!Object.hasOwn(scaffoldNames, generator))
    throw new Error("generator_unavailable");
  const paths = snapshot.paths ?? snapshot.files.map((f) => f.path);
  if ([...paths,...(snapshot.opaquePaths ?? [])].some(p => p === prefix || p.startsWith(prefix + "/") || prefix.startsWith(p + "/")))
    throw new Error("existing_site_preserved");
  if (snapshot.pathsComplete===false || snapshot.limitations?.length) throw new Error("incomplete_snapshot");
  if(paths.some(siteConfiguration))throw new Error("existing_site_preserved");
  const publishable=(value:string)=>!suspicious(value) && !containsControl(value)
  const guides=snapshot.files.filter(f=>publishable(f.path) && inScope(f.path,policy.docs) && !reservedWritePath(f.path,policy) &&
    (!policy.docs.formats || policy.docs.formats.includes("markdown")) && /\.md$/i.test(f.path))
    .map(f=>({path:f.path,headings:markdownFacts(f).headings.filter(publishable)})).filter(f=>f.headings.length)
  const symbols:{name:string; signature:string; path:string; line:number; section:string}[]=[]
  const commands:{name:string; invocation:string; file:string; line:number}[]=[]
  let project="", description="", nodeVersion="", managerVersion=""
  const taskNames=new Map([["test","Run the tests"],["check","Run project checks"],["typecheck","Check types"],
    ["lint","Run the linter"],["build","Build the project"],["dev","Start development"],["start","Start the application"]])
  const sources=snapshot.files.filter(f=>inScope(f.path,policy.source) && selectedSourceLanguage(f.path,policy) && !reservedWritePath(f.path,policy))
  for (const file of sources) {
    const parsed=declarations(file)
    let manager="npm"
    if (file.path==="package.json" && !parsed.limitation) {
      const manifest=JSON.parse(file.text)
      if (typeof manifest.name==="string" && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]{0,99}$/.test(manifest.name) &&
          manifest.name.length<=150 && publishable(manifest.name)) project=manifest.name
      if (typeof manifest.description==="string" && manifest.description.length<=240 && publishable(manifest.description)) description=manifest.description.trim()
      if (typeof manifest.engines?.node==="string" && /^[\dA-Za-z*^~|.+=< >-]{1,60}$/.test(manifest.engines.node)) nodeVersion=manifest.engines.node
      if (typeof manifest.packageManager==="string") {
        const pinned=/^(npm|pnpm|yarn|bun)@(\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?)(?:\+sha(?:224|256|512)\.[a-f0-9]+)?$/.exec(manifest.packageManager)
        manager=pinned?.[1] ?? ""
        if (pinned) managerVersion=manager+"@"+pinned[2]
      }
    }
    for (const symbol of parsed.symbols) {
      if (!publishable(symbol.signature) || !publishable(file.path)) continue
      if (symbol.rule==="manifest.script") {
        const name=symbol.signature.slice("npm run ".length)
        if (file.path==="package.json" && taskNames.has(name) && manager && !/no test specified/i.test(symbol.name))
          commands.push({name,invocation:manager+" run "+name,file:file.path,line:file.text.slice(0,symbol.start).split("\n").length})
        continue
      }
      if (symbols.length<32 && publishable(symbol.name)) symbols.push({name:symbol.name,signature:symbol.signature,path:file.path,line:file.text.slice(0,symbol.start).split("\n").length,
        section:symbol.rule==="openapi.operation"?"HTTP endpoints":symbol.rule==="graphql.field"?"GraphQL fields":"Functions"})
    }
  }
  commands.sort((a,b)=>[...taskNames.keys()].indexOf(a.name)-[...taskNames.keys()].indexOf(b.name))
  // Numeric entities also prevent reader-task text or code from introducing Markdown links,
  // image loads, HTML, Zola shortcodes and block syntax in generated content.
  const escape=(value:string)=>value.replace(/[^\p{L}\p{N} .,-]/gu,ch=>"&#"+ch.codePointAt(0)+";");
  const inert = generator === "vitepress" ? " v-pre" : "";
  const code = (value: string) => "<code" + inert + ">" + escape(value) + "</code>";
  const plain = (value: string) => "<span" + inert + ">" + escape(value.slice(0, 500)) + "</span>";
  const entry = (title: string, body: string) =>
    "+++\ntitle = " + JSON.stringify(title) + "\n+++\n\n" + body + "\n";
  const sourceAt=(path:string,line:number)=>code(path+":"+line)
  const sections=[...new Set(symbols.map(symbol=>symbol.section))]
  const reference=[...sections.map(section=>"## "+section+"\n\n"+symbols.filter(symbol=>symbol.section===section)
    .map(s=>"- "+code(s.signature)+" — "+sourceAt(s.path,s.line)).join("\n")),
    commands.length ? "## Package scripts\n\n"+commands.map(c=>"- "+code(c.invocation)+" — "+sourceAt(c.file,c.line)).join("\n") : "",
  ].filter(Boolean).join("\n\n")
  const guideList=guides.slice(0,16).map(f=>"- "+plain(f.headings[0]!)+" — "+code(f.path)).join("\n")
  const audience=policy.bootstrap?.audience
  const requestedCommands=new Map<string,string>()
  const tasks=(policy.bootstrap?.tasks ?? []).filter(publishable).map(task=>{
    const words=task.toLowerCase().split(/[^a-z0-9]+/).filter(w=>w.length>2)
    const match=guides.map(f=>({f,score:words.filter(w=>f.headings.join(" ").toLowerCase().includes(w)).length}))
      .sort((a,b)=>b.score-a.score)[0]
    const command=commands.find(c=>words.includes(c.name) || (c.name==="test" && words.includes("tests")))
    if (command && !match?.score && !requestedCommands.has(command.name)) {
      requestedCommands.set(command.name,task)
      return ""
    }
    return "- "+plain(task)+" — "+(match?.score ? "see "+code(match.f.path)+"." : command ? code(command.invocation)+"." : "confirm the procedure with the project maintainer.")
  }).filter(Boolean).join("\n")
  const pageTitle=project ? project+" documentation" : "Developer documentation"
  const entryPoint=symbols[0]
  const landing=[
    description ? plain(description) : project ? "Developer guide and source reference for "+code(project)+"." : "",
    audience && publishable(audience) ? "For "+plain(audience)+"." : "",
    "- [Get started](@/getting-started.md) — "+(commands.length?"project requirements and commands.":guides.length?"reader tasks and repository guides.":"where to begin in the source.")+
      "\n- [Public interface](@/reference.md) — "+(sections.length?sections.join(", ").toLowerCase()+" and their source locations.":"reference coverage for this project."),
    entryPoint ? "The reference includes "+code(entryPoint.name)+", declared in "+sourceAt(entryPoint.path,entryPoint.line)+"." : "",
  ].filter(Boolean).join("\n\n")
  const guide=[
    nodeVersion || managerVersion ? "## Development environment\n\nThe root "+code("package.json")+" specifies "+
      [nodeVersion ? "Node.js "+code(nodeVersion) : "",managerVersion ? code(managerVersion) : ""].filter(Boolean).join(" and ")+"." : "",
    commands.length ? "## Run a project command\n\nFrom the directory containing "+code("package.json")+", use its declared scripts:"+
      "\n\n"+commands.map(c=>"- **"+(requestedCommands.has(c.name)?plain(requestedCommands.get(c.name)!):taskNames.get(c.name))+
        "** — "+code(c.invocation)+" · "+sourceAt(c.file,c.line)).join("\n") : "",
    tasks ? "## Reader tasks\n\n"+tasks : "",
    guideList ? "## Repository guides\n\n"+guideList : "",
    entryPoint && !commands.length ? "## Start with the interface\n\nFind "+code(entryPoint.name)+" in "+sourceAt(entryPoint.path,entryPoint.line)+
      ". Its declaration is "+code(entryPoint.signature)+". See the [public interface]("+ (generator==="zola"?"@/":"") +"reference.md) for related entries." : "",
    !guides.length && !commands.length ? "## Setup details\n\nThe selected files do not establish an installation procedure. Confirm prerequisites with the maintainer before installing or deploying." : "",
  ].filter(Boolean).join("\n\n")
  const zolaFiles = [
    {
      path: "zola.toml",
      text: 'base_url = "http://127.0.0.1:1111"\ntitle = "Developer documentation"\ncompile_sass = false\nbuild_search_index = false\n',
    },
    { path: "content/_index.md", text: entry(pageTitle, landing) },
    { path: "content/getting-started.md", text: entry("Get started", guide) },
    {
      path: "content/reference.md",
      text: entry(
        "Public interface",
        reference || "No supported public function declarations were found in the selected source scope.",
      ),
    },
    {
      path: "templates/index.html",
      text: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{% block title %}{{ section.title }}{% endblock title %}</title>
  <style>
    :root { color-scheme: light dark; font: 105%/1.65 system-ui, sans-serif; }
    body { margin: 0 auto; max-width: 48rem; padding: 2rem clamp(1rem, 5vw, 4rem) 5rem; }
    nav { display: flex; flex-wrap: wrap; gap: 1.4rem; border-bottom: 1px solid #8888; padding-bottom: 1rem; }
    h1, h2, h3 { line-height: 1.2; text-wrap: balance; } h1 { margin: 3rem 0 1rem; font-size: clamp(2rem, 6vw, 3.4rem); }
    h2 { margin: 2.4rem 0 1rem; } h3 { margin: 2rem 0 .5rem; } code { overflow-wrap: anywhere; background: #8882; padding: .2em .4em; }
    a { color: #0b6190; text-underline-offset: .2em; } a:focus-visible { outline: 2px solid currentColor; outline-offset: .2em; }
    @media (prefers-color-scheme: dark) { a { color: #8ed4ff; } }
  </style>
</head>
<body>
  <nav aria-label="Documentation"><a href="{{ get_url(path='@/_index.md') }}">Home</a><a href="{{ get_url(path='@/getting-started.md') }}">Get started</a><a href="{{ get_url(path='@/reference.md') }}">Public interface</a></nav>
  <main>{% block content %}<h1>{{ section.title }}</h1>{{ section.content | safe }}{% endblock content %}</main>
</body>
</html>
`,
    },
    {
      path: "templates/page.html",
      text: `{% extends "index.html" %}
{% block title %}{{ page.title }}{% endblock title %}
{% block content %}<h1>{{ page.title }}</h1>{{ page.content | safe }}{% endblock content %}
`,
    },
  ];
  const home = landing.replaceAll("](@/", "](");
  const markdownFiles = [
    { path: "index.md", text: "# " + pageTitle + "\n\n" + home + "\n" +
      (generator === "sphinx" ? "\n```{toctree}\n:maxdepth: 2\n\ngetting-started\nreference\n```\n" : "") },
    { path: "getting-started.md", text: "# Get started\n\n" + guide + "\n" },
    { path: "reference.md", text: "# Public interface\n\n" +
      (reference || "No supported declarations were found in the selected source files.") + "\n" },
  ];
  const selected = generator === "zola" ? zolaFiles : [
    ...Object.entries(fixedScaffoldFiles[generator]!).map(([path,text]) => ({path,text})), ...markdownFiles,
  ];
  const files = selected.map(f => ({ ...f, path: prefix + "/" + f.path }));
  if (files.some((f) => reservedWritePath(f.path, policy)) ||
      !withinProposalLimits(files.map((f) => ({path:f.path, before:null, after:f.text})), policy))
    throw new Error("bootstrap_exceeds_repository_policy");
  return {
    generator,
    publishing: "manual_approval",
    head_sha: snapshot.sha,
    output_dir: prefix,
    files,
  };
}
