import { parse } from "graphql/language/parser.js";
import { print } from "graphql/language/printer.js";
import { Kind } from "graphql/language/kinds.js";
import { parseDocument } from "yaml";
import type { SourceFile } from "./types.ts";
import type { Declaration } from "./parse.ts";

interface Parsed {
  symbols: Declaration[];
  limitation?: string;
}
function object(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x);
}
export function graphqlFields(file: SourceFile): Parsed {
  const symbols: Declaration[] = [],
    names = new Set<string>();
  let limitation: string | undefined;
  try {
    const doc = parse(file.text, { maxTokens: 25_000 });
    for (const def of doc.definitions) {
      if ([Kind.SCHEMA_DEFINITION, Kind.SCALAR_TYPE_DEFINITION].some((k) => k === def.kind)) continue;
      if (def.kind !== Kind.OBJECT_TYPE_DEFINITION && def.kind !== Kind.INTERFACE_TYPE_DEFINITION) {
        limitation = "unsupported_graphql_definition";
        continue;
      }
      if (names.has(def.name.value)) return { symbols: [], limitation: "duplicate_graphql_type" };
      names.add(def.name.value);
      const fields = new Set<string>();
      for (const field of def.fields ?? []) {
        const name = def.name.value + "." + field.name.value;
        if (fields.has(name)) return { symbols: [], limitation: "duplicate_graphql_field" };
        fields.add(name);
        if (
          field.directives?.length ||
          field.arguments?.some((a) => a.directives?.length || a.defaultValue || a.description)
        ) {
          limitation = "unsupported_graphql_field_directive_or_argument";
          continue;
        }
        const args = field.arguments?.map((a) => a.name.value + ": " + print(a.type)).join(", ") ?? "";
        const signature = name + (args ? "(" + args + ")" : "") + ": " + print(field.type);
        symbols.push({
          name,
          signature,
          start: field.name.loc!.start,
          end: field.loc!.end,
          rule: "graphql.field",
        });
      }
    }
  } catch {
    return { symbols: [], limitation: "invalid_or_oversized_graphql_schema" };
  }
  return { symbols, limitation };
}
export function openApiOperations(file: SourceFile): Parsed {
  const symbols: Declaration[] = [],
    names = new Set<string>();
  try {
    const doc = parseDocument(file.text, { schema: "core", uniqueKeys: true });
    if (doc.errors.length || doc.warnings.length)
      return { symbols: [], limitation: "invalid_openapi_document" };
    const schema: unknown = doc.toJS({ maxAliasCount: 0 });
    if (
      !object(schema) ||
      typeof schema.openapi !== "string" ||
      !/^3\.[01]\.\d+$/.test(schema.openapi) ||
      !object(schema.paths)
    )
      return { symbols: [], limitation: "unsupported_openapi_version_or_paths" };
    let limitation: string | undefined;
    for (const [path, item] of Object.entries(schema.paths)) {
      if (!path.startsWith("/") || /\s|`/.test(path) || !object(item) || "$ref" in item) {
        limitation = "unresolved_openapi_path";
        continue;
      }
      for (const [method, op] of Object.entries(item)) {
        if (!["get", "put", "post", "delete", "options", "head", "patch", "trace"].includes(method))
          continue;
        if (
          !object(op) ||
          "$ref" in op ||
          typeof op.operationId !== "string" ||
          !op.operationId ||
          op.operationId.length > 200
        ) {
          limitation = "openapi_operation_without_stable_identity";
          continue;
        }
        if (names.has(op.operationId)) return { symbols: [], limitation: "duplicate_openapi_operation_id" };
        names.add(op.operationId);
        const loc = doc.getIn(["paths", path, method, "operationId"], true) as
          { range?: number[] } | undefined;
        symbols.push({
          name: op.operationId,
          signature: method.toUpperCase() + " " + path,
          start: loc?.range?.[0] ?? 0,
          end: loc?.range?.[1] ?? 0,
          rule: "openapi.operation",
        });
      }
    }
    return { symbols, limitation };
  } catch {
    return { symbols: [], limitation: "invalid_openapi_document" };
  }
}
