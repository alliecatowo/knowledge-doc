import assert from "node:assert/strict";
import test from "node:test";
import { defaultPolicy, evaluate, type Policy } from "../src/index.ts";
import { snapshot } from "./fixture.ts";

const source = "handbook/guides/start.md";
const marker = "handbook/.vitepress/config.mts";

test("VitePress links resolve against committed pages and assets, and cite missing relative files on the guide line",async()=>{
  const base=snapshot("a",{[source]:"# Start\n",[marker]:"export default {}"});
  const body=[
    "---", "summary: '[Example](unpublished.md)'", "...", "# Start", "[Setup](../install)",
    "[Setup with fragment](../install.html#system)", "[Operations](../operations/)", "[FAQ](/help/faq)",
    "[PDF](/setup.pdf)", "![Diagram](./diagram.svg)", "[Generated](/release/current)",
    "[Generated relative](../blog/an-article.html)", "[Area](../generated/)", "[Guide](./removed.md)",
    "![Absent diagram](./absent.svg)", "[Secret](../.env)", "[Excluded](../private/absent.md)",
    "`[Example](./fake.md)`", "~~~md", "[Example](./not-a-link.md)", "~~~"
  ].join("\r\n");
  const head=snapshot("b",{[source]:body,[marker]:"export default {}"});
  head.paths=["handbook/install.md","handbook/operations/index.md","handbook/help/faq.md",
    "handbook/public/setup.pdf","handbook/guides/diagram.svg","handbook/blog/[post].md"];
  const policy={...defaultPolicy,docs:{include:["handbook/**/*.md"],exclude:["handbook/private/**"]}};
  const assessed=await evaluate({base,head,policy});
  assert.deepEqual(assessed.findings.map(f=>[f.rule_id,f.evidence[0]?.path,f.evidence[0]?.locator]),[
    ["links.missing",source,"L14"],["links.missing",source,"L15"]]);
  assert.ok(assessed.findings.every(f=>f.evidence[0]?.commit_sha===head.sha && f.evidence[0]?.blob_id===head.files[0]?.blobId));
  assert.deepEqual(assessed.proposals,[]);
});

test("baseline compares actual source targets, preserves new-drift scope and withholds repairs when inventory is partial",async()=>{
  const guide="# Start\n\n[Deleted](../install.md)\n[Old debt](./already-gone.md)\n";
  const base=snapshot("a",{[source]:guide,[marker]:"export default {}","handbook/install.md":"# Installation\n"});
  const head=snapshot("b",{[source]:guide,[marker]:"export default {}","handbook/guide/install.md":"# Installation\n"});
  const policy:Policy={...defaultPolicy,docs:{include:["handbook/**/*.md"]},quality_gates:{
    mode:"advisory",scope:"new_drift",baseline:{strategy:"merge_base"},fail_on_severity:["high"],on_incomplete:"warn",
    minimum_coverage:1,checks:{links:true},
  }};
  const assessed=await evaluate({base,head,policy});
  assert.deepEqual(assessed.findings.map(f=>f.evidence.map(e=>[e.path,e.commit_sha])),[
    [[source,head.sha],["handbook/install.md",base.sha],["handbook/guide/install.md",head.sha]]]);
  assert.equal(assessed.proposals[0]?.after,guide.replace("../install.md","../guide/install.md"));
  const all=await evaluate({base,head,policy:{...policy,quality_gates:{...policy.quality_gates!,scope:"all"}}});
  assert.equal(all.findings.length,2);
  const partial=await evaluate({base,head:{...head,limitations:[{scope:"inventory",reason:"truncated"}]},policy});
  assert.equal(partial.report.completed,false);
  assert.deepEqual(partial.findings,[]);
  assert.deepEqual(partial.proposals,[]);
});

test("current revision link checks respect archival paths and trusted lifecycle metadata",async()=>{
  const archived=["handbook/v2/start.md","handbook/retired.md","handbook/lts.md"];
  const base=snapshot("a",Object.fromEntries([...archived,source].map(path=>[path,"# Start\n"])));
  const head=snapshot("b",Object.fromEntries([...archived,source].map(path=>[path,"[Start](./missing.md)\n"])));
  const releaseLine={kind:"release_line",ref:"v1.x"};
  const policy:Policy={...defaultPolicy,docs:{include:["handbook/**/*.md"],sections:[
    {path:"handbook/retired.md",kind:"how_to",lifecycle:"historical"},
    {path:"handbook/lts.md",kind:"how_to",version_scope:releaseLine},
  ]}};
  const assessed=await evaluate({base,head,policy});
  assert.deepEqual(assessed.findings.map(f=>f.evidence[0]?.path),[source]);
});

test("shared reference destinations can be repaired once without editing link text or unused definitions",async()=>{
  const guide=[
    "---", "title: '[Example](ignored.md)'", "---", "# Start", "[Install][SETUP]", "[setup][]",
    "![setup]", "", "[setup]: ./old.md 'Getting started'", "[unused]: ./nonexistent.md"
  ].join("\n");
  const base=snapshot("a",{[source]:guide,"handbook/guides/old.md":"# Setup"});
  const head=snapshot("b",{[source]:guide,"handbook/guides/new.md":"# Setup"});
  const policy={...defaultPolicy,docs:{include:["handbook/**/*.md"]}};
  const assessed=await evaluate({base,head,policy});
  assert.equal(assessed.findings.length,1);
  assert.equal(assessed.findings[0]?.evidence[0]?.locator,"L9");
  assert.deepEqual(assessed.proposals.map(p=>p.after),[guide.replace("./old.md","new.md")]);
});
