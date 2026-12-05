import { parser } from "@lezer/javascript";
import type { SyntaxNode } from "@lezer/common";
import { parseDocument } from "yaml";
import { children, markdownFacts, type Span } from "./parse.ts";
import { classify, inScope, match, safePath, secretOrVendor } from "./policy.ts";
import type { Policy, SourceFile } from "./types.ts";

const flagName = /^[a-z][a-z0-9-]{0,63}$/;
const word = /^[A-Za-z0-9_./-]{1,100}$/;
const maxFile = 65_536;
const text = (source: string, node: SyntaxNode) => source.slice(node.from, node.to);
function literal(source: string, node?: SyntaxNode): string | undefined {
  if (node?.name !== "String") return;
  const raw = text(source, node);
  if (raw.length > 256 || /[\\\r\n]/.test(raw)) return;
  return raw.slice(1, -1);
}
function script(file: SourceFile) {
  if (file.text.length > maxFile) return;
  const tree = parser.parse(file.text);
  let invalid = false;
  tree.iterate({
    enter(node) {
      if (node.type.isError) invalid = true;
    },
  });
  if (!invalid)
    return children(tree.topNode).filter(
      (n) => !["Hashbang", "LineComment", "BlockComment"].includes(n.name),
    );
}
function args(call: SyntaxNode | null) {
  const list = call?.getChild("ArgList");
  return list ? children(list).filter((n) => !["(", ")", ","].includes(n.name)) : [];
}
function imported(file: SourceFile, node: SyntaxNode, source: string, symbol: string, named: boolean) {
  if (
    node.name !== "ImportDeclaration" ||
    literal(file.text, node.getChild("String") ?? undefined) !== source
  )
    return false;
  const binding = named ? node.getChild("ImportGroup") : node.getChild("VariableDefinition");
  return (
    !!binding &&
    (named
      ? /^\{\s*([A-Za-z]+)\s*\}$/.exec(text(file.text, binding))?.[1] === symbol
      : text(file.text, binding) === symbol)
  );
}
function properties(file: SourceFile, node?: SyntaxNode) {
  if (node?.name !== "ObjectExpression") return;
  const result = new Map<string, { key: SyntaxNode; value: SyntaxNode }>();
  for (const field of children(node)) {
    if (["{", "}", ","].includes(field.name)) continue;
    const parts = children(field);
    if (field.name !== "Property" || parts.length !== 3 || parts[1]?.name !== ":") return;
    const key = parts[0]!,
      name = key.name === "PropertyDefinition" ? text(file.text, key) : literal(file.text, key);
    if (!name || !flagName.test(name) || result.has(name)) return;
    result.set(name, { key, value: parts[2]! });
  }
  return result;
}
function registry(file: SourceFile) {
  const nodes = script(file);
  if (!nodes) return;
  const declarations = nodes.filter((n) => n.name !== "ImportDeclaration");
  const imports = nodes.filter((n) => n.name === "ImportDeclaration");
  if (
    imports.filter((n) => imported(file, n, "node:util", "parseArgs", true)).length !== 1 ||
    imports.some((n) => !literal(file.text, n.getChild("String") ?? undefined)?.startsWith("node:"))
  )
    return;
  const first = declarations[0];
  if (first?.name !== "VariableDeclaration") return;
  const pattern = first.getChild("ObjectPattern"),
    call = first.getChild("CallExpression");
  if (
    !pattern ||
    !/^\{\s*values\s*\}$/.test(text(file.text, pattern)) ||
    first.firstChild?.name !== "const" ||
    call?.firstChild?.name !== "VariableName" ||
    text(file.text, call.firstChild) !== "parseArgs" ||
    children(first).some((n) => !["const", "ObjectPattern", "Equals", "CallExpression", ";"].includes(n.name))
  )
    return;
  const parameters = args(call);
  if (parameters.length !== 1) return;
  const config = properties(file, parameters[0]);
  if (
    !config ||
    [...config.keys()].some((k) => !["options", "strict"].includes(k)) ||
    (config.has("strict") && text(file.text, config.get("strict")!.value) !== "true")
  )
    return;
  const fields = properties(file, config.get("options")?.value);
  if (!fields || fields.size > 128) return;
  const options = new Map<string, { key: SyntaxNode; descriptor: string; type: string }>();
  for (const [name, field] of fields) {
    const descriptor = properties(file, field.value);
    if (!descriptor || [...descriptor.keys()].some((k) => !["type", "short", "default"].includes(k))) return;
    const kind = literal(file.text, descriptor.get("type")?.value);
    if (kind !== "string" && kind !== "boolean") return;
    const short = descriptor.get("short");
    if (short && !/^[a-zA-Z0-9]$/.test(literal(file.text, short.value) ?? "")) return;
    const defaultValue = descriptor.get("default");
    if (
      defaultValue &&
      (kind === "string"
        ? literal(file.text, defaultValue.value) === undefined
        : defaultValue.value.name !== "BooleanLiteral")
    )
      return;
    options.set(name, { key: field.key, descriptor: text(file.text, field.value), type: kind });
  }
  return { options, declarations: declarations.slice(1) };
}
type Registry = NonNullable<ReturnType<typeof registry>>;
// A rename must preserve the exact module outside the key and its read into the same local binding.
function readShape(file: SourceFile, reg: Registry, name: string) {
  let member: SyntaxNode | undefined;
  for (const decl of reg.declarations) {
    const rhs = decl.getChild("MemberExpression"),
      base = rhs?.firstChild;
    if (
      decl.name !== "VariableDeclaration" ||
      children(decl)
        .filter((n) => n.name !== ";")
        .map((n) => n.name)
        .join(",") !== "const,VariableDefinition,Equals,MemberExpression" ||
      !rhs ||
      base?.name !== "VariableName" ||
      text(file.text, base) !== "values"
    )
      continue;
    const prop = rhs.getChild("PropertyName");
    const key = prop ? text(file.text, prop) : literal(file.text, rhs.getChild("String") ?? undefined);
    if (key !== name) continue;
    if (member) return;
    member = rhs;
  }
  if (!member) return;
  const key = reg.options.get(name)!.key;
  // Other references to the values object or the argument vector could implement aliases.
  const shape = [
    file.text.slice(0, key.from),
    file.text.slice(key.to, member.from),
    file.text.slice(member.to),
  ];
  const remaining = shape.join(" ");
  if (
    (remaining.match(/\bvalues\b/g) ?? []).length !== 1 ||
    (remaining.match(/\bparseArgs\b/g) ?? []).length !== 2 ||
    /\b(?:argv|eval|require)\b|\bimport\s*\(/.test(remaining)
  )
    return;
  return { shape, offset: member.from };
}
function binaries(file?: SourceFile) {
  const bins = new Map<string, { path: string; offset: number }>();
  if (!file || file.text.length > maxFile) return bins;
  try {
    const manifest = JSON.parse(file.text);
    const yaml = parseDocument(file.text, { schema: "json", uniqueKeys: true });
    if (yaml.errors.length || yaml.warnings.length) return bins;
    const stringBin = typeof manifest.bin === "string";
    if (stringBin && typeof manifest.name !== "string") return bins;
    const owned = stringBin ? { [manifest.name]: manifest.bin } : manifest.bin;
    if (!owned || typeof owned !== "object" || Array.isArray(owned) || Object.keys(owned).length > 16)
      return bins;
    for (const [name, raw] of Object.entries(owned)) {
      if (!flagName.test(name) || typeof raw !== "string") continue;
      const path = raw.replace(/^\.\//, "");
      if (safePath(path) && (/\.mjs$/.test(path) || (manifest.type === "module" && /\.js$/.test(path)))) {
        const value = yaml.getIn(stringBin ? ["bin"] : ["bin", name], true) as
          | { range?: number[] }
          | undefined;
        if (value?.range) bins.set(name, { path, offset: value.range[0]! });
      }
    }
  } catch {
    /* Malformed package metadata establishes no binary ownership. */
  }
  return bins;
}
function usageTests(file: SourceFile | undefined, entry: string) {
  const invocations = new Map<string, number>();
  if (!file) return invocations;
  const nodes = script(file);
  if (!nodes) return invocations;
  const imports = nodes.filter((node) => node.name === "ImportDeclaration");
  const registrations = nodes.filter((node) => node.name !== "ImportDeclaration");
  // The witness must call the real executable without a shadowed process or a test wrapper.
  if (
    imports.length !== 2 ||
    registrations.length !== 1 ||
    !imports.some((node) => imported(file, node, "node:test", "test", false)) ||
    !imports.some((node) => imported(file, node, "node:child_process", "execFileSync", true))
  )
    return invocations;
  for (const statement of registrations) {
    if (statement.name !== "ExpressionStatement") continue;
    const test = statement.getChild("CallExpression");
    if (!test?.firstChild || text(file.text, test.firstChild) !== "test") continue;
    const testArgs = args(test);
    const callback = testArgs[1];
    if (
      testArgs.length !== 2 ||
      literal(file.text, testArgs[0]) === undefined ||
      callback?.name !== "ArrowFunction" ||
      !/^\(\s*\)$/.test(text(file.text, callback.getChild("ParamList") ?? callback)) ||
      callback.lastChild?.name !== "CallExpression"
    )
      continue;
    const exec = callback.lastChild;
    if (!exec.firstChild || text(file.text, exec.firstChild) !== "execFileSync") continue;
    const params = args(exec),
      vector = params[1];
    if (
      params.length !== 2 ||
      !params[0] ||
      text(file.text, params[0]) !== "process.execPath" ||
      vector?.name !== "ArrayExpression"
    )
      continue;
    const items = children(vector).filter((n) => !["[", "]", ","].includes(n.name));
    const values = items.map((n) => literal(file.text, n));
    if (
      values.length >= 2 &&
      values.length <= 3 &&
      values[0]?.replace(/^\.\//, "") === entry &&
      values.every((v) => v !== undefined)
    )
      invocations.set(JSON.stringify(values.slice(1)), items[1]!.from);
  }
  return invocations;
}

interface Invocation {
  doc: SourceFile;
  span: Span;
  flag: string;
  args: string[];
  offset: number;
}
function invocations(file: SourceFile, bins: Map<string, { path: string; offset: number }>) {
  const result = new Map<string, Invocation[]>();
  const facts = markdownFacts(file);
  if (
    !facts.staticMdx ||
    facts.headings.some((h) =>
      /\b(?:legacy|historical|deprecated|removed|obsolete|failed|errors?|avoid|invalid|previous|v\d+)\b/i.test(
        h,
      ),
    )
  )
    return result;
  for (const span of facts.code) {
    if (span.value.length > 256) continue;
    const parts = span.value.split(" "),
      [bin, flag] = parts;
    if (
      !bin ||
      !bins.has(bin) ||
      !flag?.startsWith("--") ||
      !flagName.test(flag.slice(2)) ||
      parts.length > 3 ||
      (parts.length === 3 && (!word.test(parts[2]!) || parts[2]!.startsWith("-")))
    )
      continue;
    const start = file.text.lastIndexOf("\n", span.start - 1) + 1,
      next = file.text.indexOf("\n", span.end);
    const context =
      file.text
        .slice(Math.max(0, start - 300), start)
        .trimEnd()
        .split("\n")
        .at(-1) ?? "";
    if (
      /\b(?:old|removed|deprecated|obsolete|historical|rejected|failure|invalid|avoid|never|prior)\b/i.test(
        context,
      )
    )
      continue;
    if (
      !/^\s*(?:Run|Command:)\s+`+$/.test(file.text.slice(start, span.start)) ||
      !/^`+(?:[.!]?| to (?:start|launch)(?: the (?:server|service|application))?\.)\s*$/.test(
        file.text.slice(span.end, next < 0 ? undefined : next),
      )
    )
      continue;
    const uses = result.get(bin) ?? [];
    uses.push({
      doc: file,
      span,
      flag: flag.slice(2),
      args: parts.slice(1),
      offset: span.start + bin.length + 1,
    });
    result.set(bin, uses);
  }
  return result;
}

type Ref = { file: SourceFile; offset: number; prior?: true };
export interface CliReview {
  doc: SourceFile;
  after: string;
  refs: Ref[];
  summary: string;
}
export function cliChanges(
  old: Map<string, SourceFile>,
  now: Map<string, SourceFile>,
  policy: Policy,
  docs: string[],
  changed: Set<string>,
  inventories: ReadonlySet<string>[],
) {
  const reviews: CliReview[] = [],
    limitations: { scope: string; reason: string }[] = [];
  const oldManifest = old.get("package.json"),
    manifest = now.get("package.json");
  const result = { reviews, limitations };
  if (
    !oldManifest ||
    !manifest ||
    !inScope("package.json", policy.source) ||
    (policy.source.languages && !policy.source.languages.includes("javascript"))
  )
    return result;
  const baseBins = binaries(oldManifest),
    nextBins = binaries(manifest);
  const entries = new Map(
    [...baseBins].filter(
      ([bin, entry]) =>
        changed.has(entry.path) &&
        inScope(entry.path, policy.source) &&
        nextBins.get(bin)?.path === entry.path,
    ),
  );
  if (!entries.size) return result;
  if (docs.length > 256) {
    limitations.push({ scope: "cli", reason: "cli_document_scan_limit" });
    return result;
  }
  const pairs = new Map<string, { current: Invocation[]; previous: Invocation[] }[]>();
  for (const path of docs) {
    const doc = now.get(path),
      prior = old.get(path);
    if (
      !doc ||
      !prior ||
      !classify(doc, policy).editable ||
      !classify(prior, policy).editable ||
      (policy.docs.formats && !policy.docs.formats.includes(path.endsWith(".mdx") ? "mdx" : "markdown"))
    )
      continue;
    if (doc.text.length > maxFile || prior.text.length > maxFile) {
      limitations.push({ scope: path, reason: "cli_document_size_limit" });
      continue;
    }
    const current = invocations(doc, entries),
      previous = invocations(prior, entries);
    for (const [bin, uses] of current) {
      const groups = pairs.get(bin) ?? [];
      groups.push({ current: uses, previous: previous.get(bin) ?? [] });
      pairs.set(bin, groups);
    }
  }
  const hasNestedPackages = inventories.some((paths) => {
    for (const path of paths) if (path.endsWith("/package.json") && !secretOrVendor(path)) return true;
    return false;
  });
  for (const [bin, groups] of pairs) {
    const entry = entries.get(bin)!.path,
      before = old.get(entry),
      after = now.get(entry);
    if (!before || !after) continue;
    const incomplete = (reason: string) => limitations.push({ scope: entry, reason });
    if (hasNestedPackages) {
      incomplete("ambiguous_cli_package_ownership");
      continue;
    }
    const base = registry(before),
      head = registry(after);
    if (!base || !head) {
      incomplete("unsupported_cli_option_registry");
      continue;
    }
    const removed = [...base.options.keys()].filter((k) => !head.options.has(k));
    if (!removed.length) continue;
    const added = [...head.options.keys()].filter((k) => !base.options.has(k));
    if (removed.length !== 1 || added.length !== 1) {
      incomplete("ambiguous_cli_option_replacement");
      continue;
    }
    const oldName = removed[0]!,
      newName = added[0]!,
      oldOption = base.options.get(oldName)!,
      newOption = head.options.get(newName)!;
    const oldUse = readShape(before, base, oldName),
      newUse = readShape(after, head, newName);
    if (
      !oldUse ||
      !newUse ||
      oldUse.shape.some((part, index) => part !== newUse.shape[index]) ||
      oldOption.descriptor !== newOption.descriptor
    ) {
      incomplete("unverified_cli_option_identity");
      continue;
    }
    const testPath = entry.replace(/(\.[^.]+)$/, ".test$1");
    const baseTest = old.get(testPath),
      headTest = now.get(testPath);
    const priorTests = inScope(testPath, policy.source)
      ? usageTests(baseTest, entry)
      : new Map<string, number>();
    const currentTests = inScope(testPath, policy.source)
      ? usageTests(headTest, entry)
      : new Map<string, number>();
    for (const { current, previous } of groups) {
      const doc = current[0]!.doc;
      if (
        policy.mappings?.length &&
        !policy.mappings.some(
          (m) =>
            match(entry, m.sources) &&
            match(doc.path, m.documents) &&
            (!m.symbols?.length || m.symbols.includes(oldName)),
        )
      )
        continue;
      const affected = current.filter((use) => use.flag === oldName);
      if (!affected.length) continue;
      if (affected.length > 16 || reviews.length >= 4) {
        incomplete("cli_candidate_limit");
        continue;
      }
      const registryEvidence: Ref[] = [
        { file: oldManifest, offset: baseBins.get(bin)!.offset, prior: true },
        { file: manifest, offset: nextBins.get(bin)!.offset },
        { file: before, offset: oldOption.key.from, prior: true },
        { file: after, offset: newOption.key.from },
        { file: before, offset: oldUse.offset, prior: true },
        { file: after, offset: newUse.offset },
      ];
      const guideEvidence: Ref[] = [];
      const testEvidence: Ref[] = [];
      for (const use of affected) {
        const prior = previous.find((p) => p.span.value === use.span.value);
        const args = ["--" + newName, ...use.args.slice(1)];
        const oldTest = priorTests.get(JSON.stringify(use.args));
        const newTest = currentTests.get(JSON.stringify(args));
        if (
          !prior ||
          oldTest === undefined ||
          newTest === undefined ||
          !baseTest ||
          !headTest ||
          use.args.length !== (oldOption.type === "string" ? 2 : 1)
        ) {
          break;
        }
        guideEvidence.push(
          { file: doc, offset: use.offset },
          { file: prior.doc, offset: prior.offset, prior: true },
        );
        if (!testEvidence.length)
          testEvidence.push(
            { file: baseTest, offset: oldTest, prior: true },
            { file: headTest, offset: newTest },
          );
      }
      if (guideEvidence.length !== 2 * affected.length) {
        incomplete("missing_static_cli_usage_evidence");
        continue;
      }
      // Work from the last occurrence so each edit uses its original Markdown offset.
      let proposed = doc.text;
      for (const use of [...affected].reverse()) {
        proposed =
          proposed.slice(0, use.offset) + "--" + newName + proposed.slice(use.offset + oldName.length + 2);
      }
      reviews.push({
        doc,
        after: proposed,
        refs: [...guideEvidence, ...registryEvidence, ...testEvidence],
        summary: `The ${bin} command uses --${newName} in place of --${oldName}.`,
      });
    }
  }
  return result;
}
