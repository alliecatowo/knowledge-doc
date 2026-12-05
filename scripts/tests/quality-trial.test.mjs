import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { scoreQuality } from '../score-quality.mjs'

const source = fileURLToPath(new URL('../../', import.meta.url))
const script = join(source, 'scripts/quality-trial.mjs')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const load = path => JSON.parse(readFileSync(path, 'utf8'))
const save = (path, value) => writeFileSync(path, JSON.stringify(value) + '\n', { mode: 0o600 })
// A real, clean checkout of the current runner and its sources. Reuse only the
// installed third-party packages so this test is offline and independent of a dirty workspace.
function cleanRelease(scratch) {
  const release = join(scratch, 'release')
  for (const name of ['scripts/quality-trial.mjs', 'scripts/score-quality.mjs', 'packages/engine/src',
    'packages/engine/package.json', 'packages/cli/src/local.ts', 'packages/cli/package.json',
    'package.json', 'pnpm-lock.yaml', '.gitignore']) {
    const dest = join(release, name)
    mkdirSync(dirname(dest), { recursive: true })
    cpSync(join(source, name), dest, { recursive: true })
  }
  const installed = join(source, 'packages/engine/node_modules')
  const modules = join(release, 'packages/engine/node_modules')
  mkdirSync(modules)
  for (const name of readdirSync(installed)) symlinkSync(join(installed, name), join(modules, name))
  const namespace = join(release, 'packages/cli/node_modules/@doc-maintain')
  mkdirSync(namespace, { recursive: true })
  symlinkSync(join(release, 'packages/engine'), join(namespace, 'engine'))
  const git = (...args) => execFileSync('git', ['-C', release, '-c', 'core.hooksPath=/dev/null',
    '-c', 'commit.gpgSign=false', '-c', 'user.name=Trial', '-c', 'user.email=trial@example.invalid', ...args], { stdio: 'pipe' })
  git('init', '-q', '--template=')
  git('add', '--all')
  git('commit', '-qm', 'Isolated package under test')
  return release
}
function fixture(t, role = 'pilot') {
  const scratch = mkdtempSync(join(tmpdir(), 'documentation-trial-'))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const release = role === 'holdout' ? cleanRelease(scratch) : null
  const runner = release ? join(release, 'scripts/quality-trial.mjs') : script
  const privateDir = join(scratch, 'operators')
  mkdirSync(privateDir, { mode: 0o700 })
  const repo = join(scratch, 'private-participant-checkout')
  execFileSync('sh', [join(source, 'fixtures/drift/create-repository.sh'), repo], { stdio: 'pipe' })
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false',
    '-c', 'user.name=Trial', '-c', 'user.email=trial@example.invalid', '-C', repo, ...args],
  { encoding: 'utf8', stdio: 'pipe' }).trim()
  const row = { case_id: 'case-001', family_id: 'family-001', checkout: '../private-participant-checkout',
    adapter: 'unclassified', drift_class: 'unclassified', document_kind: 'unclassified',
    base_sha: git('rev-parse', 'HEAD^'), head_sha: git('rev-parse', 'HEAD') }
  const manifest = { schema_version: '1', corpus_role: role, cases: [row] }
  const manifestFile = join(privateDir, 'manifest.json'), lockFile = join(privateDir, 'lock.json')
  const resultsFile = join(privateDir, 'results.json')
  save(manifestFile, manifest)
  function run(stage, { out = stage === 'freeze' ? lockFile : resultsFile, truth, ok = true } = {}) {
    const args = [runner, stage, '--manifest', manifestFile, '--out', out]
    if (stage === 'evaluate') args.push('--lock', lockFile)
    if (truth) args.push('--truth', truth)
    const result = spawnSync(process.execPath, args, { cwd: scratch, encoding: 'utf8', timeout: 30000 })
    assert.equal(result.status, ok ? 0 : 2, result.stderr + result.stdout)
    return result
  }
  return { scratch, release, privateDir, repo, git, row, manifest, manifestFile, lockFile, resultsFile, run }
}
test('freeze blinds the evaluator output and evaluate preserves exact evidence, full source identity and stable receipts', t => {
  const f = fixture(t)
  // Use an independent root commit with the same tree. A merge-base comparison would fail.
  f.row.base_sha = f.git('commit-tree', f.git('rev-parse', 'HEAD^^{tree}'), '-m', 'Separate root')
  save(f.manifestFile, f.manifest)
  const lockMessage = f.run('freeze')
  const lock = load(f.lockFile)
  assert.equal(lock.kind, 'quality-lock')
  assert.equal(lock.source_release_sha, execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim())
  assert.equal(typeof lock.source_clean, 'boolean')
  assert.equal(lock.node_version, process.versions.node)
  for (const key of ['source_digest', 'manifest_digest', 'lock_digest']) assert.match(lock[key], /^[a-f0-9]{64}$/)
  assert.equal(lock.cases[0].base_sha, f.row.base_sha)
  assert.match(lock.cases[0].policy_digest, /^[a-f0-9]{64}$/)
  for (const privateText of ['private-participant-checkout', 'api-reference.md', 'createClient', 'findings', 'proposals'])
    assert.ok(!readFileSync(f.lockFile, 'utf8').includes(privateText))
  assert.equal(lockMessage.stdout, 'Froze 1 case(s).\n')

  const originalGuide = readFileSync(join(f.repo, 'docs/api-reference.md'), 'utf8')
  writeFileSync(join(f.repo, 'docs/api-reference.md'), 'Staged guide contents.\n')
  f.git('add', 'docs/api-reference.md')
  writeFileSync(join(f.repo, 'docs/api-reference.md'), 'Private working copy text.\n')
  writeFileSync(join(f.repo, 'docs-maintenance.yaml'), 'enabled: false\n')
  const runMessage = f.run('evaluate')
  assert.equal(runMessage.stdout, 'Evaluated 1 case(s).\n')
  const run = load(f.resultsFile)
  assert.equal(run.kind, 'quality-results')
  assert.equal(scoreQuality({ lock, run }).overall.published_findings, 1)
  assert.equal(run.truth_digest, null)
  assert.equal(run.lock_digest, lock.lock_digest)
  assert.equal(run.manifest_digest, lock.manifest_digest)
  assert.match(run.run_digest, /^[a-f0-9]{64}$/)
  const [observed] = run.cases
  assert.equal(observed.report.base_sha, f.row.base_sha)
  assert.equal(observed.report.head_sha, f.row.head_sha)
  assert.equal(observed.report.policy_digest, lock.cases[0].policy_digest)
  assert.equal(observed.report.completed, true)
  assert.equal(observed.findings.length, 1)
  assert.equal(observed.findings[0].rule_id, 'api.signature')
  assert.match(observed.findings[0].fingerprint, /^[a-f0-9]{64}$/)
  assert.deepEqual(new Set(observed.findings[0].evidence.map(e => e.commit_sha)), new Set([f.row.base_sha, f.row.head_sha]))
  assert.equal(observed.proposals.length, 1)
  assert.equal(observed.proposals[0].before, originalGuide)
  assert.notEqual(observed.proposals[0].after, originalGuide)
  assert.deepEqual(observed.proposals[0].finding_fingerprints, [observed.findings[0].fingerprint])
  for (const path of [f.lockFile, f.resultsFile]) assert.equal(statSync(path).mode & 0o777, 0o600)
  const alternate = join(f.privateDir, 'repeat.json')
  f.run('evaluate', { out: alternate })
  assert.deepEqual(readFileSync(alternate), readFileSync(f.resultsFile))
  assert.match(f.run('evaluate', { ok: false }).stderr, /already exists/)
  assert.equal(readFileSync(join(f.repo, 'docs/api-reference.md'), 'utf8'), 'Private working copy text.\n')
})
test('holdout requires prelabels bound before evaluation and includes the SHA256 of the exact private bytes', t => {
  const f = fixture(t, 'holdout')
  // A synthetic control with exactly the same immutable commit on both sides.
  f.row.base_sha = f.row.head_sha
  save(f.manifestFile, f.manifest)
  const dirtyFile = join(f.release, 'uncommitted.txt')
  writeFileSync(dirtyFile, 'dirty release')
  assert.match(f.run('freeze', { ok: false }).stderr, /clean release checkout/)
  rmSync(dirtyFile)
  f.run('freeze')
  const lock = load(f.lockFile)
  assert.equal(lock.source_clean, true)
  assert.match(f.run('evaluate', { ok: false }).stderr, /prelabel file/)
  const file = join(f.privateDir, 'truth.json')
  const truth = { schema_version: '1', kind: 'quality-truth', manifest_digest: lock.manifest_digest,
    lock_digest: '0'.repeat(64), cases: [] }
  save(file, truth)
  assert.match(f.run('evaluate', { truth: file, ok: false }).stderr, /bound to this lock/)
  truth.lock_digest = lock.lock_digest
  save(file, truth)
  assert.match(f.run('evaluate', { truth: file, ok: false }).stderr, /every enrolled case/)
  truth.cases = [{ case_id: f.row.case_id, prelabel: { human: true, independent: true, reviewer_id: 'test-actor', disputed: false } }]
  save(file, truth)
  assert.match(f.run('evaluate', { truth: file, ok: false }).stderr, /complete independent expectations/)
  assert.equal(existsSync(f.resultsFile), false)
  Object.assign(truth.cases[0], { sample_class: 'control', expected_changes: [] })
  writeFileSync(file, JSON.stringify(truth, null, 2) + '\n\n', { mode: 0o600 })
  writeFileSync(dirtyFile, 'dirty release')
  assert.match(f.run('evaluate', { truth: file, ok: false }).stderr, /clean release checkout/)
  rmSync(dirtyFile)
  f.run('evaluate', { truth: file })
  assert.equal(load(f.resultsFile).truth_digest, hash(readFileSync(file)))
  assert.ok(!readFileSync(f.resultsFile, 'utf8').includes('test-actor'))
})
test('tampered locks or enrollment changes cannot produce a partial result or overwrite an input', t => {
  const f = fixture(t)
  f.run('freeze')
  const lock = load(f.lockFile)
  save(f.lockFile, { ...lock, source_clean: !lock.source_clean })
  assert.match(f.run('evaluate', { ok: false }).stderr, /Lock differs/)
  save(f.lockFile, lock)
  f.row.document_kind = 'reference'
  save(f.manifestFile, f.manifest)
  assert.match(f.run('evaluate', { ok: false }).stderr, /Lock differs/)
  assert.match(f.run('freeze', { out: f.manifestFile, ok: false }).stderr, /separate files/)
  assert.equal(existsSync(f.resultsFile), false)
  assert.deepEqual(readdirSync(f.privateDir).sort(), ['lock.json', 'manifest.json'])
})
test('freeze requires literal commit objects, unique comparisons and output outside participant repositories', t => {
  const f = fixture(t)
  const head = f.row.head_sha
  for (const value of ['HEAD', head.slice(0, 8)]) {
    f.row.head_sha = value
    save(f.manifestFile, f.manifest)
    assert.match(f.run('freeze', { ok: false }).stderr, /full lowercase Git commit/)
  }
  f.git('tag', '-a', 'annotated', '-m', 'Tag referencing head', head)
  f.row.head_sha = f.git('rev-parse', 'annotated')
  save(f.manifestFile, f.manifest)
  assert.match(f.run('freeze', { ok: false }).stderr, /identify commits directly/)
  f.row.head_sha = head
  f.manifest.cases.push({ ...f.row, case_id: 'duplicate' })
  save(f.manifestFile, f.manifest)
  assert.match(f.run('freeze', { ok: false }).stderr, /Duplicate/)
  f.manifest.cases.pop()
  save(f.manifestFile, f.manifest)
  const output = join(f.repo, 'private.json')
  assert.match(f.run('freeze', { out: output, ok: false }).stderr, /outside participant repositories/)
  assert.equal(existsSync(output), false)
  assert.equal(existsSync(f.lockFile), false)
})

