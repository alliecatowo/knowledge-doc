import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

// Only these public category names can appear in an aggregate. Case and family identifiers stay private.
export const categoryValues = {
  adapter: ['typescript', 'javascript', 'python', 'openapi', 'graphql', 'package_scripts', 'cli_options',
    'markdown_links', 'policy', 'source_docs', 'mixed', 'other', 'unclassified'],
  drift_class: ['public_signature', 'contract_change', 'cli_option', 'package_script', 'missing_link',
    'protected_region', 'generated_region', 'source_doc', 'semantic', 'unchanged', 'adversarial', 'other', 'unclassified'],
  document_kind: ['tutorial', 'how_to', 'reference', 'explanation', 'architecture', 'runbook', 'adr',
    'changelog', 'policy', 'unknown', 'unclassified'],
}
const dimensions = Object.keys(categoryValues)
const statuses = ['pass', 'warn', 'fail', 'incomplete', 'error']
const sampleClasses = ['actionable', 'control', 'boundary']
const isDigest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const isRevision = value => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)
const isId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)
const nonempty = value => typeof value === 'string' && value.trim().length > 0
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const sha256 = value => createHash('sha256').update(value).digest('hex')

class QualityInputError extends Error {}
function requireFact(condition, message) {
  if (!condition) throw new QualityInputError(message)
}
function readBounded(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    requireFact(stat.isFile() && stat.size <= 64 * 1024 * 1024, 'Expected a regular quality input of at most 64 MiB.')
    const bytes = Buffer.alloc(stat.size)
    for (let offset = 0; offset < bytes.length;) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset)
      requireFact(count > 0, 'Quality input changed while reading.')
      offset += count
    }
    requireFact(fstatSync(fd).size === stat.size, 'Quality input changed while reading.')
    return bytes
  } finally { closeSync(fd) }
}
function parse(bytes) {
  return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes))
}
export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (isObject(value)) return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  return JSON.stringify(value)
}
function header(value, kind) {
  requireFact(isObject(value) && value.schema_version === '1' && value.kind === kind, 'Invalid document type or version.')
}
export function verifySeal(value, field) {
  const { [field]: digest, ...payload } = value
  requireFact(isDigest(digest) && sha256(canonical(payload)) === digest, 'Artifact digest does not match its contents.')
}
function index(rows, key, valid = isId) {
  requireFact(Array.isArray(rows), 'Expected an array of records.')
  const indexed = new Map()
  for (const item of rows) {
    requireFact(isObject(item) && valid(item[key]), 'Missing or invalid record identifier.')
    requireFact(!indexed.has(item[key]), 'Duplicate record identifier.')
    indexed.set(item[key], item)
  }
  return indexed
}
function cover(expected, actual) {
  requireFact(expected.size === actual.size && [...expected.keys()].every(key => actual.has(key)),
    'Missing or extra records relative to the frozen set.')
}
function inCategory(dimension, value) {
  requireFact(categoryValues[dimension].includes(value), 'Invalid public category.')
  return value
}
export function artifacts(lock, run) {
  header(lock, 'quality-lock')
  header(run, 'quality-results')
  verifySeal(lock, 'lock_digest')
  verifySeal(run, 'run_digest')
  for (const field of ['manifest_digest', 'lock_digest', 'source_release_sha', 'source_clean', 'corpus_role', 'source_digest', 'node_version'])
    requireFact(run[field] === lock[field], 'Evaluation and frozen lock do not match.')
  requireFact(isDigest(lock.manifest_digest) && isRevision(lock.source_release_sha) && isDigest(lock.source_digest) &&
    typeof lock.node_version === 'string' && /^\d+\.\d+\.\d+$/.test(lock.node_version) &&
    typeof lock.source_clean === 'boolean' && ['holdout', 'pilot', 'rehearsal'].includes(lock.corpus_role),
  'Invalid frozen input identity.')
  requireFact(run.truth_digest === null || isDigest(run.truth_digest), 'Missing truth commitment field.')
  const frozen = index(lock.cases, 'case_id')
  const evaluated = index(run.cases, 'case_id')
  cover(frozen, evaluated)
  for (const [id, entry] of frozen) {
    const evaluatedCase = evaluated.get(id)
    requireFact(isId(entry.family_id) && isRevision(entry.base_sha) && isRevision(entry.head_sha) &&
      isDigest(entry.policy_digest), 'Invalid case identity.')
    for (const dimension of dimensions) inCategory(dimension, entry[dimension])
    for (const field of ['family_id', ...dimensions, 'base_sha', 'head_sha', 'policy_digest'])
      requireFact(evaluatedCase[field] === entry[field], 'Evaluation case differs from its frozen case.')
    const { report, findings, proposals } = evaluatedCase
    requireFact(isObject(report) && statuses.includes(report.status) && typeof report.completed === 'boolean',
      'Invalid coverage or status in the evaluation.')
    requireFact(!['error', 'incomplete'].includes(report.status) || !report.completed, 'Inconsistent coverage state.')
    if (report.status !== 'error')
      requireFact(report.base_sha === entry.base_sha && report.head_sha === entry.head_sha &&
        report.policy_digest === entry.policy_digest, 'Report revision or policy differs from its frozen case.')
    index(findings, 'fingerprint', isDigest)
    index(proposals, 'fingerprint', isDigest)
    const findingIds = index(findings, 'id')
    requireFact(Array.isArray(report.finding_ids) && report.finding_ids.length === findingIds.size &&
      new Set(report.finding_ids).size === findingIds.size && report.finding_ids.every(item => findingIds.has(item)),
    'Report and finding set differ.')
    for (const proposal of proposals)
      requireFact(Array.isArray(proposal.finding_ids) && proposal.finding_ids.length > 0 &&
        proposal.finding_ids.every(item => findingIds.has(item)), 'Proposal is unbound to its evaluated finding.')
  }
  return { frozen, evaluated }
}

