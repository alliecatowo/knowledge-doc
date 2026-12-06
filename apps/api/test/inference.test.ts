import { unstable_splitSqlQuery } from 'wrangler'
import { before, after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { Hono } from 'hono'
import { symmetricEncrypt } from 'better-auth/crypto'
import { nativeModels, nativeMax } from '../src/reader-providers'
import { registerReviewDispositions } from '../src/review-dispositions'
import { registerHostedInference, scheduledHostedReview } from '../src/hosted-inference'
import { hostedContext, hostedModels, hostedPrompt, parseHostedOutput, presentFinding } from '../src/hosted-model'
import { defaultPolicy, policyDigest } from '@doc-maintain/engine'
import { registerInference, runAdvisory } from '../src/inference'
import { approvedSnippets } from '../src/inference-provider'
import {
  categories,
  configured,
  disclosureHash,
  maxCost,
  model,
  profile,
  rateCard,
  seal,
  unseal,
} from '../src/inference-profile'
import { requestRun } from '../src/runs'
import { exportWorkspace, registerPrivacy } from '../src/privacy'
import { schedules,consume,retention } from '../src/jobs'
import { readBudget, setSpendLimit } from '../src/metering'
import { Fault, sql, type Bindings, type Service } from '../src/types'

const workspace = crypto.randomUUID(),
  owner = crypto.randomUUID(),
  repo = crypto.randomUUID(),
  runId = crypto.randomUUID(),
  viewer = crypto.randomUUID()
const fakeKey = 'sk-proj-' + crypto.randomUUID().replaceAll('-', ''),
  fakeLabel = 'Project key'
const fixture = JSON.parse(
  readFileSync(new URL('../../../fixtures/drift/report.json', import.meta.url), 'utf8'),
)
const source = fixture.findings[0],
  canonical = fixture.report.head_sha
const original = globalThis.fetch
let mf: Miniflare, env: Bindings
let modelCalls = 0,
  gitAllowed = true,
  modelFail = false,
  revokeAtCount: undefined | (() => Promise<void>)
const app = new Hono<Service>()
app.use('*', async (c, next) => {
  c.set('actor', { id: c.req.header('test-actor') || owner, name: 'Synthetic' })
  return next()
})
app.onError((e, c) =>
  c.json(
    {
      code: e instanceof Fault ? e.code : 'ERROR',
      message: e instanceof Fault ? e.message : 'Unexpected error',
    },
    e instanceof Fault ? e.status : 500,
  ),
)
registerInference(app)
registerHostedInference(app)
registerReviewDispositions(app)
registerPrivacy(app)
const base = 'https://service.invalid/api/v1/workspaces/' + workspace
const send = (
  p: string,
  method = 'GET',
  body?: unknown,
  rev?: number,
  actor = owner,
  key = crypto.randomUUID(),
) =>
  app.request(
    base + p,
    {
      method,
      headers: {
        'content-type': 'application/json',
        'test-actor': actor,
        'Idempotency-Key': key,
        ...(rev === undefined ? {} : { 'If-Match': String(rev) }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  )
before(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {fetch(){return new Response()}}',
      compatibilityDate: '2026-11-04',
      d1Databases: ['DB'],
      r2Buckets: ['ARTIFACTS'],
      cf: false,
    }),
  )
  const db = await mf.getD1Database('DB')
  env = {
    DB: db,
    ARTIFACTS: await mf.getR2Bucket('ARTIFACTS'),
    APP_ORIGIN: 'https://service.invalid',
    AUTH_SECRET: crypto.randomUUID() + crypto.randomUUID(),
    GITHUB_CLIENT_ID: 'fixture-client',
    GITHUB_CLIENT_SECRET: 'fixture-secret',
    GITHUB_APP_ID: '42',
    GITHUB_APP_PRIVATE_KEY: generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs1', format: 'pem' })
      .toString(),
    BYOK_ENABLED: 'true',
    BYOK_PROFILE: profile,
    BYOK_RATE_CARD: rateCard,
    BYOK_DISCLOSURE_DIGEST: await disclosureHash(),
    BYOK_KEYRING: JSON.stringify({ active: 'v1', keys: { v1: btoa('a'.repeat(32)) } }),
  } as unknown as Bindings
  const dir = new URL('../migrations/', import.meta.url)
  for (const name of readdirSync(dir)
    .filter((n) => n.endsWith('.sql'))
    .sort())
    for (const statement of unstable_splitSqlQuery(readFileSync(new URL(name, dir), 'utf8')))
      await db.prepare(statement).run()
  const token = await symmetricEncrypt({ key: env.AUTH_SECRET!, data: 'fixture-user-token' })
  const policy = fixture.report.policy_digest
  await db.batch([
    sql(
      env.DB,
      "INSERT INTO user(id,name,email,createdAt,updatedAt) VALUES(?,'Owner','one@example.invalid',0,0),(?,'Viewer','two@example.invalid',0,0)",
      owner,
      viewer,
    ),
    sql(
      env.DB,
      "INSERT INTO account(id,accountId,providerId,userId,accessToken,createdAt,updatedAt) VALUES(?,'7','github',?,?,0,0)",
      crypto.randomUUID(),
      owner,
      token,
    ),
    sql(env.DB, "INSERT INTO workspace(id,display_name) VALUES(?,'Synthetic')", workspace),
    sql(
      env.DB,
      "INSERT INTO membership(workspace_id,user_id,role) VALUES(?,?,'owner'),(?,?,'viewer')",
      workspace,
      owner,
      workspace,
      viewer,
    ),
    sql(env.DB, "INSERT INTO installation VALUES ('2',?,'7','fixture','active')", workspace),
    sql(
      env.DB,
      "INSERT INTO repository(id,workspace_id,github_repo_id,installation_id,full_name,visibility,default_branch,source_sha,policy_digest) VALUES(?,?,'3','2','fixture/guide','private','main',?,?)",
      repo,
      workspace,
      canonical,
      policy,
    ),
    sql(
      env.DB,
      "INSERT INTO repo_grant(workspace_id,repository_id,user_id,role) VALUES(?,?,?,'admin')",
      workspace,
      repo,
      owner,
    ),
    sql(
      env.DB,
      `INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,mode,status,created_at,artifact_key,expires_at) VALUES(?,?,?,?,'synthetic','fixture','check','succeeded',?,'fixture.json',?)`,
      runId,
      workspace,
      repo,
      owner,
      new Date().toISOString(),
      Date.now() + 600000,
    ),
  ])
  await env.ARTIFACTS.put('fixture.json', JSON.stringify({ ...fixture, policy: { schema_version: '1' } }))
  globalThis.fetch = async (input, options) => {
    const req = new Request(input, options),
      url = new URL(req.url)
    if (url.origin === 'https://api.github.com') {
      if (!gitAllowed) return Response.json({ error: 'denied' }, { status: 403 })
      if (url.pathname === '/repositories/3')
        return Response.json({
          id: 3,
          full_name: 'fixture/guide',
          visibility: 'private',
          default_branch: 'main',
          disabled: false,
          archived: false,
          owner: { id: 7 },
          permissions: { pull: true, push: true, admin: true },
        })
      if (url.pathname === '/repos/fixture/guide/installation')
        return Response.json({ id: 2, app_id: 42, account: { id: 7 }, permissions: { contents: 'read' } })
      if (url.pathname === '/app/installations/2/access_tokens')
        return Response.json({
          token: 'synthetic-installation',
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          permissions: { contents: 'read' },
        })
      if (url.pathname === '/repos/fixture/guide/git/ref/heads/main')
        return Response.json({ object: { sha: canonical } })
    }
    // No provider or GitHub request in this suite may fall through to a network implementation.
    assert.equal(url.origin, 'https://api.openai.com')
    const payload = await req.json()
    assert.ok(req.headers.get('authorization')?.startsWith('Bearer sk-proj-'))
    assert.equal(payload.model, model)
    assert.ok(!JSON.stringify(payload).includes('src/client.ts'))
    assert.ok(!JSON.stringify(payload).includes('fixture/guide'))
    if (url.pathname === '/v1/responses/input_tokens') {
      if (revokeAtCount) {
        const cb = revokeAtCount
        revokeAtCount = undefined
        await cb()
      }
      return Response.json({ input_tokens: 80 })
    }
    assert.equal(url.pathname, '/v1/responses')
    assert.equal(payload.store, false)
    assert.equal(payload.tools, undefined)
    modelCalls++
    if (modelFail) throw Error('unfiltered-provider-message-with-private-material')
    return Response.json({
      model,
      status: 'completed',
      usage: { input_tokens: 80, output_tokens: 10 },
      output: [
        { type: 'message', content: [{ type: 'output_text', text: '{"decision":"review_reference"}' }] },
      ],
    })
  }
})
after(async () => {
  globalThis.fetch = original
  await mf.dispose()
})

