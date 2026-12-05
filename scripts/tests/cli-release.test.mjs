import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
test(
  'standalone release reproduces and runs Git, worktree and stdio checks outside the workspace',
  { timeout: 30000 },
  async (t) => {
    const scratch = mkdtempSync(join(tmpdir(), 'doc-maintain-distribution-'))
    t.after(() => rmSync(scratch, { force: true, recursive: true }))
    const run = (cmd, args, env = process.env) =>
      execFileSync(cmd, args, { cwd: scratch, env, encoding: 'utf8', timeout: 20000 })
    const build = (suffix) => {
      const out = join(scratch, suffix)
      run('python3', [join(root, 'scripts/build-cli-release.py'), '--out', out])
      const { version } = JSON.parse(readFileSync(join(root, 'packages/cli/package.json'), 'utf8'))
      assert.match(version, /^\d+\.\d+\.\d+$/)
      const archive = 'doc-maintain-' + version + '-node24.tar.gz'
      const bytes = readFileSync(join(out, archive))
      const hash = createHash('sha256').update(bytes).digest('hex')
      assert.equal(readFileSync(join(out, archive + '.sha256'), 'utf8'), hash + '  ' + archive + '\n')
      return { hash, path: join(out, archive) }
    }
    const first = build('first')
    assert.equal(build('second').hash, first.hash)
    run('tar', ['-xzf', first.path])
    const directory = join(scratch, basename(first.path, '.tar.gz'))
    const entry = join(directory, 'doc-maintain.mjs')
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
  },
)