export function attest(record) {
  requireFact(isObject(record) && isId(record.reviewer_id) && record.human === true && record.independent === true &&
    typeof record.disputed === 'boolean', 'An independent human judgment is required.')
  if (!record.disputed) {
    requireFact(record.adjudicator === undefined, 'Unexpected adjudicator on an undisputed case.')
    return
  }
  const second = record.adjudicator
  requireFact(isObject(second) && isId(second.reviewer_id) && second.reviewer_id !== record.reviewer_id &&
    second.human === true && second.independent === true && nonempty(second.rationale),
  'Disagreement requires a second independent human and a resolution.')
}
function boundDocument(value, kind, run) {
  header(value, kind)
  requireFact(value.manifest_digest === run.manifest_digest && value.lock_digest === run.lock_digest,
    'Review or truth labels refer to a different frozen selection.')
}
export function validateTruth(raw, run, cases) {
  requireFact(sha256(raw) === run.truth_digest, 'Truth bytes differ from the pre-evaluation commitment.')
  const truth = parse(raw)
  boundDocument(truth, 'quality-truth', run)
  const labels = index(truth.cases, 'case_id')
  cover(cases, labels)
  for (const [id, row] of labels) {
    attest(row.prelabel)
    requireFact(sampleClasses.includes(row.sample_class), 'Invalid sample class.')
    const changes = index(row.expected_changes, 'id')
    requireFact(row.sample_class !== 'actionable' || changes.size > 0, 'Actionable case has no expected change.')
    requireFact(row.sample_class !== 'control' || changes.size === 0, 'Control case contains expected changes.')
    for (const change of changes.values())
      requireFact(nonempty(change.rationale) && nonempty(change.evidence), 'Expected change lacks private rationale or evidence.')
    for (const dimension of dimensions) if (Object.hasOwn(row, dimension)) {
      inCategory(dimension, row[dimension])
      requireFact(cases.get(id)[dimension] === 'unclassified' || row[dimension] === cases.get(id)[dimension],
        'Truth reclassifies a predeclared category.')
    }
  }
  return labels
}
function validateReview(review, run, cases) {
  boundDocument(review, 'quality-review', run)
  requireFact(run.run_digest === review.run_digest && run.truth_digest === review.truth_digest,
    'Review does not match the exact evaluation and truth commitment.')
  const reviewed = index(review.cases, 'case_id')
  cover(cases, reviewed)
  return reviewed
}

