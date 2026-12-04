import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

test("worker bundle imports a GitHub manifest RSA key and uses a supported, non-following fetch mode", async () => {
  const built = await build({
    stdin: {
      contents: `import {appClient} from "./src/github";export default {async fetch(request,env){
      const git=await appClient(env);return Response.json(await git("/app/installations"));
    }};`,
      resolveDir: fileURLToPath(new URL("../", import.meta.url)),
    },
    bundle: true,
    write: false,
    platform: "browser",
    format: "esm",
    conditions: ["workerd", "worker", "browser"],
    external: ["node:*"],
  });
  let calls = 0;
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: built.outputFiles[0].text,
      compatibilityDate: "2026-11-04",
      compatibilityFlags: ["nodejs_compat"],
      cf: false,
      bindings: {
        GITHUB_APP_ID: "123",
        GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", {
          modulusLength: 2048,
        })
          .privateKey.export({ type: "pkcs1", format: "pem" })
          .toString(),
      },
      outboundService: async (req) => {
        calls++;
        assert.equal(req.url, "https://api.github.com/app/installations");
        assert.match(
          req.headers.get("authorization") ?? "",
          /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/,
        );
        return Response.json([{ id: 42 }]);
      },
    }),
  );
  try {
    const r = await mf.dispatchFetch("https://test.invalid");
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), [{ id: 42 }]);
    assert.equal(calls, 1);
  } finally {
    await mf.dispose();
  }
});
