// One bounded dispatcher for durable imported and locally finished analysis.
// Existing entrypoint kept for websocket finalization notifications.
import {db} from './db.js';
import {analyzePgnFull} from './routes/analyze.js';
import {runOwnerAnalysis} from './chess/engineProcessBudget.js';
import {claimDurableAnalysis} from './chess/durableAnalysisJobs.js';
import {renewAutoAnalysis,completeAutoAnalysis,failAutoAnalysis,settleObsoleteRequestedAnalysis,recordRequestedProgress} from './chess/autoAnalysisJobs.js';
import {renewFinishedAnalysis,completeFinishedAnalysis,failFinishedAnalysis} from './chess/finishedAnalysisJobs.js';
import {deferDurableAnalysis} from './chess/durableAnalysisSchedule.js';
import {kickAutoReview} from './autoReview.js';
import {applicationDrain,scheduleUntilDrain} from './applicationDrain.js';

let running:Promise<Set<number>>|null=null;
const MAX_PER_SWEEP=3;
async function sweep(){
  const saved=new Set<number>();
  for(let i=0;i<MAX_PER_SWEEP&&!applicationDrain.draining;i++){
    const claim=claimDurableAnalysis(db);
    if(!claim)break;
    const {job}=claim;
    const owners=claim.kind==='auto'?[claim.job.source.user_id]:claim.job.owners;
    const primary=claim.kind==='auto'?claim.job.source:claim.job.work[0]!.source;
    const renew=()=>claim.kind==='auto'?renewAutoAnalysis(db,claim.job):renewFinishedAnalysis(db,claim.job);
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,applicationDrain.signal]);
    const heartbeat=setInterval(()=>{
      try{if(!renew())controller.abort();}
      catch{controller.abort();}
    },claim.kind==='auto'&&claim.job.requestId?1000:5000);
    heartbeat.unref();
    try{
      await runOwnerAnalysis(db.name,owners,async()=>{
        if(!renew())throw Error('analysis_source_changed');
        let lastProgress=0;
        const progress=claim.kind==='auto'&&claim.job.requestId?(done:number,total:number)=>{
          const now=Date.now();
          if(done!==0&&done!==total&&now-lastProgress<1000)return;
          if(!recordRequestedProgress(db,claim.job,done,total,now))throw Error('analysis_source_changed');
          lastProgress=now;
        }:undefined;
        const analysis=await analyzePgnFull(primary.pgn,14,{
          score:null,userColor:claim.kind==='auto'?primary.user_color:null,
          opponentRating:claim.kind==='auto'?primary.opponent_rating_before:null,opponentRd:null,
        },signal,claim.kind==='auto'&&claim.job.requestId?'local':undefined,progress);
        signal.throwIfAborted();
        // Keep shared ticket through the fenced completion transaction.
        const complete=claim.kind==='auto'?completeAutoAnalysis(db,claim.job,analysis):completeFinishedAnalysis(db,claim.job,analysis);
        if(!complete)throw Error('analysis_source_changed');
        if(claim.kind==='auto')saved.add(claim.job.id);
        else for(const {member} of claim.job.work)saved.add(member.id);
      },signal,'background');
    }catch(e){
      // A shutdown cancellation is not a failed chess analysis. Preserve
      // the durable claim for expiry/restart if termination was unverified.
      // Do not release a claim merely because cancellation was requested.
      if(applicationDrain.draining){
        if(e instanceof Error&&e.message==='analysis_cancelled')
          deferDurableAnalysis(db,claim.kind,job.id,job.token);
        break;
      }
      if(claim.kind==='auto'&&claim.job.requestId){
        if(e instanceof Error&&e.message==='analysis_cleanup_unconfirmed'){
          console.warn('[durable-analysis] job_failed kind=auto reason=cleanup_unconfirmed');
          continue;
        }
        if(settleObsoleteRequestedAnalysis(db,claim.job))continue;
      }
      if(e instanceof Error&&e.message==='engine_busy')deferDurableAnalysis(db,claim.kind,job.id,job.token);
      else if(claim.kind==='auto')failAutoAnalysis(db,claim.job);
      else failFinishedAnalysis(db,claim.job);
      // Error payloads may contain private source text, provider details or
      // local paths. Preserve a fixed category without echoing the exception.
      const reason=e instanceof Error&&e.message==='engine_busy'?'engine_busy':
        e instanceof Error&&e.message==='analysis_source_changed'?'analysis_source_changed':'analysis_failed';
      console.warn(`[durable-analysis] job_failed kind=${claim.kind} reason=${reason}`);
    }finally{clearInterval(heartbeat);}
  }
  if(saved.size)kickAutoReview();
  return saved;
}
export function kickFinishedAnalysis():Promise<Set<number>>{
  if(!running){
    const release=applicationDrain.enter();
    if(!release)return Promise.resolve(new Set<number>());
    running=sweep().catch(()=>{
      console.error('[durable-analysis] sweep_failed');
      return new Set<number>();
    }).finally(()=>{running=null;release();});
  }
  return running;
}
export function startFinishedAnalysisWorker(){
  // No upstream provider access here. Pending imported games and locally
  // finalized receipts recover independently of provider availability.
  scheduleUntilDrain(()=>void kickFinishedAnalysis(),1000,30_000);
}
