import { parser as js } from "@lezer/javascript";
import { parser as py } from "@lezer/python";
import { children } from "./parse.ts";
import { inScope, match } from "./policy.ts";
import { reservedWritePath, withinProposalLimits } from "./write-policy.ts";
import type { Policy, SourceFile } from "./types.ts";
import type { SyntaxNode } from "@lezer/common";

interface DocSlot {
  name: string;
  start: number;
  end: number;
  text: string;
  body: SyntaxNode;
}
function slots(file: SourceFile): DocSlot[] {
  const python = file.path.endsWith(".py"),
    tree = (python ? py : js.configure({ dialect: /\.ts$/.test(file.path) ? "ts" : "" })).parse(file.text);
  let valid = true;
  tree.iterate({
    enter: (n) => {
      if (n.type.isError) valid = false;
    },
  });
  if (!valid) return [];
  const results: DocSlot[] = [];
  for (const top of children(tree.topNode)) {
    const fn = python
      ? top.name === "FunctionDefinition"
        ? top
        : null
      : top.name === "ExportDeclaration"
        ? top.getChild("FunctionDeclaration")
        : null;
    if (!fn) continue;
    const body = fn.getChild(python ? "Body" : "Block"),
      sym = fn.getChild(python ? "VariableName" : "VariableDefinition");
    if (!body || !sym) continue;
    const name = file.text.slice(sym.from, sym.to);
    if (/\basync\b/.test(file.text.slice(top.from, sym.from))) continue;
    if (name.startsWith("_")) continue;
    const first = children(body).find((n) => ![":", "Comment"].includes(n.name));
    const doc = python
      ? first?.name === "ExpressionStatement"
        ? first.getChild("String")
        : null
      : top.prevSibling;
    if (!doc || (!python && doc.name !== "BlockComment")) continue;
    const text = file.text.slice(doc.from, doc.to);
    if (
      python
        ? !/^("""[\s\S]*"""|'''[\s\S]*''')$/.test(text)
        : !text.startsWith("/**") || !!file.text.slice(doc.to, top.from).trim()
    )
      continue;
    results.push({ name, start: doc.from, end: doc.to, text, body });
  }
  return results;
}
function allowed(file: SourceFile, policy: Policy): boolean {
  const c = policy.source_docstrings;
  const lang = file.path.endsWith(".py")
    ? "python"
    : file.path.endsWith(".ts")
      ? "typescript"
      : file.path.endsWith(".js")
        ? "javascript"
        : "";
  return (
    c?.enabled === true &&
    !!lang &&
    (!policy.source.languages || policy.source.languages.includes(lang)) &&
    (!c.languages || c.languages.includes(lang)) &&
    (!c.style || c.style === "preserve" ||
      (lang === "python" && c.style === "google") ||
      (lang === "typescript" && c.style === "tsdoc") ||
      (lang === "javascript" && c.style === "jsdoc")) &&
    inScope(file.path, policy.source) &&
    (!c.include || match(file.path, c.include)) &&
    !match(file.path, c.exclude) && !reservedWritePath(file.path, policy) &&
    !policy.docs.generated_markers?.some((marker) => file.text.includes(marker.start) || file.text.includes(marker.end)) &&
    !/(?:@generated\b|auto[- ]generated)/i.test(file.text)
  );
}
function directives(text: string) {
  return text
    .split("\n")
    .filter((line) =>
      /@(?:ts-|jsx|type\b|typedef|template|overload|satisfies|returns?\s+\{|param\s+\{|internal|deprecated|public|private|package|constructor|import|see\s+https?:)|[#!]\s*(?:type:|noqa|pragma|coding[=:])|[#@]__(?:PURE|NO_SIDE_EFFECTS)__|sourceMappingURL|eslint|prettier-ignore|istanbul|v8 ignore|coverage.ignore/i.test(
        line,
      ),
    );
}
export function validateSourceDocEdit(
  file: SourceFile,
  after: string,
  policy: Policy,
  symbol: string,
): boolean {
  if (!allowed(file, policy) || file.text === after || after.length > 1_048_576 ||
      !withinProposalLimits([{path:file.path, before:file.text, after}], policy)) return false;
  const beforeSlots = slots(file).filter((s) => s.name === symbol),
    afterSlots = slots({ ...file, text: after }).filter((s) => s.name === symbol);
  if (beforeSlots.length !== 1 || afterSlots.length !== 1) return false;
  const b = beforeSlots[0]!,
    a = afterSlots[0]!;
  if (
    file.text.slice(0, b.start) !== after.slice(0, a.start) ||
    file.text.slice(b.end) !== after.slice(a.end)
  )
    return false;
  if (
    b.text.length > 8000 ||
    a.text.length > 8000 ||
    directives(b.text).join("\n") !== directives(a.text).join("\n")
  )
    return false;
  if (!file.path.endsWith(".py")) {
    // Refuse type-bearing or custom JSDoc entirely. A continuation line can carry
    // semantic content even when its own line does not contain the tag.
    for (const comment of [b.text, a.text]) {
      if (file.path.endsWith(".js") && /@(?:param|returns?)\b/.test(comment)) return false;
      if (/@(?!(?:example|throws|link|param|returns?)\b)/.test(comment)) return false;
      if (/@(?:param|returns?)\s*(?:\{|\[|\.\.\.)|@throws\s+\{(?!@link\s+[A-Za-z_$][\w$]*\})/.test(comment))
        return false;
      if (/@param\s+(?![A-Za-z_$][\w$]*[ \t]+-?[ \t]*[^\s{])/.test(comment)) return false;
    }
    if (directives(b.text).length || directives(a.text).length) return false;
  }
  return true;
}
export function suggestSourceDoc(file: SourceFile, policy: Policy) {
  if (file.text.length>131_072 || !allowed(file, policy) || policy.source_docstrings?.document_supported_failures === false) return [];
  const python = file.path.endsWith(".py");
  const patches: { path: string; symbol: string; before: string; after: string; summary: string }[] = [];
  for (const s of slots(file)) {
    if (python && /(?:^|\n)\s*(?::(?:param|type|return|raises?)\b|(?:Parameters|Returns|Raises)\s*\n\s*-{3,})/.test(s.text)) continue;
    if (/@throws|\bRaises\s*:/i.test(s.text)) continue;
    for (const condition of children(s.body).filter((n) => n.name === "IfStatement")) {
      // Recognize only a direct guard with a single direct raise/throw and no handlers.
      const raw = file.text.slice(condition.from, condition.to).trimEnd();
      const guard = python
        ? /^if ([A-Za-z_]\w* (?:<|>|<=|>=|==) -?\d+):\s*\n\s+raise (ValueError|TypeError)\("[^"\n]*"\)$/.exec(
            raw,
          )
        : /^if\s*\(([A-Za-z_$][\w$]* (?:<|>|<=|>=|===) -?\d+)\)\s*\{\s*throw new (RangeError|TypeError|Error)\("[^"\n]*"\);?\s*\}$/.exec(
            raw,
          );
      if (!guard) continue;
      const indent = file.text.slice(file.text.lastIndexOf("\n", s.start) + 1, s.start);
      const changed = python
        ? s.text.slice(0, -3).trimEnd() +
          "\n\n" +
          indent +
          "Raises:\n" +
          indent +
          "    " +
          guard[2] +
          ": If " +
          guard[1] +
          ".\n" +
          indent +
          s.text.slice(-3)
        : s.text.slice(0, -2).trimEnd() + "\n * @throws {@link " + guard[2] + "} If " + guard[1] + ".\n */";
      const after = file.text.slice(0, s.start) + changed + file.text.slice(s.end);
      if (validateSourceDocEdit(file, after, policy, s.name))
        patches.push({
          path: file.path,
          symbol: s.name,
          before: file.text,
          after,
          summary:
            "Document the direct " +
            guard[2] +
            " guard on " +
            s.name +
            "." +
            (python ? " Updates Python __doc__ metadata." : ""),
        });
      break;
    }
    if (patches.length >= Math.min(10,policy.source_docstrings?.max_symbols_per_proposal ?? 1)) break;
  }
  return patches;
}
