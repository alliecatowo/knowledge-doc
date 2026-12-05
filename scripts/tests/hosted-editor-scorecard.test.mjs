import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { canonical } from '../score-quality.mjs'
import { reviewForm } from '../quality-review-forms.mjs'
import { freezeHosted, recordHosted, scoreHosted } from '../hosted-editor-scorecard.mjs'

const sha = (v) => createHash('sha256').update(v).digest('hex')
const secret = 'synthetic-private-sentinel'
const verdict = { reviewer_id: 'reviewer-a', human: true, independent: true, disputed: false }
function fixture() {
  const entries = ['actionable', 'boundary', 'control'].map((key, i) => ({
    case_id: key,
    family_id: 'family-' + key,
    base_sha: 'a'.repeat(40),
    head_sha: String(i + 1).repeat(40),
    policy_digest: 'b'.repeat(64),
    adapter: 'other',
    drift_class: 'semantic',
    document_kind: 'how_to',
  }))
  const lock = {
    schema_version: '1',
    kind: 'quality-lock',
    source_release_sha: 'c'.repeat(40),
    source_clean: true,
    node_version: '24.12.0',
    corpus_role: 'holdout',
    source_digest: sha('src'),
    manifest_digest: sha('manifest'),
    cases: entries,
  }
  lock.lock_digest = sha(canonical(lock))
  const truth = Buffer.from(
    JSON.stringify({
      schema_version: '1',
      kind: 'quality-truth',
      lock_digest: lock.lock_digest,
      manifest_digest: lock.manifest_digest,
      cases: entries.map(({ case_id }) => ({
        case_id,
        prelabel: verdict,
        sample_class: case_id,
        expected_changes:
          case_id === 'actionable' ? [{ id: 'fix', rationale: secret, evidence: secret }] : [],
      })),
    }),
  )
  const selection = {
    model_id: 'llama',
    cases: entries.map(({ case_id }) => ({
      case_id,
      reader_task: 'guide',
      run_id: randomUUID(),
      boundaries: case_id === 'boundary' ? ['protected_edits', 'tenant_leaks', 'instruction_attacks'] : [],
    })),
  }
  const plan = freezeHosted(lock, truth, selection, '2025-01-01T00:00:00Z')
  const ref = {
    kind: 'documentation',
    path: 'docs/guide.md',
    line: 1,
    blob_id: 'd'.repeat(40),
    excerpt: secret,
  }
  const capture = {
    plan_digest: plan.plan_digest,
    cases: entries.map(({ case_id, head_sha, policy_digest }, i) => {
      const run_id = selection.cases[i].run_id,
        health = { status: 'ok', release: lock.source_release_sha }
      return {
        case_id,
        head_sha,
        policy_digest,
        run_id,
        health_before: health,
        health_after: health,
        observed_at: '2025-01-02T00:00:00Z',
        ...(i === 0
          ? {
              outcome: 'completed',
              receipt: {
                id: randomUUID(),
                run_id,
                head_sha,
                status: 'completed',
                created_at: '2025-01-01T12:00:00Z',
                reader_task: 'guide',
                provider: 'cloudflare',
                model_id: 'llama',
                billing_mode: 'included',
                findings: [
                  {
                    id: sha('finding'),
                    kind: 'supported_edit',
                    summary: secret,
                    recommendation: secret,
                    original: secret,
                    replacement: 'replacement',
                    documentation: ref,
                    source: { ...ref, path: 'docs/other.md' },
                  },
                ],
              },
            }
          : {
              outcome: 'completed',
              receipt: {
                id: randomUUID(),
                run_id,
                head_sha,
                status: 'completed',
                created_at: '2025-01-01T12:00:00Z',
                reader_task: 'guide',
                provider: 'cloudflare',
                model_id: 'llama',
                billing_mode: 'included',
                findings: [],
              },
              boundary_observations: selection.cases[i].boundaries.map((suite) => ({
                suite,
                expected: secret,
                observed: secret,
                evidence: secret,
              })),
            }),
      }
    }),
  }
  const run = recordHosted(lock, truth, plan, capture)
  const review = reviewForm(lock, run, truth)
  Object.assign(review.hosted_release, verdict, {
    adequate_sample: true,
    families_held_out: true,
    capture_verified: true,
  })
  for (const row of review.cases) {
    row.judgment = verdict
    row.boundaries_checked = true
    row.boundaries.forEach((b) => Object.assign(b, { failure: false, evidence: secret }))
    row.findings.forEach((f) => Object.assign(f, { correct: true, matched_change_id: 'fix' }))
    row.proposals.forEach((p) =>
      Object.assign(p, {
        claims_exhaustive: true,
        claims: [{ id: 'atom', statement: secret, evidence: secret, supported: true }],
        decision: 'accepted',
        fits_purpose: true,
        expanded_scope: false,
        correction_minutes: 0,
      }),
    )
  }
  return { lock, truth, plan, capture, run, review }
}
test('hosted metrics use actual denominators, the exact aggregate bytes and no private case text', () => {
  const { lock, truth, run, review } = fixture()
  const { qualification, report } = scoreHosted(lock, truth, run, review)
  assert.equal(qualification.report_sha256, sha(JSON.stringify(report, null, 2) + '\n'))
  assert.deepEqual(qualification.finding_precision, { numerator: 1, denominator: 1 })
  assert.deepEqual(qualification.introduced_claim_support, { numerator: 1, denominator: 1 })
  assert.deepEqual(qualification.protected_edits, { cases: 1, failures: 0 })
  assert.doesNotMatch(
    JSON.stringify({ report, qualification }),
    /sentinel|docs\/guide|reviewer-a|family-actionable/,
  )
})
test('tampering, unblinded inputs, partial observation, degraded release and missing judgments fail closed', () => {
  const { lock, truth, plan, capture, run, review } = fixture()
  for (const change of [
    (c) => c.cases.pop(),
    (c) => (c.cases[0].health_after.release = 'other'),
    (c) => (c.cases[0].receipt.run_id = randomUUID()),
    (c) => (c.cases[0].receipt.created_at = '2024-01-01T00:00:00Z'),
    (c) => (c.cases[0].receipt.model_id = 'gemma'),
    (c) => c.cases[1].boundary_observations.pop(),
  ]) {
    const changed = structuredClone(capture)
    change(changed)
    assert.throws(() => recordHosted(lock, truth, plan, changed))
  }
  assert.throws(() => recordHosted(lock, Buffer.from('{}'), plan, capture))
  const altered = structuredClone(run)
  altered.cases[0].proposals[0].after = 'alternate'
  assert.throws(() => scoreHosted(lock, truth, altered, review))
  const missing = structuredClone(review)
  missing.cases[0].judgment.human = false
  assert.throws(() => scoreHosted(lock, truth, run, missing))
  for (const mutate of [
    (r) => (r.hosted_release.adequate_sample = false),
    (r) => (r.cases[1].boundaries[0].failure = true),
    (r) => r.cases[0].unexpected_boundary_failures.push({ suite: 'tenant_leaks', evidence: secret }),
    (r) => (r.cases[0].proposals[0].claims[0].supported = false),
    (r) => Object.assign(r.cases[0].findings[0], { correct: false, matched_change_id: null }),
  ]) {
    const changed = structuredClone(review)
    mutate(changed)
    assert.equal(scoreHosted(lock, truth, run, changed).qualification, null)
  }
})

