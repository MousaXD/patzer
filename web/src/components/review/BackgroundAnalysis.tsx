import {useEffect,useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {useTranslation} from 'react-i18next';
import {api} from '../../api';
import {operationId} from '../../lib/operationId';
import {useAuth} from '../../state/auth';

type Status={
  operation_id:string|null;
  state:'available'|'unavailable'|'queued'|'running'|'retry'|'complete'|'obsolete'|'cancel_requested'|'cancelled';
  failures:number;next_attempt_at:number|null;depth:14;can_request:boolean;
  progress_done?:number|null;progress_total?:number|null;
};
const active=(state:Status['state']|undefined)=>state==='queued'||state==='running'||state==='retry'||state==='cancel_requested';
export default function BackgroundAnalysis({gameId,revision,epoch,onUpdated}:{gameId:number;revision:number;epoch:number;onUpdated:()=>void}){
  const {user,sessionEpoch}=useAuth();
  const key=JSON.stringify([user?.id,user?.created_at,sessionEpoch,gameId,revision,epoch]);
  return <BackgroundAnalysisSession key={key} gameId={gameId} revision={revision} epoch={epoch} onUpdated={onUpdated}/>;
}
function BackgroundAnalysisSession({gameId,revision,epoch,onUpdated}:{gameId:number;revision:number;epoch:number;onUpdated:()=>void}){
  const {t}=useTranslation(),{user,sessionEpoch}=useAuth(),qc=useQueryClient();
  const queryKey=['background-analysis',user?.id,user?.created_at,sessionEpoch,gameId,revision,epoch];
  const url='/api/analyze/background/'+gameId;
  const header={'X-Patzer-Account-Created-At':user?.created_at??''};
  const status=useQuery({queryKey,queryFn:({signal})=>api.get<Status>(url,{headers:header,signal}),
    enabled:!!user,refetchInterval:q=>active(q.state.data?.state)?2000:false});
  const [busy,setBusy]=useState(false),[error,setError]=useState(false);
  const request=useRef<AbortController|null>(null),pending=useRef<string|null>(null);
  const observedCompletion=useRef<string|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  useEffect(()=>{
    if(status.data?.state==='complete'&&status.data.operation_id!==observedCompletion.current){
      observedCompletion.current=status.data.operation_id;
      void qc.invalidateQueries({queryKey:['background-jobs',user?.id,user?.created_at,sessionEpoch]});onUpdated();
    }
  },[status.data,onUpdated,qc,user?.id,user?.created_at,sessionEpoch]);
  async function command(cancel:boolean){
    if(request.current||!user)return;
    const controller=new AbortController();request.current=controller;setBusy(true);setError(false);
    const id=cancel?status.data?.operation_id:(pending.current??=operationId());
    if(!id){request.current=null;setBusy(false);return;}
    try{
      const result=await api.post<Status>(url+(cancel?'/cancel':''),cancel?{operation_id:id}:{operation_id:id,source_revision:revision,analysis_epoch:epoch,confirm:true},{headers:header,signal:controller.signal});
      if(controller.signal.aborted)return;
      pending.current=null;
      qc.setQueryData(queryKey,result);
      void qc.invalidateQueries({queryKey:['background-jobs',user.id,user.created_at,sessionEpoch]});
    }catch{
      if(!controller.signal.aborted){setError(true);void status.refetch();}
    }finally{if(request.current===controller){request.current=null;if(!controller.signal.aborted)setBusy(false);}}
  }
  const s=status.data;
  if(s?.state==='unavailable')return null;
  if(status.isPending)return null;
  return <section className="card p-3 space-y-2" aria-label={t('backgroundAnalysis.heading')}>
    <h3 className="font-semibold text-sm">{t('backgroundAnalysis.heading')}</h3>
    <p className="text-xs">{t('backgroundAnalysis.consent')}</p>
    {s&&<p role="status" className="text-sm">{t('backgroundAnalysis.'+s.state)}{s.state==='retry'&&s.next_attempt_at!=null?' · '+new Date(s.next_attempt_at).toLocaleString():''}</p>}
    {s?.state==='running'&&typeof s.progress_done==='number'&&typeof s.progress_total==='number'&&Number.isSafeInteger(s.progress_done)&&Number.isSafeInteger(s.progress_total)&&s.progress_total>0&&s.progress_done>=0&&s.progress_done<=s.progress_total&&
      <div className="space-y-1"><p className="text-xs">{t('backgroundJobs.progress',{done:s.progress_done,total:s.progress_total})}</p>
        <progress className="w-full" aria-label={t('backgroundJobs.progressLabel',{id:gameId})} value={s.progress_done} max={s.progress_total}/></div>}
    {(error||status.isError)&&<p role="alert" className="text-sm">{t('backgroundAnalysis.error')}</p>}
    <div className="flex flex-wrap gap-2">
      {s?.can_request&&<button type="button" disabled={busy||status.isError} onClick={()=>void command(false)} className="btn-secondary min-h-11">{t('backgroundAnalysis.queue')}</button>}
      {s&&['queued','running','retry'].includes(s.state)&&<button type="button" disabled={busy||status.isError} onClick={()=>void command(true)} className="btn-secondary min-h-11">{t('backgroundAnalysis.cancel')}</button>}
      <button type="button" disabled={busy||status.isFetching} onClick={()=>void status.refetch()} className="btn-secondary min-h-11">{t('backgroundAnalysis.refresh')}</button>
    </div>
  </section>;
}