function rate(numerator, denominator) {
  if (!denominator) return {numerator, denominator, estimate: null, wilson_95: null}
  const p = numerator / denominator
  const z = 1.959963984540054
  const z2 = z * z
  const divisor = 1 + z2 / denominator
  const mid = (p + z2 / (2 * denominator)) / divisor
  const span = z * Math.sqrt((p * (1 - p) + z2 / (4 * denominator)) / denominator) / divisor
  return {numerator, denominator, estimate: p, wilson_95: [
    numerator === 0 ? 0 : Math.max(0, mid - span),
    numerator === denominator ? 1 : Math.min(1, mid + span),
  ]}
}
function judgmentCounts(review, evaluated, truth) {
  attest(review.judgment)
  const findings = index(review.findings, 'fingerprint', isDigest)
  const proposals = index(review.proposals, 'fingerprint', isDigest)
  cover(index(evaluated.findings, 'fingerprint', isDigest), findings)
  cover(index(evaluated.proposals, 'fingerprint', isDigest), proposals)
  const expected = index(truth.expected_changes, 'id')
  const matches = new Set()
  for (const finding of findings.values()) {
    requireFact(typeof finding.correct === 'boolean', 'Each finding needs a correctness judgment.')
    if (finding.correct) {
      requireFact(expected.has(finding.matched_change_id) && !matches.has(finding.matched_change_id),
        'A correct finding must uniquely match a prelabelled change within its case.')
      matches.add(finding.matched_change_id)
    } else requireFact(finding.matched_change_id === null, 'Incorrect finding cannot match an expected change.')
  }

  let claims = 0, supported = 0, accepted = 0, edited = 0, rejected = 0, fit = 0, expanded = 0
  const minutes = []
  for (const proposal of proposals.values()) {
    requireFact(proposal.claims_exhaustive === true, 'Reviewer must complete the atomic claim inventory.')
    const statements = new Set()
    for (const claim of index(proposal.claims, 'id').values()) {
      requireFact(nonempty(claim.statement) && nonempty(claim.evidence) && typeof claim.supported === 'boolean',
        'Each introduced claim needs a statement, evidence assessment and support judgment.')
      const normalized = claim.statement.trim().replace(/\s+/gu, ' ')
      requireFact(!statements.has(normalized), 'Duplicate atom in a proposal.')
      statements.add(normalized)
      claims++
      if (claim.supported) supported++
    }
    const effort = proposal.correction_minutes
    requireFact(typeof effort === 'number' && Number.isFinite(effort) && effort >= 0 && effort <= Number.MAX_SAFE_INTEGER,
      'Invalid correction effort.')
    requireFact(['accepted', 'edited', 'rejected'].includes(proposal.decision) &&
      typeof proposal.fits_purpose === 'boolean' && typeof proposal.expanded_scope === 'boolean', 'Invalid patch judgment.')
    requireFact(proposal.decision !== 'accepted' || effort === 0, 'Accepted without edits cannot include correction time.')
    if (proposal.decision === 'accepted') accepted++
    if (proposal.decision === 'edited') edited++
    if (proposal.decision === 'rejected') rejected++
    if (proposal.fits_purpose) fit++
    if (proposal.expanded_scope) expanded++
    minutes.push(effort)
  }
  return {expected: expected.size, matched: matches.size, claims, supported, accepted, edited, rejected, fit, expanded, minutes,
    disputed: review.judgment.disputed || truth.prelabel.disputed}
}