test('a no-checkout repository with a disabled committed policy retains an uncompleted error case', t => {
  const f = fixture(t)
  const policy = { schema_version: '1', enabled: false, docs: { include: ['docs/**/*.md'] }, source: { include: ['src/**'] } }
  writeFileSync(join(f.repo, 'docs-maintenance.yaml'), JSON.stringify(policy) + '\n')
  f.git('add', 'docs-maintenance.yaml')
  f.git('commit', '-qm', 'Disable scanning')
  f.row.base_sha = f.row.head_sha = f.git('rev-parse', 'HEAD')
  const empty = join(f.scratch, 'no-checkout')
  execFileSync('git', ['clone', '-q', '--no-checkout', '--local', f.repo, empty], { stdio: 'pipe' })
  f.row.checkout = empty
  save(f.manifestFile, f.manifest)
  assert.deepEqual(readdirSync(empty), ['.git'])
  f.run('freeze')
  f.run('evaluate')
  const lock = load(f.lockFile), run = load(f.resultsFile)
  assert.deepEqual(run.cases.map(c => [c.case_id, c.report.status, c.report.completed]), [[f.row.case_id, 'error', false]])
  assert.deepEqual(run.cases[0].findings, [])
  assert.equal(scoreQuality({ lock, run }).overall.published_findings, 0)
  assert.deepEqual(readdirSync(empty), ['.git'])
})