test('fixed profile and envelope ciphertext bind the tenant, credential and wrapping key', async () => {
  assert.equal(await configured({ ...env, BYOK_RATE_CARD: 'unknown' }), false)
  const payload = await seal(env, workspace, 'credential', fakeKey)
  assert.ok(!payload.includes(fakeKey))
  assert.equal(await unseal(env, workspace, 'credential', payload), fakeKey)
  await assert.rejects(() => unseal(env, 'other', 'credential', payload))
  await assert.rejects(() => unseal(env, workspace, 'other', payload))
  assert.throws(() =>
    approvedSnippets({
      ...source,
      evidence: [
        { ...source.evidence[0], excerpt: 'Declared signature: `danger("sensitive")`.' },
        ...source.evidence.slice(1),
      ],
    }),
  )
})
test('credential, consent, GitHub authority, current cost caps and logical retries protect source transmission', async () => {
  const rr = '/repos/' + repo,
    review = { run_id: runId, finding_id: source.id, max_cost_micro_usd: maxCost }
  const policy = {
    provider: 'openai',
    profile_ref: profile,
    data_policy_digest: await disclosureHash(),
    approved_data_categories: categories,
    execution_mode: 'byok',
    consent: true,
  }
  const body = {
    provider: 'openai',
    secret: fakeKey,
    label: fakeLabel,
    permitted_repo_ids: [repo],
    commercial_data_policy_attested: true,
  }
  assert.equal((await send('/credentials', 'POST', body, undefined, viewer)).status, 404)
  const added = await send('/credentials', 'POST', body)
  assert.equal(added.status, 201, await added.clone().text())
  const keyInfo = (await added.json()) as { id: string }
  assert.ok(!JSON.stringify(keyInfo).includes(fakeKey))
  const keyUrl = '/credentials/' + keyInfo.id
  assert.equal((await send(rr + '/inference/reviews', 'POST', review)).status, 403)
  assert.equal((await send(keyUrl + '/test', 'POST', { max_cost_micro_usd: maxCost })).status, 429)
  await setSpendLimit(env, workspace, maxCost * 10, 0)
  assert.equal((await send(keyUrl + '/test', 'POST', { max_cost_micro_usd: maxCost })).status, 200)
  assert.equal(modelCalls, 1)
  const approved = await send(rr + '/processing-consents', 'POST', policy)
  assert.equal(approved.status, 201, await approved.clone().text())
  assert.equal((await send(rr + '/inference/reviews', 'POST', review)).status, 422)
  assert.equal(modelCalls, 1)
  const allow = {
    enabled: true,
    profile_ref: profile,
    credential_ref: 'workspace-default',
    max_cost_usd_per_run: 0.02,
    max_units_per_run: 2,
  }
  await env.ARTIFACTS.put(
    'fixture.json',
    JSON.stringify({ ...fixture, policy: { schema_version: '1', inference: allow } }),
  )
  gitAllowed = false
  assert.equal((await send(rr + '/inference/reviews', 'POST', review)).status, 404)
  gitAllowed = true
  const requests = await Promise.all([1, 2].map(() => send(rr + '/inference/reviews', 'POST', review)))
  assert.ok(
    requests.some((r) => r.status === 200),
    await Promise.all(requests.map((r) => r.clone().text())).then((x) => x.join(',')),
  )
  assert.equal(modelCalls, 2)
  assert.equal((await send(rr + '/inference/reviews', 'POST', review)).status, 200)
  assert.equal(modelCalls, 2)
  assert.equal((await readBudget(env, workspace)).units_used, 0)
  const rot = await send(
    keyUrl + '/rotate',
    'POST',
    { secret: fakeKey + 'new', commercial_data_policy_attested: true },
    0,
  )
  assert.equal(rot.status, 200)
  assert.equal((await send(rr + '/inference/reviews', 'POST', review)).status, 403)
  assert.equal((await send(keyUrl + '/test', 'POST', { max_cost_micro_usd: maxCost })).status, 200)
  await send(rr + '/processing-consents', 'POST', policy)
  revokeAtCount = async () => {
    assert.equal((await send(keyUrl, 'DELETE', undefined, 1)).status, 204)
  }
  const before = modelCalls
  assert.equal((await send(rr + '/inference/reviews', 'POST', review)).status, 403)
  assert.equal(modelCalls, before)
  assert.equal(
    await env.DB.prepare('SELECT envelope FROM inference_credential WHERE id=?')
      .bind(keyInfo.id)
      .first('envelope'),
    null,
  )
})
test('uncertain generation retains its reservation, redacts provider text and cannot trigger another generation', async () => {
  await setSpendLimit(env, workspace, maxCost * 20, 1)
  modelFail = true
  const effect = 'uncertain-fixture',
    sendReview = () =>
      runAdvisory(env, workspace, effect, maxCost, async () => fakeKey, approvedSnippets(source))
  const before = modelCalls
  await assert.rejects(
    sendReview,
    (e) => e instanceof Fault && e.message.includes('uncertain') && !e.message.includes('private-material'),
  )
  await assert.rejects(sendReview, (e) => e instanceof Fault && e.status === 409)
  assert.equal(modelCalls, before + 1)
  assert.equal((await readBudget(env, workspace)).budget.reserved_micro_usd, maxCost)
  modelFail = false
})

test('editorial findings locate the quoted line and identify manual code edits', () => {
  const doc = {id:'d1', kind:'documentation' as const, path:'docs/start.md', line:8, excerpt:'# Start\n\nOpen Billing.', blob_id:'a'.repeat(40)}
  const finding = {id:'example', kind:'supported_edit' as const, summary:'Update first steps', recommendation:'Connect the repository.', original:'Open Billing.', replacement:'Connect your repository.', documentation:doc, source:{...doc,id:'d2',path:'docs/connections.md',excerpt:'Connect your repository.'}}
  const prose = presentFinding({...finding,source:{...finding.source,kind:'source' as const}})
  assert.ok(prose)
  assert.equal(prose.documentation.line,10)
  assert.equal(prose.documentation.excerpt,'Open Billing.')
  assert.equal(prose.can_prepare_patch,true)
  const legacy = presentFinding({...finding, replacement:'Open Billing and connect your repository.'})
  assert.equal(legacy,null)
  const inline = presentFinding({...finding, source:{...finding.source,kind:'source' as const}, documentation:{...doc,excerpt:'Use `--port` to start.'}, original:'`--port`',replacement:'`--listen`'})
  assert.ok(inline)
  assert.equal(inline.can_prepare_patch,false)
})

