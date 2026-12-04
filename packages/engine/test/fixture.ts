import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import type { Snapshot } from "../src/index.ts";
export function snapshot(sha: string, files: Record<string, string>): Snapshot {
  return {
    sha: sha.length === 1 ? sha.repeat(40) : sha,
    origin: "commit",
    files: Object.entries(files).map(([path, text]) => ({
      path,
      text,
      blobId: createHash("sha1")
        .update("blob " + Buffer.byteLength(text) + "\0")
        .update(text)
        .digest("hex"),
    })),
  };
}
export function fixture(part: "base" | "head") {
  const root = fileURLToPath(new URL("../../../fixtures/drift/" + part + "/", import.meta.url));
  const files = Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const path = resolve(e.parentPath, e.name);
        return [path.slice(root.length), readFileSync(path, "utf8")];
      }),
  );
  return snapshot(
    part === "base"
      ? "cf1972fa0e517cc82300105626e45e97695d689c"
      : "310450b47a84d2a4be9fb9b389650c621679d11b",
    files,
  );
}
