import picomatch from "picomatch";
import { parseDocument } from "yaml";
import validate from "./generated/validated-policy.mjs";
import type { DocKind, Finding, Policy, Scope, SourceFile } from "./types.ts";
export const ENGINE_VERSION = "0.1.0";
export const defaultPolicy: Policy = {
  schema_version: "1",
  docs: { include: ["README.md", "docs/**/*.md", "docs/**/*.mdx", "CHANGELOG.md", "SECURITY.md"] },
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
export async function digest(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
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
    // eslint-disable-next-line no-control-regex
    !/[\\\x00-\x1f\x7f:]/.test(path) &&
    path
      .split("/")
      .every((p) => !!p && p !== "." && p !== ".." && !/[ .]$/.test(p) && !/^\.git(?:$|~)/i.test(p))
  );
}
export function secretOrVendor(path: string): boolean {
  return path
    .split("/")
    .some((p) =>
      /^(?:node_modules|vendor|dist|build|\.venv|venv|\.env(?:\..*)?|\.ssh|\.aws|\.npmrc|\.pypirc|credentials(?:\..*)?|id_(?:rsa|ed25519)(?:\.pub)?|.*\.(?:pem|key|p12|pfx))$/i.test(
        p,
      ),
    );
}
export function match(path: string, patterns: readonly string[] = []): boolean {
  return patterns.some((pattern) =>
    picomatch.isMatch(path, pattern, {
      dot: true,
      noext: true,
      nobrace: true,
      nocase: false,
      nonegate: true,
    }),
  );
}
export function inScope(path: string, scope: Scope): boolean {
  return (
    safePath(path) && !secretOrVendor(path) && match(path, scope.include) && !match(path, scope.exclude)
  );
}
export function validatePolicy(value: unknown): Policy {
  if (!validate(value)) throw new Error("invalid_policy");
  return value as Policy;
}
export function readPolicy(files: SourceFile[], supplied?: unknown): Policy {
  if (supplied !== undefined) return validatePolicy(supplied);
  const configs = files.filter((f) => /^(?:\.github\/)?docs-maintenance\.(?:ya?ml|json)$/.test(f.path));
  if (configs.length > 1) throw new Error("ambiguous_policy");
  if (!configs[0]) return defaultPolicy;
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
  const editable =
    !versionedPath &&
    !boundary &&
    ["how_to", "reference", "tutorial"].includes(kind) &&
    sections.length <= 1 &&
    inScope(file.path, policy.docs) &&
    !section?.heading &&
    !["human_decision", "operational_policy", "unknown"].includes(section?.authority ?? "") &&
    (!section?.lifecycle || section.lifecycle === "current") &&
    (!section?.version_scope || section.version_scope.kind === "default_branch") &&
    (!section?.allowed_mutations || section.allowed_mutations.includes("propose_patch"));
  return { doc_kind: kind, source_mode, importance: section?.importance ?? "normal", boundary, editable };
}
