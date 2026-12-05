import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { scoreQuality } from '../score-quality.mjs'

const script = fileURLToPath(new URL('../score-quality.mjs', import.meta.url))
const sha = data => createHash('sha256').update(data).digest('hex')
const rev = label => sha(label).slice(0, 40)
function seal(obj, field) {
  delete obj[field]
  // Lexicographic object keys at every level; array order remains significant.
  const bytes = JSON.stringify(obj, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item)
  obj[field] = sha(bytes)
}
const privateMarker = 'private-research-canary'
const reviewer = {reviewer_id: privateMarker, human: true, independent: true, disputed: false}
const change = id => ({id, rationale: privateMarker, evidence: privateMarker})
const finding = n => ({id: 'f' + n, fingerprint: sha('finding' + n), summary: privateMarker, evidence: []})
const proposal = n => ({id: 'p' + n, fingerprint: sha('proposal' + n), finding_ids: ['f' + n], after: privateMarker})
const identity = {schema_version: '1', source_release_sha: rev('release'), corpus_role: 'holdout', source_clean: true,
  manifest_digest: sha('manifest'), source_digest: sha('sources'), node_version: '24.22.2'}
const caseRow = (caseId, family, dimension) => ({case_id: caseId, family_id: family, adapter: dimension,
  drift_class: 'unclassified', document_kind: 'reference', base_sha: rev('base' + caseId), head_sha: rev('head' + caseId),
  policy_digest: sha('policy')})

function inputs() {
  const lock = {...identity, kind: 'quality-lock', cases: [
    caseRow('case-a', 'private-family-a', 'typescript'), caseRow('case-b', 'private-family-b', 'python'),
    caseRow('case-c', 'private-family-a', 'typescript'), caseRow('case-d', 'private-family-b', 'python'),
  ]}
  seal(lock, 'lock_digest')
  const common = {schema_version: '1', manifest_digest: lock.manifest_digest, lock_digest: lock.lock_digest}
  const truth = {...common, kind: 'quality-truth', cases: [
    {case_id: 'case-a', sample_class: 'actionable', prelabel: reviewer, expected_changes: [change('t1'), change('t2')]},
    {case_id: 'case-b', sample_class: 'boundary', prelabel: reviewer, expected_changes: [change('t3')]},
    {case_id: 'case-c', sample_class: 'control', prelabel: reviewer, expected_changes: []},
    {case_id: 'case-d', sample_class: 'control', prelabel: reviewer, expected_changes: []},
  ]}
  truth.cases[0].drift_class = 'public_signature'
  const truthBytes = Buffer.from(JSON.stringify(truth))
  const specimens = [
    {status: 'warn', completed: true, findings: [finding(1), finding(2)], proposals: [proposal(1), proposal(2)]},
    {status: 'incomplete', completed: false, findings: [], proposals: []},
    {status: 'pass', completed: true, findings: [], proposals: []},
    {status: 'error', completed: false, findings: [], proposals: []},
  ]
  const run = {...identity, ...common, kind: 'quality-results', truth_digest: sha(truthBytes),
    cases: lock.cases.map((entry, i) => {
      const example = specimens[i]
      return {...entry, findings: example.findings, proposals: example.proposals, report: {
        base_sha: entry.base_sha, head_sha: entry.head_sha, policy_digest: entry.policy_digest,
        finding_ids: example.findings.map(({id}) => id), status: example.status, completed: example.completed,
      }}
    })}
  seal(run, 'run_digest')
  const review = {...common, kind: 'quality-review', run_digest: run.run_digest, truth_digest: run.truth_digest,
    cases: lock.cases.map(({case_id}) => ({case_id, judgment: {...reviewer}, findings: [], proposals: []}))}
  review.cases[0].findings = [
    {fingerprint: finding(1).fingerprint, correct: true, matched_change_id: 't1'},
    {fingerprint: finding(2).fingerprint, correct: false, matched_change_id: null},
  ]
  const patch = n => ({fingerprint: proposal(n).fingerprint, claims_exhaustive: true, claims: [],
    decision: 'accepted', correction_minutes: 0, fits_purpose: true, expanded_scope: false})
  review.cases[0].proposals = [patch(1), {...patch(2), decision: 'edited', correction_minutes: 4,
    fits_purpose: false, expanded_scope: true}]
  review.cases[0].proposals[0].claims = [
    {id: 'c1', statement: privateMarker + '1', evidence: privateMarker, supported: true},
    {id: 'c2', statement: privateMarker + '2', evidence: privateMarker, supported: false},
    {id: 'c3', statement: privateMarker + '3', evidence: privateMarker, supported: true},
  ]
  return {lock, run, truthBytes, review}
}

