import { useEffect,useRef,useState } from 'react';
import { api } from '../api';
import { useAuth } from '../state/auth';
import { operationId } from '../lib/operationId';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { invalidateLearningProjections } from '../lib/learningQueries';

type Calendar={timezone:string;day:string;revision:number;recall_enabled:boolean;pending:{timezone:string;effective_at:string;first_day:string}|null};
type Command={owner_id:number;operation_id:string;revision:number;timezone:string;recall_enabled:boolean};
const slot=(owner:number)=>'patzer.study-calendar.pending.v1:'+owner;
function validCommand(value:unknown,owner:number):value is Command{
  if(!value||typeof value!=='object')return false;
  const d=value as Partial<Command>;
  return d.owner_id===owner&&typeof d.operation_id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(d.operation_id)&&
    Number.isSafeInteger(d.revision)&&d.revision!>=0&&typeof d.timezone==='string'&&d.timezone.length>0&&d.timezone.length<=128&&typeof d.recall_enabled==='boolean';
}
// Store only the pending settings command, not puzzle history, credentials,
// or a server receipt. A tab reload can retry it explicitly under the same
// authenticated account. Never auto-submit stored input.
function restore(owner:number,incarnation:string):Command|null{
  try{
    const raw=sessionStorage.getItem(slot(owner));
    if(!raw||raw.length>2048)return null;
    const record=JSON.parse(raw) as {incarnation?:unknown;command?:unknown};
    if(record.incarnation!==incarnation||!validCommand(record.command,owner))return null;
    const {owner_id,operation_id,revision,timezone,recall_enabled}=record.command;
    return {owner_id,operation_id,revision,timezone,recall_enabled};
  }catch{return null;}
}
function retain(owner:number,incarnation:string,command:Command):boolean{
  try{
    sessionStorage.setItem(slot(owner),JSON.stringify({incarnation,command}));
    return true;
  }catch{return false;}
}
function clearRetained(owner:number,incarnation:string,command:Command){
  try{
    if(restore(owner,incarnation)?.operation_id===command.operation_id)sessionStorage.removeItem(slot(owner));
  }catch{/* No durable browser retry available. */}
}
function validCalendar(value:unknown):value is Calendar{
  if(!value||typeof value!=='object')return false;
  const c=value as Partial<Calendar>;
  return typeof c.timezone==='string'&&c.timezone.length>0&&typeof c.day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(c.day)&&
    Number.isSafeInteger(c.revision)&&c.revision!>=0&&typeof c.recall_enabled==='boolean'&&
    (c.pending===null||!!c.pending&&typeof c.pending.timezone==='string'&&typeof c.pending.effective_at==='string'&&typeof c.pending.first_day==='string');
}
export default function StudyCalendarSettings({owner}:{owner:number}){
  const {t}=useTranslation();
  const qc=useQueryClient();
  const incarnation=useAuth.getState().user?.created_at??'';
  const [restored]=useState(()=>restore(owner,incarnation));
  const [calendar,setCalendar]=useState<Calendar|null>(null);
  const [loaded,setLoaded]=useState(false);
  const [zone,setZone]=useState('');
  const [recall,setRecall]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const [saved,setSaved]=useState(false);
  const [newer,setNewer]=useState(false);
  const [reloadRequired,setReloadRequired]=useState(false);
  const [volatile,setVolatile]=useState(false);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const active=useRef(false);
  const minimumRevision=useRef(0);
  const pending=useRef<Command|null>(restored);
  const sameOwner=()=>{const user=useAuth.getState().user;return user?.id===owner&&user.created_at===incarnation;};
  const current=()=>mounted.current&&sameOwner();
  function display(c:Calendar|null,command:Command|null=null){
    setCalendar(c);setZone(command?.timezone??c?.pending?.timezone??c?.timezone??Intl.DateTimeFormat().resolvedOptions().timeZone??'UTC');
    setRecall(command?.recall_enabled??c?.recall_enabled??false);setLoaded(true);
  }
  async function readCurrent(){
    const r=await api.get<{calendar:Calendar|null}>('/api/tactics/calendar?owner_id='+owner);
    if(r?.calendar!==null&&!validCalendar(r?.calendar))throw Error('invalid_calendar');
    const revision=r.calendar?.revision??0;
    if(revision<minimumRevision.current)throw Error('calendar_read_stale');
    minimumRevision.current=revision;
    return r.calendar;
  }
  async function load(discard=false){
    if(active.current||!current())return;
    active.current=true;setBusy(true);setError(false);setSaved(false);setNewer(false);
    try{
      const c=await readCurrent();
      if(!current())return;
      if(discard&&pending.current){clearRetained(owner,incarnation,pending.current);pending.current=null;setVolatile(false);}
      display(c,pending.current);setReloadRequired(false);
    }catch{if(current())setError(true);}finally{active.current=false;if(current())setBusy(false);}
  }
  async function save(){
    if(active.current||!current()||!loaded)return;
    const body=pending.current??{owner_id:owner,operation_id:operationId(),revision:calendar?.revision??0,timezone:zone.trim(),recall_enabled:recall};
    if(!validCommand(body,owner))return;
    pending.current=body;setVolatile(!retain(owner,incarnation,body));
    active.current=true;setBusy(true);setError(false);setSaved(false);setNewer(false);
    let acknowledged=false;
    try{
      const r=await api.post<{calendar:Calendar;operation_id:string}>('/api/tactics/calendar',body);
      if(r?.operation_id!==body.operation_id||!validCalendar(r.calendar)||r.calendar.revision!==body.revision+1)throw Error('missing_acknowledgement');
      // An exact old receipt acknowledges only this command. It is not the
      // current calendar after another device changed settings.
      minimumRevision.current=Math.max(minimumRevision.current,r.calendar.revision);
      acknowledged=true;clearRetained(owner,incarnation,body);pending.current=null;
      if(!sameOwner())return;
      void invalidateLearningProjections(qc,owner);
      for(const key of ['train-stats','opening-trainer','tactics-stats','tactics-daily'])void qc.invalidateQueries({queryKey:[key,owner]});
      if(!current())return;
      setSaved(true);setVolatile(false);setLoaded(false);setCalendar(null);
      const latest=await readCurrent();
      if(!current())return;
      if(!latest||latest.revision<r.calendar.revision)throw Error('calendar_read_stale');
      display(latest);setNewer(latest.revision>r.calendar.revision);setReloadRequired(false);
    }catch{
      if(current()){
        if(acknowledged){setReloadRequired(true);setLoaded(false);setCalendar(null);}
        else setError(true);
      }
    }finally{active.current=false;if(current())setBusy(false);}
  }
  return <section className="card space-y-3 p-4" aria-labelledby="study-calendar-heading">
    <h2 id="study-calendar-heading" className="font-semibold">{t('settings.studyCalendar',{defaultValue:'Study calendar and recall'})}</h2>
    <p className="text-sm text-chesscom-500">{t('settings.studyPolicy',{defaultValue:'Your account timezone stays fixed when travelling. A change takes effect after the current study day, without replacing today’s assignment. Daylight saving follows the selected timezone.'})}</p>
    {!loaded?<button type="button" className="btn-secondary" disabled={busy} onClick={()=>void load()}>{t('settings.loadStudyCalendar',{defaultValue:'Edit study calendar'})}</button>:<>
      {calendar&&<p role="status" className="text-sm">{calendar.day} · {calendar.timezone}</p>}
      {calendar?.pending&&<p role="status" className="text-sm">{t('settings.pendingStudyZone',{defaultValue:'Scheduled: {{zone}} from {{day}} ({{utc}} UTC).',zone:calendar.pending.timezone,day:calendar.pending.first_day,utc:calendar.pending.effective_at})}</p>}
      <label className="block text-sm" htmlFor="study-zone">{t('settings.studyZone',{defaultValue:'IANA timezone (e.g. Asia/Dubai)'})}</label>
      <input id="study-zone" className="input w-full" maxLength={128} value={zone} disabled={busy||!!pending.current||!!calendar?.pending} onChange={e=>{setZone(e.target.value);setSaved(false);setNewer(false);}}/>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={recall} disabled={busy||!!pending.current} onChange={e=>{setRecall(e.target.checked);setSaved(false);setNewer(false);}}/>{t('settings.recallOptIn',{defaultValue:'Enable spaced recall (1, 3, 7, 14, 30 days) for personal puzzles, prior tactics misses and opening review. Existing learned positions stay unchanged until practised again.'})}</label>
      <div className="flex flex-wrap gap-2"><button type="button" className="btn-primary" disabled={busy||!zone.trim()} onClick={()=>void save()}>{pending.current?t('settings.retryStudySave',{defaultValue:'Retry study settings save'}):t('settings.saveStudyCalendar',{defaultValue:'Save study settings'})}</button><button type="button" className="btn-secondary" disabled={busy} onClick={()=>void load(!!pending.current)}>{pending.current?t('settings.discardStudyRetry',{defaultValue:'Discard retry and reload current settings'}):t('settings.reloadStudyCalendar',{defaultValue:'Reload study settings'})}</button></div>
    </>}
    {pending.current&&<p className="text-xs text-chesscom-500">{t('settings.pendingStudyRetry',{defaultValue:'The previous request may already have committed. Retry the exact command to confirm it, or discard the retry and load current settings.'})}</p>}
    {saved&&<p role="status">{t('settings.studySaved',{defaultValue:'Study settings saved.'})}</p>}
    {newer&&<p role="status">{t('settings.studyNewer',{defaultValue:'The earlier save was acknowledged; these are the newer current settings.'})}</p>}
    {reloadRequired&&<p role="alert">{t('settings.studyReloadRequired',{defaultValue:'The save was acknowledged, but current settings could not be confirmed. Reload before editing again.'})}</p>}
    {volatile&&<p role="alert">{t('settings.studyVolatile',{defaultValue:'This retry is retained only while the page stays open; browser storage is unavailable.'})}</p>}
    {error&&<p role="alert">{t('settings.studySaveError',{defaultValue:'Study settings could not be confirmed. Retry the same save or reload the current account settings.'})}</p>}
  </section>;
}
