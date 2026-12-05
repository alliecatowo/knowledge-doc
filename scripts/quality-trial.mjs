import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, constants, fchmodSync, fstatSync, fsyncSync, linkSync,
  openSync, readSync, realpathSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { capture, localPolicy, repositoryRoot, resolveCommit } from '../packages/cli/src/local.ts'
import { errorReport, evaluate, policyDigest } from '../packages/engine/src/index.ts'
import { canonical } from '../packages/engine/src/policy.ts'
import { categoryValues, validateTruth } from './score-quality.mjs'

const source = fileURLToPath(new URL('../', import.meta.url))
const MiB = 1024 * 1024
const maxArtifact = 64 * MiB
const id = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const roles = ['holdout', 'pilot', 'rehearsal']
const caseFields = ['case_id', 'family_id', ...Object.keys(categoryValues), 'checkout', 'base_sha', 'head_sha']
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const digest = value => hash(canonical(value))
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const matches = (value, expression) => typeof value === 'string' && expression.test(value)
const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k))
class TrialError extends Error {}
function need(condition, message) {
  if (!condition) throw new TrialError(message)
}
const usage = `Usage
  node scripts/quality-trial.mjs freeze --manifest FILE --out LOCK
  node scripts/quality-trial.mjs evaluate --manifest FILE --lock LOCK --out RESULTS [--truth FILE]

A private JSON manifest has schema_version "1", corpus_role (holdout, pilot, or
rehearsal), and 1–1000 cases. Each case has an opaque case_id and family_id,
adapter, drift_class, document_kind, local checkout, and exact full base_sha
and head_sha commit IDs. Use "unclassified" for a stratum unknown at enrollment.
Relative checkout paths resolve from the manifest directory. Use a working Git
repository with local commit objects. Unstaged, staged and untracked files do
not enter a case. Freeze reads only commit identity and committed base policy.
Keep all operator files in a private directory outside participant repositories.

Reviewers inspect the Git objects and freeze their independent expectations
before running evaluate. A holdout requires --truth; pilot/rehearsal may omit
it for an unscored run. The evaluator binds the exact truth file bytes. Findings,
evidence, and complete proposed edits appear only in the private results file.
Output is exclusive, mode 0600. A holdout requires a clean release checkout.
Run the package manager's frozen install for the pinned dependency lock first.`

