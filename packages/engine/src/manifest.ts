import { parseDocument } from "yaml";
import type { Declaration } from "./parse.ts";
import type { SourceFile } from "./types.ts";

export function packageScripts(file: SourceFile): { symbols: Declaration[]; limitation?: string } {
  try {
    const data = JSON.parse(file.text);
    const parsed = parseDocument(file.text, { schema: "json", uniqueKeys: true });
    if (
      parsed.errors.length ||
      parsed.warnings.length ||
      !data ||
      typeof data !== "object" ||
      Array.isArray(data)
    )
      return { symbols: [], limitation: "invalid_package_manifest" };
    const scripts: unknown = data.scripts;
    if (scripts === undefined) return { symbols: [] };
    if (!scripts || typeof scripts !== "object" || Array.isArray(scripts))
      return { symbols: [], limitation: "invalid_package_scripts" };
    const symbols: Declaration[] = [];
    for (const [script, body] of Object.entries(scripts)) {
      if (typeof body !== "string" || body.length > 4000 || !/^[\w][\w:.-]{0,100}$/.test(script))
        return { symbols: [], limitation: "unsupported_package_script" };
      const loc = parsed.getIn(["scripts", script], true) as { range?: number[] } | undefined;
      symbols.push({
        name: body,
        signature: "npm run " + script,
        start: loc?.range?.[0] ?? 0,
        end: loc?.range?.[1] ?? 0,
        rule: "manifest.script",
      });
    }
    return { symbols };
  } catch {
    return { symbols: [], limitation: "invalid_package_manifest" };
  }
}
