import { appendFileSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const actionDir = dirname(fileURLToPath(import.meta.url))
const checkerRoot = realpathSync(resolve(actionDir, '../..'))
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const labels = new Map([
  ['api.signature', 'Public signatures'],
  ['openapi.operation', 'OpenAPI operations'],
  ['graphql.field', 'GraphQL fields'],
  ['manifest.script', 'Package scripts'],
  ['cli.option', 'Command-line options'],
  ['links.missing', 'Missing local links'],
  ['policy.protected', 'Protected documents'],
  ['policy.generated', 'Generated documents'],
])
const severities = ['critical', 'high', 'medium', 'low']

function contains(parent, child) {
  const path = relative(parent, child)
  return path === '' || (path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path))
}

function checkout(env) {
  const workspace = realpathSync(env.GITHUB_WORKSPACE)
  const path = realpathSync(resolve(workspace, env.CHECK_REPOSITORY_PATH || '.'))
  if (!contains(workspace, path) || contains(checkerRoot, workspace) || contains(workspace, checkerRoot))
    throw new Error('layout')
  return path
}

function commits(env) {
  if (env.GITHUB_EVENT_NAME === 'pull_request_target') throw new Error('privileged-event')
  let base = env.CHECK_BASE, head = env.CHECK_HEAD
  const isPR = env.GITHUB_EVENT_NAME === 'pull_request'
  if (!base || !head) {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'))
    if (isPR) {
      base ||= event.pull_request?.base?.sha
      head ||= event.pull_request?.head?.sha
    } else if (env.GITHUB_EVENT_NAME === 'push') {
      base ||= event.before
      head ||= event.after
    } else if (env.GITHUB_EVENT_NAME === 'merge_group') {
      base ||= event.merge_group?.base_sha
      head ||= event.merge_group?.head_sha
    }
  }
  if (![base, head].every(value => typeof value === 'string' && oid.test(value) && !/^0+$/.test(value)))
    throw new Error('revisions')
  return { base, head, exactBase: !isPR }
}

function summarize(report, findings, policySha, policyPath, code, diagnostic) {
  const coverage = report.coverage
  const groups = new Map()
  const severity = Object.fromEntries(severities.map(key => [key, 0]))
  for (const finding of findings) {
    const label = labels.get(finding.rule_id) ?? 'Other documentation rules'
    groups.set(label, (groups.get(label) ?? 0) + 1)
    if (severities.includes(finding.severity)) severity[finding.severity]++
  }
  return {
    status: report.status,
    exit_code: code,
    finding_count: findings.length,
    completed: report.completed,
    base_sha: report.base_sha,
    head_sha: report.head_sha,
    policy_sha: policySha,
    policy_digest: report.policy_digest,
    policy_file: policyPath,
    scopes_completed: coverage?.required_scopes_completed ?? 0,
    scopes_total: coverage?.required_scopes_total ?? 0,
    limitations: coverage?.limitations.length ?? 0,
    findings_by_rule: Object.fromEntries([...groups].sort()),
    severity,
    ...(diagnostic ? { diagnostic } : {}),
  }
}

function jobSummary(result) {
  const lines = ['## Repository documentation', '', '**Gate:** ' + result.status +
    ' · **Findings:** ' + result.finding_count + ' · **Scopes checked:** ' +
    result.scopes_completed + '/' + result.scopes_total, '']
  if (result.base_sha && result.head_sha && result.policy_sha)
    lines.push('Compared `' + result.base_sha.slice(0,12) + '` to `' + result.head_sha.slice(0,12) +
      '` using policy from `' + result.policy_sha.slice(0,12) + '`.', '')
  if (result.policy_digest)
    lines.push('Policy: ' + (result.policy_file ? '`' + result.policy_file + '`' : 'built-in defaults') +
      ' · Digest: `' + result.policy_digest + '`.', '')
  if (result.diagnostic) lines.push(result.diagnostic, '')
  if (result.finding_count) {
    lines.push('| Rule | Findings |', '| --- | ---: |')
    for (const [label,count] of Object.entries(result.findings_by_rule)) lines.push('| ' + label + ' | ' + count + ' |')
    lines.push('', 'Severity counts: ' + severities.filter(key => result.severity[key])
      .map(key => result.severity[key] + ' ' + key).join(', ') + '.', '')
  }
  if (!result.completed && result.status !== 'error')
    lines.push('Coverage is incomplete. Inspect the limitations in the runner-local report.', '')
  return lines.join('\n') + '\n'
}

async function run(env) {
  const { evaluate, errorReport, exitCode } = await import('../../packages/engine/src/index.ts')
  const { capture, resolveCommit } = await import('../../packages/cli/src/local.ts')
  let report = errorReport(), findings = [], diagnostic, policySha = null, policyPath = null
  try {
    const root = checkout(env)
    const range = commits(env)
    if (resolveCommit(root,range.base) !== range.base || resolveCommit(root,range.head) !== range.head)
      throw new Error('revisions')
    policySha = range.base
    const input = capture(root, range.base, range.head, {policyRef:range.base, exactBase:range.exactBase})
    const assessment = await evaluate(input)
    policyPath = input.policyPath
    report = assessment.report
    findings = assessment.findings
  } catch (error) {
    diagnostic = error.message === 'privileged-event'
      ? 'Use the pull_request event in a read-only job.'
      : error.message === 'revisions'
        ? 'Supply full base and head commit SHAs. A new or deleted branch has no complete push range.'
        : 'Check the repository policy and fetch the required commit history, including the pull request merge base.'
  }
  const code = exitCode[report.status]
  const result = summarize(report, findings, policySha, policyPath, code, diagnostic)
  const directory = mkdtempSync(join(env.RUNNER_TEMP, 'doc-maintain-'))
  const path = join(directory, 'report.json')
  writeFileSync(path, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  appendFileSync(env.GITHUB_OUTPUT, [
    'report=' + path,
    'status=' + result.status,
    'exit-code=' + code,
    'finding-count=' + findings.length,
    'policy-digest=' + (report.policy_digest ?? ''),
    '',
  ].join('\n'))
  appendFileSync(env.GITHUB_STEP_SUMMARY, jobSummary(result))
  process.stdout.write(JSON.stringify(result) + '\n')
  process.exitCode = code
}

if (process.argv[2] === '--verify-layout') {
  try { checkout(process.env) } catch {
    process.stderr.write('Check out the analysis target separately from the pinned checker.\n')
    process.exitCode = 2
  }
} else {
  await run(process.env)
}
