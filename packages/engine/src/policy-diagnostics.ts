import { isMap, isNode, isScalar, LineCounter, parseDocument, type Document } from "yaml";
import validate from "./generated/validated-policy.mjs";
import { unsupportedGlobPath } from "./policy.ts";
import type { Policy } from "./types.ts";

type Path = (string | number)[];
type SchemaError = {keyword:string; instancePath:string; params:Record<string, unknown>; message?:string};
type Issue = {code:string; path:string; line:number; column:number; message:string; guidance:string};

function schemaHint(e: SchemaError) {
  switch (e.keyword) {
    case "required": return "Add the required field to this mapping.";
    case "additionalProperties": return "Remove this field or use a field listed in the policy schema.";
    case "type": return "Supply a value of type " + e.params.type + ".";
    case "enum": return "Choose one of " + (e.params.allowedValues as unknown[]).map(String).join(", ") + ".";
    case "const": return "Use the supported value " + JSON.stringify(e.params.allowedValue) + ".";
    case "minimum": return "Enter a value of at least " + e.params.limit + ".";
    case "maximum": return "Enter a value no greater than " + e.params.limit + ".";
    case "minItems": return "Add at least " + e.params.limit + " item(s) to the list.";
    case "maxItems": return "Reduce this list to " + e.params.limit + " item(s) or fewer.";
    case "pattern": return "Use the format " + e.params.pattern + " for this field.";
    default: return "Update this field to match the repository policy schema.";
  }
}
function offsetFor(doc: Document, path: Path) {
  const parent = doc.getIn(path.slice(0, -1), true);
  if (path.length && isMap(parent)) {
    const pair = parent.items.find(p => isScalar(p.key) && String(p.key.value) === String(path.at(-1)));
    if (pair && isNode(pair.key) && pair.key.range) return pair.key.range[0];
  }
  for (let i = path.length; i >= 0; i--) {
    const item = doc.getIn(path.slice(0, i), true);
    if (isNode(item) && item.range) return item.range[0];
  }
  return 0;
}
export function policyDiagnostics(text: string): Issue[] {
  const pos = new LineCounter();
  const doc = parseDocument(text, {schema:"core", uniqueKeys:true, lineCounter:pos, prettyErrors:false});
  const errors = [...doc.errors, ...doc.warnings];
  if (errors.length) return errors.slice(0, 12).map(error => {
    const point = pos.linePos(error.pos[0]);
    const duplicate = error.code === "DUPLICATE_KEY";
    return {code:error.code, path:"$", line:point.line, column:point.col,
      message:duplicate ? "This mapping contains a repeated key." : "The YAML parser could not read this value.",
      guidance:duplicate ? "Keep one entry for this key and combine its settings." : "Check indentation, quoted values and matching brackets at this location."};
  });
  const issue = (code:string, path:Path, message:string, guidance:string):Issue => {
    const point = pos.linePos(offsetFor(doc, path));
    return {code, path:path.length ? "/" + path.map(k => String(k).replaceAll("~","~0").replaceAll("/","~1")).join("/") : "$",
      line:point.line, column:point.col, message, guidance};
  };
  let value: unknown;
  try { value = doc.toJS({maxAliasCount:0}); } catch {
    return [issue("YAML_ALIAS", [], "YAML aliases cannot supply repository settings.", "Replace aliases with the explicit values.")];
  }
  if (!validate(value)) {
    const problems = (validate as typeof validate & {errors: SchemaError[]}).errors;
    return problems.slice(0, 12).map(e => {
      const path = e.instancePath.split("/").slice(1).map(s => s.replaceAll("~1","/").replaceAll("~0","~"));
      if (typeof e.params.missingProperty === "string") path.push(e.params.missingProperty);
      if (typeof e.params.additionalProperty === "string") path.push(e.params.additionalProperty);
      return issue(e.keyword, path, e.message ?? "The value violates the policy schema.", schemaHint(e));
    });
  }
  const path = unsupportedGlobPath(value as Policy);
  return path ? [issue("UNSUPPORTED_GLOB", path, "This path pattern uses unsupported glob syntax.", "Use separate entries for alternatives and simple * or ** path patterns.")] : [];
}
