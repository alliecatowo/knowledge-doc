import type { Hono } from 'hono'
import { authorizeRepo, requireMember, requireRepo } from './access'
import { body } from './input'
import { reserveUsage, settleUsage, type RunBudget } from './metering'
import { findRun, getArtifact } from './runs'
import { repositoryClient } from './github'
import { headSha } from './snapshot'
import { approvedSnippets, classify, type Decision } from './inference-provider'
import {
  categories,
  configured,
  disclosure,
  disclosureHash,
  maxCost,
  model,
  profile,
  requireEnabled,
  seal,
  unseal,
} from './inference-profile'
import {
  audit,
  denied,
  digest,
  Fault,
  id,
  invalid,
  key,
  list,
  now,
  revision,
  sql,
  stale,
  unavailable,
  type Bindings,
  type Ctx,
  type Repository,
  type Service,
} from './types'

type Credential = {
  id: string
  workspace_id: string
  label: string
  state: string
  revision: number
  created_at: string
  envelope: string | null
}
type Consent = {
  id: string
  repository_id: string
  credential_id: string
  key_revision: number
  repo_generation: number
  policy_digest: string
  disclosure_digest: string
  approved_by: string
  approved_at: string
  state: string
  revision: number
}
const ws = '/api/v1/workspaces/:workspaceId'
const rr = ws + '/repos/:repoId'
const admins = ['owner', 'admin'] as const
const mismatch = () =>
  new Fault(
    409,
    'CONFLICT',
    'This review is already in progress or its outcome requires reconciliation. The service will not repeat an uncertain provider request.',
  )
