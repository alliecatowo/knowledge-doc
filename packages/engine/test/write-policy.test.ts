import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultPolicy, evaluate, planBootstrap, withinProposalLimits, type Policy } from '../src/index.ts'
import { fixture } from './fixture.ts'

test('line and file limits apply to the group without counting untouched lines between edited hunks', async () => {
  const change = { path:'docs/a.md', before:'x\nkeep\nkeep again\ny\n', after:'A\nkeep\nkeep again\nB\n' }
  const added = { path:'docs/b.md', before:null, after:'single line' }
  const policy = (files:number, lines:number):Policy => ({...defaultPolicy, pull_requests:{max_files:files,max_changed_lines:lines}})
  assert.equal(withinProposalLimits([change,added],policy(2,5)),true)
  assert.equal(withinProposalLimits([change,added],policy(2,4)),false)
  assert.equal(withinProposalLimits([change,added],policy(1,10)),false)
  assert.equal(withinProposalLimits([change,change],policy(2,10)),false)
  const result = await evaluate({base:fixture('base'),head:fixture('head'),policy:policy(1,1)})
  assert.equal(result.findings.length,1)
  assert.equal(result.proposals.length,0)
})

test('bootstrap refuses partial scaffolds and reserved targets', () => {
  const head = fixture('head')
  assert.throws(() => planBootstrap(head,{...defaultPolicy,pull_requests:{max_files:1}}),/bootstrap_exceeds_repository_policy/)
  assert.throws(() => planBootstrap(head,{...defaultPolicy,docs:{...defaultPolicy.docs,protected:['site/content/**']}}),/bootstrap_exceeds_repository_policy/)
})
