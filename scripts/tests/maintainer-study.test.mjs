import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const tool = fileURLToPath(new URL('../maintainer-study.py', import.meta.url))
const core = ['sign_in', 'select_repository', 'explain_permissions_cost', 'assess', 'interpret_evidence']
const revision = 'a'.repeat(40)
function run(...args) {
  return spawnSync('python3', [tool, ...args], { encoding: 'utf8' })
}
function create(t, kind, ...options) {
  const root = mkdtempSync(join(tmpdir(), 'maintainer-study-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const directory = join(root, 'scorecard')
  const init = run('init', directory, '--revision', revision, '--deployment', 'staging', '--evidence', kind, ...options)
  assert.equal(init.status, 0, init.stderr)
  const add = (table, cells) => appendFileSync(join(directory, table + '.csv'), cells.join(',') + '\n')
  const summary = () => {
    const scored = run('summarize', directory)
    assert.equal(scored.status, 0, scored.stderr)
    return JSON.parse(scored.stdout)
  }
  return { directory, add, summary }
}

test('an empty human operator kit credits zero participants and produces no rate', t => {
  const { summary } = create(t, 'human')
  const report = summary()
  assert.equal(report.readiness, 'pending')
  assert.equal(report.started, 0)
  assert.equal(report.wilson_95, null)
  assert.equal(report.time_to_unaided_assessment.wall_s.median_s, null)
})

test('synthetic operator records keep assistance, abandonment, accessibility and waits separate', t => {
  const { directory, add, summary } = create(t, 'synthetic')
  add('issues', ['I001', 'access_error', 'critical', 'open', '', ''])
  add('sessions', ['S01', 'waiting', 'yes', 'yes', 'screen_reader', 'administrator', 600, 300, 70, 80])
  const pending = summary()
  assert.equal(pending.started, 1)
  assert.equal(pending.closed, 0)
  assert.equal(pending.readiness, 'synthetic_only')
  assert.equal(pending.observed_unaided_fraction, null)
  assert.equal(pending.unresolved_critical, 1)

  const sessions = join(directory, 'sessions.csv')
  writeFileSync(sessions, readFileSync(sessions, 'utf8').replace('S01,waiting', 'S01,completed').replace(',administrator,', ',,'))
  for (let i = 1; i <= 10; i++) {
    const id = 'S' + String(i).padStart(2, '0')
    if (i > 1) add('sessions', [id, i === 10 ? 'abandoned' : 'completed',
      i === 2 ? 'yes' : 'no', i === 2 ? 'yes' : 'no', i === 2 ? 'keyboard' : 'pointer',
      i === 10 ? 'participant' : '', 600, 300, 70, 80])
    for (const task of core) {
      const result = i === 10 ? 'unreached' : i === 9 && task === 'assess' ? 'assisted' : 'unaided'
      add('tasks', [id, task, result, result === 'assisted' ? 'yes' : 'no', result === 'unreached' ? '' : 15, ''])
    }
    if (i <= 2) {
      add('tasks', [id, 'access_navigation', 'unaided', 'no', 15, ''])
      add('tasks', [id, 'access_error', i === 1 ? 'failed' : 'assisted', 'yes', 20, i === 1 ? 'I001' : ''])
    }
  }
  const observed = summary()
  assert.equal(observed.unaided_first_assessments, 8)
  assert.equal(observed.assisted_core_attempts, 1)
  assert.equal(observed.states.abandoned, 1)
  assert.equal(observed.observed_unaided_fraction, 0.8)
  assert.deepEqual(observed.wilson_95, [0.49, 0.943])
  assert.deepEqual(observed.access_core_and_error, { keyboard: 1, screen_reader: 1 })
  assert.deepEqual(observed.time_to_unaided_assessment.interaction_s, { n: 8, median_s: 150 })
  assert.equal(observed.closed_session_time.wall_s.n, 10)
  assert.deepEqual(observed.outstanding, ['unresolved_critical_defects'])
  const issues = join(directory, 'issues.csv')
  writeFileSync(issues, readFileSync(issues, 'utf8').replace('critical,open,,', 'critical,retested,' + revision + ',R001'))
  const cleared = summary()
  assert.deepEqual(cleared.outstanding, [])
  assert.equal(cleared.readiness, 'synthetic_only')
  add('sessions', ['P02', 'completed', 'yes', 'yes', 'keyboard', '', 100, 0, 0, 0])
  const mixed = run('summarize', directory)
  assert.equal(mixed.status, 2)
  assert.match(mixed.stderr, /mixed-evidence/)
})


test('hosted AI follow-up does not change the original first-assessment denominator or blockers', t => {
  const { add, summary } = create(t, 'synthetic', '--hosted-ai')
  add('sessions', ['S01', 'completed', 'yes', 'yes', 'screen_reader', '', 600, 0, 0, 80])
  for (const task of core) add('tasks', ['S01', task, 'unaided', 'no', 15, ''])
  const baseline = summary()
  assert.equal(baseline.hosted_ai_follow_up.participants_with_all_outcomes, 0)
  assert.equal(baseline.unaided_first_assessments, 1)

  add('issues', ['I001', 'ai_evidence', 'critical', 'open', '', ''])
  add('tasks', ['S01', 'ai_preview', 'unaided', 'no', 25, ''])
  add('tasks', ['S01', 'ai_run', 'assisted', 'yes', 30, ''])
  add('tasks', ['S01', 'ai_evidence', 'failed', 'no', 20, 'I001'])
  add('tasks', ['S01', 'ai_proposal', 'unreached', 'no', '', ''])
  const report = summary()
  const { hosted_ai_follow_up: followUp, ...primary } = report
  const { hosted_ai_follow_up: initial, ...initialPrimary } = baseline
  assert.equal(initial.unresolved_critical, 0)
  assert.deepEqual(primary, initialPrimary)
  assert.equal(followUp.participants_with_all_outcomes, 1)
  assert.equal(followUp.participants_with_all_tasks_unaided, 0)
  assert.equal(followUp.unresolved_critical, 1)
  assert.deepEqual(followUp.tasks.ai_run, { results: { assisted: 1 }, n: 1, median_s: 30 })
})
