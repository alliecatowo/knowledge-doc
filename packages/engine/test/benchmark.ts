import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { evaluate } from "../src/index.ts";
import { fixture, snapshot } from "./fixture.ts";
const cases = [
  { name: "changed TypeScript declaration", base: fixture("base"), head: fixture("head"), want: 1 },
  { name: "stable public contract", base: fixture("base"), head: fixture("base"), want: 0 },
  {
    name: "immutable ADR",
    base: snapshot("a", { "docs/adr/1.md": "Status: accepted\nStore snapshots." }),
    head: snapshot("b", { "docs/adr/1.md": "Status: accepted\nReplace snapshots." }),
    want: 1,
  },
  {
    name: "static Python interface",
    base: snapshot("a", {
      "src/api.py": "def call(x: int) -> int:\n    return x\n",
      "README.md": "Declared signature: `call(x: int) -> int`.",
    }),
    head: snapshot("b", {
      "src/api.py": "def call(x: int, y: int) -> int:\n    return x+y\n",
      "README.md": "Declared signature: `call(x: int) -> int`.",
    }),
    want: 1,
  },
  {
    name: "unique Markdown link move",
    base: snapshot("a", { "README.md": "[Guide](docs/old.md)", "docs/old.md": "## Guide" }),
    head: snapshot("b", { "README.md": "[Guide](docs/new.md)", "docs/new.md": "## Guide" }),
    want: 0,
  },
  {
    name: "internal refactor",
    base: snapshot("a", {
      "src/load.js": "export function load(x){return x}",
      "README.md": "Run `load(x)`.",
    }),
    head: snapshot("b", {
      "src/load.js": "export function load(x){const copy=x;return copy}",
      "README.md": "Run `load(x)`.",
    }),
    want: 0,
  },
];
const samples: number[] = [];
let correct = 0;
for (let repeat = 0; repeat < 20; repeat++)
  for (const c of cases) {
    const t = performance.now(),
      a = await evaluate(c);
    samples.push(performance.now() - t);
    assert.equal(a.findings.length, c.want, c.name);
    if (!repeat) correct++;
  }
samples.sort((a, b) => a - b);
console.log(
  JSON.stringify(
    {
      suite: "synthetic deterministic smoke fixtures",
      cases: correct,
      repetitions: 20,
      runs: samples.length,
      median_ms: +samples[60]!.toFixed(2),
      p95_ms: +samples[Math.ceil(samples.length * 0.95) - 1]!.toFixed(2),
      node: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    null,
    2,
  ),
);