function readBounded(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    need(stat.isFile() && stat.size <= limit, 'Expected a bounded regular input file.')
    const bytes = Buffer.alloc(stat.size)
    // File length may change after the stat. Bound the read by that length.
    const count = readSyncBounded(fd, bytes)
    need(count === stat.size && fstatSync(fd).size === stat.size, 'Input changed during reading.')
    return bytes
  } finally { closeSync(fd) }
}
function readSyncBounded(fd, bytes) {
  let offset = 0
  while (offset < bytes.length) {
    const read = readSync(fd, bytes, offset, bytes.length - offset, offset)
    if (!read) break
    offset += read
  }
  return offset
}
function parseDocument(path, limit) {
  const bytes = readBounded(path, limit)
  try {
    return { bytes, document: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  } catch { throw new TrialError('Input must be valid UTF-8 JSON.') }
}
function writeExclusive(path, payload) {
  const bytes = Buffer.from(JSON.stringify(payload) + '\n')
  need(bytes.length <= maxArtifact, 'Trial artifact exceeds the 64 MiB limit.')
  const temp = join(dirname(path), '.quality-' + randomUUID() + '.tmp')
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      fchmodSync(fd, 0o600)
      writeFileSync(fd, bytes)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    // Publish the complete file atomically. A pre-existing destination always wins.
    try { linkSync(temp, path) }
    catch (error) {
      if (error.code === 'EEXIST') throw new TrialError('Output already exists. Choose a new private output file.')
      throw error
    }
  } finally { unlinkSync(temp) }
}
function sourceGit(args) {
  return execFileSync('git', ['--no-optional-locks', '--no-replace-objects', '-c', 'core.fsmonitor=false',
    '-c', 'core.hooksPath=/dev/null', '-C', source, ...args], {
    timeout: 30000, maxBuffer: 4 * MiB, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: 'C', GIT_NO_LAZY_FETCH: '1',
      GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  })
}
function sourceStamp() {
  const sha = resolveCommit(source, 'HEAD')
  const clean = sourceGit(['status', '--porcelain=v1', '--untracked-files=all', '-z']).length === 0
  const inputs = ['packages/engine/src', 'packages/engine/package.json', 'packages/cli/src/local.ts',
    'packages/cli/package.json', 'scripts/quality-trial.mjs', 'scripts/score-quality.mjs', 'package.json', 'pnpm-lock.yaml']
  const names = sourceGit(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...inputs])
    .toString('utf8').split('\0').filter(Boolean).sort()
  need(names.length > 0 && names.length <= 500, 'Unexpected release source inventory.')
  const files = names.map(name => {
    try { return [name, hash(readBounded(join(source, name), 4 * MiB))] }
    catch (error) { if (error.code === 'ENOENT') return [name, null]; throw error }
  })
  return { source_release_sha: sha, source_clean: clean, source_digest: digest(files), node_version: process.versions.node }
}
function validateManifest(manifest) {
  need(exact(manifest, ['schema_version', 'corpus_role', 'cases']) && manifest.schema_version === '1' &&
    roles.includes(manifest.corpus_role), 'Invalid manifest version, corpus role or fields.')
  need(Array.isArray(manifest.cases) && manifest.cases.length && manifest.cases.length <= 1000, 'Expected 1–1000 cases.')
  const ids = new Set(), pairs = new Set()
  for (const row of manifest.cases) {
    need(exact(row, caseFields) && matches(row.case_id, id) && matches(row.family_id, id), 'Invalid case identifier or fields.')
    for (const [field, values] of Object.entries(categoryValues))
      need(values.includes(row[field]), 'Invalid enrollment stratum. Use unclassified for unknown strata.')
    need(typeof row.checkout === 'string' && row.checkout.length > 0 && row.checkout.length <= 4096 &&
      !row.checkout.includes('\0'), 'Expected a local checkout path.')
    need(matches(row.base_sha, oid) && matches(row.head_sha, oid) && row.base_sha.length === row.head_sha.length,
      'Cases require full lowercase Git commit object IDs.')
    const pair = row.base_sha + ':' + row.head_sha
    need(!ids.has(row.case_id) && !pairs.has(pair), 'Duplicate case identifier or commit pair.')
    ids.add(row.case_id)
    pairs.add(pair)
  }
}
function inside(folder, path) {
  const child = relative(folder, path)
  return child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child)
}
function privatePath(path) { return join(realpathSync(dirname(path)), basename(path)) }
async function enrollment(manifest, manifestPath, operatorFiles) {
  const locations = new Map(), families = new Map(), cases = []
  for (const row of manifest.cases) {
    try {
      const root = repositoryRoot(resolve(dirname(manifestPath), row.checkout))
      need(operatorFiles.every(path => !inside(root, path)), 'Keep trial files outside participant repositories.')
      need(!families.has(root) || families.get(root) === row.family_id, 'One checkout must belong to one repository family.')
      families.set(root, row.family_id)
      need(resolveCommit(root, row.base_sha) === row.base_sha && resolveCommit(root, row.head_sha) === row.head_sha,
        'The supplied object IDs must identify commits directly.')
      const { policy } = localPolicy(root, row.base_sha)
      const { checkout: _checkout, ...blind } = row
      cases.push({ ...blind, policy_digest: await policyDigest(policy) })
      locations.set(row.case_id, root)
    } catch (error) {
      if (error instanceof TrialError) throw error
      throw new TrialError('Could not resolve local commits or base policy for case ' + row.case_id + '.')
    }
  }
  return { cases, locations }
}
function prelabels(path, lock) {
  if (!path) {
    need(lock.corpus_role !== 'holdout', 'Holdout evaluation requires a prelabel file via --truth.')
    return null
  }
  const bytes = readBounded(path, 16 * MiB)
  const truth_digest = hash(bytes)
  try {
    // Validate the complete prelabels before looking at the first case. Only the
    // checksum crosses the boundary into the evaluation artifact.
    validateTruth(bytes, { ...lock, truth_digest }, new Map(lock.cases.map(row => [row.case_id, row])))
  } catch { throw new TrialError('Prelabels require complete independent expectations bound to this lock for every enrolled case.') }
  return truth_digest
}
async function observe(row, root) {
  let assessment
  try {
    const snapshot = capture(root, row.base_sha, row.head_sha, { policyRef: row.base_sha, exactBase: true })
    assessment = await evaluate(snapshot)
  } catch {
    // Keep unreadable or unsupported inputs in the denominator using the engine's error state.
    assessment = { report: errorReport(), findings: [], proposals: [] }
  }
  const { report } = assessment
  need(report.status === 'error' || (report.base_sha === row.base_sha && report.head_sha === row.head_sha &&
    report.policy_digest === row.policy_digest), 'Evaluator returned a different snapshot or policy.')
  const findings = assessment.findings.map(finding => ({
    ...finding, fingerprint: digest(['finding', row.case_id, finding.id, finding.rule_id, finding.evidence]),
  }))
  const lookup = new Map(findings.map(finding => [finding.id, finding.fingerprint]))
  const proposals = assessment.proposals.map(proposal => ({
    ...proposal, fingerprint: digest(['proposal', row.case_id, proposal.proposal_digest]),
    finding_fingerprints: proposal.finding_ids.map(id => {
      need(lookup.has(id), 'Unexpected proposal association.')
      return lookup.get(id)
    }),
  }))
  return { ...row, report, findings, proposals }
}
async function main() {
  const [command, ...args] = process.argv.slice(2)
  if (command === '--help' || command === 'help') { console.log(usage); return }
  need(command === 'freeze' || command === 'evaluate', usage)
  const options = { manifest: { type: 'string' }, out: { type: 'string' } }
  if (command === 'evaluate') Object.assign(options, { lock: { type: 'string' }, truth: { type: 'string' } })
  const { values } = parseArgs({ args, options, strict: true })
  need(values.manifest && values.out && (command !== 'evaluate' || values.lock), usage)
  const manifestPath = resolve(values.manifest), outputPath = resolve(values.out)
  const manifest = parseDocument(manifestPath, 2 * MiB).document
  validateManifest(manifest)
  const stamp = sourceStamp(), manifest_digest = digest(manifest)
  need(manifest.corpus_role !== 'holdout' || stamp.source_clean, 'Holdout preparation requires a clean release checkout.')
  const filePaths = [manifestPath, outputPath, values.lock, values.truth].filter(Boolean).map(p => privatePath(resolve(p)))
  need(new Set(filePaths).size === filePaths.length, 'Manifest, lock, truth and output require separate files.')
  const { cases, locations } = await enrollment(manifest, manifestPath, filePaths)
  const metadata = { schema_version: '1', corpus_role: manifest.corpus_role, ...stamp, manifest_digest }
  const lockPayload = { ...metadata, kind: 'quality-lock', cases }
  const lock = { ...lockPayload, lock_digest: digest(lockPayload) }
  let artifact = lock
  if (command === 'evaluate') {
    const stored = parseDocument(values.lock, 4 * MiB).document
    need(object(stored) && stored.lock_digest === lock.lock_digest && digest(stored) === digest(lock),
      'Lock differs from the current manifest, source release, runtime or committed policy.')
    const truth_digest = prelabels(values.truth, lock)
    const observed = []
    let bytes = 0
    for (const row of cases) {
      const result = await observe(row, locations.get(row.case_id))
      bytes += Buffer.byteLength(JSON.stringify(result))
      need(bytes <= maxArtifact, 'Trial results exceed the 64 MiB limit.')
      observed.push(result)
    }
    const run = { ...metadata, kind: 'quality-results', lock_digest: lock.lock_digest, truth_digest, cases: observed }
    artifact = { ...run, run_digest: digest(run) }
  }
  need(digest(sourceStamp()) === digest(stamp), 'Release source changed while the trial was in progress.')
  writeExclusive(outputPath, artifact)
  console.log(command === 'freeze' ? `Froze ${cases.length} case(s).` : `Evaluated ${cases.length} case(s).`)
}
main().catch(error => {
  console.error(error instanceof TrialError ? error.message : 'Trial failed. Check the command, local inputs and private output directory.')
  process.exitCode = 2
})
