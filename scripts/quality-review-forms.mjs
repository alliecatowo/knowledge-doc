import { openSync, closeSync, fstatSync, readFileSync, writeFileSync, constants } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { artifacts, validateTruth, verifySeal } from './score-quality.mjs'

const repositoryName = /^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9_.-]+$/
const maxArtifactBytes = 64 * 1024 * 1024

export function readPrivate(path) {
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(descriptor)
    if (!stat.isFile() || stat.size > maxArtifactBytes) throw new Error('Expected a bounded regular input file.')
    return readFileSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
}

function attestation() {
  return { reviewer_id: null, human: null, independent: null, disputed: null }
}

export function truthForm(lock, sources = null) {
  if (lock.schema_version !== '1' || lock.kind !== 'quality-lock') throw new Error('Expected a frozen quality lock.')
  verifySeal(lock, 'lock_digest')
  const urls = new Map()
  if (sources) {
    for (const source of sources.filter(row => row.role === lock.corpus_role)) {
      if (!repositoryName.test(source.repository) || urls.has(source.family_id))
        throw new Error('Expected one GitHub repository per enrolled family.')
      urls.set(source.family_id, 'https://github.com/' + source.repository)
    }
  }
  return {
    schema_version: '1', kind: 'quality-truth', manifest_digest: lock.manifest_digest, lock_digest: lock.lock_digest,
    cases: lock.cases.map(row => {
      const repository = urls.get(row.family_id)
      if (sources && !repository) throw new Error('Source ledger is missing a family.')
      return {
        case_id: row.case_id,
        review_context: {
          family_id: row.family_id, base_sha: row.base_sha, head_sha: row.head_sha,
          ...(repository && { compare_url: repository + '/compare/' + row.base_sha + '..' + row.head_sha }),
        },
        adapter: row.adapter, drift_class: row.drift_class, document_kind: row.document_kind,
        prelabel: attestation(), sample_class: null, expected_changes: [],
      }
    }),
  }
}

export function reviewForm(lock, run, truthBytes) {
  const { frozen } = artifacts(lock, run)
  const truths = validateTruth(truthBytes, run, frozen)
  return {
    schema_version: '1', kind: 'quality-review', manifest_digest: lock.manifest_digest, lock_digest: lock.lock_digest,
    run_digest: run.run_digest, truth_digest: run.truth_digest,
    ...(run.hosted_plan && {hosted_release: {...attestation(), adequate_sample: null, families_held_out: null, capture_verified: null}}),
    cases: run.cases.map(row => ({
      case_id: row.case_id, judgment: attestation(),
      ...(run.hosted_plan && {boundaries_checked: null, unexpected_boundary_failures: [], boundaries: row.hosted.boundaries.map(suite => ({suite, failure: null, evidence: null}))}),
      expected_change_ids: truths.get(row.case_id).expected_changes.map(change => change.id),
      findings: row.findings.map(finding => ({
        fingerprint: finding.fingerprint, correct: null, matched_change_id: null,
      })),
      proposals: row.proposals.map(proposal => ({
        fingerprint: proposal.fingerprint, claims_exhaustive: null, claims: [], decision: null,
        correction_minutes: null, fits_purpose: null, expanded_scope: null,
      })),
    })),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [command, ...args] = process.argv.slice(2)
    const options = Object.fromEntries(['lock', 'out', ...(command === 'truth' ? ['sources'] : ['run', 'truth'])]
      .map(name => [name, {type: 'string'}]))
    const {values} = parseArgs({args, options})
    if (!['truth', 'review'].includes(command) || !values.lock || !values.out ||
        (command === 'review' && (!values.run || !values.truth))) throw new Error(
      'Use truth --lock FILE [--sources LEDGER] --out NEW or review --lock FILE --run FILE --truth FILE --out NEW.')
    const read = path => JSON.parse(readPrivate(path))
    const lock = read(values.lock)
    const form = command === 'truth' ? truthForm(lock, values.sources ? read(values.sources) : null)
      : reviewForm(lock, read(values.run), readPrivate(values.truth))
    writeFileSync(values.out, JSON.stringify(form, null, 2) + '\n', {flag:'wx', mode:0o600})
    console.log('Prepared blank judgments for ' + form.cases.length + ' cases.')
  } catch {
    console.error('Could not prepare the private form. Check the inputs and output destination.')
    process.exitCode = 2
  }
}
