import assert from "node:assert/strict";
import test from "node:test";
import { defaultPolicy, evaluate, type Policy } from "../src/index.ts";
import { snapshot } from "./fixture.ts";

const entry = "src/server.mjs",
  testPath = "src/server.test.mjs",
  doc = "docs/guide.md";
const manifest = { name: "field-tool", type: "module", bin: { "field-tool": "./" + entry } };
const descriptor = "{ type: 'string', short: 'p' }";
const start = "Run `field-tool --port 3000` to start the server.";
const guide = [
  "# Start the server",
  "",
  start,
  "",
  "Run `other-tool --port 3000` to start the server.",
  "",
].join("\n");
function registry(options: string, read: string) {
  return [
    "#!/usr/bin/env node",
    "import { parseArgs } from 'node:util';",
    "const { values } = parseArgs({ strict: true, options: {",
    options,
    "} });",
    "const listenPort = " + read + ";",
    "console.log(listenPort);",
    "",
  ].join("\n");
}
function usage(option: string, program = entry) {
  return `import { execFileSync } from 'node:child_process';\nimport test from 'node:test';\ntest('server', () => execFileSync(process.execPath, ['${program}', '--${option}', '3000']));\n`;
}
const previous = {
  "package.json": JSON.stringify(manifest, null, 2),
  [entry]: registry("port: " + descriptor, "values.port"),
  [testPath]: usage("port"),
  [doc]: guide,
};
const changed = {
  ...previous,
  [entry]: registry("'listen-port': " + descriptor, "values['listen-port']"),
  [testPath]: usage("listen-port"),
};
const run = (head = changed, base = previous, policy: Policy = defaultPolicy) =>
  evaluate({ base: snapshot("a", base), head: snapshot("b", head), policy });

test("DQ001 records the registry, its value binding, both invocations and exact immutable locations", async () => {
  const a = await run();
  assert.equal(a.report.status, "warn");
  assert.equal(a.findings.length, 1);
  const [f] = a.findings;
  assert.equal(f!.rule_id, "cli.option");
  assert.match(f!.confidence_basis, /Static command-contract check/);
  assert.equal(f!.evidence[0]!.path, doc);
  for (const path of [entry, testPath, doc, "package.json"])
    for (const sha of ["a", "b"])
      assert.ok(
        f!.evidence.some(
          (e) =>
            e.path === path &&
            e.commit_sha === sha.repeat(40) &&
            e.blob_id &&
            e.excerpt.includes(
              path === entry
                ? "port"
                : path === testPath
                  ? "execFileSync"
                  : path === doc
                    ? "Run"
                    : "field-tool",
            ),
        ),
      );
  assert.deepEqual(
    a.proposals.map((p) => p.after),
    [guide.replace("field-tool --port", "field-tool --listen-port")],
  );
  assert.equal((await run({ ...changed, [doc]: a.proposals[0]!.after })).report.status, "pass");
});

test("DQ002 a recognized, still-declared old spelling takes precedence over a new alias", async () => {
  const a = await run({
    ...changed,
    [entry]: registry(
      "port: " + descriptor + ", 'listen-port': {type:'string'}",
      "values['listen-port'] ?? values.port",
    ),
  });
  assert.equal(a.report.status, "pass");
  assert.deepEqual(a.findings, []);
  assert.deepEqual(a.proposals, []);
});

test("ambiguous or opaque parseArgs changes disclose incomplete coverage and withhold patches", async () => {
  const cases = [
    { ...changed, [entry]: registry("...options, 'listen-port': " + descriptor, "values['listen-port']") },
    {
      ...changed,
      [entry]: registry("'listen-port': " + descriptor + ", addr: " + descriptor, "values['listen-port']"),
    },
    { ...changed, [entry]: changed[entry].replace("strict: true", "strict: false") },
    { ...changed, [entry]: changed[entry].replace("node:util", "./parser.mjs") },
    { ...changed, [entry]: changed[entry].replace("listenPort =", "socketPort =") },
    { ...changed, [entry]: changed[entry].replace("short: 'p'", "short: 'P'") },
    { ...changed, [testPath]: usage("listen-port", "src/other.mjs") },
    {
      ...changed,
      [testPath]: usage("listen-port")
        .replace("execFileSync(process.execPath", "assert.throws(() => execFileSync(process.execPath")
        .replace("]));", "])));"),
    },
    { ...changed, [testPath]: usage("port") },
    { ...changed, [testPath]: usage("listen-port").replace("() =>", "(process) =>") },
    {
      ...changed,
      [testPath]: usage("listen-port").replace(
        "test('server'",
        "const process = {execPath:'other'};\ntest('server'",
      ),
    },
    {
      ...changed,
      "another/package.json": JSON.stringify({ name: "other", bin: { "field-tool": "./other.mjs" } }),
    },
  ];
  for (const head of cases) {
    const a = await run(head);
    assert.equal(a.report.status, "incomplete");
    assert.deepEqual(a.findings, []);
    assert.deepEqual(a.proposals, []);
  }
});

test("CLI repairs require applicable handwritten guide claims, source/test scope and the current package owner", async () => {
  for (const candidate of [
    "# Legacy\n\n" + start,
    "Run `field-tool --port 3000` to confirm the old flag is rejected.",
    "To reproduce the previous failure:\n" + start,
    "Never run `field-tool --port 3000`.",
    "```text\n" + start + "\n```",
    "Run `field-tool --port 3000 | cat`.",
    "<!-- @generated -->\n" + start,
  ]) {
    const a = await run({ ...changed, [doc]: candidate }, { ...previous, [doc]: candidate });
    assert.deepEqual(a.findings, []);
    assert.deepEqual(a.proposals, []);
  }
  const protectedDoc = await run(changed, previous, {
    ...defaultPolicy,
    docs: { ...defaultPolicy.docs, protected: [doc] },
  });
  assert.deepEqual(protectedDoc.proposals, []);
  assert.deepEqual(protectedDoc.findings, []);
  const excludedTest = await run(changed, previous, {
    ...defaultPolicy,
    source: { ...defaultPolicy.source, exclude: [testPath] },
  });
  assert.equal(excludedTest.report.completed, false);
  assert.deepEqual(excludedTest.proposals, []);
  const wrongOwnership = JSON.stringify({ ...manifest, bin: { "field-tool": "./other.mjs" } });
  assert.deepEqual((await run({ ...changed, "package.json": wrongOwnership })).findings, []);
});

test("a verified CLI finding gates only an explicit required public-interface check", async () => {
  for (const enabled of [false, true]) {
    const policy: Policy = {
      ...defaultPolicy,
      quality_gates: {
        mode: "required",
        scope: "new_drift",
        baseline: { strategy: "merge_base" },
        on_incomplete: "fail",
        minimum_coverage: 1,
        fail_on_severity: ["high"],
        checks: { public_api_docs: enabled, policy: true, links: true },
      },
    };
    const a = await run(changed, previous, policy);
    assert.equal(a.report.status, enabled ? "fail" : "warn");
  }
});