test('real denominators include missed actionable and incomplete cases, with family totals and public category breakdowns', () => {
  const output = scoreQuality(inputs())
  assert.equal(output.state, 'adjudicated')
  assert.equal(output.overall.cases, 4)
  assert.equal(output.overall.families, 2)
  assert.deepEqual(output.overall.sample_classes, {actionable: 1, control: 2, boundary: 1})
  assert.equal(output.overall.incomplete_cases_without_findings, 2)
  assert.equal(output.overall.missed_changes, 2)
  assert.equal(output.overall.missed_changes_in_incomplete_cases, 1)
  assert.equal(output.overall.finding_precision.estimate, 1/2)
  assert.equal(output.overall.finding_recall.estimate, 1/3)
  assert.equal(output.overall.introduced_claim_support.denominator, 3)
  assert.equal(output.overall.introduced_claim_support.estimate, 2/3)
  const [low, high] = output.overall.finding_precision.wilson_95
  assert.ok(Math.abs(low - 0.0945312057342307) < 1e-12)
  assert.ok(Math.abs(high - 0.9054687942657693) < 1e-12)
  assert.deepEqual(output.overall.patch_decisions, {accepted: 1, edited: 1, rejected: 0})
  assert.equal(output.overall.accepted_without_edits.estimate, 0.5)
  assert.equal(output.overall.patch_fits_document_purpose.estimate, 0.5)
  assert.equal(output.overall.patch_expands_scope.estimate, 0.5)
  assert.deepEqual(output.overall.correction_minutes, {observations: 2, total: 4, mean: 2, median: 2})
  assert.equal(output.strata.adapter.python.finding_recall.estimate, 0)
  assert.equal(output.strata.adapter.python.finding_recall.wilson_95[0], 0)
  assert.equal(output.strata.adapter.python.finding_precision.wilson_95, null)
  assert.equal(output.strata.drift_class.public_signature.cases, 1)
  assert.equal(output.strata.document_kind.reference.families, 2)
  assert.equal(output.intersections.length, 3)
  assert.doesNotMatch(JSON.stringify(output), /private-|case-[abcd]|reviewer_id|expected_changes":\[|matched_change_id|f1"/)
})

test('an unreviewed run, withheld truth and explicit partial review expose only available estimates', () => {
  const data = inputs()
  const pending = scoreQuality({lock: data.lock, run: data.run})
  assert.equal(pending.state, 'unadjudicated')
  assert.equal(pending.overall.unadjudicated_cases, 4)
  assert.equal(pending.overall.expected_changes, null)
  assert.deepEqual(pending.overall.finding_precision, {numerator: 0, denominator: 0, estimate: null, wilson_95: null})
  assert.equal(pending.overall.missed_changes, null)
  assert.equal(pending.overall.published_findings, 2)
  assert.equal(pending.overall.correction_minutes.total, null)
  const labelled = scoreQuality({...data, review: null})
  assert.equal(labelled.overall.expected_changes_pending_review, 3)
  data.review.cases[0] = {case_id: 'case-a', pending: true}
  const partial = scoreQuality(data)
  assert.equal(partial.state, 'partially_adjudicated')
  assert.equal(partial.overall.unadjudicated_cases, 1)
  assert.equal(partial.overall.reviewed_cases, 3)
  assert.equal(partial.overall.finding_precision.estimate, null)
  assert.equal(partial.overall.finding_recall.denominator, 1)
  assert.equal(partial.overall.missed_changes, 1)
  assert.equal(partial.overall.expected_changes_pending_review, 2)
})

test('sealed selection, immutable outputs, locked truth bytes and actual fingerprints must all match', () => {
  let data = inputs()
  data.run.cases[0].findings[0].summary += 'changed output'
  assert.throws(() => scoreQuality(data), /digest/)
  data = inputs()
  data.truthBytes = Buffer.concat([data.truthBytes, Buffer.from('\n')])
  assert.throws(() => scoreQuality(data), /pre-evaluation/)
  data = inputs()
  data.review.run_digest = sha('different evaluation')
  assert.throws(() => scoreQuality(data), /exact evaluation/)
  data = inputs()
  data.run.cases[0].head_sha = rev('wrong commit')
  seal(data.run, 'run_digest')
  assert.throws(() => scoreQuality(data), /frozen case/)
  data = inputs()
  data.lock.cases[0].family_id = 'changed-family'
  assert.throws(() => scoreQuality(data), /digest/)
  data = inputs()
  data.review.cases[0].findings[0].fingerprint = sha('unrelated finding')
  assert.throws(() => scoreQuality(data), /Missing or extra/)
  data = inputs()
  data.review.cases[0].findings[1].correct = true
  data.review.cases[0].findings[1].matched_change_id = 't1'
  assert.throws(() => scoreQuality(data), /uniquely match/)
})

