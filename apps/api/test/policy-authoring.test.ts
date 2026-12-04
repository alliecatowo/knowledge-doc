import { test } from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import { defaultPolicy, evaluate, POLICY_PATHS, stringifyPolicy, type Snapshot } from "@doc-maintain/engine";
import { allowedChange, author, parseCandidate } from "../src/authoring";
import type { Run } from "../src/types";

test("configuration proposals retain each supported repository path and file format", async () => {
  const candidate = { ...defaultPolicy, docs: { include: ["docs/**/*.md"] } };
  for (const path of POLICY_PATHS) {
    const text = stringifyPolicy(defaultPolicy, path);
    const blobId = createHash("sha1").update("blob " + Buffer.byteLength(text) + "\0" + text).digest("hex");
    const head: Snapshot = {sha:"a".repeat(40), origin:"commit", files:[{path,text,blobId}]};
    const {report} = await evaluate({base:head, head, policy:defaultPolicy});
    const run = {mode:"configuration", options_json:JSON.stringify({
      candidate_yaml:stringifyPolicy(candidate), expected_policy_digest:report.policy_digest,
    })} as Run;
    const [proposal] = await author(run,head,defaultPolicy,report);
    assert.equal(proposal?.files.length,1);
    const changed=proposal!.files[0]!;
    assert.equal(changed.path,path);
    assert.equal(changed.before,text);
    assert.equal(allowedChange("configuration",changed,defaultPolicy),true);
    if(path.endsWith(".json")) assert.deepEqual(JSON.parse(changed.after),candidate);
    else assert.equal(changed.after,stringifyPolicy(candidate));
  }
  assert.equal(allowedChange("configuration",{path:"docs/docs-maintenance.yaml",before:null,after:"x"},defaultPolicy),false);
});
test("bounded YAML rejects ambiguous keys, divergent payloads and oversized source bytes", async () => {
  await assert.rejects(parseCandidate({candidate_yaml:"schema_version: 1\nschema_version: 2\n"}));
  await assert.rejects(parseCandidate({candidate:defaultPolicy,candidate_yaml:stringifyPolicy({...defaultPolicy, enabled:false})}));
  await assert.rejects(parseCandidate({candidate_yaml:"# "+"é".repeat(33000)+"\n"+stringifyPolicy(defaultPolicy)}));
});