test('review a guide with no implementation or deterministic findings, enforce evidence, credit and retained access', async () => {
  const rr = '/repos/' + repo + '/inference/hosted'
  const head = {origin:'commit' as const, sha:canonical, files:[{path:'docs/guide.md',blobId:'a'.repeat(40),
    text:'# Setup guide\nOpen the inventory and select a workspace.\n\n## Build a release\nEnter the release identifier in the workspace.\n'}]}
  const context = hostedContext(head,head,defaultPolicy)
  const first = context.excerpts[0]
  assert.equal(first.kind,'documentation')
  assert.match(hostedPrompt(context.excerpts,'setup').prompt,/reader_task/)
  const observation = {doc:first.id,source:first.id,kind:'editorial_question',summary:'The setup guide refers to an unspecified workspace.',
    recommendation:'Which workspace should a first-time reader select here?',replacement:null}
  const text=JSON.stringify({findings:[observation]})
  await assert.rejects(parseHostedOutput(JSON.stringify({findings:[{...observation,source:'forged'}]}),context.excerpts))
  await assert.rejects(parseHostedOutput(JSON.stringify({findings:[{...observation,kind:'supported_edit',replacement:'A suggested replacement.'}]}),context.excerpts))
  const createRun = async () => {
    const run = crypto.randomUUID()
    await sql(env.DB,`INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,mode,status,created_at,artifact_key,expires_at)
      VALUES(?,?,?,?,?,?,'check','succeeded',?,'hosted.json',?)`,run,workspace,repo,owner,run,run,new Date().toISOString(),Date.now()+600000).run()
    return run
  }
  const run = await createRun()
  const artifact={report:fixture.report,findings:[],proposals:[],policy:{...defaultPolicy,inference:{enabled:true}},hostedContext:context}
  await env.ARTIFACTS.put('hosted.json',JSON.stringify(artifact))
  let calls=0
  const duringGeneration = { removeRun: '', text }
  env.AI={run:async (model:string,input:{messages:unknown[]},opts:{gateway:{collectLog:boolean;skipCache:boolean}})=>{
    calls++
    assert.equal(model,hostedModels[0].model)
    assert.equal(opts.gateway.collectLog,false)
    assert.equal(opts.gateway.skipCache,true)
    assert.ok(!JSON.stringify(input).includes('fixture/guide'))
    if (duringGeneration.removeRun) await sql(env.DB,'DELETE FROM run WHERE id=?',duringGeneration.removeRun).run()
    return Response.json({choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:duringGeneration.text}}],usage:{prompt_tokens:110,completion_tokens:80,total_tokens:190}})
  }} as unknown as Ai
  env.HOSTED_AI_ENABLED='true'
  const contextResult=await send(rr+'/context?run_id='+run+'&reader_task=setup')
  assert.equal(contextResult.status,200,await contextResult.clone().text())
  const preview = await contextResult.json() as {context_digest:string}
  const profile = await (await send(rr)).json() as {disclosure_digest:string}
  const request={run_id:run,model_id:'llama',reader_task:'setup',context_digest:preview.context_digest,disclosure_digest:profile.disclosure_digest,consent:true}
  assert.equal((await send(rr+'/reviews','POST',{...request,consent:false})).status,422)
  assert.equal((await send(rr+'/reviews','POST',{...request,context_digest:'0'.repeat(64)})).status,409)
  assert.equal((await send(rr+'/reviews','POST',{...request,model_id:'gemma'})).status,403)
  assert.equal((await send(rr+'/reviews','POST',request,undefined,viewer)).status,404)
  assert.equal(calls,0)
  const before=(await readBudget(env,workspace)).units_used
  const created=await send(rr+'/reviews','POST',request)
  assert.equal(created.status,201,await created.clone().text())
  const observed=await created.json() as {findings:{kind:string;source:{blob_id:string}}[]}
  assert.ok(!('navigation_coverage' in observed))
  assert.equal(observed.findings[0].kind,'editorial_question')
  assert.equal(observed.findings[0].source.blob_id,first.blob_id)
  assert.equal((await send(rr+'/reviews','POST',request)).status,200)
  assert.equal((await readBudget(env,workspace)).units_used,before+1)
  assert.equal(calls,1)
  const anotherPreview=await (await send(rr+'/context?run_id='+run+'&reader_task=guide')).json() as {context_digest:string}
  const overLimit=await send(rr+'/reviews','POST',{...request,reader_task:'guide',context_digest:anotherPreview.context_digest})
  assert.equal(overLimit.status,429,await overLimit.clone().text())
  assert.equal(((await overLimit.json()) as {code:string}).code,'ASSESSMENT_BUDGET_EXHAUSTED')
  assert.equal(calls,1)
  assert.equal(((await (await send(rr)).json()) as {reviews:unknown[]}).reviews.length,1)
  const history = await (await send(rr + '/history?limit=1')).json() as {data:{id:string;finding_count:number;readable:boolean}[]}
  assert.equal(history.data[0].finding_count, 1)
  assert.equal(history.data[0].readable, true)
  assert.doesNotMatch(JSON.stringify(history), /Which workspace should a first-time reader/)
  const opened = await send(rr + '/history/' + history.data[0].id)
  assert.equal(opened.status, 200)
  assert.match(await opened.text(), /Which workspace should a first-time reader/)
  const reviewId = history.data[0].id
  const raw = await sql(env.DB,'SELECT findings_json FROM hosted_review WHERE id=?',reviewId).first<string>('findings_json')
  const [valid] = JSON.parse(raw!)
  const suppressed = {...valid, id:'legacy-unsupported', kind:'supported_edit', original:'Open Billing.',
    replacement:'Open Billing and connect your repository.', documentation:{...valid.documentation,excerpt:'Open Billing.'},
    source:{...valid.source,path:'docs/connect.md',kind:'documentation',excerpt:'Connect your repository.'}}
  await sql(env.DB,'UPDATE hosted_review SET findings_json=?, finding_count=2 WHERE id=?',JSON.stringify([suppressed,valid]),reviewId).run()
  for (const result of [await send(rr+'/history/'+reviewId),await send(rr+'/reviews','POST',request)]) {
    assert.equal(result.status,200)
    assert.deepEqual((await result.json() as {findings:unknown[]}).findings,observed.findings)
  }
  assert.equal(calls,1)
  assert.equal((await readBudget(env,workspace)).units_used,before+1)
  const current = await (await send(rr+'/history?limit=1')).json() as typeof history
  assert.equal(current.data[0].finding_count,1)
  await sql(env.DB,'UPDATE repository SET source_sha=? WHERE id=?','c'.repeat(40),repo).run()
  const earlier = await (await send(rr + '/history')).json() as typeof history
  assert.equal(earlier.data[0].finding_count,2)
  assert.equal(earlier.data[0].readable, false)
  assert.equal((await send(rr + '/history/' + history.data[0].id)).status, 404)
  await sql(env.DB,'UPDATE repository SET source_sha=? WHERE id=?',fixture.report.head_sha,repo).run()
  gitAllowed=false
  assert.equal((await send(rr + '/history')).status, 404)
  assert.equal((await send(rr + '/history/' + history.data[0].id)).status, 404)
  assert.equal((await send(rr)).status,404)
  gitAllowed=true
  await env.ARTIFACTS.put('hosted.json',JSON.stringify({...artifact,policy:{...defaultPolicy,inference:{enabled:false}}}))
  assert.equal((await send(rr+'/reviews','POST',request)).status,422)
  assert.equal(calls,1)
  // Source deletion after dispatch must remove the receipt and release its unit.
  await env.ARTIFACTS.put('hosted.json',JSON.stringify(artifact))
  const removed = await createRun()
  const removingPreview = await (await send(rr+'/context?run_id='+removed+'&reader_task=setup')).json() as {context_digest: string}
  duringGeneration.removeRun = removed
  const race = await send(rr+'/reviews','POST',{...request,run_id:removed,context_digest:removingPreview.context_digest})
  assert.equal(race.status,409,await race.clone().text())
  assert.equal(calls,2)
  assert.equal((await readBudget(env,workspace)).units_used,before+1)
  assert.equal(await sql(env.DB,'SELECT status FROM usage_reservation WHERE workspace_id=? AND run_id=?',workspace,removed).first('status'),'released')
  assert.equal(await sql(env.DB,`SELECT a.id FROM audit a JOIN usage_reservation u ON a.resource_id=u.effect_id
    WHERE u.workspace_id=? AND u.run_id=? AND a.action='hosted_review.completed'`,workspace,removed).first(),null)
  // Replaying an unsupported answer cannot spend a credit or call the model again.
  const invalidRun = await createRun()
  duringGeneration.removeRun = ''
  duringGeneration.text = JSON.stringify({findings:[{...observation,source:'absent',original:null}]})
  const invalidPreview=await (await send(rr+'/context?run_id='+invalidRun+'&reader_task=setup')).json() as {context_digest:string}
  const invalidRequest={...request,run_id:invalidRun,context_digest:invalidPreview.context_digest}
  const failed=await send(rr+'/reviews','POST',invalidRequest)
  assert.equal(failed.status,503,await failed.clone().text())
  assert.match(await failed.clone().text(),/no included credit/)
  assert.equal(((await failed.json()) as {code:string}).code,'REVIEW_UNDELIVERED')
  const callsAfterFailure=calls
  assert.equal((await send(rr+'/reviews','POST',invalidRequest)).status,503)
  assert.equal(calls,callsAfterFailure)
  assert.equal((await readBudget(env,workspace)).units_used,before+1)
  assert.equal(await sql(env.DB,'SELECT state FROM hosted_review WHERE workspace_id=? AND run_id=?',workspace,invalidRun).first('state'),'failed')
  assert.equal(await sql(env.DB,'SELECT status FROM usage_reservation WHERE workspace_id=? AND run_id=?',workspace,invalidRun).first('status'),'released')

  const receipt = async () => {
    const response = await send(rr + '/history?limit=100')
    assert.equal(response.status, 200)
    const result = await response.json() as {data:{id:string;created_at:string;state:string;finding_count:number|null;readable:boolean}[]}
    return result.data.find(row => row.id === reviewId)
  }
  const expired = Date.now() - 1
  await env.DB.batch([
    sql(env.DB, 'UPDATE run SET expires_at=? WHERE id=?', expired, run),
    sql(env.DB, 'UPDATE hosted_review SET expires_at=? WHERE id=?', expired, reviewId),
  ])
  assert.equal((await receipt())?.readable, false)
  assert.equal((await send(rr + '/history/' + reviewId)).status, 404)
  await retention(env)
  const archived = await receipt()
  assert.ok(archived)
  assert.equal(archived.state, 'completed')
  assert.equal(archived.finding_count, 2)
  assert.equal(archived.readable, false)
  assert.deepEqual(Object.keys(archived).sort(), ['created_at','finding_count','head_sha','id','readable','reader_task','scheduled','state'])
  assert.equal(await sql(env.DB,'SELECT findings_json FROM hosted_review WHERE id=?',reviewId).first('findings_json'),null)
  assert.equal((await send(rr + '/history/' + reviewId)).status, 404)
  assert.equal(await env.ARTIFACTS.head('hosted.json'), null)
  // A receipt archived by an older release proves completion but cannot prove a count.
  await sql(env.DB,'UPDATE hosted_review SET finding_count=NULL WHERE id=?',reviewId).run()
  assert.equal((await receipt())?.finding_count, null)
  await sql(env.DB,'UPDATE repository SET generation=generation+1 WHERE id=?',repo).run()
  assert.equal(await receipt(),undefined)
  await sql(env.DB,'UPDATE repository SET generation=generation-1 WHERE id=?',repo).run()
  gitAllowed = false
  assert.equal((await send(rr + '/history')).status, 404)
  gitAllowed = true
  await sql(env.DB,'UPDATE hosted_review SET created_at=? WHERE id=?',
    new Date(Date.now() - 32 * 86400000).toISOString(),reviewId).run()
  assert.equal(await receipt(),undefined)
  await retention(env)
  assert.equal(await sql(env.DB,'SELECT id FROM hosted_review WHERE id=?',reviewId).first(), null)
})

