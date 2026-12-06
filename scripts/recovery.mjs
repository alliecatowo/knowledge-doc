import { createHash } from 'node:crypto'
import { chmodSync, createReadStream, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync, backup } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'

// Each query exports authorization identifiers and revisions only. A missing row denies recovery.
const authority = {
  workspaces: "SELECT id,status FROM workspace WHERE status IN ('active','paused') AND id NOT IN (SELECT workspace_id FROM deletion_tombstone) ORDER BY id",
  tombstones: 'SELECT workspace_id,requested_at,purged_at FROM deletion_tombstone ORDER BY workspace_id',
  installations: "SELECT id,workspace_id,account_id FROM installation WHERE state='active' ORDER BY id",
  repositories: "SELECT id,workspace_id,installation_id,github_repo_id,generation FROM repository WHERE state IN ('active','preview','paused') ORDER BY id",
  members: "SELECT workspace_id,user_id,role FROM membership WHERE status='active' ORDER BY workspace_id,user_id",
  grants: 'SELECT workspace_id,repository_id,user_id,role FROM repo_grant ORDER BY workspace_id,repository_id,user_id',
  keys: "SELECT id,workspace_id,revision,state FROM inference_credential WHERE state IN ('pending','verified') ORDER BY id",
}

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')

const knownTables = new Set((
  'user session account verification workspace membership installation_flow installation repository repo_grant ' +
  'run proposal webhook_receipt job audit data_job deletion_tombstone billing_customer billing_projection ' +
  'checkout_attempt stripe_receipt invitation finding_decision spend_limit usage_reservation creation_request ' +
  'github_feedback inference_credential inference_grant inference_consent inference_effect ' +
  'hosted_review hosted_finding_disposition reader_credential scheduled_review_grant repository_review_defaults pages_publication managed_site marketplace_delivery marketplace_account ' +
  'd1_migrations _cf_KV _cf_METADATA sqlite_sequence sqlite_stat1 sqlite_stat4'
).split(' '))

const triggerName = 'erase_review_page_with_findings'
const migrationCutoff = '0029_managed_site.sql'
const triggerDigest = 'a370929632295480a083aa286b9da26327cb385a5a8e1dfb556a294e41c76a32'
let reviewedObjects

function recoverySchema() {
  if (reviewedObjects) return reviewedObjects
  const reference = new DatabaseSync(':memory:')
  const indexes = new Set()
  try {
    // Include historical index definitions for supported older backups. New migrations
    // need an explicit recovery review before they can add executable schema objects.
    const directory = new URL('../apps/api/migrations/', import.meta.url)
    const migrations = readdirSync(directory).filter(name => name.endsWith('.sql') && name <= migrationCutoff).sort()
    for (const name of migrations) {
      reference.exec(readFileSync(new URL(name, directory), 'utf8'))
      for (const row of reference.prepare("SELECT name,tbl_name,sql FROM sqlite_schema WHERE type='index' AND sql IS NOT NULL").all())
        indexes.add(JSON.stringify([row.name,row.tbl_name,row.sql]))
    }
    const trigger = reference.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name=? AND tbl_name='hosted_review'").get(triggerName)?.sql
    if (!trigger || sha(trigger) !== triggerDigest) throw Error('The reviewed page retention migration has changed.')
    reviewedObjects = {indexes, trigger}
    return reviewedObjects
  } finally { reference.close() }
}

function checkSchema(db) {
  const {indexes, trigger} = recoverySchema()
  const objects = db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema').all()
  let hasTrigger = false
  for (const row of objects) {
    if (row.type==='table' && knownTables.has(row.name) && !/^CREATE VIRTUAL TABLE\b/i.test(row.sql)) continue
    if (row.type==='index' && knownTables.has(row.tbl_name)) {
      const prefix = 'sqlite_autoindex_'+row.tbl_name+'_'
      if (row.sql===null && row.name.startsWith(prefix) && /^[1-9]\d*$/.test(row.name.slice(prefix.length))) continue
      if (indexes.has(JSON.stringify([row.name,row.tbl_name,row.sql]))) continue
    }
    if (row.type==='trigger' && row.name===triggerName && row.tbl_name==='hosted_review' && row.sql===trigger) {
      hasTrigger = true
      continue
    }
    throw Error('Unreviewed database objects require a recovery schema review.')
  }
  const columns = db.prepare("SELECT name FROM pragma_table_info('hosted_review') WHERE name IN ('page_path','page_patch_allowed')").all()
  if (columns.length === 1 || (hasTrigger && columns.length !== 2)) throw Error('Incomplete page retention data requires a recovery schema review.')
  return columns.length === 2 && !hasTrigger
}