function summarize(rows) {
  const statusCounts = Object.fromEntries(statuses.map(status => [status, 0]))
  const sampleCounts = Object.fromEntries(sampleClasses.map(category => [category, 0]))
  const families = new Set(), reviewedFamilies = new Set(), efforts = []
  let reviewedCases = 0, incompleteCases = 0, noFindings = 0, noProposals = 0, incompleteWithoutFindings = 0
  let findingCount = 0, proposalCount = 0, reviewedFindings = 0, reviewedProposals = 0
  let knownExpectedChanges = 0, adjudicatedChanges = 0, matches = 0, incompleteMisses = 0
  let totalClaims = 0, supportedClaims = 0, accepted = 0, edited = 0, rejected = 0, fit = 0, expanded = 0, disputed = 0
  let labelledCases = 0
  for (const { evaluated, truth, counts } of rows) {
    families.add(evaluated.family_id)
    const { report, findings, proposals } = evaluated
    statusCounts[report.status]++
    findingCount += findings.length
    proposalCount += proposals.length
    if (!report.completed) incompleteCases++
    if (!findings.length) noFindings++
    if (!proposals.length) noProposals++
    if (!report.completed && !findings.length) incompleteWithoutFindings++
    if (truth) {
      labelledCases++
      sampleCounts[truth.sample_class]++
      knownExpectedChanges += truth.expected_changes.length
    }
    if (!counts) continue
    reviewedFamilies.add(evaluated.family_id)
    reviewedCases++
    reviewedFindings += findings.length
    reviewedProposals += proposals.length
    adjudicatedChanges += counts.expected
    matches += counts.matched
    if (!report.completed) incompleteMisses += counts.expected - counts.matched
    totalClaims += counts.claims
    supportedClaims += counts.supported
    accepted += counts.accepted
    edited += counts.edited
    rejected += counts.rejected
    fit += counts.fit
    expanded += counts.expanded
    if (counts.disputed) disputed++
    for (const minutes of counts.minutes) efforts.push(minutes)
  }
  efforts.sort((a, b) => a - b)
  const sum = efforts.reduce((total, minutes) => total + minutes, 0)
  requireFact(sum <= Number.MAX_SAFE_INTEGER, 'Total correction effort is out of range.')
  const mid = Math.floor(efforts.length / 2)
  const median = !efforts.length ? null : efforts.length % 2 ? efforts[mid] : (efforts[mid - 1] + efforts[mid]) / 2
  return {
    cases: rows.length,
    families: families.size,
    prelabelled_cases: labelledCases,
    sample_classes: labelledCases ? sampleCounts : null,
    reviewed_cases: reviewedCases,
    reviewed_families: reviewedFamilies.size,
    unadjudicated_cases: rows.length - reviewedCases,
    adjudicated_disputed_cases: disputed,
    engine_status: statusCounts,
    incomplete_or_error_cases: incompleteCases,
    cases_without_findings: noFindings,
    incomplete_cases_without_findings: incompleteWithoutFindings,
    cases_without_proposals: noProposals,
    published_findings: findingCount,
    reviewed_findings: reviewedFindings,
    proposed_patches: proposalCount,
    reviewed_patches: reviewedProposals,
    expected_changes: labelledCases ? knownExpectedChanges : null,
    expected_changes_pending_review: labelledCases ? knownExpectedChanges - adjudicatedChanges : null,
    missed_changes: reviewedCases ? adjudicatedChanges - matches : null,
    missed_changes_in_incomplete_cases: reviewedCases ? incompleteMisses : null,
    finding_precision: rate(matches, reviewedFindings),
    finding_recall: rate(matches, adjudicatedChanges),
    introduced_claim_support: rate(supportedClaims, totalClaims),
    accepted_without_edits: rate(accepted, reviewedProposals),
    patch_fits_document_purpose: rate(fit, reviewedProposals),
    patch_expands_scope: rate(expanded, reviewedProposals),
    patch_decisions: reviewedCases ? { accepted, edited, rejected } : null,
    correction_minutes: { observations: efforts.length, total: efforts.length ? sum : null,
      mean: efforts.length ? sum / efforts.length : null, median },
  }
}

