import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const { parse } = createRequire(new URL('../../packages/engine/package.json', import.meta.url))('yaml')

function verifyWorkflow(scratch, project, workflow, action, expected) {
  const git = (...args) => execFileSync('git', ['-C', project, ...args], { encoding: 'utf8' }).trimEnd()
  const head = git('rev-parse', 'HEAD')
  git('checkout', '-qb', 'target', 'HEAD^')
  mkdirSync(join(project, '.github/workflows'), { recursive: true })
  writeFileSync(join(project, '.github/workflows/documentation.yml'), workflow)
  writeFileSync(join(project, 'docs-maintenance.yaml'), JSON.stringify({
    schema_version: '1', docs: { include: ['docs/**/*.md'] }, source: { include: ['src/**'] },
    quality_gates: { mode: 'required', scope: 'new_drift', baseline: { strategy: 'merge_base' },
      fail_on_severity: ['high'], checks: { public_api_docs: true }, minimum_coverage: 1, on_incomplete: 'fail' },
  }))
  git('add', '.')
  git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', '-c', 'user.name=Reader',
    '-c', 'user.email=reader@example.invalid', 'commit', '-qm', 'Install the workflow and require API documentation')
  const target = git('rev-parse', 'HEAD')
  const runner = join(scratch, 'workflow-run')
  mkdirSync(runner)
  const event = join(runner, 'event.json')
  writeFileSync(event, JSON.stringify({ pull_request: { base: { sha: target }, head: { sha: head } } }))
  const result = spawnSync(process.execPath, [join(root, action, 'run.mjs')], {
    cwd: project, encoding: 'utf8',
    env: { ...process.env, GITHUB_WORKSPACE: project, GITHUB_EVENT_PATH: event, GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_OUTPUT: join(runner, 'outputs'), GITHUB_STEP_SUMMARY: join(runner, 'summary'), RUNNER_TEMP: runner,
      CHECK_BASE: '', CHECK_HEAD: '', CHECK_REPOSITORY_PATH: '.' },
  })
  assert.equal(result.status, 1, result.stderr || result.stdout)
  const stats = JSON.parse(result.stdout)
  assert.equal(stats.status, 'fail')
  assert.equal(stats.policy_sha, target)
  assert.equal(stats.policy_file, 'docs-maintenance.yaml')
  assert.equal(stats.base_sha, expected.base_sha)
  assert.equal(stats.head_sha, head)
  assert.equal(stats.finding_count, 1)
}