const management = async (c: Ctx) => requireMember(c, admins)
async function getCredential(c: Ctx, workspace: string, id: string) {
  const row = await sql(
    c.env.DB,
    'SELECT * FROM inference_credential WHERE workspace_id=? AND id=?',
    workspace,
    id,
  ).first<Credential>()
  if (!row) throw denied()
  return row
}
async function credentialFields(c: Ctx, k: Credential) {
  const grants = await sql(
    c.env.DB,
    'SELECT repository_id FROM inference_grant WHERE workspace_id=? AND credential_id=? ORDER BY repository_id',
    k.workspace_id,
    k.id,
  ).all<{ repository_id: string }>()
  // Grant metadata is only exposed to administrators with current access to this repository.
  const visible: string[] = []
  for (const g of grants.results) {
    try {
      await authorizeRepo(c.env, k.workspace_id, g.repository_id, c.get('actor').id, 'admin')
      visible.push(g.repository_id)
    } catch (e) {
      if (!(e instanceof Fault) || ![403, 404].includes(e.status)) throw e
    }
  }
  return {
    id: k.id,
    label: k.label,
    provider: 'openai',
    status: k.state,
    created_at: k.created_at,
    revision: k.revision,
    permitted_repo_ids: visible,
  }
}
const consentFields = (k: Consent) => ({
  id: k.id,
  provider: 'openai',
  profile_ref: profile,
  data_policy_digest: k.disclosure_digest,
  status: k.state,
  approved_at: k.approved_at,
  approved_by_user_id: k.approved_by,
  revision: k.revision,
  execution_mode: 'byok',
})
async function currentConsent(env: Bindings, r: Repository) {
  const known = await sql(
    env.DB,
    `SELECT s.*,k.envelope FROM inference_consent s JOIN inference_grant g
    ON g.workspace_id=s.workspace_id AND g.repository_id=s.repository_id AND g.credential_id=s.credential_id
    JOIN inference_credential k ON k.workspace_id=g.workspace_id AND k.id=g.credential_id
    JOIN repository r ON r.workspace_id=s.workspace_id AND r.id=s.repository_id
    JOIN membership m ON m.workspace_id=s.workspace_id AND m.user_id=s.approved_by
    JOIN repo_grant a ON a.workspace_id=s.workspace_id AND a.repository_id=s.repository_id AND a.user_id=s.approved_by
    WHERE s.workspace_id=? AND s.repository_id=? AND s.state='approved' AND k.state='verified' AND k.revision=s.key_revision
    AND s.repo_generation=r.generation AND r.state IN ('active','preview') AND r.policy_digest=s.policy_digest
    AND s.disclosure_digest=? AND m.status='active' AND m.role IN ('admin','owner') AND a.role='admin'`,
    r.workspace_id,
    r.id,
    await disclosureHash(),
  ).first<Consent & { envelope: string }>()
  if (!known)
    throw new Fault(
      403,
      'PUBLISHING_NOT_AUTHORIZED',
      'Review requires current consent, a verified granted key and the approved repository policy.',
    )
  return known
}
export async function runAdvisory(
  env: Bindings,
  workspace: string,
  effect: string,
  limit: number,
  readKey: () => Promise<string>,
  input: ReturnType<typeof approvedSnippets>,
  runBudget?: RunBudget,
) {
  await requireEnabled(env)
  if (!Number.isSafeInteger(limit) || limit < maxCost)
    throw new Fault(429, 'BUDGET_EXHAUSTED', 'The approved operation cap must cover the disclosed maximum.')
  await sql(
    env.DB,
    "INSERT OR IGNORE INTO inference_effect(id,workspace_id,state,created_at) VALUES (?,?,'prepared',?)",
    effect,
    workspace,
    now(),
  ).run()
  const previous = await sql(
    env.DB,
    'SELECT state,result,cost FROM inference_effect WHERE workspace_id=? AND id=?',
    workspace,
    effect,
  ).first<{ state: string; result: Decision | null; cost: number }>()
  if (previous?.state === 'completed') return { decision: previous.result, cost_micro_usd: previous.cost }
  if (previous?.state !== 'prepared') throw mismatch()
  // A reservation and compare-and-swap make one caller the sole sender for this logical review.
  await reserveUsage(env, workspace, effect, maxCost, 1, 'byok', runBudget)
  const claimed = await sql(
    env.DB,
    "UPDATE inference_effect SET state='dispatched' WHERE workspace_id=? AND id=? AND state='prepared' RETURNING id",
    workspace,
    effect,
  ).first()
  if (!claimed) throw mismatch()
  let providerStarted = false
  try {
    const secret = await readKey()
    let first = true
    const validate = async () => {
      await requireEnabled(env)
      if (first) {
        first = false
        return
      }
      await readKey()
    }
    const result = await classify(secret, input, validate, async () => {
      providerStarted = true
    })
    await settleUsage(env, workspace, effect, result.cost_micro_usd)
    await sql(
      env.DB,
      "UPDATE inference_effect SET state='completed',result=?,cost=? WHERE workspace_id=? AND id=?",
      result.decision,
      result.cost_micro_usd,
      workspace,
      effect,
    ).run()
    return result
  } catch (e) {
    if (e instanceof Fault && e.code === 'INVALID_CREDENTIAL') providerStarted = false
    if (!providerStarted) await settleUsage(env, workspace, effect, null)
    await sql(
      env.DB,
      'UPDATE inference_effect SET state=? WHERE workspace_id=? AND id=?',
      providerStarted ? 'uncertain' : 'failed',
      workspace,
      effect,
    ).run()
    if (e instanceof Fault && !providerStarted) throw e
    throw unavailable(
      providerStarted
        ? 'The provider outcome is uncertain. The authorized amount remains reserved; automatic resend is disabled.'
        : 'The provider preflight failed. No model-generation charge was dispatched.',
    )
  }
}
export function registerInference(app: Hono<Service>) {
  app.get(ws + '/inference/profile', async (c) => {
    await requireMember(c)
    return c.json({
      enabled: await configured(c.env),
      provider: 'openai',
      profile_ref: profile,
      model,
      disclosure,
      data_policy_digest: await disclosureHash(),
      approved_data_categories: categories,
      max_cost_micro_usd: maxCost,
    })
  })
  app.get(ws + '/inference/usage', async (c) => {
    const m = await requireMember(c, ['owner', 'admin', 'billing'])
    const rows = await sql(
      c.env.DB,
      "SELECT id,state,created_at FROM inference_effect WHERE workspace_id=? AND state IN ('dispatched','uncertain') UNION ALL SELECT id,state,created_at FROM hosted_review WHERE workspace_id=? AND state IN ('dispatched','uncertain') ORDER BY created_at DESC LIMIT 25",
      m.workspace_id, m.workspace_id,
    ).all()
    return c.json(list(rows.results))
  })
  app.get(ws + '/credentials', async (c) => {
    const m = await management(c),
      rows = await sql(
        c.env.DB,
        'SELECT id,label,state,created_at,workspace_id,revision FROM inference_credential WHERE workspace_id=? ORDER BY created_at DESC LIMIT 30',
        m.workspace_id,
      ).all<Credential>()
    return c.json(list(await Promise.all(rows.results.map((k) => credentialFields(c, k)))))
  })
  app.post(ws + '/credentials', async (c) => {
    const m = await management(c)
    await requireEnabled(c.env)
    if (new URL(c.req.url).origin !== c.env.APP_ORIGIN || !c.env.APP_ORIGIN.startsWith('https://'))
      throw invalid('Credential submission requires the configured HTTPS origin.')
    const b = await body(c, 'CredentialCreate')
    if (
      b.provider !== 'openai' ||
      b.commercial_data_policy_attested !== true ||
      b.permitted_repo_ids.length > 10 ||
      !b.permitted_repo_ids.length ||
      !Number.isSafeInteger(b.permitted_repo_ids.length)
    )
      throw invalid('Select one to ten repositories and attest your commercial OpenAI project settings.')
    if (
      typeof b.label !== 'string' ||
      !/^[-a-zA-Z0-9 .]{1,40}$/.test(b.label) ||
      /sk-|[a-zA-Z0-9]{18}/i.test(b.label)
    )
      throw invalid('Use a short, non-secret key label.')
    const repos = [...new Set<string>(b.permitted_repo_ids)]
    for (const rid of repos) await authorizeRepo(c.env, m.workspace_id, rid, m.user_id, 'admin')
    const kid = id(),
      crypt = await seal(c.env, m.workspace_id, kid, b.secret)
    try {
      await c.env.DB.batch([
        sql(
          c.env.DB,
          "INSERT INTO inference_credential(id,workspace_id,label,state,envelope,created_at) VALUES (?,?,?,'pending',?,?)",
          kid,
          m.workspace_id,
          b.label,
          crypt,
          now(),
        ),
        ...repos.map((rid) =>
          sql(c.env.DB, 'INSERT INTO inference_grant VALUES (?,?,?)', m.workspace_id, rid, kid),
        ),
        audit(c.env.DB, m.workspace_id, m.user_id, 'credential.created', kid),
      ])
    } catch {
      throw new Fault(
        409,
        'CONFLICT',
        'A credential already exists or the selected grants changed. Refresh before retrying.',
      )
    }
    return c.json(await credentialFields(c, await getCredential(c, m.workspace_id, kid)), 201)
  })
  app.post(ws + '/credentials/:credentialId/rotate', async (c) => {
    const m = await management(c)
    await requireEnabled(c.env)
    const k = await getCredential(c, m.workspace_id, c.req.param('credentialId')!)
    revision(c, k.revision)
    if (k.state === 'revoked') throw stale()
    const b = await c.req.json<any>().catch(() => null)
    if (!b || b.commercial_data_policy_attested !== true)
      throw invalid('Attest the replacement commercial project settings.')
    if (new URL(c.req.url).origin !== c.env.APP_ORIGIN || !c.env.APP_ORIGIN.startsWith('https://'))
      throw invalid('Credential submission requires the configured HTTPS origin.')
    const encrypted = await seal(c.env, m.workspace_id, k.id, b.secret)
    const updates = await c.env.DB.batch([
      sql(
        c.env.DB,
        "UPDATE inference_credential SET state='pending',revision=revision+1,envelope=? WHERE workspace_id=? AND id=? AND revision=? AND state!='revoked'",
        encrypted,
        m.workspace_id,
        k.id,
        k.revision,
      ),
      sql(
        c.env.DB,
        "UPDATE inference_consent SET state='revoked',revision=revision+1 WHERE credential_id=? AND key_revision=? AND state='approved'",
        k.id,
        k.revision,
      ),
      audit(c.env.DB, m.workspace_id, m.user_id, 'credential.rotated', k.id),
    ])
    if (!updates[0].meta.changes) throw stale()
    return c.json(await credentialFields(c, await getCredential(c, m.workspace_id, k.id)))
  })
  app.delete(ws + '/credentials/:credentialId', async (c) => {
    const m = await management(c),
      k = await getCredential(c, m.workspace_id, c.req.param('credentialId')!)
    revision(c, k.revision)
    const updates = await c.env.DB.batch([
      sql(
        c.env.DB,
        "UPDATE inference_credential SET state='revoked',envelope=NULL,revision=revision+1 WHERE workspace_id=? AND id=? AND revision=?",
        m.workspace_id,
        k.id,
        k.revision,
      ),
      sql(
        c.env.DB,
        "UPDATE inference_consent SET state='revoked',revision=revision+1 WHERE workspace_id=? AND credential_id=? AND state='approved' AND EXISTS(SELECT 1 FROM inference_credential WHERE id=? AND state='revoked')",
        m.workspace_id,
        k.id,
        k.id,
      ),
      audit(c.env.DB, m.workspace_id, m.user_id, 'credential.revoked', k.id),
    ])
    if (!updates[0].meta.changes) throw stale()
    return c.body(null, 204)
  })
  app.post(ws + '/credentials/:credentialId/test', async (c) => {
    const m = await management(c),
      k = await getCredential(c, m.workspace_id, c.req.param('credentialId')!),
      b = await body(c, 'CredentialTest')
    const recheck = async () => {
      await management(c)
      const latest = await getCredential(c, m.workspace_id, k.id)
      if (!latest.envelope || latest.revision !== k.revision || latest.state === 'revoked') throw denied()
      return unseal(c.env, m.workspace_id, k.id, latest.envelope)
    }
    key(c)
    const effect = await digest(JSON.stringify(['provider-test', m.workspace_id, k.id, k.revision]))
    const result = await runAdvisory(c.env, m.workspace_id, effect, b.max_cost_micro_usd, recheck, [
      { kind: 'documented', declaration: 'connect(path: string)' },
      { kind: 'previous', declaration: 'connect(path: string)' },
      { kind: 'current', declaration: 'connect(path: string, timeout: number)' },
    ]).catch(async (err) => {
      if (err instanceof Fault && err.code === 'INVALID_CREDENTIAL')
        await sql(
          c.env.DB,
          "UPDATE inference_credential SET state='invalid' WHERE id=? AND workspace_id=? AND revision=? AND state!='revoked'",
          k.id,
          m.workspace_id,
          k.revision,
        ).run()
      throw err
    })
    await recheck()
    if (!result.decision) throw unavailable('Synthetic credential verification returned no valid advisory.')
    const state = await sql(
      c.env.DB,
      "UPDATE inference_credential SET state='verified' WHERE id=? AND workspace_id=? AND revision=? AND state!='revoked'",
      k.id,
      m.workspace_id,
      k.revision,
    ).run()
    if (!state.meta.changes) throw stale()
    return c.json({
      valid: true,
      cost_micro_usd: result.cost_micro_usd,
      message: 'Verified the selected OpenAI profile using synthetic declarations.',
    })
  })
  app.get(rr + '/processing-consents', async (c) => {
    const r = await requireRepo(c, 'admin'),
      rows = await sql(
        c.env.DB,
        'SELECT * FROM inference_consent WHERE workspace_id=? AND repository_id=? ORDER BY approved_at DESC LIMIT 30',
        r.workspace_id,
        r.id,
      ).all<Consent>()
    return c.json(list(rows.results.map(consentFields)))
  })
  app.post(rr + '/processing-consents', async (c) => {
    const r = await requireRepo(c, 'admin')
    await requireEnabled(c.env)
    const b = await body(c, 'ConsentRequest'),
      hash = await disclosureHash()
    if (
      !r.policy_digest ||
      !['preview', 'active'].includes(r.state) ||
      b.provider !== 'openai' ||
      b.profile_ref !== profile ||
      b.execution_mode !== 'byok' ||
      b.consent !== true ||
      b.data_policy_digest !== hash ||
      JSON.stringify([...b.approved_data_categories].sort()) !== JSON.stringify([...categories].sort())
    )
      throw invalid('Approve the exact profile, data categories and latest assessment policy.')
    const candidate = await sql(
      c.env.DB,
      "SELECT k.id,k.revision FROM inference_credential k JOIN inference_grant g ON g.credential_id=k.id AND g.workspace_id=k.workspace_id WHERE g.workspace_id=? AND g.repository_id=? AND k.state='verified'",
      r.workspace_id,
      r.id,
    ).first<{ id: string; revision: number }>()
    if (!candidate) throw invalid('Verify a credential explicitly granted to this repository first.')
    key(c)
    const actor = c.get('actor').id,
      consent = id()
    await c.env.DB.batch([
      sql(
        c.env.DB,
        `UPDATE inference_consent SET state='revoked',revision=revision+1 WHERE workspace_id=? AND repository_id=? AND state='approved'
        AND (key_revision!=? OR credential_id!=? OR repo_generation!=? OR policy_digest!=? OR disclosure_digest!=? OR approved_by!=?)`,
        r.workspace_id,
        r.id,
        candidate.revision,
        candidate.id,
        r.generation,
        r.policy_digest,
        hash,
        actor,
      ),
      sql(
        c.env.DB,
        `INSERT OR IGNORE INTO inference_consent(id,workspace_id,repository_id,credential_id,key_revision,repo_generation,policy_digest,disclosure_digest,approved_by,approved_at,state)
        SELECT ?,r.workspace_id,r.id,k.id,k.revision,r.generation,r.policy_digest,?,?,?,'approved' FROM inference_grant g JOIN inference_credential k ON k.id=g.credential_id AND k.workspace_id=g.workspace_id JOIN repository r ON r.id=g.repository_id AND r.workspace_id=g.workspace_id WHERE r.workspace_id=? AND r.id=? AND k.state='verified' AND k.id=? AND k.revision=? AND r.generation=? AND r.policy_digest=?`,
        consent,
        hash,
        actor,
        now(),
        r.workspace_id,
        r.id,
        candidate.id,
        candidate.revision,
        r.generation,
        r.policy_digest,
      ),
      sql(
        c.env.DB,
        "INSERT INTO audit(id,workspace_id,actor_id,action,resource_id,at) SELECT ?,workspace_id,approved_by,'processing_consent.approved',id,approved_at FROM inference_consent WHERE id=?",
        id(),
        consent,
      ),
    ])
    return c.json(consentFields(await currentConsent(c.env, r)), 201)
  })
  app.delete(rr + '/processing-consents/:consentId', async (c) => {
    const r = await requireRepo(c, 'admin'),
      found = await sql(
        c.env.DB,
        'SELECT * FROM inference_consent WHERE workspace_id=? AND repository_id=? AND id=?',
        r.workspace_id,
        r.id,
        c.req.param('consentId'),
      ).first<Consent>()
    if (!found) throw denied()
    revision(c, found.revision)
    const changed = await sql(
      c.env.DB,
      "UPDATE inference_consent SET state='revoked',revision=revision+1 WHERE id=? AND revision=? AND state='approved'",
      found.id,
      found.revision,
    ).run()
    if (!changed.meta.changes) throw stale()
    await audit(c.env.DB, r.workspace_id, c.get('actor').id, 'processing_consent.revoked', found.id).run()
    return c.body(null, 204)
  })
  app.post(rr + '/inference/reviews', async (c) => {
    const r = await requireRepo(c, 'admin'),
      b = await c.req.json<any>().catch(() => null)
    if (!b || typeof b.run_id !== 'string' || typeof b.finding_id !== 'string')
      throw invalid('Select an existing assessment and finding.')
    await requireEnabled(c.env)
    const run = await findRun(c.env, r, b.run_id),
      artifact = await getArtifact(c.env, run),
      f = artifact.findings.find((f) => f.id === b.finding_id)
    if (
      !f ||
      !artifact.report.completed ||
      !artifact.report.head_sha ||
      artifact.report.head_sha !== r.source_sha ||
      artifact.report.policy_digest !== r.policy_digest
    )
      throw stale()
    const settings = (
      artifact.policy as {
        inference?: {
          enabled?: boolean
          profile_ref?: string
          credential_ref?: string
          max_cost_usd_per_run?: number
          max_units_per_run?: number
        }
      }
    ).inference
    const consent = await currentConsent(c.env, r)
    if (
      !settings ||
      settings.enabled !== true ||
      settings.profile_ref !== profile ||
      !['workspace-default', consent.credential_id].includes(settings.credential_ref ?? '') ||
      !Number.isFinite(settings.max_cost_usd_per_run) ||
      settings.max_cost_usd_per_run! * 1_000_000 < maxCost
    )
      throw invalid('The repository policy does not allow this provider profile, credential and cost.')
    const input = approvedSnippets(f),
      effect = await digest(
        JSON.stringify(['advisory', r.workspace_id, r.id, run.id, f.id, consent.id, consent.key_revision]),
      )
    const readKey = async () => {
      const current = await requireRepo(c, 'admin')
      if (
        current.source_sha !== artifact.report.head_sha ||
        current.policy_digest !== artifact.report.policy_digest ||
        run.expires_at! <= Date.now()
      )
        throw stale()
      if (consent.approved_by !== c.get('actor').id)
        await authorizeRepo(c.env, r.workspace_id, r.id, consent.approved_by, 'admin')
      const git = await repositoryClient(c.env, r.installation_id, r.github_repo_id)
      if ((await headSha(git, r.full_name, r.default_branch)) !== artifact.report.head_sha) throw stale()
      const auth = await currentConsent(c.env, r)
      if (auth.id !== consent.id || auth.key_revision !== consent.key_revision) throw denied()
      return unseal(c.env, r.workspace_id, consent.credential_id, auth.envelope)
    }
    const result = await runAdvisory(c.env, r.workspace_id, effect, b.max_cost_micro_usd, readKey, input, {
      id: run.id,
      maxUnits: settings.max_units_per_run ?? 1,
      maxCost: Math.floor(settings.max_cost_usd_per_run! * 1_000_000),
    })
    await requireRepo(c, 'admin')
    return c.json({
      provider: 'openai',
      profile_ref: profile,
      decision: result.decision,
      cost_micro_usd: result.cost_micro_usd,
      advisory_only: true,
    })
  })
}