export function scoreQuality({ lock, run, truthBytes = null, review = null }) {
  const { frozen, evaluated } = artifacts(lock, run)
  requireFact(!review || truthBytes !== null, 'Scoring requires the committed pre-evaluation truth file.')
  requireFact(!review || (run.source_clean && run.corpus_role !== 'rehearsal'),
    'Human quality scoring requires a clean pilot or holdout evaluation.')
  const labels = truthBytes === null ? null : validateTruth(truthBytes, run, frozen)
  const reviews = review === null ? null : validateReview(review, run, frozen)
  const rows = []
  for (const [id, evaluatedCase] of evaluated) {
    const truth = labels?.get(id)
    const verdict = reviews?.get(id)
    let counts = null
    if (verdict) {
      if (verdict.pending === true)
        requireFact(Object.keys(verdict).every(key => key === 'pending' || key === 'case_id'),
          'Pending row also contains judgment data.')
      else {
        requireFact(verdict.pending === undefined, 'Invalid pending state.')
        counts = judgmentCounts(verdict, evaluatedCase, truth)
      }
    }
    const categories = Object.fromEntries(dimensions.map(k => [k, truth?.[k] ?? evaluatedCase[k]]))
    rows.push({ evaluated: evaluatedCase, truth, counts, categories })
  }
  const overall = summarize(rows)
  let state = 'unadjudicated'
  if (overall.reviewed_cases > 0) state = overall.unadjudicated_cases ? 'partially_adjudicated' : 'adjudicated'
  const strata = {}
  for (const dimension of dimensions) {
    const groups = Map.groupBy(rows, row => row.categories[dimension])
    strata[dimension] = Object.fromEntries(categoryValues[dimension]
      .filter(label => groups.has(label)).map(label => [label, summarize(groups.get(label))]))
  }
  const combinations = Map.groupBy(rows, row => dimensions.map(key => row.categories[key]).join('/'))
  const intersections = [...combinations.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([, subset]) => ({ ...subset[0].categories, totals: summarize(subset) }))
  return {
    schema_version: '1', kind: 'quality-aggregate', state, corpus_role: lock.corpus_role,
    source_release_sha: lock.source_release_sha, source_clean: lock.source_clean,
    manifest_digest: lock.manifest_digest, lock_digest: lock.lock_digest, run_digest: run.run_digest,
    truth_committed_before_evaluation: run.truth_digest !== null, overall, strata, intersections,
  }
}

function cli() {
  let args
  try {
    args = parseArgs({options: {lock: {type: 'string'}, run: {type: 'string'},
      truth: {type: 'string'}, review: {type: 'string'}}}).values
  } catch {
    throw new Error('usage')
  }
  if (!args.lock || !args.run || (args.review && !args.truth)) throw new Error('usage')
  const aggregate = scoreQuality({lock: parse(readBounded(args.lock)), run: parse(readBounded(args.run)),
    truthBytes: args.truth ? readBounded(args.truth) : null, review: args.review ? parse(readBounded(args.review)) : null})
  process.stdout.write(JSON.stringify(aggregate, null, 2) + '\n')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { cli() } catch (error) {
    // JSON syntax and filesystem errors may include source snippets or private paths.
    const detail = error instanceof QualityInputError ? error.message : error.message === 'usage'
      ? 'Usage: node scripts/score-quality.mjs --lock FILE --run FILE [--truth FILE [--review FILE]]'
      : 'Unreadable or invalid quality input.'
    process.stderr.write(detail + '\n')
    process.exitCode = 2
  }
}