test(
  'standalone release reproduces and runs Git, worktree and stdio checks outside the workspace',
  { timeout: 30000 },
  async (t) => {
    const scratch = mkdtempSync(join(tmpdir(), 'doc-maintain-distribution-'))
    t.after(() => rmSync(scratch, { force: true, recursive: true }))
    const run = (cmd, args, env = process.env) =>
      execFileSync(cmd, args, { cwd: scratch, env, encoding: 'utf8', timeout: 20000 })
    const revision = run('git', ['-C', root, 'rev-parse', 'HEAD']).trim()
    const origin = run('git', ['-C', root, 'remote', 'get-url', 'origin']).trim()
    const repository = new URL(origin.replace(/^git@github\.com:/, 'https://github.com/')).pathname.slice(1).replace(/\.git$/, '')
    const build = (suffix, source = []) => {
      const out = join(scratch, suffix)
      run('python3', [join(root, 'scripts/build-cli-release.py'), '--out', out, ...source])
      const { version } = JSON.parse(readFileSync(join(root, 'packages/cli/package.json'), 'utf8'))
      assert.match(version, /^\d+\.\d+\.\d+$/)
      const archive = 'doc-maintain-' + version + '-node24.tar.gz'
      const bytes = readFileSync(join(out, archive))
      const hash = createHash('sha256').update(bytes).digest('hex')
      assert.equal(readFileSync(join(out, archive + '.sha256'), 'utf8'), hash + '  ' + archive + '\n')
      return { hash, path: join(out, archive), workflow: readFileSync(join(out, 'documentation-check.yml'), 'utf8') }
    }
    const first = build('first')
    const second = build('second', ['--action-source', repository + '@' + revision])
    assert.equal(second.hash, first.hash)
    assert.equal(second.workflow, first.workflow)
    run('tar', ['-xzf', first.path])
    const directory = join(scratch, basename(first.path, '.tar.gz'))
    assert.equal(readFileSync(join(directory, 'documentation-check.yml'), 'utf8'), first.workflow)
    assert.match(readFileSync(join(directory, 'reference/apps/web/handbook/local-provider.md'), 'utf8'), /provider review/)
    const action = 'actions/documentation-check'
    const uses = repository + '/' + action + '@' + revision
    run('git', ['-C', root, 'cat-file', '-e', revision + ':' + action + '/action.yml'])
    assert.deepEqual(parse(first.workflow), {
      name: 'Documentation', on: 'pull_request', permissions: { contents: 'read' },
      jobs: { documentation: { name: 'docbot / deterministic', 'runs-on': 'ubuntu-latest', steps: [
        { uses: 'actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803', with: { 'fetch-depth': 0, 'persist-credentials': false } },
        { id: 'docs', uses },
      ] } },
    })
    for (const ref of ['main', '0'.repeat(40), revision.slice(0, 7)]) {
      const invalid = spawnSync('python3', [join(root, 'scripts/build-cli-release.py'), '--out', scratch,
        '--action-source', repository + '@' + ref], { encoding: 'utf8' })
      assert.equal(invalid.status, 2)
      assert.match(invalid.stderr, /full-40-character-SHA/)
    }
    const otherRevision = revision === '1'.repeat(40) ? '2'.repeat(40) : '1'.repeat(40)
    const mismatched = spawnSync('python3', [join(root, 'scripts/build-cli-release.py'), '--out', scratch,
      '--action-source', repository + '@' + otherRevision], { encoding: 'utf8' })
    assert.equal(mismatched.status, 2)
    assert.match(mismatched.stderr, /must match the Git checkout/)
    const entry = join(directory, 'doc-maintain.mjs')
    assert.ok(readFileSync(join(directory, 'reference/apps/web/handbook/codex.md'), 'utf8').includes('node "$KNOWLEDGE_DOC_CLI" codex login'))
    assert.match(run(process.execPath, [entry, '--help']), /codex login\|status\|logout\|review/)
    assert.ok(
      readFileSync(join(directory, 'THIRD-PARTY-NOTICES.txt'), 'utf8').includes(
        '@modelcontextprotocol/server',
      ),
    )
    const project = join(scratch, 'fixture')
    execFileSync(join(root, 'fixtures/drift/create-repository.sh'), [project], { cwd: scratch })
    const expected = JSON.parse(readFileSync(join(root, 'fixtures/drift/report.json'), 'utf8')).report
    const gitOnly = join(scratch, 'git-only')
    mkdirSync(gitOnly)
    symlinkSync(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), join(gitOnly, 'git'))
    const check = (head, env) =>
      JSON.parse(
        run(
          process.execPath,
          [entry, 'check', '--root', project, '--base', 'HEAD^', '--head', head, '--format', 'json'],
          env,
        ),
      )
    assert.deepEqual(check('HEAD', { PATH: gitOnly }), expected)
    assert.equal(check('worktree').finding_ids.length, 1)
    const policy = JSON.parse(
      run(process.execPath, [
        entry,
        'config',
        'validate',
        '--root',
        project,
        '--head',
        'HEAD',
        '--format',
        'json',
      ]),
    )
    assert.equal(policy.config.schema_version, '1')
    assert.match(policy.policy_digest, /^[a-f0-9]{64}$/)
    const server = spawn(process.execPath, [entry, 'mcp', 'serve', '--root', project, '--project', 'local'], {
      cwd: scratch,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    t.after(() => server.kill())
    const output = createInterface({ input: server.stdout })[Symbol.asyncIterator]()
    let id = 0
    const request = async (method, params) => {
      server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
      const line = await output.next()
      assert.ok(!line.done, 'MCP closed its output')
      const response = JSON.parse(line.value)
      assert.equal(response.error, undefined)
      return response.result
    }
    const session = await request('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'release-check', version: '1' },
    })
    assert.equal(session.serverInfo.name, 'doc-maintain')
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
    const { tools } = await request('tools/list', {})
    assert.ok(tools.some((tool) => tool.name === 'doc_check'))
    assert.ok(!tools.some((tool) => tool.name === 'doc_apply'))
    const evaluation = await request('tools/call', {
      name: 'doc_check',
      arguments: { project_id: 'local', base: 'HEAD^', head: 'HEAD' },
    })
    assert.deepEqual(evaluation.structuredContent, expected)
    verifyWorkflow(scratch, project, first.workflow, action, expected)
  },
)
