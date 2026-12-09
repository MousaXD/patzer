import {useEffect,useRef,useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {useTranslation} from 'react-i18next';
import {Link} from 'react-router-dom';
import {api} from '../api';
import {useAuth} from '../state/auth';

const STATES=['available','unavailable','queued','running','retry','complete','obsolete','cancel_requested','cancelled'] as const;
type JobState=(typeof STATES)[number];
type Job={
  game_id:number;requested_at:number;operation_id:string|null;state:JobState;
  failures:number;next_attempt_at:number|null;depth:14;can_request:boolean;
  progress_done:number|null;progress_total:number|null;
};
export type JobList={jobs:Job[];active_count:number;has_more:boolean};
type CancelCommand={game_id:number;operation_id:string};
type CancellationIssue={command:CancelCommand;kind:'unconfirmed'|'conflict'};
const cancelable=(state:JobState)=>state==='queued'||state==='running'||state==='retry';
const active=(state:JobState)=>cancelable(state)||state==='cancel_requested';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const backgroundJobsRefreshInterval=(data:JobList|undefined):number|false=>
  data?.active_count?10_000:false;

/** A corrupt or unbounded read is an error, never a false empty queue. The
 * renderer deliberately whitelists only metadata; no PGN or game moves. */
export function parseBackgroundJobs(value:unknown):JobList{
  if(!value||typeof value!=='object')throw Error('invalid_background_jobs');
  const data=value as Record<string,unknown>;
  if(!Array.isArray(data.jobs)||data.jobs.length>40||
    !Number.isSafeInteger(data.active_count)||Number(data.active_count)<0||
    typeof data.has_more!=='boolean')throw Error('invalid_background_jobs');
  const seen=new Set<number>();
  const jobs:Job[]=data.jobs.map((raw:unknown)=>{
    if(!raw||typeof raw!=='object')throw Error('invalid_background_job');
    const r=raw as Record<string,unknown>;
    if(!Number.isSafeInteger(r.game_id)||Number(r.game_id)<1||
      !Number.isSafeInteger(r.requested_at)||Number(r.requested_at)<0||
      !STATES.includes(r.state as JobState)||
      (r.operation_id!==null&&(typeof r.operation_id!=='string'||!uuid.test(r.operation_id)))||
      (active(r.state as JobState)&&typeof r.operation_id!=='string')||
      !Number.isSafeInteger(r.failures)||Number(r.failures)<0||
      (r.next_attempt_at!==null&&(!Number.isSafeInteger(r.next_attempt_at)||Number(r.next_attempt_at)<0))||
      r.depth!==14||typeof r.can_request!=='boolean'||
      seen.has(Number(r.game_id)))throw Error('invalid_background_job');
    seen.add(r.game_id as number);
    // Only an actually *running* job may expose an in-progress ply count.
    // This is an observed worker count, never saved scores or earned credit.
    const measured=r.state==='running'&&Number.isSafeInteger(r.progress_done)&&
      Number.isSafeInteger(r.progress_total)&&Number(r.progress_total)>0&&
      Number(r.progress_total)<=2048&&Number(r.progress_done)>=0&&
      Number(r.progress_done)<=Number(r.progress_total);
    return {
      game_id:r.game_id as number,requested_at:r.requested_at as number,
      operation_id:r.operation_id as string|null,state:r.state as JobState,
      failures:r.failures as number,next_attempt_at:r.next_attempt_at as number|null,
      depth:14,can_request:r.can_request as boolean,
      progress_done:measured?r.progress_done as number:null,
      progress_total:measured?r.progress_total as number:null,
    };
  });
  if(Number(data.active_count)<jobs.filter(j=>active(j.state)).length||
    (jobs.length===0&&(Number(data.active_count)>0||data.has_more)))throw Error('invalid_background_jobs');
  return {jobs,active_count:data.active_count as number,has_more:data.has_more};
}

/** Status and explicit cancellation only. Enrollment belongs exclusively to
 * the saved game's Review page; neither a read nor this component creates
 * an analysis, practice attempt, plan goal or lesson credit. */
export default function BackgroundAnalysisJobs(){
  const {user,sessionEpoch}=useAuth();
  if(!user?.created_at)return null;
  return <BackgroundAnalysisJobsSession
    key={JSON.stringify([user.id,user.created_at,sessionEpoch])}
    owner={user.id} incarnation={user.created_at} epoch={sessionEpoch}/>;
}

function BackgroundAnalysisJobsSession({owner,incarnation,epoch}:{owner:number;incarnation:string;epoch:number}){
  const {t}=useTranslation();
  const url='/api/analyze/background';
  const headers={'X-Patzer-Account-Created-At':incarnation};
  const key=['background-jobs',owner,incarnation,epoch];
  const query=useQuery({
    queryKey:key,retry:false,staleTime:0,refetchOnWindowFocus:false,
    queryFn:async({signal})=>{
      const raw=await api.get<unknown>(url,{signal,headers});
      signal.throwIfAborted();
      if(!sameSession())throw Error('account_changed');
      return parseBackgroundJobs(raw);
    },
    // 10 seconds while there are *active* jobs; never spin on an empty or
    // completed list, and never poll in a background tab.
    refetchInterval:q=>q.state.status==='error'?false:backgroundJobsRefreshInterval(q.state.data),
    refetchIntervalInBackground:false,
  });
  const controller=useRef<AbortController|null>(null);
  const [busy,setBusy]=useState<CancelCommand|null>(null);
  const [issue,setIssue]=useState<CancellationIssue|null>(null);
  const [notice,setNotice]=useState<CancelCommand|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  function sameSession(){
    const state=useAuth.getState();
    return state.sessionEpoch===epoch&&state.user?.id===owner&&state.user.created_at===incarnation;
  }
  function refresh(){
    if(controller.current)return;
    setIssue(null);
    setNotice(null);
    void query.refetch();
  }
  async function cancel(job:Job){
    if(controller.current||!sameSession()||!cancelable(job.state)||!job.operation_id)return;
    // Use the original immutable operation ID. An updated job must never be
    // cancelled with an older row's command, even after a cached refetch.
    const current=query.data?.jobs.find(r=>r.game_id===job.game_id);
    const command={game_id:job.game_id,operation_id:job.operation_id};
    if(current?.operation_id!==command.operation_id||!cancelable(current.state)){
      setIssue({command,kind:'conflict'});return;
    }
    if(issue?.kind==='conflict'&&issue.command.game_id===job.game_id&&
      issue.command.operation_id===job.operation_id)return;
    const abort=new AbortController();
    controller.current=abort;
    setBusy(command);setIssue(null);setNotice(null);
    try{
      const reply=await api.post<unknown>(url+'/'+command.game_id+'/cancel',
        {operation_id:command.operation_id},{headers,signal:abort.signal});
      abort.signal.throwIfAborted();
      if(!sameSession())return;
      if(!reply||typeof reply!=='object'||
        (reply as Record<string,unknown>).operation_id!==command.operation_id||
        !['cancel_requested','cancelled'].includes(String((reply as Record<string,unknown>).state)))
        throw Error('unconfirmed_cancellation');
      setNotice(command);
      // Status must come from an owner-scoped read, not from a speculative
      // locally decremented total or an unrelated operation acknowledgement.
      void query.refetch();
    }catch(err){
      if(!abort.signal.aborted&&sameSession())setIssue({
        command,kind:(err as {status?:number}).status===409?'conflict':'unconfirmed',
      });
    }finally{
      if(controller.current===abort){
        controller.current=null;
        if(!abort.signal.aborted&&sameSession())setBusy(null);
      }
    }
  }
  const data=query.data;
  const counts={queued:0,running:0,retry:0,cancel_requested:0};
  for(const job of data?.jobs??[]){
    if(job.state in counts)counts[job.state as keyof typeof counts]++;
  }
  return <section className="card space-y-3 p-4" aria-label={t('backgroundJobs.heading')}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-base font-semibold">{t('backgroundJobs.heading')}</h2>
      <button type="button" className="btn-secondary min-h-11 text-sm"
        disabled={query.isFetching||!!busy} onClick={refresh}>
        {t('backgroundJobs.refresh')}
      </button>
    </div>
    <p className="text-xs text-chesscom-600 dark:text-chesscom-300">{t('backgroundJobs.intro')}</p>
    {query.isPending&&!query.isError&&
      <p role="status" className="text-sm">{t('backgroundJobs.loading')}</p>}
    {query.isError&&
      <p role="alert" className="text-sm text-move-mistake">{t('backgroundJobs.loadError')}</p>}
    {data&&<>
      <p className="text-sm" role="status">
        {t('backgroundJobs.counts',counts)}
        {' '}{t('backgroundJobs.activeTotal',{total:data.active_count})}
      </p>
      {data.jobs.length===0
        ?<p className="text-sm text-chesscom-600 dark:text-chesscom-300">{t('backgroundJobs.empty')}</p>
        :<ul className="space-y-2">
          {data.jobs.map(job=>{
            const isBusy=busy?.game_id===job.game_id&&busy.operation_id===job.operation_id;
            const isIssue=issue?.command.game_id===job.game_id&&issue.command.operation_id===job.operation_id;
            const isNotice=notice?.game_id===job.game_id&&notice.operation_id===job.operation_id;
            return <li key={job.game_id} className="rounded-lg border border-chesscom-200 p-3 dark:border-chesscom-700">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-semibold">{t('backgroundJobs.game',{id:job.game_id})}</div>
                  <div className="text-sm text-chesscom-600 dark:text-chesscom-300">{t('backgroundAnalysis.'+job.state)}</div>
                  {job.state==='retry'&&job.next_attempt_at!==null&&
                    <p className="text-xs">{t('backgroundJobs.nextAttempt',{date:new Date(job.next_attempt_at).toLocaleString()})}</p>}
                  {job.state==='running'&&job.progress_done!==null&&job.progress_total!==null&&<>
                    <p className="text-xs text-chesscom-600 dark:text-chesscom-300">
                      {t('backgroundJobs.progress',{done:job.progress_done,total:job.progress_total})}
                    </p>
                    <div role="progressbar"
                      aria-label={t('backgroundJobs.progressLabel',{id:job.game_id})}
                      aria-valuemin={0} aria-valuemax={job.progress_total} aria-valuenow={job.progress_done}
                      aria-valuetext={t('backgroundJobs.progress',{done:job.progress_done,total:job.progress_total})}
                      className="mt-1 h-2 w-full max-w-64 overflow-hidden rounded-full bg-chesscom-200 dark:bg-chesscom-700">
                      <div className="h-full bg-board-dark" style={{width:`${100*job.progress_done/job.progress_total}%`}}/>
                    </div>
                  </>}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Link to={`/review/${job.game_id}`} className="btn-secondary min-h-11 text-sm">
                    {t('backgroundJobs.review')}
                  </Link>
                  {cancelable(job.state)&&job.operation_id&&
                    <button type="button" className="btn-secondary min-h-11 text-sm"
                      aria-label={t('backgroundJobs.cancelFor',{id:job.game_id})}
                      disabled={!!busy||query.isFetching||query.isError||(isIssue&&issue.kind==='conflict')}
                      onClick={()=>void cancel(job)}>
                      {isIssue&&issue.kind==='unconfirmed'
                        ?t('backgroundJobs.retryCancel')
                        :t('backgroundJobs.cancel')}
                    </button>}
                </div>
              </div>
              {isBusy&&<p role="status" className="mt-2 text-xs">{t('backgroundJobs.cancelling')}</p>}
              {isNotice&&<p role="status" className="mt-2 text-xs">{t('backgroundJobs.cancelAcknowledged')}</p>}
              {isIssue&&<p role="alert" className="mt-2 text-xs text-move-mistake">
                {issue.kind==='conflict'?t('backgroundJobs.cancelConflict'):t('backgroundJobs.cancelUnconfirmed')}
              </p>}
            </li>;
          })}
        </ul>}
      {data.has_more&&<p className="text-xs text-chesscom-500" role="status">{t('backgroundJobs.more',{shown:data.jobs.length})}</p>}
    </>}
  </section>;
}
