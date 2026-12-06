import { parser as javascript } from "@lezer/javascript";
import { parser as python } from "@lezer/python";
import { parser as markdown } from "@lezer/markdown";
import type { SyntaxNode, Tree } from "@lezer/common";
import { packageScripts } from "./manifest.ts";
import { graphqlFields, openApiOperations } from "./schemas.ts";
import type { Policy, SourceFile } from "./types.ts";
export interface Declaration {
  rule?: "openapi.operation" | "graphql.field" | "manifest.script";
  name: string;
  signature: string;
  start: number;
  end: number;
}
export interface Span {
  value: string;
  start: number;
  end: number;
}
export function children(node: SyntaxNode): SyntaxNode[] {
  const result: SyntaxNode[] = [];
  for (let n = node.firstChild; n; n = n.nextSibling) result.push(n);
  return result;
}
export function selectedSourceLanguage(path: string, policy: Policy): boolean {
  const selected = policy.source.languages;
  if (!selected) return true;
  if (path.endsWith(".py")) return selected.includes("python");
  if (/\.[cm]?ts$/.test(path)) return selected.includes("typescript");
  if (/\.[cm]?js$/.test(path)) return selected.includes("javascript");
  if (/\.(?:graphql|gql)$/i.test(path)) return selected.includes("graphql");
  if (/(?:^|\/)(?:openapi|swagger)(?:[.-][^/]*)?\.(?:json|ya?ml)$/i.test(path)) return selected.includes("openapi");
  return true;
}

