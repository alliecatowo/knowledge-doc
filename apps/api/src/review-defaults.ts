import type { Policy } from '@doc-maintain/engine'
import { requireRepo } from './access'
import { hostedModels, type HostedModel } from './hosted-model'
import { nativeConfigured } from './inference-profile'
import { nativeMax, nativeModels, type NativeModel } from './reader-providers'
import { audit, invalid, revision, sql, stale, type Bindings, type Ctx, type Repository } from './types'

type ModelId = HostedModel['id'] | NativeModel['id']
type Saved = { model_id: ModelId; index_repository: number; revision: number }
type Option = { model_id: ModelId; available: boolean; reason: string | null }

export const hostedEnabled = (env: Bindings) => env.HOSTED_AI_ENABLED === 'true' && !!env.AI

function policyRestriction(policy: Policy, model?: HostedModel, native?: NativeModel, credential?: string) {
  const rule = policy.inference
  if (policy.enabled === false || rule?.enabled === false)
    return 'AI reviews are disabled in the repository policy.'
  if (native) {
    if ((rule?.profile_ref && rule.profile_ref !== 'reader-' + native.id) ||
        (credential && rule?.credential_ref && !['workspace-default', credential].includes(rule.credential_ref)))
      return 'The repository policy selects a different provider or project key.'
    if (rule?.max_cost_usd_per_run !== undefined && nativeMax(native) > Math.floor(rule.max_cost_usd_per_run * 1_000_000))
      return 'The repository policy sets a lower spending limit than this model requires.'
  } else {
    if ((rule?.credential_ref && rule.credential_ref !== 'hosted') ||
        (rule?.profile_ref && rule.profile_ref !== 'cloudflare-hosted' && !hostedModels.some(m => 'cloudflare-' + m.id === rule.profile_ref)))
      return 'The repository policy selects another review provider.'
    if (model && rule?.profile_ref && !['cloudflare-hosted', 'cloudflare-' + model.id].includes(rule.profile_ref))
      return 'The repository policy selects another included model.'
  }
  return null
}

export function allowPolicy(policy: Policy, model?: HostedModel, native?: NativeModel, credential?: string) {
  const reason = policyRestriction(policy, model, native, credential)
  if (reason) throw invalid(reason)
}

export const savedReviewDefaults = (env: Bindings, r: Repository) => sql(env.DB,
  'SELECT model_id,index_repository,revision FROM repository_review_defaults WHERE workspace_id=? AND repository_id=? AND generation=?',
  r.workspace_id, r.id, r.generation).first<Saved>()

function effectiveDefaults(policy: Policy | null, saved: Saved | null) {
  const profile = policy?.inference?.profile_ref
  const pinned = hostedModels.find(m => 'cloudflare-' + m.id === profile) ?? nativeModels.find(m => 'reader-' + m.id === profile)
  // A general Cloudflare profile pins the provider but permits either included model.
  const providerPinned = profile === 'cloudflare-hosted' || policy?.inference?.credential_ref === 'hosted'
  const savedHosted = hostedModels.some(m => m.id === saved?.model_id)
  const useSaved = !!saved && (!providerPinned || savedHosted)
  const model_id = pinned?.id ?? (useSaved ? saved.model_id : hostedModels[0].id)
  const indexing_allowed = !!policy && policy.inference?.repository_index !== false
  return {
    model_id,
    revision: saved?.revision ?? 0,
    source: pinned || (providerPinned && !useSaved) ? 'policy' : useSaved ? 'repository' : 'included',
    indexing_allowed,
    index_repository: !!saved?.index_repository && indexing_allowed && hostedModels.some(m => m.id === model_id),
  }
}

export async function verifyReviewDefaults(env: Bindings, r: Repository, policy: Policy, expected: unknown, model: ModelId, indexed: boolean) {
  if (!Number.isSafeInteger(expected) || (expected as number) < 0) throw invalid('Use the current review settings revision.')
  const current = effectiveDefaults(policy, await savedReviewDefaults(env, r))
  if (current.revision !== expected || current.model_id !== model || current.index_repository !== indexed) throw stale()
}

