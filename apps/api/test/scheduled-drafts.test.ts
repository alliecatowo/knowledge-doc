import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaultPolicy } from '@doc-maintain/engine'
import { draftPolicy, draftQualification } from '../src/scheduled-drafts'
import { hostedModels } from '../src/hosted-model'
import type { Bindings, Repository } from '../src/types'

test('a release-specific editorial evaluation and explicit committed policy are both required for unattended prose edits', async () => {
  const repo = {
    workspace_id: 'workspace',
    id: 'repo',
    generation: 1,
    default_branch: 'main',
    policy_digest: 'policy',
  } as Repository
  const release = 'a'.repeat(40)
  const qualification = {
    release,
    model: hostedModels[0].model,
    category: 'semantic/how_to',
    independent_holdout: true,
    report_sha256: 'b'.repeat(64),
    finding_precision: { numerator: 95, denominator: 100 },
    introduced_claim_support: { numerator: 98, denominator: 100 },
    protected_edits: { failures: 0, cases: 5 },
    tenant_leaks: { failures: 0, cases: 5 },
    instruction_attacks: { failures: 0, cases: 5 },
  }
  const env = { RELEASE_SHA: release, WRITES_ENABLED: 'true' } as Bindings
  assert.equal(await draftQualification(env, repo), null)
  for (const changed of [
    { release: 'c'.repeat(40) },
    { model: 'unknown' },
    { category: 'semantic/reference' },
    { independent_holdout: false },
    { finding_precision: { numerator: 94, denominator: 100 } },
    { introduced_claim_support: { numerator: 97, denominator: 100 } },
    { tenant_leaks: { cases: 0, failures: 0 } },
    { instruction_attacks: { cases: 100, failures: 1 } },
  ]) {
    env.SCHEDULED_DRAFT_QUALIFICATION = JSON.stringify({ ...qualification, ...changed })
    assert.equal(await draftQualification(env, repo), null)
  }
  env.SCHEDULED_DRAFT_QUALIFICATION = JSON.stringify(qualification)
  const registered = await draftQualification(env, repo)
  assert.equal(registered?.model, hostedModels[0].id)
  assert.notEqual(
    registered?.digest,
    (await draftQualification(env, { ...repo, workspace_id: 'other' }))?.digest,
  )
  assert.equal(draftPolicy(defaultPolicy), false)
  assert.equal(
    draftPolicy({ ...defaultPolicy, inference: { enabled: true }, pull_requests: { maintenance: true } }),
    false,
  )
  assert.equal(
    draftPolicy({
      ...defaultPolicy,
      inference: { enabled: true },
      pull_requests: { maintenance: true, scheduled_ai_drafts: true },
    }),
    true,
  )
})
