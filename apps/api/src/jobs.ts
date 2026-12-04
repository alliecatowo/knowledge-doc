import { assess, requestRun } from "./runs";
import { publish } from "./writer";
import { exportWorkspace, purgeWorkspace } from "./privacy";
import { nextWindow, type Schedule } from "./schedule";
import { Fault, id, now, sql, type Bindings, type Repository } from "./types";
type Job = {id:string;kind:"assessment"|"publish"|"export"|"deletion";workspace_id:string;resource_id:string;attempts:number};
export async function dispatch(env:Bindings) {
  const due=await sql(env.DB,"SELECT id FROM job WHERE state IN ('pending','sent','working') AND next_at<=? ORDER BY next_at,id LIMIT 10",Date.now()).all<{id:string}>();
  for(const {id} of due.results){
    const sent=await sql(env.DB,"UPDATE job SET state='sent',next_at=? WHERE id=? AND state IN ('pending','sent','working') AND next_at<=?",Date.now()+300000,id,Date.now()).run();
    if(sent.meta.changes)await env.JOBS.send({id});
  }
}
export async function consume(env:Bindings,jobId:string){
  const lease=id();
  const j=await sql(env.DB,`UPDATE job SET state='working',lease_id=?,attempts=attempts+1,next_at=?
    WHERE id=? AND (state IN ('pending','sent') OR state='working' AND next_at<=?) RETURNING *`,lease,Date.now()+300000,jobId,Date.now()).first<Job>();
  if(!j)return;
  try{
    if(j.kind==="assessment")await assess(env,j.resource_id);
    if(j.kind==="publish")await publish(env,j.resource_id);
    if(j.kind==="export")await exportWorkspace(env,j.resource_id);
    if(j.kind==="deletion")await purgeWorkspace(env,j.workspace_id);
    await sql(env.DB,"UPDATE job SET state='done',lease_id=NULL WHERE id=? AND lease_id=?",j.id,lease).run();
  }catch(e){
    const fault=e instanceof Fault?e:null;
    const terminal= j.kind!=="deletion" && ((fault && ![429,503].includes(fault.status)) || j.kind!=="publish" && j.attempts>=5);
    const code=fault?.code??"PROVIDER_UNAVAILABLE";
    const updates=[sql(env.DB,"UPDATE job SET state=?,next_at=?,lease_id=NULL WHERE id=? AND lease_id=?",terminal?"failed":"pending",Date.now()+Math.min(3600000,15000*2**Math.min(8,j.attempts)),j.id,lease)];
    if(terminal && j.kind==="assessment")updates.push(sql(env.DB,"UPDATE run SET status=?,error_code=?,completed_at=?,revision=revision+1 WHERE id=? AND status IN ('queued','running')",code==="ANALYSIS_INCOMPLETE"?"incomplete":"failed",code,now(),j.resource_id));
    if(terminal && j.kind==="publish")updates.push(sql(env.DB,"UPDATE proposal SET status='superseded',revision=revision+1 WHERE id=? AND status='publishing'",j.resource_id));
    if(terminal && j.kind==="export")updates.push(sql(env.DB,"UPDATE data_job SET status='failed' WHERE id=?",j.resource_id));
    await env.DB.batch(updates);
  }
}
export async function schedules(env:Bindings) {
  const rows=await sql(env.DB,`SELECT * FROM repository WHERE state='active' AND maintenance_enabled=1 AND schedule_json IS NOT NULL AND next_schedule_at<=?
    ORDER BY next_schedule_at LIMIT 5`,Date.now()).all<Repository & {schedule_json:string;next_schedule_at:number;last_schedule_at:number}>();
  for(const r of rows.results){
    if(!r.approved_by)continue;
    const schedule=JSON.parse(r.schedule_json) as Schedule,until=r.next_schedule_at+(schedule.window_minutes??180)*60000;
    if(until>Date.now() && Date.now()-r.last_schedule_at>=(schedule.minimum_interval_hours??24)*3600000){
      const k="scheduled/"+r.next_schedule_at;
      await requestRun(env,r,r.approved_by,k,null,k,until);
    }
    await sql(env.DB,"UPDATE repository SET next_schedule_at=?,last_schedule_at=? WHERE id=? AND next_schedule_at=?",nextWindow(schedule,Date.now()),until>Date.now()?Date.now():r.last_schedule_at,r.id,r.next_schedule_at).run();
  }
}
export async function retention(env:Bindings){
  const current=Date.now();
  const expired=await sql(env.DB,"SELECT id,artifact_key FROM run WHERE artifact_key IS NOT NULL AND expires_at<=? LIMIT 50",current).all<{id:string;artifact_key:string}>();
  for(const r of expired.results){await env.ARTIFACTS.delete(r.artifact_key);await sql(env.DB,"UPDATE run SET artifact_key=NULL WHERE id=?",r.id).run();}
  const exports=await sql(env.DB,"SELECT workspace_id,id FROM data_job WHERE kind='export' AND expires_at<=? LIMIT 50",current).all<{workspace_id:string;id:string}>();
  for(const j of exports.results){await env.ARTIFACTS.delete(j.workspace_id+"/exports/"+j.id);await sql(env.DB,"DELETE FROM data_job WHERE id=?",j.id).run();}
  await env.DB.batch([
    sql(env.DB,"DELETE FROM audit WHERE at < ?",new Date(current-90*86400000).toISOString()),
    sql(env.DB,"DELETE FROM webhook_receipt WHERE received_at<?",current-7*86400000),
    sql(env.DB,"DELETE FROM installation_flow WHERE expires_at<?",current),sql(env.DB,"DELETE FROM creation_request WHERE expires_at<?",current),
    sql(env.DB,"DELETE FROM repository WHERE state='revoked' AND revoked_at<?",current-86400000),sql(env.DB,"DELETE FROM verification WHERE expiresAt<?",current),sql(env.DB,"DELETE FROM session WHERE expiresAt<?",current),
  ]);
}