// Produce the same immutable Git object identities as the focused page reader.
function pageGit(files:Record<string,string>, fallback:typeof fetch):typeof fetch {
  const tree='c'.repeat(40)
  const entries=Object.entries(files).map(([path,text])=>{
    const bytes=Buffer.from(text)
    const sha=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')
    return {path,sha,size:bytes.length,type:'blob',mode:'100644'}
  })
  return async(input,init)=>{
    const url=new URL(new Request(input,init).url)
    if(url.origin==='https://api.github.com'){
      if(url.pathname.endsWith('/git/commits/'+canonical))return Response.json({sha:canonical,parents:[],tree:{sha:tree}})
      if(url.pathname.endsWith('/git/trees/'+tree))return Response.json({sha:tree,truncated:false,tree:entries})
      const blob=entries.find(e=>url.pathname.endsWith('/git/blobs/'+e.sha))
      if(blob)return Response.json({sha:blob.sha,size:blob.size,encoding:'base64',content:Buffer.from(files[blob.path]).toString('base64')})
    }
    return fallback(input,init)
  }
}
test('customer-key reader reviews bind each provider, repo grant, consent, expense and reference across three native transports',async()=>{
  const root='/repos/'+repo+'/inference', home=root+'/providers', get=globalThis.fetch
  const run=crypto.randomUUID(), excerpts=[{id:'d1',kind:'documentation',path:'docs/start.md',line:3,excerpt:'Configure your workspace to begin.',blob_id:'b'.repeat(40)}]
  const artifact={report:fixture.report,findings:[],proposals:[],policy:defaultPolicy,hostedContext:{excerpts,limitations:[]}}
  await sql(env.DB,`INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,mode,status,created_at,artifact_key,expires_at) VALUES(?,?,?,?,?,?,'check','succeeded',?,'native.json',?)`,
    run,workspace,repo,owner,run,run,new Date().toISOString(),Date.now()+600000).run()
  await env.ARTIFACTS.put('native.json',JSON.stringify(artifact))
  const generated=JSON.stringify({findings:[{doc:'d1',source:'d1',kind:'editorial_question',summary:'The setup step leaves the configuration unspecified.',recommendation:'Which workspace setting must the reader change?',replacement:null}]})
  const sent: string[]=[]
  const pagePath=excerpts[0].path
  const git=pageGit({[pagePath]:excerpts[0].excerpt},get)
  env.NATIVE_BYOK_ENABLED='true'
  const before=(await readBudget(env,workspace)).units_used
  try {
    globalThis.fetch=async (input,options)=>{
      const req=new Request(input,options), u=new URL(req.url)
      if(u.origin==='https://api.github.com')return git(input,options)
      const m=nativeModels.find(m=>u.host===({openai:'api.openai.com',anthropic:'api.anthropic.com',gemini:'generativelanguage.googleapis.com'})[m.id])!
      assert.ok(m)
      assert.equal(req.redirect,'error')
      const secret=m.prefix+'SYNTHETIC_abcdefghijklmnopqrst'
      const hdr=m.id==='openai'?'authorization':m.id==='anthropic'?'x-api-key':'x-goog-api-key'
      assert.equal(req.headers.get(hdr),m.id==='openai'?'Bearer '+secret:secret)
      assert.ok(!req.url.includes(secret))
      sent.push(m.id+':'+req.method+':'+u.pathname)
      if(req.method==='GET') return Response.json(m.id==='gemini'?{name:'models/'+m.model}:{id:m.model})
      const payload=await req.json()
      assert.ok(!JSON.stringify(payload).includes(secret))
      assert.ok(JSON.stringify(payload).includes(excerpts[0].excerpt))
      if(u.pathname.endsWith('input_tokens')||u.pathname.endsWith('count_tokens')||u.pathname.endsWith('countTokens'))
        return Response.json(m.id==='gemini'?{totalTokens:160}:{input_tokens:160})
      if(m.id==='openai') {assert.equal(payload.store,false);return Response.json({model:m.model,status:'completed',output:[{type:'message',content:[{type:'output_text',text:generated}]}],usage:{input_tokens:160,output_tokens:100}})}
      if(m.id==='anthropic') return Response.json({model:m.model,stop_reason:'end_turn',content:[{type:'text',text:generated}],usage:{input_tokens:160,output_tokens:100}})
      return Response.json({modelVersion:m.model,candidates:[{finishReason:'STOP',content:{parts:[{text:generated}]}}],usageMetadata:{promptTokenCount:160,candidatesTokenCount:100}})
    }
    const wrongVendor=await send(home+'/openai/credential','PUT',{label:'Fixture',commercial_data_policy_attested:true,secret:'sk-ant-SYNTHETIC_abcdefghijklmnopqrst'},0)
    assert.equal(wrongVendor.status,422)
    assert.equal(sent.length,0)
    for(const m of nativeModels){
      const url=home+'/'+m.id+'/credential'
      const secret=m.prefix+'SYNTHETIC_abcdefghijklmnopqrst'
      const body={label:'Fixture project',commercial_data_policy_attested:true,secret}
      assert.equal((await send(url,'PUT',body,0,viewer)).status,404)
      const created=await send(url,'PUT',body,0)
      assert.equal(created.status,201,await created.clone().text())
      const keyInfo=await created.json() as {id:string;revision:number}
      assert.equal(keyInfo.revision,1)
      const stored=await sql(env.DB,'SELECT envelope FROM reader_credential WHERE id=?',keyInfo.id).first<string>('envelope')
      assert.ok(stored&&!stored.includes(secret))
      const profile=(await (await send(home)).json() as {providers:{id:string;disclosure_digest:string}[]}).providers.find(row=>row.id===m.id)!
      const scope=m.id==='anthropic' ? {page_path:pagePath,page_revision:canonical} : undefined
      const ctx=await send(root+'/hosted/context?run_id='+run+'&provider='+m.id+(scope?'&'+new URLSearchParams(scope):''))
      assert.equal(ctx.status,200,await ctx.clone().text())
      const preview=await ctx.json() as {context_digest:string}
      const request={run_id:run,context_digest:preview.context_digest,disclosure_digest:profile.disclosure_digest,consent:true,credential_id:keyInfo.id,credential_revision:1,max_cost_micro_usd:nativeMax(m),...scope}
      const path=home+'/'+m.id+'/reviews'
      assert.equal((await send(path,'POST',{...request,max_cost_micro_usd:0})).status,422)
      assert.equal((await send(path,'POST',{...request,credential_id:crypto.randomUUID()})).status,409)
      const reviewed=await send(path,'POST',request)
      assert.equal(reviewed.status,201,await reviewed.clone().text())
      const output=await reviewed.json() as {provider:string; billing_mode:string; units:number;cost_micro_usd:number;findings:unknown[];page_path?:string}
      assert.equal(output.page_path,scope?.page_path)
      assert.equal(output.provider,m.id)
      assert.equal(output.billing_mode,'byok')
      assert.equal(output.units,0)
      assert.ok(output.cost_micro_usd>0&&output.cost_micro_usd<nativeMax(m))
      assert.equal(output.findings.length,1)
      assert.equal((await send(path,'POST',request)).status,200)
      assert.equal((await send(url,'DELETE',undefined,1)).status,204)
      assert.equal((await send(path,'POST',request)).status,409)
    }
    assert.equal(sent.length,9)
    assert.equal((await readBudget(env,workspace)).units_used,before)
  } finally{globalThis.fetch=get}
})

test('scheduled grants restrict owner consent by policy, default branch, credit ceiling, expiry and real scheduled origin',async()=>{
  const rr='/repos/'+repo+'/inference/hosted/schedule'
  await sql(env.DB,"UPDATE repository SET state='active',maintenance_enabled=1,approved_policy_digest=policy_digest WHERE id=?",repo).run()
  const r=await sql(env.DB,"SELECT * FROM repository WHERE id=?",repo).first<import('../src/types').Repository>()
  assert.ok(r)
  const p=await (await send(rr)).json() as {disclosure_digest:string}
  const request={disclosure_digest:p.disclosure_digest,consent:true,reader_task:'setup',model_id:'llama',max_credits:1,expires_at:new Date(Date.now()+86400000).toISOString()}
  assert.equal((await send(rr,'PUT',request,0,viewer)).status,404)
  assert.equal((await send(rr,'PUT',request,0)).status,422)
  const syntheticRun=async(scheduled:boolean)=>{
    const k='scheduled/'+crypto.randomUUID()
    const row=await requestRun(env,r,owner,k,null,k,Date.now()+600000,'check',null,scheduled)
    await sql(env.DB,"UPDATE run SET status='succeeded',artifact_key='schedule.json',expires_at=? WHERE id=?",Date.now()+600000,row.id).run()
    return row.id
  }
  const content={report:fixture.report,findings:[],proposals:[],policy:{...defaultPolicy,inference:{enabled:true}},policySource:{path:'docs-maintenance.yaml',revision:canonical,text:'schema_version: "1"'},
    hostedContext:{excerpts:[{id:'d1',kind:'documentation',path:'docs/start.md',line:1,blob_id:'b'.repeat(40),excerpt:'Run the setup command for your workspace.'}],limitations:[]}}
  await env.ARTIFACTS.put('schedule.json',JSON.stringify(content))
  const beforeGrant=await syntheticRun(true)
  let calls=0
  env.AI={run:async()=>{calls++;return Response.json({choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:'{"findings":[]}'}}],usage:{prompt_tokens:90,completion_tokens:10,total_tokens:100}})}} as unknown as Ai
  const approved=await send(rr,'PUT',request,0)
  assert.equal(approved.status,201,await approved.clone().text())
  await scheduledHostedReview(env,beforeGrant)
  await scheduledHostedReview(env,await syntheticRun(false)) // A caller cannot forge scheduler provenance with the same prefix.
  assert.equal(calls,0)
  const dueAt=Date.now()-1000
  await sql(env.DB,'UPDATE repository SET approved_by=?,schedule_json=?,next_schedule_at=?,last_schedule_at=0 WHERE id=?',
    owner,JSON.stringify({enabled:true,cron:'0 9 * * 1',timezone:'UTC',window_minutes:180,minimum_interval_hours:168}),dueAt,repo).run()
  await schedules(env)
  const due=await sql(env.DB,'SELECT id FROM run WHERE repository_id=? AND request_key=?',repo,'scheduled/'+dueAt).first<string>('id')
  assert.ok(due)
  // Resume a queue delivery after a successfully persisted deterministic assessment.
  await sql(env.DB,"UPDATE run SET status='succeeded',artifact_key='schedule.json',expires_at=? WHERE id=?",Date.now()+600000,due).run()
  const job=await sql(env.DB,"SELECT id FROM job WHERE kind='assessment' AND resource_id=?",due).first<string>('id')
  assert.ok(job)
  await consume(env,job)
  assert.equal(await sql(env.DB,'SELECT state FROM job WHERE id=?',job).first('state'),'done')
  assert.equal(calls,1)
  await scheduledHostedReview(env,due)
  await scheduledHostedReview(env,await syntheticRun(true))
  type GrantState = {grant:{used_credits:number;attempts_used:number;active:boolean}}
  const current=await (await send(rr)).json() as GrantState
  assert.equal(current.grant.attempts_used,1)
  assert.equal(current.grant.used_credits,1)
  assert.equal(current.grant.active,false)
  assert.equal(calls,1)
  const scheduledReceipt = await sql(env.DB,'SELECT id FROM hosted_review WHERE run_id=?',due).first<string>('id')
  assert.ok(scheduledReceipt)
  await sql(env.DB,'UPDATE hosted_review SET created_at=?,expires_at=? WHERE id=?',
    new Date(Date.now() - 32 * 86400000).toISOString(),Date.now()-1,scheduledReceipt).run()
  await retention(env)
  const aged = await (await send(rr.replace('/schedule','/history?limit=100'))).json() as {data:{id:string}[]}
  assert.ok(!aged.data.some(row=>row.id===scheduledReceipt))
  const accounting = await sql(env.DB,'SELECT state,finding_count,findings_json FROM hosted_review WHERE id=?',scheduledReceipt).first()
  assert.deepEqual(accounting,{state:'completed',finding_count:null,findings_json:null})
  assert.equal(((await (await send(rr)).json()) as GrantState).grant.used_credits, 1)
  const renewed=await send(rr,'PUT',{...request,max_credits:2},1)
  assert.equal(renewed.status,200,await renewed.clone().text())
  const pending=await syntheticRun(true)
  await sql(env.DB,"UPDATE repository SET approved_policy_digest=NULL WHERE id=?",repo).run()
  await scheduledHostedReview(env,pending)
  assert.equal(calls,1)
  await sql(env.DB,"UPDATE repository SET approved_policy_digest=policy_digest WHERE id=?",repo).run()
  assert.equal((await send(rr,'DELETE',undefined,2)).status,204)
  await scheduledHostedReview(env,pending)
  assert.equal(calls,1)
  // An undelivered result uses the last permitted attempt and zero credits.
  const capped = await send(rr,'PUT',request,3)
  assert.equal(capped.status,200,await capped.clone().text())
  const before = (await readBudget(env,workspace)).units_used
  env.AI={run:async()=>{calls++;throw new Error('Synthetic provider interruption')}} as unknown as Ai
  await assert.rejects(scheduledHostedReview(env,await syntheticRun(true)),/no included credit/)
  const after = await (await send(rr)).json() as GrantState
  assert.equal(after.grant.attempts_used,1)
  assert.equal(after.grant.used_credits,0)
  assert.equal(after.grant.active,false)
  assert.equal((await readBudget(env,workspace)).units_used,before)
  await scheduledHostedReview(env,await syntheticRun(true))
  assert.equal(calls,2)
  const fresh = await send(rr,'PUT',request,4)
  assert.equal(fresh.status,200,await fresh.clone().text())
  await sql(env.DB,"UPDATE scheduled_review_grant SET disclosure_digest='superseded' WHERE repository_id=?",repo).run()
  assert.equal(((await (await send(rr)).json()) as GrantState).grant.active,false)
  await scheduledHostedReview(env,await syntheticRun(true))
  assert.equal(calls,2)
})

