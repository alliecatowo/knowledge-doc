import { CronExpressionParser } from "cron-parser";
import { isPaidPlan } from "./plans";
import { invalid, sql, type Bindings } from "./types";
export interface Schedule {
  enabled: boolean;
  cron: string;
  timezone: string;
  window_minutes?: number;
  minimum_interval_hours?: number;
}
export function planIntervalHours(mode: string | undefined, plan: string) {
  return mode === "selfhost" ? 0 : isPaidPlan(plan) ? 24 : 168;
}
export async function defaultScheduleFor(env: Bindings, workspace: string): Promise<Schedule> {
  const plan = await sql(env.DB, "SELECT plan_id FROM billing_projection WHERE workspace_id=? AND status='active'", workspace).first<string>("plan_id");
  const hours = planIntervalHours(env.DEPLOYMENT_MODE, plan ?? "free");
  return { enabled: true, cron: hours === 168 ? "0 9 * * 1" : "0 9 * * *", timezone: "UTC", window_minutes: 180, minimum_interval_hours: hours || 24 };
}
export function nextWindow(schedule: Schedule, after: number) {
  if (!schedule.enabled) return null;
  try {
    if (schedule.cron.trim().split(/\s+/).length !== 5) throw new Error();
    new Intl.DateTimeFormat("en", { timeZone: schedule.timezone }).format(
      after,
    );
    return CronExpressionParser.parse(schedule.cron, {
      currentDate: after,
      tz: schedule.timezone,
    })
      .next()
      .getTime();
  } catch {
    throw invalid(
      "The maintenance schedule must use five cron fields and a valid IANA timezone.",
    );
  }
}