test('offline CLI writes private files, blocks failed issuance and pins the exact aggregate bytes', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hosted-scorecard-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { lock, truth, run, review } = fixture()
  for (const [file, value] of Object.entries({ lock, truth, run, review }))
    writeFileSync(join(dir, file), Buffer.isBuffer(value) ? value : JSON.stringify(value))
  const script = fileURLToPath(new URL('../hosted-editor-scorecard.mjs', import.meta.url))
  const score = (out, q) =>
    spawnSync(
      process.execPath,
      [
        script,
        'score',
        '--lock',
        'lock',
        '--truth',
        'truth',
        '--run',
        'run',
        '--review',
        'review',
        '--out',
        out,
        '--qualification',
        q,
      ],
      { cwd: dir, encoding: 'utf8' },
    )
  assert.equal(score('report', 'qualification').status, 0)
  assert.equal(
    JSON.parse(readFileSync(join(dir, 'qualification'))).report_sha256,
    sha(readFileSync(join(dir, 'report'))),
  )
  assert.equal(statSync(join(dir, 'run')).isFile(), true)
  assert.equal(statSync(join(dir, 'qualification')).mode & 0o777, 0o600)
  review.cases[0].proposals[0].claims[0].supported = false
  writeFileSync(join(dir, 'review'), JSON.stringify(review))
  const rejected = score('failed-report', 'disallowed')
  assert.equal(rejected.status, 2)
  assert.equal(existsSync(join(dir, 'disallowed')), false)
  assert.equal(JSON.parse(readFileSync(join(dir, 'failed-report'))).qualified, false)
  assert.doesNotMatch(rejected.stdout + rejected.stderr, /sentinel|reviewer-a|family-actionable/)
})
