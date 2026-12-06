import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, backup } from 'node:sqlite'
import { test } from 'node:test'
import { tsImport } from 'tsx/esm/api'
import { capture, restore } from '../recovery.mjs'

const migrations = new URL('../../apps/api/migrations/', import.meta.url)
const { Hono } = createRequire(new URL('../../apps/api/package.json', import.meta.url))('hono')
const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

async function fixture(t, {beforePageScope=false}={}) {
  const dir = mkdtempSync(join(tmpdir(), 'docmaint-recovery-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const old = join(dir, 'old.sqlite'), current = join(dir, 'current.sqlite')
  const source = new DatabaseSync(old)
  try {
    source.exec('PRAGMA foreign_keys=ON')
    for (const name of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
      if (!beforePageScope || name<'0028') source.exec(readFileSync(new URL(name, migrations), 'utf8'))
    }
    source.exec(`
      INSERT INTO user(id,name,email,createdAt,updatedAt) VALUES('owner','Test owner','test@example.invalid',1,1);
      INSERT INTO session(id,token,userId,expiresAt,createdAt,updatedAt) VALUES('old-session','old-token','owner',9999999999999,1,1);
      INSERT INTO account(id,accountId,providerId,userId,accessToken,createdAt,updatedAt) VALUES('identity','1','github','owner','fixture-oauth',1,1);
      INSERT INTO workspace(id,display_name) VALUES('survivor','Surviving workspace'),('erased','Deleted workspace');
      INSERT INTO membership(workspace_id,user_id,role) VALUES('survivor','owner','owner'),('erased','owner','owner');
      INSERT INTO installation VALUES('1','survivor','100','demo','active'),('2','erased','101','other','active');
      INSERT INTO repository(id,workspace_id,installation_id,github_repo_id,full_name,visibility,default_branch,state,maintenance_enabled,review_enabled)
        VALUES('kept','survivor','1','10','synthetic/kept','private','main','active',1,1),
              ('revoked','survivor','1','11','synthetic/revoked','private','main','active',1,1),
              ('purged','survivor','1','12','synthetic/purged','private','main','active',1,1),
              ('private','erased','2','13','synthetic/private','private','main','active',1,1);
      INSERT INTO repo_grant SELECT workspace_id,id,'owner','admin',0 FROM repository;
      INSERT INTO repository_review_defaults(workspace_id,repository_id,generation,revision,model_id,index_repository)
        SELECT workspace_id,id,generation,1,'llama',1 FROM repository;
      INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,status,created_at,artifact_key,expires_at)
        SELECT 'run-'||id,workspace_id,id,'owner','request','digest','succeeded','fixture',workspace_id||'/'||id||'/report',9999999999999 FROM repository;
      INSERT INTO proposal(id,workspace_id,repository_id,run_id,engine_id,proposal_digest,expected_head_sha,policy_digest,summary,finding_ids,status)
        SELECT 'proposal-'||repository_id,workspace_id,repository_id,id,'engine','digest','head','policy','old proposal','[]','publishing' FROM run;
      INSERT INTO github_feedback(id,workspace_id,repository_id,run_id,kind)
        SELECT 'feedback-'||repository_id,workspace_id,repository_id,id,'check' FROM run;
      INSERT INTO job(id,kind,workspace_id,resource_id,state)
        SELECT 'publish-'||repository_id,'publish',workspace_id,id,'working' FROM proposal;
      INSERT INTO data_job(id,workspace_id,kind,actor_id,status,request_key,created_at,expires_at,include_source)
        VALUES('export','survivor','export','owner','succeeded','export','fixture',9999999999999,1);
      INSERT INTO job(id,kind,workspace_id,resource_id) VALUES('export-job','export','survivor','export');
      INSERT INTO inference_credential(id,workspace_id,label,state,envelope,revision,created_at)
        VALUES('key','survivor','test key','verified','fixture-key-envelope',1,'fixture');
      INSERT INTO inference_grant VALUES('survivor','kept','key');
      INSERT INTO inference_consent(id,workspace_id,repository_id,credential_id,key_revision,repo_generation,policy_digest,disclosure_digest,approved_by,approved_at,state)
        VALUES('consent','survivor','kept','key',1,0,'policy','disclosure','owner','fixture','approved');
      INSERT INTO inference_effect VALUES('unclear','survivor','dispatched',NULL,NULL,'fixture');
      INSERT INTO scheduled_review_grant(id,workspace_id,repository_id,approved_by,approved_at,revision,generation,default_branch,policy_digest,disclosure_digest,model_id,reader_task,max_credits,expires_at)
        SELECT 'grant-'||id,workspace_id,id,'owner','fixture',1,0,'main','policy','disclosure','llama','setup',10,9999999999999 FROM repository;
      UPDATE run SET scheduled_ai_grant='grant-'||repository_id;
      INSERT INTO reader_credential(id,workspace_id,repository_id,provider,label,envelope)
        SELECT 'native-'||id,workspace_id,id,'openai','fixture-project-label','fixture-native-envelope-'||id FROM repository;
      INSERT INTO reader_credential(id,workspace_id,repository_id,provider,label,envelope)
        VALUES('native-current','survivor','kept','anthropic','fixture-project-label','fixture-native-envelope-current');
      INSERT INTO hosted_review(id,workspace_id,repository_id,run_id,actor_id,model_id,reader_task,generation,head_sha,policy_digest,context_digest,disclosure_digest,request_key,state,created_at,expires_at,findings_json,scheduled_ai_grant)
        SELECT 'review-'||repository_id,workspace_id,repository_id,id,'owner','llama','setup',0,'head','policy','context','disclosure','request','completed','fixture',9999999999999,'fixture-private-review-quote',scheduled_ai_grant FROM run;
      UPDATE hosted_review SET finding_count=1 WHERE state='completed';
      INSERT INTO hosted_finding_disposition(workspace_id,repository_id,review_id,finding_id,status,revision,last_change)
        SELECT workspace_id,repository_id,id,'fixture-finding','dismissed',1,'fixture-change' FROM hosted_review WHERE state='completed';
      UPDATE proposal SET hosted_review_id='review-'||repository_id;
      INSERT INTO hosted_review(id,workspace_id,repository_id,run_id,actor_id,model_id,provider,cost_micro_usd,credential_id,credential_revision,reader_task,generation,head_sha,policy_digest,context_digest,disclosure_digest,request_key,state,created_at,expires_at)
        SELECT 'dispatch-'||repository_id,workspace_id,repository_id,id,'owner','openai','openai',1000,'native-'||repository_id,1,'setup',0,'head','policy','context','disclosure','dispatch','dispatched','fixture',9999999999999 FROM run;
      INSERT INTO usage_reservation(workspace_id,effect_id,run_id,period,max_cost,units,status,billing_kind)
        SELECT workspace_id,id,run_id,'2026-01',cost_micro_usd,1,'reserved','byok' FROM hosted_review WHERE state='dispatched';
      INSERT INTO stripe_receipt VALUES('account',0,'pending','customer',1,NULL,0,0);
      INSERT INTO marketplace_delivery(scope,delivery_id,body_hash,ingest_token,action,account_id,account_type,disposition,received_at)
        VALUES('17:live:42','fixture-marketplace-delivery','digest','ingest','purchased','123','Organization','reconcile',1);
      INSERT INTO marketplace_account(scope,account_id,account_type,state,next_check_at)
        VALUES('17:live:42','123','Organization','free',1);
      INSERT INTO audit VALUES('key-history','survivor','owner','credential.created','key','fixture');
    `)
    if (!beforePageScope) source.exec("UPDATE hosted_review SET page_path='docs/private-recovery-fixture.md',page_patch_allowed=0 WHERE state='completed'")
    if (!beforePageScope) source.exec(`INSERT INTO managed_site(workspace_id,repository_id,generation,id,version,actor_id,visibility,bundle_json,scope_json)
      SELECT workspace_id,id,generation,'site-'||id,'old','owner','public','fixture-published-secret','fixture-approved-source-list' FROM repository`)
    await backup(source, current)
  } finally { source.close() }
  const store = join(dir, 'old-artifacts')
  for (const path of ['survivor/revoked','survivor/purged','erased/private','survivor/kept','survivor/exports']) {
    mkdirSync(join(store,path), { recursive: true })
    writeFileSync(join(store,path,path.endsWith('exports') ? 'export' : 'report'), 'fixture-private-material')
  }
  const latest = new DatabaseSync(current)
  try {
    latest.exec(`
      PRAGMA foreign_keys=ON;
      INSERT INTO deletion_tombstone VALUES('erased',1000,2000);
      DELETE FROM workspace WHERE id='erased';
      UPDATE repository SET state='revoked',generation=generation+1,revoked_at=1000 WHERE id='revoked';
      DELETE FROM repository WHERE id='purged';
      UPDATE inference_credential SET state='revoked',envelope=NULL,revision=2 WHERE id='key';
      DELETE FROM reader_credential WHERE id='native-kept';
      UPDATE scheduled_review_grant SET active=0,revision=2 WHERE id='grant-kept';
      UPDATE hosted_review SET findings_json=NULL WHERE id='review-kept';
    `)
  } finally { latest.close() }
  const environment = 'isolated-drill', manifest = join(dir,'independent.json')
  const through = '2026-01-01T00:00:00.000Z'
  const receipt = capture({ source: current, manifest, environment, through })
  return { backup: old, current, manifest, environment, sha256: receipt.sha256, after: through, output: join(dir,'quarantine'), dir }
}

// Production handlers use D1's prepared-statement interface. This adapter exposes the isolated
// candidate to those handlers and lets the test fail on any attempt to read the original bucket.
function binding(db) {
  return { prepare: (query) => ({
    bind: (...args) => {
      const statement = db.prepare(query)
      return {
        first: async () => statement.get(...args) ?? null,
        all: async () => ({ results: statement.all(...args) }),
      }
    },
  }) }
}

test('an old backup cannot serve purged evidence or resume queued effects after the authority replay', async (t) => {
  const options = await fixture(t)
  const oldHash = digest(options.backup), currentHash = digest(options.current)
  const receipt = await restore(options)
  assert.equal(receipt.status, 'quarantined')
  assert.doesNotMatch(readFileSync(options.manifest,'utf8'), /fixture-key-envelope|fixture-native-envelope|fixture-project-label|fixture-private-review-quote|fixture-private-material|fixture-oauth|test@example.invalid|synthetic\/private/)
  assert.equal(digest(options.backup), oldHash)
  assert.equal(digest(options.current), currentHash)
  assert.deepEqual(readdirSync(join(options.output,'artifacts')), [])
  assert.ok(existsSync(join(options.dir,'old-artifacts','erased/private/report')))
  const file = join(options.output,'candidate.sqlite')
  assert.equal(digest(file), receipt.candidateSha256)
  const candidate = readFileSync(file)
  for (const marker of ['fixture-key-envelope','fixture-native-envelope','fixture-project-label','fixture-private-review-quote','docs/private-recovery-fixture.md','fixture-published-secret','fixture-approved-source-list']) {
    assert.equal(candidate.includes(Buffer.from(marker)), false, marker)
  }
  const db = new DatabaseSync(file)
  t.after(() => db.close())
  assert.deepEqual(db.prepare('SELECT id FROM workspace').all().map((r) => r.id), ['survivor'])
  assert.equal(db.prepare("SELECT purged_at FROM deletion_tombstone WHERE workspace_id='erased'").get().purged_at, 2000)
  assert.deepEqual(db.prepare('SELECT id,state FROM repository').all().map((r) => [r.id,r.state]), [['kept','paused']])
  assert.equal(db.prepare('SELECT count(*) n FROM inference_credential').get().n, 0)
  assert.equal(db.prepare('SELECT count(*) n FROM inference_consent').get().n, 0)
  for (const table of ['managed_site','reader_credential','repository_review_defaults','scheduled_review_grant','hosted_finding_disposition','hosted_review','proposal','marketplace_delivery','marketplace_account']) {
    assert.equal(db.prepare('SELECT count(*) n FROM ' + table).get().n, 0, table)
  }
  assert.equal(db.prepare("SELECT status FROM usage_reservation WHERE effect_id='dispatch-kept'").get().status, 'reserved')
  assert.equal(db.prepare("SELECT count(*) n FROM usage_reservation WHERE workspace_id='erased'").get().n, 0)
  assert.equal(db.prepare("SELECT count(*) n FROM audit WHERE resource_id='key'").get().n, 0)
  assert.equal(db.prepare('SELECT state FROM inference_effect').get().state, 'uncertain')
  assert.equal(db.prepare('SELECT accessToken FROM account').get().accessToken, null)
  assert.equal(db.prepare("SELECT count(*) n FROM stripe_receipt WHERE completed_at IS NULL").get().n, 0)
  const { registerWorkspaces } = await tsImport('../../apps/api/src/workspaces.ts', import.meta.url)
  const { registerReviews } = await tsImport('../../apps/api/src/reviews.ts', import.meta.url)
  const { registerPrivacy } = await tsImport('../../apps/api/src/privacy.ts', import.meta.url)
  const { registerInference } = await tsImport('../../apps/api/src/inference.ts', import.meta.url)
  const { consume, dispatch, schedules } = await tsImport('../../apps/api/src/jobs.ts', import.meta.url)
  const app = new Hono()
  app.use('*', async (c, next) => { c.set('actor', { id: 'owner' }); await next() })
  app.onError((err,c) => c.json({ code: err.code }, err.status || 500))
  for (const register of [registerWorkspaces,registerReviews,registerPrivacy,registerInference]) register(app)
  const env = {
    DB: binding(db),
    ARTIFACTS: { get() { throw Error('Read from a deleted artifact') } },
    JOBS: { send() { throw Error('Stale queue dispatch') } },
  }
  const route = (suffix) => app.request('/api/v1/workspaces/' + suffix, {}, env)
  assert.equal((await route('survivor')).status, 200)
  for (const path of ['erased', 'erased/repos/private/runs/run-private/report',
    'survivor/repos/revoked/runs/run-revoked/report','survivor/repos/purged/runs/run-purged/report',
    'survivor/exports/export/download']) {
    const response = await route(path)
    assert.ok([403,404].includes(response.status), path + ' returned ' + response.status)
    assert.doesNotMatch(await response.text(), /fixture-private-material/)
  }
  const credentials = await route('survivor/credentials')
  assert.equal(credentials.status, 200)
  assert.deepEqual((await credentials.json()).data, [])
  await dispatch(env)
  await schedules(env)
  for (const id of ['publish-private','publish-revoked','publish-kept','export-job']) await consume(env,id)
})

test('missing, stale, altered, cross-environment and unreviewed recovery inputs fail closed', async (t) => {
  const options = await fixture(t)
  const cases = [
    { sha256: '0'.repeat(64) }, { environment: 'other' },
    { after: '2026-01-02T00:00:00.000Z' }, { manifest: join(options.dir,'missing') },
  ]
  for (const args of cases) {
    await assert.rejects(restore({ ...options, ...args }))
    assert.equal(existsSync(options.output), false)
  }
  await restore(options)
  const candidate = digest(join(options.output, 'candidate.sqlite'))
  await assert.rejects(restore(options), /exist/i)
  assert.equal(digest(join(options.output, 'candidate.sqlite')), candidate)
  const old = new DatabaseSync(options.backup)
  old.exec('CREATE TABLE future_pending_job(id TEXT)')
  old.close()
  await assert.rejects(restore({ ...options, output: join(options.dir,'other') }), /schema review/)
  assert.equal(existsSync(join(options.dir,'other')), false)
})

test('a rotated credential, changed role and new repository generation retire the older bindings', async (t) => {
  const options = await fixture(t)
  const current = new DatabaseSync(options.current)
  try {
    current.exec(`
      UPDATE inference_credential SET state='verified',envelope='fixture-new-envelope',revision=3 WHERE id='key';
      UPDATE membership SET role='viewer',revision=revision+1 WHERE workspace_id='survivor';
      UPDATE repository SET generation=generation+1 WHERE id='kept';
    `)
  } finally { current.close() }
  const manifest = join(options.dir, 'updated-authority.json')
  const registry = capture({ source: options.current, manifest, environment: options.environment, through: options.after })
  await restore({ ...options, manifest, sha256: registry.sha256 })
  const db = new DatabaseSync(join(options.output,'candidate.sqlite'), { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM workspace').get().n, 1)
    for (const table of ['inference_credential','membership','repository','repo_grant','job']) {
      assert.equal(db.prepare('SELECT count(*) n FROM ' + table).get().n, 0, table)
    }
  } finally { db.close() }
})

const retentionName = 'erase_review_page_with_findings'

async function copyDatabase(file, target) {
  const db = new DatabaseSync(file, {readOnly:true})
  try { await backup(db,target) } finally { db.close() }
}

test('capture and restore reject altered retention code and unknown schema objects', async t => {
  const options = await fixture(t)
  const db = new DatabaseSync(options.backup,{readOnly:true})
  const reviewed = db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(retentionName).sql
  db.close()
  const cases = [
    'DROP TRIGGER '+retentionName+'; '+reviewed.replace('NEW.page_path IS NOT NULL','NEW.page_path IS NULL'),
    'CREATE TRIGGER extra_retention AFTER UPDATE ON hosted_review BEGIN SELECT 1; END;',
    'CREATE VIEW extra_receipts AS SELECT id FROM hosted_review;',
    'CREATE INDEX extra_lookup ON hosted_review(created_at);',
    'DROP INDEX hosted_review_expiry; CREATE INDEX hosted_review_expiry ON hosted_review(created_at);',
  ]
  for (const [index,sql] of cases.entries()) {
    const source = join(options.dir,'unreviewed-'+index+'.sqlite')
    await copyDatabase(options.backup,source)
    const changed = new DatabaseSync(source)
    try { changed.exec(sql) } finally { changed.close() }
    const manifest = join(options.dir,'rejected-'+index+'.json')
    assert.throws(()=>capture({source,manifest,environment:options.environment,through:options.after}),/schema review/)
    assert.equal(existsSync(manifest),false)
    await assert.rejects(restore({...options,backup:source}),/schema review/)
    assert.equal(existsSync(options.output),false)
  }
})

for (const version of ['current','omitted trigger','before page scope']) {
  test('restored review retention works for '+version,async t=>{
    const options = await fixture(t,{beforePageScope:version==='before page scope'})
    if (version==='omitted trigger') {
      const db = new DatabaseSync(options.backup)
      try { db.exec('DROP TRIGGER '+retentionName) } finally { db.close() }
    }
    await restore(options)
    const candidate = new DatabaseSync(join(options.output,'candidate.sqlite'))
    try {
      const trigger = candidate.prepare('SELECT sql FROM sqlite_schema WHERE type=? AND name=?')
      if (version==='before page scope') {
        assert.equal(trigger.get('trigger',retentionName),undefined)
        candidate.exec(readFileSync(new URL('0028_review_page_scope.sql',migrations),'utf8'))
      }
      assert.ok(trigger.get('trigger',retentionName))
      candidate.exec(`PRAGMA foreign_keys=ON; BEGIN;
        INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,status,created_at)
        VALUES('new-run','survivor','kept','owner','new-key','digest','succeeded','fixture');
        INSERT INTO hosted_review(id,workspace_id,repository_id,run_id,actor_id,model_id,reader_task,generation,head_sha,
          policy_digest,context_digest,disclosure_digest,request_key,state,created_at,expires_at,findings_json,page_path,page_patch_allowed)
        VALUES('new-review','survivor','kept','new-run','owner','llama','setup',1,'head','policy','context','disclosure',
          'new-review','completed','fixture',123,'[]','docs/retention-test.md',0);
        UPDATE hosted_review SET findings_json=NULL WHERE id='new-review'`)
      assert.deepEqual({...candidate.prepare("SELECT findings_json,page_path,page_patch_allowed FROM hosted_review WHERE id='new-review'").get()},
        {findings_json:null,page_path:null,page_patch_allowed:null})
      candidate.exec('ROLLBACK')
    } finally { candidate.close() }
  })
}
