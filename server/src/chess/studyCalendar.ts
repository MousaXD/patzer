import { db } from '../db.js';
import { config } from '../config.js';
import { createHash,createHmac,timingSafeEqual } from 'node:crypto';

const formatters=new Map<string,Intl.DateTimeFormat>();
export function studyDay(timezone:string,now=new Date()):string {
  let formatter=formatters.get(timezone);
  if(!formatter){formatter=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'});if(formatters.size>=32)formatters.delete(formatters.keys().next().value!);formatters.set(timezone,formatter);}
  const parts=formatter.formatToParts(now);
  const get=(type:string)=>parts.find(p=>p.type===type)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
/** Locate the first instant of the calendar day in the fixed study timezone.
 * Binary search handles 23/25-hour days and nonintegral UTC offsets. */
const cutoffs=new Map<string,string>();
export function studyCutoff(day:string,timezone:string):string {
  const key=timezone+":"+day;const cached=cutoffs.get(key);if(cached!==undefined)return cached;
  const center=Date.parse(day+'T00:00:00Z');
  let lo=center-36*3600000,hi=center+36*3600000;
  while(hi-lo>1){const mid=Math.floor((hi+lo)/2);if(studyDay(timezone,new Date(mid))<day)lo=mid;else hi=mid;}
  const cutoff=new Date(hi).toISOString().slice(0,19).replace('T',' ');
  if(cutoffs.size>=128)cutoffs.delete(cutoffs.keys().next().value!);cutoffs.set(key,cutoff);return cutoff;
}

export const shiftDay=(day:string,days:number)=>new Date(Date.parse(day+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
const instant=(s:string)=>Date.parse(s.replace(' ','T')+'Z');
type Transition={revision:number;previous_day:string;first_day:string;timezone:string;effective_at:string};
type CalendarRow={timezone:string;revision:number;recall_enabled:number};
export type StudyCalendar={timezone:string;day:string;cutoff_utc:string;revision:number;recall_enabled:boolean;pending:Transition|null};
function transitions(userId:number,now:Date){
  const active=db.prepare('SELECT revision,previous_day,first_day,timezone,effective_at FROM study_timezone_transitions WHERE user_id=? AND effective_at<=? ORDER BY effective_at DESC,revision DESC LIMIT 1').get(userId,now.toISOString().slice(0,19).replace('T',' ')) as Transition|undefined;
  const pending=db.prepare('SELECT revision,previous_day,first_day,timezone,effective_at FROM study_timezone_transitions WHERE user_id=? AND effective_at>? ORDER BY effective_at LIMIT 1').get(userId,now.toISOString().slice(0,19).replace('T',' ')) as Transition|undefined;
  return {active,pending};
}
/** A scheduled change never rewrites existing assignments. A westbound
 * change can extend today's study day; an extreme eastbound shift may skip
 * a calendar label. That skipped label is not a completion. */
export function studyCalendar(userId:number,now=new Date()):StudyCalendar|null{
  // The calendar row and its active/pending transition rows form one
  // revisioned projection. A concurrent worker must not splice a newer
  // transition into an older row. Reuse the caller's mutation/read snapshot.
  return db.inTransaction?readCalendar(userId,now):db.transaction(()=>readCalendar(userId,now))();
}
function readCalendar(userId:number,now:Date):StudyCalendar|null{
  const row=db.prepare('SELECT timezone,revision,recall_enabled FROM tactics_study_calendar WHERE user_id=?').get(userId) as CalendarRow|undefined;
  if(!row)return null;
  const {active,pending}=transitions(userId,now);
  const timezone=active?.timezone??row.timezone;
  const day=pending?pending.previous_day:studyDay(timezone,now);
  const cutoff=active?.first_day===day?active.effective_at:studyCutoff(day,timezone);
  return {timezone,day,cutoff_utc:cutoff,revision:row.revision,recall_enabled:row.recall_enabled===1,pending:pending??null};
}
export function studyTimezone(userId:number,requested?:string):string|null{
  const existing=studyCalendar(userId);
  if(existing)return existing.timezone;
  if(requested===undefined)return null;
  const timezone=normalizeZone(requested);
  db.prepare('INSERT INTO tactics_study_calendar(user_id,timezone) VALUES(?,?) ON CONFLICT(user_id) DO NOTHING').run(userId,timezone);
  return studyCalendar(userId)!.timezone;
}
export function normalizeZone(zone:string):string{
  if(!zone||zone.length>128||/^[+-]/.test(zone))throw Error('invalid_timezone');
  return new Intl.DateTimeFormat('en',{timeZone:zone}).resolvedOptions().timeZone;
}
export function previousStudyDay(userId:number,day:string):string{
  const row=db.prepare('SELECT previous_day FROM study_timezone_transitions WHERE user_id=? AND first_day=? ORDER BY revision DESC LIMIT 1').get(userId,day) as {previous_day:string}|undefined;
  return row?.previous_day??shiftDay(day,-1);
}
export type CalendarCommand={owner_id:number;operation_id:string;revision:number;timezone:string;recall_enabled:boolean};
export function changeStudyCalendar(userId:number,command:CalendarCommand,now=new Date()){
  return db.transaction(()=>{
    if(command.owner_id!==userId)return {status:409,body:{error:'account_changed'}};
    const hash=createHash('sha256').update(JSON.stringify(command)).digest('hex');
    const receipt=db.prepare('SELECT request_hash,result_json FROM study_calendar_receipts WHERE user_id=? AND operation_id=?').get(userId,command.operation_id) as {request_hash:string;result_json:string}|undefined;
    if(receipt)return receipt.request_hash===hash?{status:200,body:JSON.parse(receipt.result_json)}:{status:409,body:{error:'operation_conflict'}};
    let zone:string;
    try{zone=normalizeZone(command.timezone);}catch{return {status:400,body:{error:'invalid_timezone'}};}
    const current=studyCalendar(userId,now);
    if(command.revision!==(current?.revision??0))return {status:409,body:{error:'calendar_changed'}};
    if(current?.pending&&zone!==current.pending.timezone)return {status:409,body:{error:'calendar_change_pending'}};
    const revision=(current?.revision??0)+1;
    if(!current)db.prepare('INSERT INTO tactics_study_calendar(user_id,timezone,revision,recall_enabled) VALUES(?,?,?,?)').run(userId,zone,revision,Number(command.recall_enabled));
    else{
      db.prepare('UPDATE tactics_study_calendar SET revision=?,recall_enabled=? WHERE user_id=?').run(revision,Number(command.recall_enabled),userId);
      if(!current.pending&&zone!==current.timezone){
        const next=shiftDay(current.day,1);
        const effective=new Date(Math.max(instant(studyCutoff(next,current.timezone)),instant(studyCutoff(next,zone))));
        const first=studyDay(zone,effective);
        db.prepare('INSERT INTO study_timezone_transitions(user_id,revision,previous_day,first_day,timezone,effective_at) VALUES(?,?,?,?,?,?)').run(userId,revision,current.day,first,zone,effective.toISOString().slice(0,19).replace('T',' '));
      }
    }
    const body={calendar:studyCalendar(userId,now),operation_id:command.operation_id};
    db.prepare('INSERT INTO study_calendar_receipts(user_id,operation_id,request_hash,result_json) VALUES(?,?,?,?)').run(userId,command.operation_id,hash,JSON.stringify(body));
    return {status:200,body};
  }).immediate();
}

// A delayed offer is bound to the exact owner, exercise evidence and day.
// This is an authenticity receipt, not proof of an unaided human answer.
export function studyOffer(owner:number,day:string,digest:string,revision:number|null):string{
  if(revision!==null&&(!Number.isSafeInteger(revision)||revision<0))throw Error('invalid_calendar_revision');
  return createHmac('sha256',config.sessionSecret).update(JSON.stringify(['patzer-study-offer-v2',owner,day,digest,revision])).digest('hex');
}
export function validStudyOffer(owner:number,day:string,digest:string,token:string|undefined,revision:number|null):boolean{
  return !!token&&/^[a-f0-9]{64}$/.test(token)&&timingSafeEqual(Buffer.from(token,'hex'),Buffer.from(studyOffer(owner,day,digest,revision),'hex'));
}
