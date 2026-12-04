import { readFileSync, readdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { parseArgs } from 'node:util'
import { cf } from './lib/deploy.mjs'

const { values } = parseArgs({ options: { config: { type: 'string' }, remote: { type: 'boolean' } } })
if (!values.config)
  throw new Error('Pass --config path/to/wrangler.json. Add --remote for read-only deployment checks.')
const file = resolve(values.config)
const config = JSON.parse(readFileSync(file, 'utf8')),
  vars = config.vars ?? {}
const checks = []
function record(label, passes, remedy) {
  checks.push({ check: label, ok: Boolean(passes), ...(!passes && { action: remedy }) })
}
const db = config.d1_databases?.find((d) => d.binding === 'DB')
const bucket = config.r2_buckets?.find((b) => b.binding === 'ARTIFACTS')
const queue = config.queues?.producers?.find((q) => q.binding === 'JOBS')
const origin = vars.APP_ORIGIN && new URL(vars.APP_ORIGIN)
record(
  'HTTPS application origin',
  origin?.protocol === 'https:' && origin.origin === vars.APP_ORIGIN,
  'Set APP_ORIGIN to the HTTPS origin without a trailing slash.',
)
record(
  'Deployment identity',
  ['hosted', 'selfhost'].includes(vars.DEPLOYMENT_MODE) && vars.DEPLOYMENT_NAMESPACE,
  'Set DEPLOYMENT_MODE and a deployment-specific DEPLOYMENT_NAMESPACE.',
)
record(
  'Database binding',
  db?.database_id && db.migrations_dir,
  'Bind DB to a provisioned D1 database and set its migrations directory.',
)
record('Artifact storage', bucket?.bucket_name, 'Bind ARTIFACTS to a private R2 bucket.')
record(
  'Background jobs',
  queue && config.queues?.consumers?.some((c) => c.queue === queue.queue) && config.triggers?.crons?.length,
  'Bind JOBS to the consumer queue and configure a maintenance cron.',
)
record(
  'Static assets',
  config.assets?.binding === 'ASSETS' && config.assets?.directory,
  'Configure the ASSETS output directory and build the web application.',
)
if (values.remote && checks.every((c) => c.ok)) {
  const names = JSON.parse(cf(['secret', 'list', '-c', file], { quiet: true })).map((s) => s.name)
  for (const name of [
    'AUTH_SECRET',
    'GITHUB_APP_ID',
    'GITHUB_APP_SLUG',
    'GITHUB_CLIENT_ID',
    'GITHUB_CLIENT_SECRET',
    'GITHUB_APP_PRIVATE_KEY',
    'GITHUB_WEBHOOK_SECRET',
  ]) {
    record(
      'Worker binding ' + name,
      names.includes(name),
      name === 'AUTH_SECRET'
        ? 'Set a unique cryptographically random Worker authentication secret.'
        : 'Register or restore the intended GitHub App for this deployment.',
    )
  }
  const migrationDir = resolve(dirname(file), db.migrations_dir)
  const required = readdirSync(migrationDir)
    .filter((n) => n.endsWith('.sql'))
    .sort()
  const rows = JSON.parse(
    cf(
      [
        'd1',
        'execute',
        'DB',
        '--remote',
        '-c',
        file,
        '--command',
        'SELECT name FROM d1_migrations ORDER BY name',
        '--json',
      ],
      { quiet: true },
    ),
  )
  const applied = new Set(rows[0].results.map((r) => r.name))
  const missing = required.filter((m) => !applied.has(m))
  record(
    'Database migrations',
    required.length > 0 && !missing.length,
    'Apply missing migrations: ' + missing.join(', '),
  )
  const health = await fetch(new URL('/api/health', origin), { signal: AbortSignal.timeout(10000) })
  record(
    'Worker health',
    health.ok && (await health.json()).status === 'ok',
    'Check the Worker route, deployed version, and origin.',
  )
  const session = await fetch(new URL('/api/v1/workspaces', origin), { signal: AbortSignal.timeout(10000) })
  record(
    'Private workspace boundary',
    session.status === 401,
    'Check authentication middleware and Worker-first API routing.',
  )
  const billing = await (
    await fetch(new URL('/api/v1/catalog', origin), { signal: AbortSignal.timeout(10000) })
  ).json()
  checks.push({ check: 'Current checkout availability', mode: billing.mode, open: billing.checkout_enabled })
}
console.log(JSON.stringify({ deployment: config.name, remote: !!values.remote, checks }, null, 2))
if (checks.some((c) => c.ok === false)) process.exitCode = 1
