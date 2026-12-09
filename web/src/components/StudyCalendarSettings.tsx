import { useRef,useState } from 'react';
import { api } from '../api';
import { useAuth } from '../state/auth';
import { operationId } from '../lib/operationId';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { invalidateLearningProjections } from '../lib/learningQueries';

type Calendar={timezone:string;day:string;revision:number;recall_enabled:boolean;pending:{timezone:string;effective_at:string;first_day:string}|null};
type Command={owner_id:number;operation_id:string;revision:number;timezone:string;recall_enabled:boolean};
export default function StudyCalendarSettings({owner}:{owner:number}){
  const {t}=useTranslation();
  const qc=useQueryClient();
  const [calendar,setCalendar]=useState<Calendar|null>(null);
  const [loaded,setLoaded]=useState(false);
  const [zone,setZone]=useState('');
  const [recall,setRecall]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const [saved,setSaved]=useState(false);
  const active=useRef(false);
  const pending=useRef<Command|null>(null);
  const current=()=>useAuth.getState().user?.id===owner;
  async function load(){
    if(active.current||!current())return;
    active.current=true;setBusy(true);setError(false);setSaved(false);
    try{
      const r=await api.get<{calendar:Calendar|null}>('/api/tactics/calendar?owner_id='+owner);
      if(!current())return;
      setCalendar(r.calendar);setZone(r.calendar?.pending?.timezone??r.calendar?.timezone??Intl.DateTimeFormat().resolvedOptions().timeZone??'UTC');
      setRecall(r.calendar?.recall_enabled??false);setLoaded(true);pending.current=null;
    }catch{if(current())setError(true);}finally{active.current=false;if(current())setBusy(false);}
  }
  async function save(){
    if(active.current||!current()||!loaded)return;
    const body=pending.current??{owner_id:owner,operation_id:operationId(),revision:calendar?.revision??0,timezone:zone.trim(),recall_enabled:recall};
    pending.current=body;active.current=true;setBusy(true);setError(false);setSaved(false);
    try{
      const r=await api.post<{calendar:Calendar;operation_id:string}>('/api/tactics/calendar',body);
      if(!current())return;
      if(r.operation_id!==body.operation_id||!r.calendar)throw Error('missing_acknowledgement');
      setCalendar(r.calendar);setZone(r.calendar.pending?.timezone??r.calendar.timezone);setRecall(r.calendar.recall_enabled);
      pending.current=null;setSaved(true);
      void invalidateLearningProjections(qc,owner);
      // Refresh summaries, not active offered boards. A delayed command
      // must still submit its original offer and receive the server fence.
      for(const key of ['train-stats','opening-trainer','tactics-stats','tactics-daily'])void qc.invalidateQueries({queryKey:[key,owner]});
    }catch{if(current())setError(true);}finally{active.current=false;if(current())setBusy(false);}
  }
  return <section className="card space-y-3 p-4" aria-labelledby="study-calendar-heading">
    <h2 id="study-calendar-heading" className="font-semibold">{t('settings.studyCalendar',{defaultValue:'Study calendar and recall'})}</h2>
    <p className="text-sm text-chesscom-500">{t('settings.studyPolicy',{defaultValue:'Your account timezone stays fixed when travelling. A change takes effect after the current study day, without replacing today’s assignment. Daylight saving follows the selected timezone.'})}</p>
    {!loaded?<button type="button" className="btn-secondary" disabled={busy} onClick={()=>void load()}>{t('settings.loadStudyCalendar',{defaultValue:'Edit study calendar'})}</button>:<>
      {calendar&&<p role="status" className="text-sm">{calendar.day} · {calendar.timezone}</p>}
      {calendar?.pending&&<p role="status" className="text-sm">{t('settings.pendingStudyZone',{defaultValue:'Scheduled: {{zone}} from {{day}} ({{utc}} UTC).',zone:calendar.pending.timezone,day:calendar.pending.first_day,utc:calendar.pending.effective_at})}</p>}
      <label className="block text-sm" htmlFor="study-zone">{t('settings.studyZone',{defaultValue:'IANA timezone (e.g. Asia/Dubai)'})}</label>
      <input id="study-zone" className="input w-full" maxLength={128} value={zone} disabled={busy||!!pending.current||!!calendar?.pending} onChange={e=>{setZone(e.target.value);setSaved(false);}}/>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={recall} disabled={busy||!!pending.current} onChange={e=>{setRecall(e.target.checked);setSaved(false);}}/>{t('settings.recallOptIn',{defaultValue:'Enable spaced recall (1, 3, 7, 14, 30 days) for personal puzzles, prior tactics misses and opening review. Existing learned positions stay unchanged until practised again.'})}</label>
      <div className="flex flex-wrap gap-2"><button type="button" className="btn-primary" disabled={busy||!zone.trim()} onClick={()=>void save()}>{pending.current?t('settings.retryStudySave',{defaultValue:'Retry study settings save'}):t('settings.saveStudyCalendar',{defaultValue:'Save study settings'})}</button><button type="button" className="btn-secondary" disabled={busy} onClick={()=>void load()}>{t('settings.reloadStudyCalendar',{defaultValue:'Reload study settings'})}</button></div>
    </>}
    {saved&&<p role="status">{t('settings.studySaved',{defaultValue:'Study settings saved.'})}</p>}
    {error&&<p role="alert">{t('settings.studySaveError',{defaultValue:'Study settings could not be confirmed. Retry the same save or reload the current account settings.'})}</p>}
  </section>;
}
