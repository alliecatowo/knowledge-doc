import contract from "../../../contracts/openapi.json";
import { invalid, type Ctx } from "./types";
type Schema = {
  minProperties?: number;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  pattern?: string;
  format?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  maxItems?: number;
  additionalProperties?: boolean;
};
function valid(s: Schema, v: unknown): boolean {
  if (
    (s.const !== undefined && v !== s.const) ||
    (s.enum && !s.enum.includes(v))
  )
    return false;
  if (s.type === "string")
    return (
      typeof v === "string" &&
      v.length >= (s.minLength ?? 0) &&
      v.length <= (s.maxLength ?? Infinity) &&
      (!s.pattern || new RegExp(s.pattern).test(v)) &&
      (s.format !== "uuid" ||
        /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
          v,
        )) &&
      (s.format !== "date-time" || Number.isFinite(Date.parse(v)))
    );
  if (s.type === "boolean") return typeof v === "boolean";
  if (s.type === "integer")
    return (
      Number.isSafeInteger(v) &&
      (v as number) >= (s.minimum ?? -Infinity) &&
      (v as number) <= (s.maximum ?? Infinity)
    );
  if (s.type === "array")
    return (
      Array.isArray(v) &&
      v.length <= (s.maxItems ?? 1000) &&
      v.every((item) => !s.items || valid(s.items, item))
    );
  if (s.type === "object") {
    if (!v || typeof v !== "object" || Array.isArray(v)) return false;
    const obj = v as Record<string, unknown>,
      props = s.properties ?? {};
    return (
      Object.keys(obj).length >= (s.minProperties ?? 0) &&
      (s.required ?? []).every((k) => Object.hasOwn(obj, k)) &&
      Object.entries(obj).every(([k, value]) =>
        Object.hasOwn(props, k)
          ? valid(props[k], value)
          : s.additionalProperties !== false,
      )
    );
  }
  return true;
}
export async function body(
  c: Ctx,
  name: keyof typeof contract.components.schemas,
) {
  const data = await c.req.json<any>().catch(() => {
    throw invalid("Supply a JSON request matching the API contract.");
  });
  if (!valid(contract.components.schemas[name] as Schema, data))
    throw invalid("The request does not match " + name + ".");
  return data;
}