test('indexed repository route previews the full approved corpus before dispatch and reuses private R2 vectors',async()=>{
  const rr='/repos/'+repo+'/inference/hosted'
  const id=crypto.randomUUID(), key=workspace+'/'+repo+'/'+id+'/assessment.json'
  const policy=await policyDigest(defaultPolicy)
  await sql(env.DB,'UPDATE repository SET policy_digest=? WHERE id=?',policy,repo).run()
  await sql(env.DB,`INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,mode,status,created_at,artifact_key,expires_at)
    VALUES(?,?,?,?,?,?,'check','succeeded',?,?,?)`,id,workspace,repo,owner,id,id,new Date().toISOString(),key,Date.now()+600000).run()
  const tree='a'.repeat(40), blob='b'.repeat(40), get=globalThis.fetch
  const content='# Read the setup guide\nOpen your workspace settings to configure the service.'
  await env.ARTIFACTS.put(key,JSON.stringify({policy:defaultPolicy,report:{...fixture.report,policy_digest:policy}}))
  let current=canonical, embedded=0
  globalThis.fetch=async(input,init)=>{
    const path=new URL(new Request(input,init).url).pathname
    if(path.endsWith('/git/ref/heads/main'))return Response.json({object:{sha:current}})
    if(path.endsWith('/git/commits/'+canonical))return Response.json({sha:canonical,parents:[],tree:{sha:tree}})
    if(path.endsWith('/git/trees/'+tree))return Response.json({truncated:false,tree:[{type:'blob',mode:'100644',path:'docs/setup.md',sha:blob,size:content.length}]})
    if(path.endsWith('/git/blobs/'+blob))return Response.json({encoding:'base64',sha:blob,size:content.length,content:btoa(content)})
    return get(input,init)
  }
  env.HOSTED_AI_ENABLED='true'
  env.AI={run:async(model:string,input:{text:string[]})=>{
    if(model==='@cf/baai/bge-base-en-v1.5'){
      embedded++
      assert.ok(input.text.some(t=>t.includes('Open your workspace settings')))
      return {data:input.text.map(()=>Array.from({length:768},()=>1))}
    }
    return Response.json({choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:'{"findings":[]}'}}],usage:{prompt_tokens:80,completion_tokens:8,total_tokens:88}})
  }} as unknown as Ai
  try {
    const disclosure=await (await send(rr)).json() as {disclosure_digest:string}
    for(const reader_task of ['setup','guide']) {
      const path=rr+'/context?index_repository=true&run_id='+id+'&reader_task='+reader_task
      const preview=await send(path)
      assert.equal(preview.status,200,await preview.clone().text())
      const {context_digest}=await preview.json() as {context_digest:string}
      const request={index_repository:true,consent:true,run_id:id,model_id:'llama',disclosure_digest:disclosure.disclosure_digest,context_digest,reader_task}
      if(reader_task==='setup'){
        assert.equal(embedded,0)
        assert.equal((await send(rr+'/reviews','POST',{...request,consent:false})).status,422)
        assert.equal((await send(rr+'/reviews','POST',request,undefined,viewer)).status,404)
        current='c'.repeat(40)
        assert.equal((await send(rr+'/reviews','POST',request)).status,409)
        current=canonical
        assert.equal(embedded,0)
      }
      const response=await send(rr+'/reviews','POST',request)
      assert.equal(response.status,201,await response.clone().text())
      assert.equal(embedded,1)
      assert.ok(await env.ARTIFACTS.head(key+'.index'))
    }
  } finally {globalThis.fetch=get}
})

test('expiry releases stranded included credits, preserves native cost holds and delivered units, and removes source artifacts', async () => {
  const now=Date.now()
  const expired=crypto.randomUUID(), current=crypto.randomUUID(), removed=crypto.randomUUID()
  for(const [id,expires] of [[expired,now-1],[current,now+3600000],[removed,now+3600000]] as const){
    const artifact=workspace+'/'+repo+'/'+id+'/report.json'
    await sql(env.DB,`INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,status,created_at,artifact_key,expires_at)
      VALUES(?,?,?,?,?,?,'succeeded',?,?,?)`,id,workspace,repo,owner,id,id,new Date(now).toISOString(),artifact,expires).run()
    if(id===expired){await env.ARTIFACTS.put(artifact,'fixture');await env.ARTIFACTS.put(artifact+'.index','vectors')}
  }
  const rows = [
    {run:expired,provider:'cloudflare',state:'dispatched',usage:'reserved',expected:'released'},
    {run:expired,provider:'openai',state:'dispatched',usage:'reserved',expected:'reserved'},
    {run:expired,provider:'cloudflare',state:'completed',usage:'settled',expected:'settled'},
    {run:current,provider:'cloudflare',state:'dispatched',usage:'reserved',expected:'reserved'},
    {run:removed,provider:'cloudflare',state:'dispatched',usage:'reserved',expected:'released'},
  ].map(item=>({...item,id:crypto.randomUUID()}))
  for(const row of rows){
    const native=row.provider==='openai'
    await sql(env.DB,`INSERT INTO hosted_review(id,workspace_id,repository_id,run_id,actor_id,model_id,provider,reader_task,generation,
      head_sha,policy_digest,context_digest,disclosure_digest,request_key,state,created_at,expires_at,findings_json)
      VALUES(?,?,?,?,?,?,?,'guide',0,'head','policy',?,'disclosure',?,?,?,?,?)`,row.id,workspace,repo,row.run,owner,native?'openai':'llama',row.provider,
      row.id,row.id,row.state,new Date(now).toISOString(),row.run===expired?now-1:now+3600000,row.state==='completed'?'[]':null).run()
    await sql(env.DB,`INSERT INTO usage_reservation(workspace_id,effect_id,period,max_cost,units,status,actual_cost,billing_kind,run_id)
      VALUES(?,?,?,?,1,?,?,?,?)`,workspace,row.id,new Date(now).toISOString().slice(0,7),native?1000:0,row.usage,
      row.usage==='settled'?0:null,native?'byok':'hosted',row.run).run()
  }
  await sql(env.DB,'DELETE FROM run WHERE id=?',removed).run()
  await retention(env)
  await retention(env)
  for(const row of rows){
    assert.equal(await sql(env.DB,'SELECT status FROM usage_reservation WHERE workspace_id=? AND effect_id=?',workspace,row.id).first('status'),row.expected)
    const receipt=await sql(env.DB,'SELECT state,findings_json FROM hosted_review WHERE workspace_id=? AND id=?',workspace,row.id).first<{state:string;findings_json:string|null}>()
    if(row.run===removed)assert.equal(receipt,null)
    else if(row.run===expired){assert.equal(receipt?.state,row.state==='completed'?'completed':'uncertain');assert.equal(receipt?.findings_json,null)}
    else assert.equal(receipt?.state,'dispatched')
  }
  const artifact=workspace+'/'+repo+'/'+expired+'/report.json'
  assert.equal(await env.ARTIFACTS.get(artifact),null)
  assert.equal(await env.ARTIFACTS.get(artifact+'.index'),null)
})

