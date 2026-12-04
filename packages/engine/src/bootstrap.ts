import { declarations, markdownFacts, selectedSourceLanguage } from "./parse.ts";
import { inScope, safePath } from "./policy.ts";
import { reservedWritePath, withinProposalLimits } from "./write-policy.ts";
import type { Policy, Snapshot } from "./types.ts";

export function planBootstrap(snapshot: Snapshot, policy: Policy) {
  const prefix = policy.bootstrap?.output_dir ?? "site";
  if (!safePath(prefix) || prefix.split("/").some((p) => p.startsWith(".")))
    throw new Error("invalid_bootstrap_directory");
  if (policy.bootstrap?.generator && policy.bootstrap.generator !== "zola")
    throw new Error("generator_unavailable");
  const paths = snapshot.paths ?? snapshot.files.map((f) => f.path);
  if (paths.some((p) => p === prefix || p.startsWith(prefix + "/")))
    throw new Error("existing_site_preserved");
  if (snapshot.limitations?.length) throw new Error("incomplete_snapshot");
  if(paths.some(p=>/^(?:docs\/)?(?:zola\.toml|mkdocs\.ya?ml|docusaurus\.config\.[cm]?[jt]s|\.vitepress\/config\.[cm]?[jt]s)$/.test(p)))throw new Error("existing_site_preserved");
  const guides = snapshot.files.filter(f=>inScope(f.path,policy.docs)&&(!policy.docs.formats || policy.docs.formats.includes("markdown"))&&/\.md$/.test(f.path)).map(f=>({path:f.path,headings:markdownFacts(f).headings})).filter(f=>f.headings.length);
  const symbols:{name:string;signature:string;path:string}[]=[];
  for(const f of snapshot.files.filter(f=>inScope(f.path,policy.source) && selectedSourceLanguage(f.path,policy))){
    const parsed=declarations(f);
    if(parsed.limitation)continue;
    for(const symbol of parsed.symbols) {
      symbols.push({name:symbol.rule==="manifest.script"?symbol.signature:symbol.name,signature:symbol.signature,path:f.path});
      if(symbols.length===50)break;
    }
    if(symbols.length===50)break;
  }
  // Numeric entities also prevent reader-task text or code from introducing Markdown links,
  // image loads, HTML, Zola shortcodes and block syntax in generated content.
  const escape=(value:string)=>value.replace(/[^\p{L}\p{N} .,-]/gu,ch=>"&#"+ch.codePointAt(0)+";");
  const code = (value: string) => "<code>" + escape(value) + "</code>";
  const plain = (value: string) => "<span>" + escape(value.slice(0, 500)) + "</span>";
  const entry = (title: string, body: string) =>
    "+++\ntitle = " + JSON.stringify(title) + "\n+++\n\n" + body + "\n";
  const reference = symbols
    .map(
      (s) =>
        "<h3>" + escape(s.name) + "</h3>\n\n" + code(s.signature) + "\n\nDeclared in " + code(s.path) + ".",
    )
    .join("\n\n");
  const guideList = guides
    .slice(0, 20)
    .map(
      (f) =>
        "- Open " +
        code(f.path) +
        " for " +
        plain(f.headings[0] ?? "project guidance") +
        ".",
    )
    .join("\n");
  const audience = policy.bootstrap?.audience;
  const tasks = (policy.bootstrap?.tasks ?? [])
    .map((task) => {
      const words = task
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 3);
      const candidates = guides
        .map((f) => ({
          file: f,
          score: words.filter((w) => f.headings.join(" ").toLowerCase().includes(w)).length,
        }))
        .filter((x) => x.score)
        .sort((a, b) => b.score - a.score);
      const match = candidates[0]?.file;
      return (
        "- " +
        plain(task) +
        (match
          ? " — start with " + code(match.path) + "."
          : " — ask the maintainer for a verified procedure.")
      );
    })
    .join("\n");
  const landing =
    (audience ? "For " + plain(audience) + ".\n\n" : "") +
    "[Get started](@/getting-started.md) · [Public interface](@/reference.md)";
  const guide =
    (tasks ? "## Reader tasks\n\n" + tasks + "\n\n" : "") +
    "## Repository guides\n\n" +
    (guideList ||
      "The selected snapshot contains no introductory guide. Ask the maintainer for the supported setup steps.");
  const files = [
    {
      path: "zola.toml",
      text: 'base_url = "http://127.0.0.1:1111"\ntitle = "Developer documentation"\ncompile_sass = false\nbuild_search_index = false\n',
    },
    { path: "content/_index.md", text: entry("Developer documentation", landing) },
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
  ].map((f) => ({ ...f, path: prefix + "/" + f.path }));
  if (files.some((f) => reservedWritePath(f.path, policy)) ||
      !withinProposalLimits(files.map((f) => ({path:f.path, before:null, after:f.text})), policy))
    throw new Error("bootstrap_exceeds_repository_policy");
  return {
    generator: "zola",
    publishing: "manual_approval",
    head_sha: snapshot.sha,
    output_dir: prefix,
    files,
  };
}
