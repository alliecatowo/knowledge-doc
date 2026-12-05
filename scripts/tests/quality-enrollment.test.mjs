import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('history enrollment is deterministic and blank forms preserve the blind review boundary', t => {
  const directory = mkdtempSync(join(tmpdir(), 'knowledge-doc-enrollment-'))
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const repo = join(directory, 'project')
  mkdirSync(repo)
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-C', repo, ...args],
  {encoding:'utf8'}).trim()
  git('init', '-q', '--template=')
  for (const [index, paths] of [['example.js'], ['README.md','example.js'], ['example.js'], ['README.md']].entries()) {
    for (const path of paths) writeFileSync(join(repo, path), '// synthetic change ' + index + '\n')
    git('add', '.')
    git('commit', '-qm', 'Fixture commit ' + index)
  }
  const sources = join(directory, 'sources.json')
  writeFileSync(sources, JSON.stringify([{family_id:'family-a', role:'rehearsal', checkout:'project',
    repository:'example/fixture', tip:git('rev-parse','HEAD')}]))
  const sample = out => spawnSync('python3', ['scripts/enroll-quality-history.py', '--sources', sources,
    '--role', 'rehearsal', '--seed', 'predeclared', '--window', '4', '--per-family','3','--out',out],
  {encoding:'utf8'})
  const manifest = join(directory, 'first.json')
  const second = join(directory, 'second.json')
  assert.equal(sample(manifest).status, 0)
  assert.equal(sample(second).status, 0)
  assert.equal(readFileSync(manifest,'utf8'),readFileSync(second,'utf8'))
  assert.notEqual(sample(manifest).status, 0)
  const rows = JSON.parse(readFileSync(manifest)).cases
  assert.equal(new Set(rows.map(row => row.head_sha)).size, 3)
  assert.ok(rows.every(row => row.drift_class === 'unclassified' && !('sample_class' in row)))
  const lock = join(directory,'lock.json'), truth = join(directory,'truth.json'), results = join(directory,'results.json')
  const run = (...args) => spawnSync(process.execPath, args, {encoding:'utf8'})
  assert.equal(run('scripts/quality-trial.mjs', 'freeze', '--manifest', manifest, '--out', lock).status, 0)
  assert.equal(run('scripts/quality-review-forms.mjs','truth','--lock',lock,'--sources',sources,'--out',truth).status, 0)
  assert.equal(statSync(truth).mode & 0o777, 0o600)
  const form = JSON.parse(readFileSync(truth))
  assert.ok(form.cases.every(row => row.sample_class === null && row.prelabel.human === null &&
    row.review_context.compare_url.startsWith('https://github.com/example/fixture/compare/') && !('findings' in row)))
  assert.notEqual(run('scripts/quality-trial.mjs','evaluate','--manifest',manifest,'--lock',lock,'--truth',truth,'--out',results).status,0)
  // These attestation values exist only to exercise the non-commercial rehearsal path.
  for (const row of form.cases) {
    row.sample_class = 'control'
    row.prelabel = {reviewer_id:'test-only', human:true, independent:true, disputed:false}
  }
  writeFileSync(truth, JSON.stringify(form))
  assert.equal(run('scripts/quality-trial.mjs','evaluate','--manifest',manifest,'--lock',lock,'--truth',truth,'--out',results).status,0)
  const review = join(directory,'review.json')
  assert.equal(run('scripts/quality-review-forms.mjs','review','--lock',lock,'--run',results,'--truth',truth,'--out',review).status,0)
  const draft = JSON.parse(readFileSync(review))
  assert.deepEqual(draft.cases.map(row=>row.case_id), form.cases.map(row=>row.case_id))
  assert.ok(draft.cases.every(row=>row.judgment.independent === null))
  assert.equal(draft.run_digest, JSON.parse(readFileSync(results)).run_digest)
})
