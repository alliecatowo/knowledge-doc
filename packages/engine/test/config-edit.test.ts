import assert from "node:assert/strict"
import {test} from "node:test"
import {readPolicy,renderPolicyCandidate,stringifyPolicy} from "../src/index.ts"

test("a repository policy proposal preserves unrelated YAML comments and validates its result",()=>{
  const path=".github/docs-maintenance.yml"
  const before='# Keep the handbook out of source scope\nschema_version: "1"\ndocs:\n  include: [README.md] # handbook\nsource:\n  include: ["src/**"]\nschedule:\n  enabled: true\n  cron: "0 9 * * 1" # the team reviews on Mondays\n  timezone: UTC\n'
  const candidate=readPolicy([{path,text:before}])
  Object.assign(candidate,{schedule:{enabled:true,cron:"0 10 * * 1",timezone:"UTC"}})
  const after=renderPolicyCandidate(before,candidate,path)
  assert.match(after,/^# Keep the handbook/)
  assert.match(after,/include: \[README.md\] # handbook/)
  assert.match(after,/# the team reviews on Mondays/)
  assert.deepEqual(readPolicy([{path,text:after}]),candidate)
  assert.deepEqual(JSON.parse(stringifyPolicy(candidate,"docs-maintenance.json")),candidate)
})