test('source exports carry only the authorized repository generation and inherit the earliest review expiry', async () => {
  const id=crypto.randomUUID(), oldRun=crypto.randomUUID(), selected=crypto.randomUUID(), review=crypto.randomUUID()
  const initial=Date.now(), reviewExpiry=initial+120000, artifactExpiry=initial+300000
  const r=await sql(env.DB,'UPDATE repository SET generation=generation+1 WHERE id=? RETURNING generation,policy_digest,source_sha',repo)
    .first<{generation:number;policy_digest:string;source_sha:string}>()
  assert.ok(r)
  for(const [run,generation,created] of [[selected,r.generation,initial],[oldRun,r.generation-1,initial+10000]] as const){
    const artifact=workspace+'/'+repo+'/'+run+'/export-fixture.json'
    await env.ARTIFACTS.put(artifact,JSON.stringify({source_fixture:run}))
    await sql(env.DB,`INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,status,created_at,artifact_key,expires_at,generation)
      VALUES(?,?,?,?,?,?,'succeeded',?,?,?,?)`,run,workspace,repo,owner,run,run,new Date(created).toISOString(),artifact,artifactExpiry,generation).run()
  }
  await sql(env.DB,`INSERT INTO hosted_review(id,workspace_id,repository_id,run_id,actor_id,model_id,reader_task,generation,
    head_sha,policy_digest,context_digest,disclosure_digest,request_key,state,created_at,expires_at,findings_json)
    VALUES(?,?,?,?,?,'llama','guide',?,?,?,?,'disclosure',?,'completed',?,?,'[]')`,review,workspace,repo,selected,owner,r.generation,
    r.source_sha,r.policy_digest,review,review,new Date(initial).toISOString(),reviewExpiry).run()
  await sql(env.DB,`INSERT INTO data_job(id,workspace_id,actor_id,kind,request_key,created_at,include_source)
    VALUES(?,?,?,'export',?,?,1)`,id,workspace,owner,id,new Date(initial).toISOString()).run()
  await exportWorkspace(env,id)
  assert.equal(await sql(env.DB,'SELECT expires_at FROM data_job WHERE id=?',id).first('expires_at'),reviewExpiry)
  const download=()=>send('/exports/'+id+'/download'), valid=await download()
  assert.equal(valid.status,200,await valid.clone().text())
  const bundle=await valid.json() as {repositories:{repository:{generation?:number};latest_assessment:{source_fixture:string};ai_reviews:{id:string}[]}[]}
  assert.equal(bundle.repositories[0].latest_assessment.source_fixture,selected)
  assert.deepEqual(bundle.repositories[0].ai_reviews.map(entry=>entry.id),[review])
  assert.ok(!JSON.stringify(bundle).includes(oldRun))
  const key=workspace+'/exports/'+id, original=JSON.stringify(bundle)
  delete bundle.repositories[0].repository.generation
  await env.ARTIFACTS.put(key,JSON.stringify(bundle))
  assert.equal((await download()).status,410)
  await env.ARTIFACTS.put(key,original)
  await sql(env.DB,'UPDATE repository SET generation=generation+1 WHERE id=?',repo).run()
  assert.equal((await download()).status,410)
})

test('manual review defaults persist across sessions, respect committed policy and reject changed consent before spending', async () => {
  const path = '/repos/' + repo + '/inference/hosted'
  const settings = path + '/defaults'
  const run = crypto.randomUUID(), artifactKey = run + '/report.json'
  const key = crypto.randomUUID()
  const excerpts = [{id:'d1', kind:'documentation', path:'docs/start.md', line:1, excerpt:'Connect your repository.', blob_id:'b'.repeat(40)}]
  const r = await sql(env.DB, 'SELECT generation FROM repository WHERE id=?', repo).first<{generation:number}>()
  assert.ok(r)
  env.HOSTED_AI_ENABLED = 'true'
  env.NATIVE_BYOK_ENABLED = 'true'
  let calls = 0
  env.AI = {run:async () => {
    calls++
    return Response.json({choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:'{"findings":[]}'}}],usage:{prompt_tokens:30,completion_tokens:7,total_tokens:37}})
  }} as unknown as Ai
  await sql(env.DB, `INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,mode,status,created_at,completed_at,artifact_key,expires_at,generation)
    VALUES(?,?,?,?,?,?,'check','succeeded',?,?,?,?,?)`, run,workspace,repo,owner,run,run,new Date().toISOString(),new Date().toISOString(),artifactKey,Date.now()+600000,r.generation).run()
  const changePolicy = async (inference: NonNullable<typeof defaultPolicy.inference>) => {
    const policy = {...defaultPolicy, inference}
    const digest = await policyDigest(policy)
    await sql(env.DB,'UPDATE repository SET source_sha=?,policy_digest=? WHERE id=?',canonical,digest,repo).run()
    await env.ARTIFACTS.put(artifactKey,JSON.stringify({report:{...fixture.report,policy_digest:digest},policy,findings:[],proposals:[],hostedContext:{excerpts,limitations:[]}}))
  }
  type State = {model_id:string; source:string; available:boolean; reason:string|null; revision:number; index_repository:boolean}
  const get = async () => {
    const result = await send(settings)
    assert.equal(result.status,200,await result.clone().text())
    return result.json() as Promise<State>
  }
  const save = (model_id:string, index_repository:boolean, revision:number) =>
    send(settings,'PUT',{model_id,index_repository},revision)
  await changePolicy({enabled:true})
  const first = await get()
  assert.equal(first.model_id,'llama')
  assert.equal(first.revision,0)
  assert.equal(first.index_repository,false)
  assert.equal(first.source,'included')
  assert.equal((await send(settings,'GET',undefined,undefined,viewer)).status,404)
  assert.equal((await send(settings,'PUT',{model_id:'llama',index_repository:true},0,viewer)).status,404)
  assert.equal((await save('gemma',false,0)).status,422)
  assert.equal((await save('openai',false,0)).status,422)
  await sql(env.DB,"INSERT INTO reader_credential(id,workspace_id,repository_id,provider,label,envelope,generation) VALUES(?,?,?,'openai','Test key','unused',?)",key,workspace,repo,r.generation).run()
  assert.equal((await save('openai',true,0)).status,422)
  const concurrent = await Promise.all([save('openai',false,0),save('openai',false,0)])
  assert.deepEqual(concurrent.map(res => res.status).sort(),[200,409])
  const saved = await get()
  assert.equal(saved.model_id,'openai')
  assert.equal(saved.available,true)
  assert.equal(saved.source,'repository')
  await sql(env.DB,'DELETE FROM reader_credential WHERE id=?',key).run()
  const revoked = await get()
  assert.equal(revoked.model_id,'openai')
  assert.equal(revoked.available,false)
  assert.match(revoked.reason!,/project key/)
  await changePolicy({enabled:true,profile_ref:'cloudflare-llama',repository_index:false})
  const pinned = await get()
  assert.equal(pinned.source,'policy')
  assert.equal(pinned.model_id,'llama')
  assert.equal((await save('llama',true,1)).status,422)
  await changePolicy({enabled:true})
  assert.equal((await save('llama',true,1)).status,200)
  assert.equal((await get()).index_repository,true)
  const profile = await (await send(path)).json() as {disclosure_digest:string}
  const context = await (await send(path+'/context?run_id='+run)).json() as {context_digest:string}
  const review = (defaults_revision:number) => send(path+'/reviews','POST',{
    run_id:run,model_id:'llama',disclosure_digest:profile.disclosure_digest,context_digest:context.context_digest,consent:true,defaults_revision})
  assert.equal((await review(2)).status,409) // Omitting the saved index preference changes what is disclosed.
  assert.equal((await save('llama',false,2)).status,200)
  assert.equal((await review(2)).status,409)
  assert.equal(calls,0)
  const completed = await review(3)
  assert.equal(completed.status,201,await completed.clone().text())
  assert.equal(calls,1)
  gitAllowed = false
  try { assert.equal((await send(settings)).status,404) }
  finally {gitAllowed = true}
  await sql(env.DB,"INSERT INTO reader_credential(id,workspace_id,repository_id,provider,label,envelope,generation) VALUES(?,?,?,'openai','Old connection','unused',?)",key,workspace,repo,r.generation).run()
  await sql(env.DB,'UPDATE repository SET generation=generation+1 WHERE id=?',repo).run()
  const connections = await (await send('/repos/'+repo+'/inference/providers')).json() as {providers:{id:string;credential:unknown}[]}
  assert.equal(connections.providers.find(p => p.id === 'openai')?.credential,null)
  const reinstalled = await get()
  assert.equal(reinstalled.revision,0)
  assert.equal(reinstalled.source,'included')
  assert.equal(reinstalled.index_repository,false)
  assert.equal(reinstalled.available,false)
  assert.match(reinstalled.reason!,/assessment/)
  const previousFetch = globalThis.fetch
  try {
    globalThis.fetch = async (input, init) => {
      const request = new Request(input,init)
      if (new URL(request.url).origin === 'https://api.github.com') return previousFetch(input,init)
      assert.equal(request.method, 'GET')
      assert.equal(request.url, 'https://api.openai.com/v1/models/'+nativeModels[0].model)
      return Response.json({id:nativeModels[0].model})
    }
    const reconnected = await send('/repos/'+repo+'/inference/providers/openai/credential','PUT',
      {label:'New key',secret:fakeKey,commercial_data_policy_attested:true},0)
    assert.equal(reconnected.status,201,await reconnected.clone().text())
    const connection = await reconnected.json() as {id:string; revision:number}
    assert.notEqual(connection.id,key)
    assert.equal(connection.revision,1)
  } finally {globalThis.fetch=previousFetch}
})