test('rejects incomplete, extra, duplicate, contradictory and out-of-range judgments', () => {
  for (const mutate of [
    ({review}) => review.cases.pop(),
    ({review}) => review.cases.push({...review.cases[0], case_id: 'extra'}),
    ({review}) => review.cases.push(review.cases[0]),
    ({review}) => review.cases[0].findings.pop(),
    ({review}) => review.cases[0].proposals.push(review.cases[0].proposals[0]),
    ({review}) => { review.cases[0].findings[0].correct = 1 },
    ({review}) => { review.cases[0].findings[0].matched_change_id = 't3' },
    ({review}) => { review.cases[0].findings[1].matched_change_id = 't2' },
    ({review}) => { review.cases[0].proposals[1].correction_minutes = -1 },
    ({review}) => { review.cases[0].proposals[0].correction_minutes = 3 },
    ({review}) => { review.cases[0].proposals[1].decision = 'maybe' },
    ({review}) => { review.cases[0].proposals[0].claims_exhaustive = false },
    ({review}) => { review.cases[0].proposals[0].claims[0].supported = 'yes' },
    ({review}) => { review.cases[0].proposals[0].claims[1].id = 'c1' },
    ({review}) => { review.cases[0].proposals[0].claims[0].evidence = ' ' },
    ({review}) => { review.cases[0].pending = true },
    ({review}) => { review.cases[0].judgment.human = false },
    ({review}) => { review.cases[0].judgment.independent = false },
  ]) {
    const data = inputs()
    mutate(data)
    assert.throws(() => scoreQuality(data))
  }
})

test('blind expectations cannot be retrofitted, misclassified, self-adjudicated or drawn from a dirty rehearsal', () => {
  function editTruth(data, update) {
    const truth = JSON.parse(data.truthBytes)
    update(truth)
    data.truthBytes = Buffer.from(JSON.stringify(truth))
    data.run.truth_digest = data.review.truth_digest = sha(data.truthBytes)
    seal(data.run, 'run_digest')
    data.review.run_digest = data.run.run_digest
  }
  for (const change of [
    truth => truth.cases.pop(),
    truth => truth.cases[0].expected_changes.push(truth.cases[0].expected_changes[0]),
    truth => { truth.cases[0].expected_changes = [] },
    truth => { truth.cases[0].sample_class = 'control' },
    truth => { truth.cases[0].adapter = 'python' },
    truth => { truth.cases[0].drift_class = privateMarker },
    truth => { truth.cases[0].prelabel.disputed = true },
  ]) {
    const data = inputs()
    editTruth(data, change)
    assert.throws(() => scoreQuality(data))
  }
  const data = inputs()
  data.review.cases[0].judgment.disputed = true
  data.review.cases[0].judgment.adjudicator = {...reviewer, rationale: 'resolved'}
  assert.throws(() => scoreQuality(data), /second independent human/)
  data.review.cases[0].judgment.adjudicator.reviewer_id = 'different-reader'
  assert.equal(scoreQuality(data).overall.adjudicated_disputed_cases, 1)
  data.lock.corpus_role = data.run.corpus_role = 'rehearsal'
  data.lock.source_clean = data.run.source_clean = false
  seal(data.lock, 'lock_digest')
  data.run.lock_digest = data.lock.lock_digest
  seal(data.run, 'run_digest')
  assert.throws(() => scoreQuality(data), /clean pilot or holdout/)
})

test('CLI publishes aggregates only and redacts malformed private input, filenames and source from failures', t => {
  const scratch = mkdtempSync(join(tmpdir(), 'doc-quality-score-'))
  t.after(() => rmSync(scratch, {force: true, recursive: true}))
  const data = inputs()
  const args = []
  for (const key of ['lock', 'run', 'truth', 'review']) {
    const path = join(scratch, privateMarker + '-' + key + '.json')
    writeFileSync(path, key === 'truth' ? data.truthBytes : JSON.stringify(data[key]))
    args.push('--' + key, path)
  }
  const launch = () => spawnSync(process.execPath, [script, ...args], {encoding: 'utf8'})
  const valid = launch()
  assert.equal(valid.status, 0, valid.stderr)
  assert.equal(JSON.parse(valid.stdout).overall.reviewed_cases, 4)
  assert.equal(valid.stderr, '')
  writeFileSync(args.at(-1), '{' + privateMarker)
  const invalid = launch()
  assert.equal(invalid.status, 2)
  assert.equal(invalid.stdout, '')
  assert.doesNotMatch(invalid.stderr, /private-research-canary|doc-quality-score/)
})
