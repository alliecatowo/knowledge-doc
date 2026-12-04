import {type Bindings,Fault,sql} from './types'
const period=()=>new Date().toISOString().slice(0,7)
const totals=`SELECT coalesce(sum(CASE WHEN status='reserved' THEN max_cost ELSE 0 END),0) AS reserved_micro_usd,
  coalesce(sum(CASE WHEN status='settled' THEN actual_cost ELSE 0 END),0) AS settled_micro_usd,
  coalesce(sum(CASE WHEN status='settled' AND billing_kind='hosted' THEN units ELSE 0 END),0) AS units_used,
  coalesce(sum(CASE WHEN status='reserved' AND billing_kind='hosted' THEN units ELSE 0 END),0) AS units_reserved
  FROM usage_reservation WHERE workspace_id=? AND period=?`
const allowance=`SELECT CASE coalesce((SELECT plan_id FROM billing_projection WHERE workspace_id=?),'free')
  WHEN 'team' THEN 1000 WHEN 'pro' THEN 300 WHEN 'plus' THEN 100 ELSE 20 END`
export async function readBudget(env: Bindings, workspace:string) {
  const result=await sql(env.DB,`SELECT totals.*,coalesce(s.limit_micro_usd,0) limit_micro_usd,
    coalesce(s.revision,0) revision,(${allowance}) allowance FROM (${totals}) totals LEFT JOIN spend_limit s ON s.workspace_id=?`,
    workspace,workspace,period(),workspace).first<{reserved_micro_usd:number;settled_micro_usd:number;units_used:number;units_reserved:number;limit_micro_usd:number;revision:number;allowance:number}>()
  if(!result) throw new Fault(503,'BUDGET_UNAVAILABLE','Usage is temporarily unavailable.')
  const {allowance:capacity,units_used,units_reserved,...budget}=result
  return {budget:{...budget,analysis_units_remaining:Math.max(0,capacity-units_used-units_reserved)},units_used}
}
export async function setSpendLimit(env:Bindings,workspace:string,value:number,revision:number) {
  const row=await sql(env.DB,`INSERT INTO spend_limit(workspace_id,limit_micro_usd,revision) SELECT ?,?,1 FROM (${totals})
    WHERE reserved_micro_usd+settled_micro_usd<=? AND coalesce((SELECT revision FROM spend_limit WHERE workspace_id=?),0)=?
    ON CONFLICT(workspace_id) DO UPDATE SET limit_micro_usd=excluded.limit_micro_usd,revision=spend_limit.revision+1 RETURNING revision`,
    workspace,value,workspace,period(),value,workspace,revision).first()
  if(!row) throw new Fault(409,'BUDGET_CONFLICT','Refresh usage. The new limit must cover settled and reserved usage.')
}
export async function reserveUsage(env:Bindings,workspace:string,effect:string,maxCost:number,units:number,billingKind:'hosted'|'byok'='hosted') {
  if(!Number.isSafeInteger(maxCost)||maxCost<0||![1,2,3].includes(units)||!effect||effect.length>200) throw new Fault(422,'INVALID_CONFIG','Invalid reservation bounds.')
  await sql(env.DB,`INSERT OR IGNORE INTO usage_reservation(workspace_id,effect_id,period,max_cost,units,billing_kind)
    SELECT ?,?,?,?,?,? FROM (${totals})
    WHERE EXISTS (SELECT 1 FROM workspace WHERE id=? AND status='active')
    AND ?<=coalesce((SELECT limit_micro_usd FROM spend_limit WHERE workspace_id=?),0)-reserved_micro_usd-settled_micro_usd
    AND ?<=max(0,(${allowance})-units_used-units_reserved)`,
    workspace,effect,period(),maxCost,units,billingKind,workspace,period(),workspace,maxCost,workspace,billingKind==='byok'?0:units,workspace).run()
  const row=await sql(env.DB,'SELECT max_cost,units,status,billing_kind FROM usage_reservation WHERE workspace_id=? AND effect_id=?',workspace,effect).first<{max_cost:number;units:number;status:string;billing_kind:string}>()
  if(!row) throw new Fault(429,'QUOTA_EXCEEDED','The workspace cost or analysis-unit cap would be exceeded.')
  if(row.max_cost!==maxCost||row.units!==units||row.billing_kind!==billingKind) throw new Fault(409,'CONFLICT','The reservation differs from this logical request.')
  return row.status
}
export async function settleUsage(env:Bindings,workspace:string,effect:string,actualCost:number|null) {
  const state=actualCost===null?'released':'settled'
  if(actualCost!==null&&(!Number.isSafeInteger(actualCost)||actualCost<0)) throw new Fault(422,'INVALID_CONFIG','Invalid settlement.')
  await sql(env.DB,`UPDATE usage_reservation SET actual_cost=?,status=? WHERE workspace_id=? AND effect_id=?
    AND status='reserved' AND (? IS NULL OR max_cost>=?)`,actualCost,state,workspace,effect,actualCost,actualCost).run()
  const result=await sql(env.DB,'SELECT status,actual_cost FROM usage_reservation WHERE workspace_id=? AND effect_id=?',workspace,effect).first()
  if(result?.status!==state||result.actual_cost!==actualCost) throw new Fault(409,'BUDGET_CONFLICT','Settlement conflicts with the reserved effect.')
}