test('finding triage binds the retained review, current grant and revision, and expires without retaining source text', async () => {
  const base = '/repos/' + repo + '/inference'
  const original = await sql(env.DB,'SELECT generation,source_sha,policy_digest FROM repository WHERE id=?',repo)
    .first<{generation:number;source_sha:string;policy_digest:string}>()
  assert.ok(original)
  const expiry = Date.now()+600000, time = new Date().toISOString()
  const findingId = 'a'.repeat(64)
  const excerpt = {id:'d1',kind:'documentation',path:'docs/setup.md',line:3,excerpt:'Read the setup guide.',blob_id:'c'.repeat(40)}
  const finding = {id:findingId,kind:'editorial_question',summary:'Which setup guide?',recommendation:'Identify the setup guide.',replacement:null,documentation:excerpt,source:excerpt}
  const create = async () => {
    const run = crypto.randomUUID(), review = crypto.randomUUID()
    await sql(env.DB,`INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,mode,status,created_at,artifact_key,expires_at,generation)
      VALUES(?,?,?,?,?,?,'check','succeeded',?,?,?,?)`,run,workspace,repo,owner,run,run,time,run+'/test.json',expiry,original.generation).run()
    await sql(env.DB,`INSERT INTO hosted_review(id,workspace_id,repository_id,run_id,actor_id,model_id,reader_task,generation,head_sha,policy_digest,
      context_digest,disclosure_digest,request_key,state,created_at,expires_at,findings_json)
      VALUES(?,?,?,?,?,'llama','setup',?,?,?,?,?,?,'completed',?,?,?)`,review,workspace,repo,run,owner,original.generation,original.source_sha,
      original.policy_digest,review,review,review,time,expiry,JSON.stringify([finding])).run()
    return {run,review}
  }
  const a = await create(), b = await create()
  const action = (review:string) => base+'/reviews/'+review+'/findings/'+findingId+'/disposition'
  const get = async (review:string) => {
    const response = await send(base+'/hosted/history/'+review)
    assert.equal(response.status,200,await response.clone().text())
    const {findings} = await response.json() as {findings:{id:string;disposition:{status:string;revision:number};can_prepare_patch:boolean}[]}
    return findings.find(f => f.id===findingId)!
  }
  const put = (review:string,status:string,rev:number) => send(action(review),'PUT',{status},rev)
  const active = {status:'open',revision:0}
  try {
    assert.deepEqual((await get(a.review)).disposition,active)
    assert.equal((await send(action(a.review),'PUT',{status:'dismissed'},0,viewer)).status,404)
    assert.equal((await send(action(a.review),'PUT',{status:'dismissed',reason:excerpt.excerpt},0)).status,422)
    assert.equal((await send(action(a.review),'PUT',{status:'dismissed'})).status,409)
    assert.equal((await send(action(a.review).replace(findingId,'0'.repeat(64)),'PUT',{status:'dismissed'},0)).status,404)
    assert.equal((await put(crypto.randomUUID(),'dismissed',0)).status,404)
    await sql(env.DB,"UPDATE repo_grant SET role='read' WHERE workspace_id=? AND repository_id=? AND user_id=?",workspace,repo,owner).run()
    assert.equal((await put(a.review,'dismissed',0)).status,404)
    await sql(env.DB,"UPDATE repo_grant SET role='maintain' WHERE workspace_id=? AND repository_id=? AND user_id=?",workspace,repo,owner).run()
    await sql(env.DB,"UPDATE membership SET role='maintainer' WHERE workspace_id=? AND user_id=?",workspace,owner).run()
    assert.deepEqual(await (await put(a.review,'open',0)).json(),active)
    const writes = await Promise.all([put(a.review,'dismissed',0),put(a.review,'dismissed',0)])
    for (const response of writes) {
      assert.equal(response.status,200,await response.clone().text())
      assert.deepEqual(await response.json(),{status:'dismissed',revision:1})
    }
    assert.equal(await sql(env.DB,"SELECT count(*) AS n FROM audit WHERE action='reader_finding.dismissed' AND resource_id=?",a.review).first('n'),1)
    const visible = await get(a.review)
    assert.deepEqual(visible.disposition,{status:'dismissed',revision:1})
    assert.equal(visible.can_prepare_patch,false)
    assert.deepEqual((await get(b.review)).disposition,active)
    assert.equal((await put(a.review,'open',0)).status,409)
    await sql(env.DB,'UPDATE repository SET source_sha=? WHERE id=?','2'.repeat(40),repo).run()
    assert.equal((await put(a.review,'open',1)).status,404)
    await sql(env.DB,'UPDATE repository SET source_sha=?,policy_digest=? WHERE id=?',original.source_sha,'outdated',repo).run()
    assert.equal((await put(a.review,'open',1)).status,404)
    await sql(env.DB,'UPDATE repository SET policy_digest=?,generation=generation+1 WHERE id=?',original.policy_digest,repo).run()
    assert.equal((await put(a.review,'open',1)).status,404)
    await sql(env.DB,'UPDATE repository SET generation=? WHERE id=?',original.generation,repo).run()
    const reopened = await put(a.review,'open',1)
    assert.equal(reopened.status,200,await reopened.clone().text())
    assert.deepEqual(await reopened.json(),{status:'open',revision:2})
    assert.equal((await put(a.review,'dismissed',0)).status,409)
    const stored = await sql(env.DB,'SELECT * FROM hosted_finding_disposition WHERE review_id=?',a.review).first()
    assert.ok(stored)
    assert.doesNotMatch(JSON.stringify(stored),/docs\/setup|Read the setup guide|Which setup guide/)
    await sql(env.DB,'UPDATE run SET expires_at=? WHERE id=?',Date.now()-1,a.run).run()
    assert.equal((await put(a.review,'dismissed',2)).status,404)
    await retention(env)
    assert.equal(await sql(env.DB,'SELECT 1 FROM hosted_finding_disposition WHERE review_id=?',a.review).first(),null)
  } finally {
    await env.DB.batch([
      sql(env.DB,'UPDATE repository SET generation=?,source_sha=?,policy_digest=? WHERE id=?',original.generation,original.source_sha,original.policy_digest,repo),
      sql(env.DB,"UPDATE membership SET role='owner' WHERE workspace_id=? AND user_id=?",workspace,owner),
      sql(env.DB,"UPDATE repo_grant SET role='admin' WHERE workspace_id=? AND repository_id=? AND user_id=?",workspace,repo,owner),
      sql(env.DB,'DELETE FROM run WHERE id IN (?,?)',a.run,b.run),
    ])
  }
})

test('a partial paired navigation result preserves measured coverage on replay and expires with its details',async()=>{
  const route='/repos/'+repo+'/inference/hosted', run=crypto.randomUUID(), artifactKey=run+'/coverage.json'
  const expires=Date.now()+600000
  const original=await sql(env.DB,'SELECT generation,policy_digest,source_sha FROM repository WHERE id=?',repo)
    .first<{generation:number;policy_digest:string;source_sha:string}>()
  assert.ok(original)
  const previousAI=env.AI, previousEnabled=env.HOSTED_AI_ENABLED
  const excerpts=[
    ['guide.md','Read [usage](./usage).'],['usage.md','Configure your workspace to see usage.'],
    ['index.md','Read [help](./help).'],['help.md','Look up your account before asking for help.'],
  ].map(([path,excerpt],i)=>({id:'d'+(i+1),kind:'documentation',path:'docs/'+path,line:1,excerpt,blob_id:'a'.repeat(40)}))
  const hostedContext={excerpts,limitations:[],graph:[{from:'d1',to:'d2',relation:'links'},{from:'d3',to:'d4',relation:'links'}]}
  const coverage={assessed:1,total:2}
  let calls=0
  try {
    env.HOSTED_AI_ENABLED='true'
    env.AI={run:async()=>{
      calls++
      const readings=[{pair:'p1',verdict:'aligned',evidence:'L1'},{pair:'p2',verdict:'insufficient',evidence:'none'}]
      return Response.json({choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({readings})}}],
        usage:{prompt_tokens:110,completion_tokens:80,total_tokens:190}})
    }} as unknown as Ai
    await env.DB.batch([
      sql(env.DB,'UPDATE repository SET source_sha=?,policy_digest=? WHERE id=?',canonical,fixture.report.policy_digest,repo),
      sql(env.DB,`INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,mode,status,created_at,artifact_key,expires_at,generation)
        VALUES(?,?,?,?,?,?,'check','succeeded',?,?,?,?)`,run,workspace,repo,owner,run,run,new Date().toISOString(),artifactKey,expires,original.generation),
    ])
    await env.ARTIFACTS.put(artifactKey,JSON.stringify({report:fixture.report,findings:[],proposals:[],
      policy:{...defaultPolicy,inference:{enabled:true}},hostedContext}))
    const preview=await send(route+'/context?run_id='+run+'&reader_task=navigation')
    assert.equal(preview.status,200,await preview.clone().text())
    const context=await preview.json() as {context_digest:string}
    assert.ok(!('navigation_coverage' in context))
    const profile=await (await send(route)).json() as {disclosure_digest:string}
    const request={run_id:run,model_id:'llama',reader_task:'navigation',context_digest:context.context_digest,disclosure_digest:profile.disclosure_digest,consent:true}
    const created=await send(route+'/reviews','POST',request)
    assert.equal(created.status,201,await created.clone().text())
    const review=await created.json() as {id:string;findings:unknown[];navigation_coverage:typeof coverage}
    assert.deepEqual(review.navigation_coverage,coverage)
    assert.deepEqual(review.findings,[])
    for(const response of [await send(route+'/reviews','POST',request),await send(route+'/history/'+review.id)]) {
      assert.equal(response.status,200)
      assert.deepEqual((await response.json() as typeof review).navigation_coverage,coverage)
    }
    assert.equal(calls,1)
    const history=await (await send(route+'/history')).json() as {data:{id:string}[]}
    const listed=history.data.find(row=>row.id===review.id)
    assert.ok(listed && !('navigation_coverage' in listed))
    await sql(env.DB,'UPDATE hosted_review SET expires_at=? WHERE id=?',Date.now()-1,review.id).run()
    await retention(env)
    assert.deepEqual(await sql(env.DB,'SELECT navigation_assessed,navigation_total FROM hosted_review WHERE id=?',review.id).first(),
      {navigation_assessed:null,navigation_total:null})
    assert.equal((await send(route+'/history/'+review.id)).status,404)
  } finally {
    env.AI=previousAI
    env.HOSTED_AI_ENABLED=previousEnabled
    await env.DB.batch([
      sql(env.DB,'UPDATE repository SET source_sha=?,policy_digest=? WHERE id=?',original.source_sha,original.policy_digest,repo),
      sql(env.DB,'DELETE FROM usage_reservation WHERE workspace_id=? AND run_id=?',workspace,run),
      sql(env.DB,'DELETE FROM run WHERE id=?',run),
    ])
    await env.ARTIFACTS.delete(artifactKey)
  }
})

