import { parseDocument, stringify, isScalar, type Document } from "yaml";
import validate from "./generated/validated-policy.mjs";
import type { DocKind, Finding, Policy, Scope, SourceFile } from "./types.ts";
export const ENGINE_VERSION = "0.1.1";
export const defaultPolicy: Policy = {
  schema_version: "1",
  docs: { include: ["**/*.md", "**/*.mdx"] },
  source: {
    include: [
      "src/**",
      "lib/**",
      "package.json",
      "**/*.py",
      "**/openapi.json",
      "**/openapi.yaml",
      "**/openapi.yml",
      "**/*.graphql",
      "**/*.gql",
    ],
  },
};
export function canonical(input: unknown): string {
  if (Array.isArray(input)) return "[" + input.map(canonical).join(",") + "]";
  if (input && typeof input === "object")
    return (
      "{" +
      Object.keys(input)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonical((input as Record<string, unknown>)[k]))
        .join(",") +
      "}"
    );
  return JSON.stringify(input);
}
export const digest = (text:string) => hashBytes("SHA-256",new TextEncoder().encode(text));
export async function hashBytes(algorithm: "SHA-1"|"SHA-256",data:Uint8Array):Promise<string> {
  const bytes = await crypto.subtle.digest(algorithm,data.slice().buffer);
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
export function stableId(hash: string) {
  return (
    hash.slice(0, 8) +
    "-" +
    hash.slice(8, 12) +
    "-8" +
    hash.slice(13, 16) +
    "-a" +
    hash.slice(17, 20) +
    "-" +
    hash.slice(20, 32)
  );
}
export function safePath(path: string): boolean {
  // Reject control characters before paths reach the filesystem or output.
  return (
    !!path &&
    path.length <= 1000 &&
    path === path.normalize("NFC") &&
    !/[\\:\p{Cc}\p{Cf}]/u.test(path) &&
    path
      .split("/")
      .every((p) => !!p && p !== "." && p !== ".." && !/[ .]$/.test(p) && !/^\.git(?:$|~)/i.test(p))
  );
}
const excludedNames = new Set([
  "node_modules", "vendor", "dist", "build", ".venv", "venv", ".netrc", ".ssh",
  ".aws", ".npmrc", ".pypirc", "id_rsa", "id_rsa.pub", "id_ed25519", "id_ed25519.pub",
]);
const sensitiveStems = new Set(["secret", "secrets", "credentials"]);
const sensitiveExtensions = new Set(["pem", "key", "p12", "pfx"]);

export function secretOrVendor(path: string): boolean {
  return path.split("/").some((segment) => {
    const name = segment.toLowerCase();
    if (excludedNames.has(name)) return true;
    const parts = name.split(".");
    return parts.includes("env") ||
      sensitiveStems.has(parts[0]!) ||
      (parts.length > 1 && sensitiveExtensions.has(parts[parts.length - 1]!));
  });
}
// Match repository globs as tokens. No user pattern is compiled as a regular expression.
// A remembered star retries a later literal at the next position, with bounded indices.
function wildcard(input:string|readonly string[],pattern:string|readonly string[],star:string,equal:(a:string,b:string)=>boolean):boolean {
  let i=0,j=0,lastStar=-1,retry=0;
  while(i<input.length){
    if(j<pattern.length && pattern[j]===star){lastStar=j++;retry=i}
    else if(j<pattern.length && equal(input[i]!,pattern[j]!)){i++;j++}
    else if(lastStar>=0){j=lastStar+1;i=++retry}
    else return false;
  }
  while(pattern[j]===star)j++;
  return j===pattern.length;
}
function matchesSegment(name:string,pattern:string):boolean {
  if(!pattern.includes("*")&&!pattern.includes("?"))return name===pattern;
  return wildcard(name,pattern,"*",(a,b)=>a===b||b==="?")
}
export function match(path:string,patterns:readonly string[]=[]):boolean {
  const parts=path.split("/");
  return patterns.some(p=>wildcard(parts,p.split("/"),"**",matchesSegment));
}
export function inScope(path: string, scope: Scope): boolean {
  return (
    safePath(path) && !secretOrVendor(path) && match(path, scope.include) && !match(path, scope.exclude)
  );
}
export function validatePolicy(value: unknown): Policy {
  if (!validate(value)) throw new Error("invalid_policy");
  const policy=value as Policy;
  // Reject unsupported syntax explicitly. Silently reading a complex protected
  // glob as literal text would weaken the owner's write boundary.
  if (unsupportedGlobPath(policy)) throw new Error("unsupported_policy_glob");
  return policy;
}
export function unsupportedGlobPath(policy: Policy): (string | number)[] | undefined {
  const groups: [Array<string | number>, string[] | undefined][] = [
    [["docs", "include"], policy.docs.include], [["docs", "exclude"], policy.docs.exclude],
    [["docs", "protected"], policy.docs.protected], [["docs", "generated"], policy.docs.generated],
    [["source", "include"], policy.source.include], [["source", "exclude"], policy.source.exclude],
    [["source_docstrings", "include"], policy.source_docstrings?.include], [["source_docstrings", "exclude"], policy.source_docstrings?.exclude],
  ];
  policy.mappings?.forEach((m, i) => groups.push([["mappings", i, "sources"], m.sources], [["mappings", i, "documents"], m.documents]));
  const unsupported = (p: string) => /[{}[\]]|[!@?*+]\(/.test(p);
  for (const [path, patterns] of groups) {
    const index = patterns?.findIndex(unsupported) ?? -1;
    if (index >= 0) return [...path, index];
  }
  const index = policy.docs.sections?.findIndex(section => unsupported(section.path)) ?? -1;
  if (index >= 0) return ["docs", "sections", index, "path"];
}
export const POLICY_PATHS = ["", ".github/"].flatMap(prefix =>
  ["yaml", "yml", "json"].map(extension => prefix + "docs-maintenance." + extension),
);

export function stringifyPolicy(policy: Policy, path = POLICY_PATHS[0]!) {
  validatePolicy(policy);
  return path.endsWith(".json") ? JSON.stringify(policy, null, 2) + "\n" : stringify(policy, {lineWidth: 0});
}

type ScalarPatch = {start:number; end:number; text:string}
function syncMapping(doc: Document, path: string[], before: Record<string, unknown>, after: Record<string, unknown>, patches: ScalarPatch[]) {
  let scalarsOnly = true;
  for (const key of Object.keys(before)) {
    if (!(key in after)) { doc.deleteIn([...path,key]); scalarsOnly=false; }
  }
  for (const [key, value] of Object.entries(after)) {
    const previous = before[key];
    if (key in before && canonical(previous) === canonical(value)) continue;
    const child = [...path,key];
    if (value && previous && typeof value === "object" && typeof previous === "object" &&
        !Array.isArray(value) && !Array.isArray(previous)) {
      if (!syncMapping(doc, child, previous as Record<string, unknown>, value as Record<string, unknown>, patches)) scalarsOnly = false;
    } else {
      const node=doc.getIn(child,true);
      if (isScalar(node) && node.range && ["string","number","boolean"].includes(typeof value) &&
          node.type !== "BLOCK_FOLDED" && node.type !== "BLOCK_LITERAL") {
        patches.push({start:node.range[0],end:node.range[1],text:JSON.stringify(value)});
      } else scalarsOnly=false;
      doc.setIn(child, value);
    }
  }
  return scalarsOnly;
}

// Leave existing scalar styles, key order and comments in unchanged YAML sections intact.
export function renderPolicyCandidate(existingText: string | null, policy: Policy, path: string) {
  validatePolicy(policy);
  if (existingText === null || path.endsWith(".json")) return stringifyPolicy(policy, path);
  const before = readPolicy([{path, text: existingText}]);
  const doc = parseDocument(existingText, {schema: "core", uniqueKeys: true});
  const patches: ScalarPatch[]=[];
  const scalarsOnly=syncMapping(doc, [], before as unknown as Record<string, unknown>, policy as unknown as Record<string, unknown>, patches);
  let text=existingText;
  if (scalarsOnly) {
    for (const patch of patches.sort((a,b)=>b.start-a.start)) text=text.slice(0,patch.start)+patch.text+text.slice(patch.end);
  } else text=doc.toString({lineWidth:0});

  if (canonical(readPolicy([{path, text}])) !== canonical(policy)) throw new Error("invalid_policy");
  return text;
}

export function readPolicy(files: SourceFile[], supplied?: unknown): Policy {
  if (supplied !== undefined) return validatePolicy(supplied);
  const configs = files.filter((f) => POLICY_PATHS.includes(f.path));
  if (configs.length > 1) throw new Error("ambiguous_policy");
  if (!configs[0]) return structuredClone(defaultPolicy);
  if (configs[0].text.length > 128_000) throw new Error("policy_too_large");
  const doc = parseDocument(configs[0].text, { schema: "core", uniqueKeys: true });
  if (doc.errors.length || doc.warnings.length) throw new Error("invalid_policy");
  return validatePolicy(doc.toJS({ maxAliasCount: 0 }));
}
export function classify(file: SourceFile, policy: Policy) {
  const p = file.path.toLowerCase();
  const sections = policy.docs.sections?.filter((s) => match(file.path, [s.path])) ?? [];
  const section = sections[0];
  let kind: DocKind = section?.kind ?? "unknown";
  if (/(^|\/)(adr|adrs|decisions)(\/|$)/.test(p) || /^status:\s*(accepted|rejected)/im.test(file.text))
    kind = "adr";
  else if (/changelog|release-notes/.test(p)) kind = "changelog";
  else if (/(^|\/)(security|license|code_of_conduct|privacy|polic(?:y|ies))\b/i.test(p)) kind = "policy";
  else if (!section) {
    if (/architecture/.test(p)) kind = "architecture";
    else if (/runbook/.test(p)) kind = "runbook";
    else if (/tutorial/.test(p)) kind = "tutorial";
    else if (/reference|(?:^|\/)api(?:[./]|$)/.test(p)) kind = "reference";
    else if (/readme|guides?|how-to|getting-started|quickstart/.test(p)) kind = "how_to";
  }
  const generated =
    match(file.path, policy.docs.generated) ||
    /(?:@generated\b|auto[- ]generated|<!--\s*(?:BEGIN |START )?(?:AUTO|GENERATED)\b)/i.test(file.text) ||
    policy.docs.generated_markers?.some((m) => file.text.includes(m.start) || file.text.includes(m.end));
  const source_mode: Finding["source_mode"] = generated
    ? "generated"
    : (section?.source_mode ?? "handwritten");
  const boundary =
    kind === "adr" || match(file.path, policy.docs.protected) || source_mode !== "handwritten";
  const versionedPath = /(?:^|\/)(?:v?\d+(?:\.\d+){0,2}|archive|historical|legacy)(?:\/|$)/i.test(file.path);
  const currentRevision = !versionedPath && sections.every(s =>
    (!s.lifecycle || s.lifecycle === "current") && (!s.version_scope || s.version_scope.kind === "default_branch"));
  const editable =
    currentRevision &&
    !boundary &&
    ["how_to", "reference", "tutorial"].includes(kind) &&
    sections.length <= 1 &&
    inScope(file.path, policy.docs) &&
    !section?.heading &&
    !["human_decision", "operational_policy", "unknown"].includes(section?.authority ?? "") &&
    (!section?.allowed_mutations || section.allowed_mutations.includes("propose_patch"));
  return { doc_kind: kind, source_mode, importance: section?.importance ?? "normal", boundary, editable, currentRevision };
}