async function fileDigest(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

function checkpoint(value) {
  const time = Date.parse(required(value, 'an explicit ISO 8601 UTC recovery checkpoint'))
  if (!Number.isFinite(time) || !value.endsWith('Z') || time > Date.now()) {
    throw Error('The recovery checkpoint must be a UTC timestamp at or before the present.')
  }
  return time
}

function required(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw Error('Supply ' + label + '.')
  return value
}

function readDatabase(file) {
  const db = new DatabaseSync(required(file, 'a local SQLite file'), { readOnly: true })
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
  return db
}

export function capture({ source, manifest, environment, through }) {
  required(environment, 'the deployment identifier')
  required(manifest, 'a new manifest path')
  checkpoint(through)
  const db = readDatabase(source)
  try {
    db.exec('BEGIN')
    checkSchema(db)
    const rows = {}
    for (const [name, query] of Object.entries(authority)) rows[name] = db.prepare(query).all()
    const registry = { version: 1, environment, through, capturedAt: new Date().toISOString(), rows }
    db.exec('COMMIT')
    const bytes = Buffer.from(JSON.stringify(registry) + '\n')
    writeFileSync(manifest, bytes, { flag: 'wx', mode: 0o600 })
    return { environment, through, capturedAt: registry.capturedAt, sha256: sha(bytes) }
  } finally {
    db.close()
  }
}

function readRegistry({ manifest, sha256, environment, after }) {
  const bytes = readFileSync(required(manifest, 'the independent manifest'))
  if (!/^[a-f0-9]{64}$/.test(sha256 ?? '') || sha(bytes) !== sha256) {
    throw Error('The manifest does not match the trusted SHA-256 receipt.')
  }
  const registry = JSON.parse(bytes)
  if (registry.version !== 1 || registry.environment !== required(environment, 'the deployment identifier')) {
    throw Error('The manifest version or deployment identifier does not match.')
  }
  const minimum = checkpoint(after)
  const through = checkpoint(registry.through)
  if (through < minimum || checkpoint(registry.capturedAt) < through) {
    throw Error('The manifest does not cover the supplied recovery cutoff.')
  }
  for (const table of Object.keys(authority)) {
    if (!Array.isArray(registry.rows?.[table])) throw Error('Incomplete recovery manifest.')
  }
  return registry
}

function restrictRows(db, table, records, columns) {
  // Indexed TEMP tables make the intersection linear for large tenant sets.
  db.exec('DROP TABLE IF EXISTS temp.authority_rows')
  db.exec('CREATE TEMP TABLE authority_rows (' + columns.map((col) => col + ' NOT NULL').join(',') +
    ', PRIMARY KEY (' + columns.join(',') + ')) WITHOUT ROWID')
  const insert = db.prepare('INSERT INTO authority_rows VALUES (' + columns.map(() => '?').join(',') + ')')
  for (const row of records) insert.run(...columns.map((column) => row[column]))
  const match = columns.map((column) => 'a.' + column + '=' + table + '.' + column).join(' AND ')
  db.exec('DELETE FROM ' + table + ' WHERE NOT EXISTS (SELECT 1 FROM authority_rows a WHERE ' + match + ')')
}

function applyRegistry(db, registry) {
  const rows = registry.rows
  db.exec('PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; BEGIN IMMEDIATE')
  try {
    // Validate the actual copy inside the write transaction before any cleanup can
    // fire a trigger. Some exports omit triggers even when the columns are present.
    if (checkSchema(db)) db.exec(recoverySchema().trigger)
    // Drop optional state on restore, including saved provider and indexing preferences.
    for (const table of ['marketplace_delivery', 'marketplace_account', 'repository_review_defaults', 'hosted_finding_disposition', 'managed_site']) {
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))
        db.exec('DELETE FROM ' + table)
    }
    // The output is paired with a fresh, empty artifacts bucket. Run/proposal/export identities
    // and every old queue ID must be retired before any installation could be reauthorized.
    db.exec(`
      DELETE FROM job;
      DELETE FROM scheduled_review_grant; DELETE FROM reader_credential; DELETE FROM hosted_review;
      DELETE FROM run; DELETE FROM data_job; DELETE FROM finding_decision;
      DELETE FROM invitation; DELETE FROM installation_flow; DELETE FROM creation_request;
      DELETE FROM session; DELETE FROM verification;
      DELETE FROM repository WHERE state IN ('deleting','revoked');
      UPDATE account SET accessToken=NULL,refreshToken=NULL,idToken=NULL,password=NULL,
        accessTokenExpiresAt=NULL,refreshTokenExpiresAt=NULL;
      DELETE FROM inference_consent; DELETE FROM inference_grant;
      UPDATE inference_effect SET state='uncertain',result=NULL WHERE state IN ('prepared','dispatched');
      UPDATE inference_effect SET result=NULL WHERE result IS NOT NULL;
      DELETE FROM checkout_attempt; DELETE FROM billing_projection;
      UPDATE billing_customer SET lease_until=0,lease_token=NULL,reconciled_at=0;
      DELETE FROM stripe_receipt WHERE completed_at IS NULL;
    `)
    const stamp = Date.parse(registry.capturedAt)
    const tombstone = db.prepare(`INSERT INTO deletion_tombstone(workspace_id,requested_at,purged_at) VALUES (?,?,?)
      ON CONFLICT(workspace_id) DO UPDATE SET requested_at=min(requested_at,excluded.requested_at),
        purged_at=coalesce(excluded.purged_at,purged_at)`)
    for (const item of rows.tombstones) tombstone.run(item.workspace_id, item.requested_at, item.purged_at)
    const allowed = new Set(rows.workspaces.map((row) => row.id))
    for (const item of db.prepare('SELECT id FROM workspace').all()) {
      if (!allowed.has(item.id)) tombstone.run(item.id, stamp, null)
    }
    db.exec('DELETE FROM workspace WHERE id IN (SELECT workspace_id FROM deletion_tombstone)')
    const pause = db.prepare("UPDATE workspace SET status='paused' WHERE id=?")
    for (const item of rows.workspaces) if (item.status === 'paused') pause.run(item.id)
    restrictRows(db, 'installation', rows.installations, ['id', 'workspace_id', 'account_id'])
    restrictRows(db, 'repository', rows.repositories, ['id', 'workspace_id', 'installation_id', 'github_repo_id', 'generation'])
    restrictRows(db, 'membership', rows.members, ['workspace_id', 'user_id', 'role'])
    restrictRows(db, 'repo_grant', rows.grants, ['workspace_id', 'repository_id', 'user_id', 'role'])
    restrictRows(db, 'inference_credential', rows.keys, ['id', 'workspace_id', 'revision', 'state'])
    db.exec(`
      DELETE FROM audit WHERE resource_id!=workspace_id
        AND NOT EXISTS (SELECT 1 FROM repository r WHERE r.workspace_id=audit.workspace_id AND r.id=audit.resource_id)
        AND NOT EXISTS (SELECT 1 FROM inference_credential k WHERE k.workspace_id=audit.workspace_id AND k.id=audit.resource_id);
      UPDATE repository SET state='paused',generation=generation+1,revision=revision+1,
        maintenance_enabled=0,review_enabled=0,approved_by=NULL,approved_at=NULL,
        approved_policy_digest=NULL,next_schedule_at=NULL;
      DROP TABLE temp.authority_rows;
    `)
    if (db.prepare('PRAGMA foreign_key_check').get()) throw Error('Restored relations failed verification.')
    const unsafe = db.prepare(`SELECT
      (SELECT count(*) FROM workspace JOIN deletion_tombstone ON workspace.id=deletion_tombstone.workspace_id)
      + (SELECT count(*) FROM job) + (SELECT count(*) FROM run) + (SELECT count(*) FROM proposal)
      + (SELECT count(*) FROM github_feedback) + (SELECT count(*) FROM data_job)
      + (SELECT count(*) FROM inference_consent) + (SELECT count(*) FROM session)
      + (SELECT count(*) FROM reader_credential) + (SELECT count(*) FROM hosted_review)
      + (SELECT count(*) FROM scheduled_review_grant)
      + (SELECT count(*) FROM inference_effect WHERE state IN ('prepared','dispatched'))
      + (SELECT count(*) FROM repository WHERE state!='paused' OR maintenance_enabled!=0 OR review_enabled!=0)
      AS total`).get()
    if (unsafe.total !== 0) throw Error('The quarantined copy still contains addressable effects.')
    db.exec('COMMIT; VACUUM')
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('SQLite integrity check failed.')
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

export async function restore(options) {
  const registry = readRegistry(options)
  const output = resolve(required(options.output, 'a new quarantine directory'))
  const src = readDatabase(options.backup)
  let quarantined = false
  try {
    // Only publish the named candidate after the private working copy has passed its checks.
    mkdirSync(output, { mode: 0o700 })
    quarantined = true
    const temp = mkdtempSync(join(output, '.working-'))
    try {
      const file = join(temp, 'candidate.sqlite')
      await backup(src, file)
      const db = new DatabaseSync(file)
      try { applyRegistry(db, registry) } finally { db.close() }
      chmodSync(file, 0o600)
      renameSync(file, join(output, 'candidate.sqlite'))
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
    mkdirSync(join(output, 'artifacts'), { mode: 0o700 })
    const receipt = {
      status: 'quarantined', environment: registry.environment, registrySha256: options.sha256,
      authorityThrough: registry.through, registryCapturedAt: registry.capturedAt, restoredAt: new Date().toISOString(),
      candidateSha256: await fileDigest(join(output, 'candidate.sqlite')),
      copiedArtifactCount: 0, queuedEffectCount: 0,
    }
    writeFileSync(join(output, 'quarantine.json'), JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 })
    return receipt
  } catch (error) {
    if (quarantined) rmSync(output, { recursive: true, force: true })
    throw error
  } finally {
    src.close()
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [command, ...args] = process.argv.slice(2)
    if (!['capture','restore'].includes(command)) throw Error('Choose capture or restore. See docs/recovery.md.')
    const names = command === 'capture' ? ['source','manifest','environment','through'] : ['backup','manifest','environment','sha256','after','output']
    const { values } = parseArgs({ args, options: Object.fromEntries(names.map((name) => [name, { type: 'string' }])) })
    const receipt = command === 'capture' ? capture(values) : await restore(values)
    process.stdout.write(JSON.stringify(receipt, null, 2) + '\n')
  } catch (error) {
    process.stderr.write('Recovery stopped. ' + error.message + '\n')
    process.exitCode = 1
  }
}