export async function repositoryReviewDefaults(env: Bindings, r: Repository, policy: Policy | null, plan: string) {
  const [saved, credentials] = await Promise.all([
    savedReviewDefaults(env, r),
    sql(env.DB, 'SELECT provider,id FROM reader_credential WHERE workspace_id=? AND repository_id=? AND generation=?', r.workspace_id, r.id, r.generation)
      .all<{provider: string; id: string}>(),
  ])
  const selected = effectiveDefaults(policy, saved)
  const option = (model_id: ModelId, restriction: string | null): Option => {
    const reason = policy ? restriction : 'Run a repository assessment to load the current policy.'
    return { model_id, available: !reason, reason }
  }
  const options = [
    ...hostedModels.map(model => option(model.id,
      (policy && policyRestriction(policy, model)) ??
      (!hostedEnabled(env) ? 'Included reviews are unavailable on this deployment.' :
        model.paid && plan === 'free' ? 'This model requires a paid plan.' : null))),
    ...nativeModels.map(model => {
      const credential = credentials.results.find(k => k.provider === model.id)
      return option(model.id, (policy && policyRestriction(policy, undefined, model, credential?.id)) ??
        (!nativeConfigured(env) ? 'Project key reviews are unavailable on this deployment.' :
          !credential ? 'Connect a ' + model.label + ' project key.' : null))
    }),
  ]
  const { available, reason } = options.find(m => m.model_id === selected.model_id)!
  return { ...selected, available, reason, options }
}

export async function updateReviewDefaults(c: Ctx, r: Repository, policy: Policy | null, plan: string) {
  const current = await repositoryReviewDefaults(c.env, r, policy, plan)
  revision(c, current.revision)
  const body = await c.req.json<any>().catch(() => null)
  if (!body || Object.keys(body).length !== 2 || typeof body.index_repository !== 'boolean')
    throw invalid('Choose a review model and repository indexing preference.')
  const chosen = current.options.find(o => o.model_id === body.model_id)
  if (!chosen || !chosen.available) throw invalid(chosen?.reason ?? 'Choose a supported review model.')
  if (body.index_repository && (!current.indexing_allowed || !hostedModels.some(m => m.id === chosen.model_id)))
    throw invalid('Repository indexing requires an included model and a repository policy that allows indexing.')
  const actor = c.get('actor').id
  await requireRepo(c, 'admin')
  const written = await sql(c.env.DB, `INSERT INTO repository_review_defaults(workspace_id,repository_id,generation,revision,model_id,index_repository)
    SELECT r.workspace_id,r.id,r.generation,?,?,? FROM repository r JOIN repo_grant g ON (g.workspace_id,g.repository_id)=(r.workspace_id,r.id)
    JOIN membership m ON (m.workspace_id,m.user_id)=(g.workspace_id,g.user_id) JOIN installation i ON (i.workspace_id,i.id)=(r.workspace_id,r.installation_id)
    JOIN workspace w ON w.id=r.workspace_id AND w.status='active'
    WHERE r.workspace_id=? AND r.id=? AND r.generation=? AND r.policy_digest IS ? AND r.state IN ('active','preview','paused')
    AND NOT EXISTS (SELECT 1 FROM deletion_tombstone WHERE workspace_id=r.workspace_id)
    AND i.state='active' AND g.user_id=? AND g.role='admin' AND m.status='active' AND m.role IN ('admin','owner')
    AND coalesce((SELECT revision FROM repository_review_defaults WHERE workspace_id=r.workspace_id AND repository_id=r.id AND generation=r.generation),0)=?
    ON CONFLICT(workspace_id,repository_id) DO UPDATE SET generation=excluded.generation,revision=excluded.revision,
      model_id=excluded.model_id,index_repository=excluded.index_repository RETURNING revision`,
    current.revision + 1, chosen.model_id, Number(body.index_repository), r.workspace_id, r.id, r.generation,
    r.policy_digest, actor, current.revision).first()
  if (!written) throw stale()
  await audit(c.env.DB, r.workspace_id, actor, 'review_defaults.updated', r.id).run()
  return repositoryReviewDefaults(c.env, r, policy, plan)
}