test('page review consent binds its path and commit, preserves run quotas and erases the selected filename with source detail',async()=>{
  const route='/repos/'+repo+'/inference/hosted', run=crypto.randomUUID(), artifactKey=run+'/scope.json'
  const a='docs/getting-started.md', b='docs/plans.md'
  const guide='Connect your first project from the settings page.'
  const plans='A free account includes one project.'
  const configuration={...defaultPolicy,inference:{enabled:true,max_units_per_run:1}}
  const policy=await policyDigest(configuration)
  const before=await sql(env.DB,'SELECT generation,source_sha,policy_digest FROM repository WHERE id=?',repo)
    .first<{generation:number;source_sha:string;policy_digest:string}>()
  assert.ok(before)
  const get=globalThis.fetch, previousAI=env.AI, previousEnabled=env.HOSTED_AI_ENABLED
  const ctx=(query:Record<string,string>,actor=owner)=>send(route+'/context?'+new URLSearchParams({run_id:run,...query}),undefined,undefined,undefined,actor)
  const readPreview=async(query:Record<string,string>)=>{
    const res=await ctx(query)
    assert.equal(res.status,200,await res.clone().text())
    return res.json() as Promise<{page_path?:string;head_sha:string;context_digest:string;limitations:string[];can_review_navigation?:boolean}>
  }
  let dispatches=0, embeddings=0
  try {
    env.HOSTED_AI_ENABLED='true'
    env.AI={run:async(model:string,input:{text:string[]})=>{
      if (model==='@cf/baai/bge-base-en-v1.5') {
        embeddings++
        return {data:input.text.map(()=>Array.from({length:768},()=>1))}
      }
      dispatches++
      return Response.json({choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:'{"findings":[]}'}}],
        usage:{prompt_tokens:100,completion_tokens:10,total_tokens:110}})
    }} as unknown as Ai
    globalThis.fetch=pageGit({[a]:guide+'\n\nSee [plans](./plans.md).',[b]:plans},get)
    await env.DB.batch([
      sql(env.DB,'UPDATE repository SET source_sha=?,policy_digest=? WHERE id=?',canonical,policy,repo),
      sql(env.DB,`INSERT INTO run(id,workspace_id,repository_id,actor_id,request_key,request_hash,mode,status,created_at,artifact_key,expires_at,generation,expected_head)
        VALUES(?,?,?,?,?,?,'check','incomplete',?,?,?,?,?)`,run,workspace,repo,owner,run,run,new Date().toISOString(),artifactKey,Date.now()+600000,before.generation,canonical),
    ])
    await env.ARTIFACTS.put(artifactKey,JSON.stringify({report:{...fixture.report,policy_digest:policy,completed:false},findings:[],proposals:[],policy:configuration,
      hostedContext:{excerpts:[{id:'d1',kind:'documentation',path:a,line:1,excerpt:guide,blob_id:'b'.repeat(40)}],limitations:[]}}))
    assert.equal((await ctx({page_path:a},viewer)).status,404)
    assert.equal((await ctx({page_path:'../private.md'})).status,422)
    assert.equal((await ctx({page_revision:canonical})).status,422)
    assert.equal((await ctx({page_path:a,page_revision:'d'.repeat(40)})).status,409)
    const auto=await readPreview({})
    const first=await readPreview({page_path:a,page_revision:canonical})
    const second=await readPreview({page_path:b})
    const indexed=await readPreview({page_path:a,index_repository:'true'})
    assert.equal(first.page_path,a)
    assert.equal(second.page_path,b)
    assert.equal(auto.page_path,undefined)
    assert.equal(new Set([auto.context_digest,first.context_digest,second.context_digest,indexed.context_digest]).size,4)
    const profile=await (await send(route)).json() as {disclosure_digest:string}
    const request={run_id:run,consent:true,disclosure_digest:profile.disclosure_digest,model_id:'llama',page_path:a,page_revision:canonical,index_repository:true,context_digest:indexed.context_digest}
    const key=crypto.randomUUID()
    const submit=(body:unknown,k=crypto.randomUUID())=>send(route+'/reviews','POST',body,undefined,owner,k)
    assert.equal((await submit({...request,page_path:b})).status,409)
    assert.equal((await submit({...request,context_digest:auto.context_digest})).status,409)
    assert.equal((await submit({...request,page_revision:'f'.repeat(40)})).status,409)
    const nav=await readPreview({page_path:b,reader_task:'navigation'})
    assert.ok(nav.limitations.some(l=>l.includes('No outgoing link')))
    assert.equal(nav.can_review_navigation,false)
    assert.equal((await readPreview({page_path:a,reader_task:'navigation'})).can_review_navigation,true)
    assert.equal(first.can_review_navigation,undefined)
    assert.equal((await submit({...request,index_repository:undefined,page_path:b,reader_task:'navigation',context_digest:nav.context_digest})).status,422)
    assert.equal(embeddings,0)
    assert.equal(dispatches,0)
    const created=await submit(request,key)
    assert.equal(created.status,201,await created.clone().text())
    const result=await created.json() as {id:string;page_path:string;findings:unknown[]}
    assert.deepEqual(result.findings,[])
    assert.equal(result.page_path,a)
    assert.equal((await submit(request,key)).status,200)
    const other={...request,index_repository:undefined,page_path:b,context_digest:second.context_digest}
    assert.equal((await submit(other,key)).status,409)
    assert.equal((await submit(other)).status,429)
    assert.equal(dispatches,1)
    assert.ok(embeddings>0 && await env.ARTIFACTS.head(artifactKey+'.index'))
    const opened=await send(route+'/history/'+result.id)
    assert.equal((await opened.json() as typeof result).page_path,a)
    const history=await (await send(route+'/history')).text()
    assert.ok(!history.includes('page_path') && !history.includes(a))
    assert.equal(await sql(env.DB,'SELECT page_patch_allowed FROM hosted_review WHERE id=?',result.id).first('page_patch_allowed'),0)
    // The prose itself could be patched, but this assessment never authorized a writer.
    const ref=(id:string,path:string,excerpt:string)=>({id,path,kind:'documentation' as const,line:1,blob_id:'a'.repeat(40),excerpt})
    const edit={id:'b'.repeat(64),kind:'supported_edit' as const,summary:'Clarify the available plan.',recommendation:'Use the published plan allowance.',
      original:guide,replacement:plans,documentation:ref('d1',a,guide),source:ref('d2',b,plans),corroborating_quote:plans}
    assert.equal(presentFinding(edit)?.can_prepare_patch,true)
    await sql(env.DB,'UPDATE hosted_review SET findings_json=?,finding_count=1 WHERE id=?',JSON.stringify([edit]),result.id).run()
    const stored=await (await send(route+'/history/'+result.id)).json() as {findings:{can_prepare_patch:boolean}[]}
    assert.deepEqual(stored.findings.map(f=>f.can_prepare_patch),[false])
    await sql(env.DB,'UPDATE hosted_review SET expires_at=? WHERE id=?',Date.now()-1,result.id).run()
    assert.equal((await submit(request,key)).status,409)
    await env.DB.batch([
      sql(env.DB,'UPDATE hosted_review SET expires_at=? WHERE id=?',Date.now()+600000,result.id),
      sql(env.DB,'UPDATE run SET expires_at=? WHERE id=?',Date.now()-1,run),
    ])
    await retention(env)
    assert.equal(await env.ARTIFACTS.head(artifactKey+'.index'),null)
    assert.deepEqual(await sql(env.DB,'SELECT findings_json,page_path,page_patch_allowed FROM hosted_review WHERE id=?',result.id).first(),
      {findings_json:null,page_path:null,page_patch_allowed:null})
    assert.equal((await send(route+'/history/'+result.id)).status,404)
  } finally {
    env.AI=previousAI
    env.HOSTED_AI_ENABLED=previousEnabled
    globalThis.fetch=get
    await env.DB.batch([
      sql(env.DB,'UPDATE repository SET source_sha=?,policy_digest=? WHERE id=?',before.source_sha,before.policy_digest,repo),
      sql(env.DB,'DELETE FROM usage_reservation WHERE workspace_id=? AND run_id=?',workspace,run),
      sql(env.DB,'DELETE FROM run WHERE id=?',run),
    ])
    await env.ARTIFACTS.delete(artifactKey)
  }
})