export function declarations(file: SourceFile): { symbols: Declaration[]; limitation?: string } {
  if (/(?:^|\/)package\.json$/.test(file.path)) return packageScripts(file);
  if (/\.(?:graphql|gql)$/i.test(file.path)) return graphqlFields(file);
  if (/(?:^|\/)(?:openapi|swagger)(?:[.-][^/]*)?\.(?:json|ya?ml)$/i.test(file.path))
    return openApiOperations(file);
  const py = file.path.endsWith(".py");
  if (!py && !/\.[cm]?[jt]s$/.test(file.path))
    return { symbols: [], limitation: "unsupported_source_adapter" };
  const parser = py ? python : javascript.configure({ dialect: /\.[cm]?ts$/.test(file.path) ? "ts" : "" });
  const tree = parser.parse(file.text);
  let invalid = false;
  tree.iterate({
    enter: (n) => {
      if (n.type.isError) invalid = true;
    },
  });
  if (invalid) return { symbols: [], limitation: "unsupported_or_invalid_syntax" };
  const symbols: Declaration[] = [];
  let limitation: string | undefined;
  for (const top of children(tree.topNode)) {
    if ((py && top.name === "Comment") || (!py && top.name !== "ExportDeclaration")) {
      if (
        !py &&
        top.name === "ExpressionStatement" &&
        /(?:module\.exports|exports\s*\[|exports\.)/.test(file.text.slice(top.from, top.to))
      )
        limitation = "dynamic_exports";
      continue;
    }
    const fn = py ? (top.name === "FunctionDefinition" ? top : null) : top.getChild("FunctionDeclaration");
    if (!fn) {
      if (
        !py ||
        !["ImportStatement", "ImportFrom", "PassStatement", "ExpressionStatement"].includes(top.name)
      )
        limitation = "unresolved_public_declaration";
      continue;
    }
    const nameNode = fn.getChild(py ? "VariableName" : "VariableDefinition");
    const block = fn.getChild(py ? "Body" : "Block");
    if (
      !nameNode ||
      !block ||
      (!py &&
        !/^export\s+(?:async\s+)?function\s/.test(
          file.text.slice(top.from, fn.getChild("ParamList")?.from ?? fn.to),
        ))
    ) {
      limitation = "unresolved_public_declaration";
      continue;
    }
    const name = file.text.slice(nameNode.from, nameNode.to);
    if (py && name.startsWith("_")) continue;
    const signature = file.text.slice(nameNode.from, block.from).trimEnd();
    if (signature.length > 500 || /[\r\n]|\/\*|\/\//.test(signature)) {
      limitation = "multiline_declaration";
      continue;
    }
    symbols.push({ name, signature, start: nameNode.from, end: nameNode.from + signature.length });
  }
  if (new Set(symbols.map((s) => s.name)).size !== symbols.length)
    return { symbols: [], limitation: "ambiguous_overloads" };
  return { symbols, limitation };
}
export function markdownBodyStart(text: string) {
  return /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)/.exec(text)?.[0].length ?? 0;
}
// Reference destinations live at their definition, while the visible link can occur elsewhere in the guide.
export function markdownDestinations(tree: Tree, body: string, wiki = false) {
  const definitions = new Map<string,Span>();
  const normalize = (label: string) => label.trim().replace(/\s+/g, " ").toLowerCase();
  const span = (url: SyntaxNode): Span => ({ start:url.from, end:url.to, value:body.slice(url.from,url.to) });
  if (body.includes("]:")) tree.iterate({enter(node) {
    if (node.name !== "LinkReference") return;
    const label = node.node.getChild("LinkLabel"), url = node.node.getChild("URL");
    if (label && url) {
      const key = normalize(body.slice(label.from+1,label.to-1));
      if (!definitions.has(key)) definitions.set(key,span(url));
    }
    return false;
  }});
  return (node: SyntaxNode): Span | undefined => {
    const direct = node.getChild("URL");
    if (direct) return span(direct);
    if (!definitions.size || (wiki && body[node.from-1] === "[" && body[node.to] === "]")) return;
    const reference = node.getChild("LinkLabel");
    if (reference && reference.to-reference.from > 2) return definitions.get(normalize(body.slice(reference.from+1,reference.to-1)));
    const [open,close] = node.getChildren("LinkMark");
    if (open && close) return definitions.get(normalize(body.slice(open.to,close.from)));
  };
}
// Physical lines belonging to Markdown prose. Fences, indented code, headings,
// front matter, HTML comments and reference definitions cannot supply a body paragraph.
export function markdownProseLines(text: string): Set<number> {
  const offset = markdownBodyStart(text), starts = [0], rows = new Set<number>();
  for (let i=0;i<text.length;i++) if (text[i] === "\n") starts.push(i+1);
  function line(at: number) {
    let low=0, high=starts.length;
    while (low+1<high) {const mid=(low+high)>>>1; if(starts[mid]!<=at)low=mid; else high=mid;}
    return low;
  }
  markdown.parse(text.slice(offset)).iterate({enter(node) {
    if (node.name !== "Paragraph") return;
    const end=line(offset+node.to-1);
    for (let i=line(offset+node.from);i<=end;i++) rows.add(i);
    return false;
  }});
  return rows;
}
export function markdownFacts(file: SourceFile) {
  const code: Span[] = [],
    links: Span[] = [],
    headings: string[] = [];
  const offset = markdownBodyStart(file.text);
  const body = file.text.slice(offset);
  const staticMdx =
    !/\.mdx$/i.test(file.path) || !/(^\s*(?:import|export)\s|\{|<[A-Za-z])/m.test(body);
  const tree = markdown.parse(body);
  const destination = markdownDestinations(tree, body), seen = new Set<number>();
  tree.iterate({
    enter: (n) => {
      if (n.name === "InlineCode") {
        const first = n.node.firstChild,
          last = n.node.lastChild;
        if (first && last && last.from >= first.to)
          code.push({ start: offset+first.to, end: offset+last.from, value: body.slice(first.to, last.from) });
      } else if (n.name === "Link" || n.name === "Image") {
        const target = destination(n.node);
        // A reused reference has one source destination and needs only one patch.
        if (target && !seen.has(target.start)) {
          seen.add(target.start);
          links.push({start:offset+target.start, end:offset+target.end, value:target.value});
        }
      } else if (/^ATXHeading\d$/.test(n.name)) {
        headings.push(
          body
            .slice(n.from, n.to)
            .replace(/^#+\s*/, "")
            .replace(/\s+#+$/, "")
            .trim(),
        );
      }
    },
  });
  return { code, links, headings, staticMdx };
}
export function relativeTarget(from: string, target: string): string | undefined {
  if (!target || /^([a-z][a-z\d+.-]*:|\/|[?#])|[\\%<>]/i.test(target)) return;
  const fragments = target.split(/[?#]/)[0]!.split("/");
  const parts = from.split("/").slice(0, -1);
  for (const part of fragments) {
    if (part === "..") {
      if (!parts.length) return;
      parts.pop();
    } else if (part !== "." && part !== "") parts.push(part);
  }
  return parts.join("/");
}
export function relativePath(from: string, to: string) {
  const parts = from.split("/").slice(0, -1),
    target = to.split("/");
  while (parts.length && target.length && parts[0] === target[0]) {
    parts.shift();
    target.shift();
  }
  return [...parts.map(() => ".."), ...target].join("/");
}

// Only named, relative ECMAScript imports have a statically identifiable exported name here.
export function namedImports(file: SourceFile) {
  const imports: { module: string; name: string; start: number }[] = []
  if (!/\.[cm]?[jt]s$/.test(file.path)) return imports
  const tree = javascript.configure({dialect: /\.[cm]?ts$/.test(file.path) ? "ts" : ""}).parse(file.text)
  for (const node of tree.topNode.getChildren("ImportDeclaration")) {
    const group = node.getChild("ImportGroup"), path = node.getChild("String")
    if (!group || !path) continue
    const module = file.text.slice(path.from+1,path.to-1)
    if (!/^\.\.?\/[\w./-]+$/.test(module)) continue
    for (const child of children(group)) {
      if (!["VariableDefinition","VariableName"].includes(child.name) || child.prevSibling?.name === "as") continue
      imports.push({module,name:file.text.slice(child.from,child.to),start:child.from})
    }
  }
  return imports
}
