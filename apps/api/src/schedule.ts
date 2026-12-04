import { CronExpressionParser } from "cron-parser";
import { invalid } from "./types";
export interface Schedule { enabled:boolean;cron:string;timezone:string;window_minutes?:number;minimum_interval_hours?:number }
export const defaultSchedule:Schedule={enabled:true,cron:"0 9 * * 1",timezone:"UTC",window_minutes:180,minimum_interval_hours:24};
export function nextWindow(schedule:Schedule,after:number) {
  if(!schedule.enabled)return null;
  try{
    if(schedule.cron.trim().split(/\s+/).length!==5)throw new Error();
    new Intl.DateTimeFormat("en",{timeZone:schedule.timezone}).format(after);
    return CronExpressionParser.parse(schedule.cron,{currentDate:after,tz:schedule.timezone}).next().getTime();
  }catch{throw invalid("The maintenance schedule must use five cron fields and a valid IANA timezone.");}
}
