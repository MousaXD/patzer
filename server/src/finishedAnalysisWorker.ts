import {db} from './db.js';
import {analyzePgnFull} from './routes/analyze.js';
import {runOwnerAnalysis} from './chess/engineProcessBudget.js';
import {claimFinishedAnalysis,renewFinishedAnalysis,completeFinishedAnalysis,failFinishedAnalysis} from './chess/finishedAnalysisJobs.js';
import {kickAutoReview} from './autoReview.js';

let running:Promise<Set<number>>|null=null;
const MAX_PER_SWEEP=3;
async function sweep(){
  const saved=new Set<number>();
  for(let i=0;i<MAX_PER_SWEEP;i++){
    const job=claimFinishedAnalysis(db);
    if(!job)break;
    const controller=new AbortController();
    const heartbeat=setInterval(()=>{
      try{if(!renewFinishedAnalysis(db,job))controller.abort();}
      catch{controller.abort();}
    },5000);
    heartbeat.unref();
    try{
      const primary=job.work[0]!.source;
      const analysis=await runOwnerAnalysis(db.name,job.owners,()=>{
        if(!renewFinishedAnalysis(db,job))throw Error('finished_analysis_source_changed');
        return analyzePgnFull(primary.pgn,14,{
          score:null,userColor:null,opponentRating:null,opponentRd:null,
        },controller.signal);
      },controller.signal);
      if(controller.signal.aborted||!completeFinishedAnalysis(db,job,analysis))throw Error('finished_analysis_source_changed');
      for(const {member} of job.work)saved.add(member.id);
    }catch(e){
      failFinishedAnalysis(db,job);
      console.warn('[finished-analysis]',job.id,e instanceof Error?e.message:e);
    }finally{clearInterval(heartbeat);}
  }
  if(saved.size)kickAutoReview();
  return saved;
}
export function kickFinishedAnalysis():Promise<Set<number>>{
  if(!running){
    running=sweep().catch(e=>{
      console.error('[finished-analysis]',e);
      return new Set<number>();
    }).finally(()=>{running=null;});
  }
  return running;
}
export function startFinishedAnalysisWorker(){
  // Independent of external-provider import settings; only new durable
  // finalization receipts can create work. A restart resumes pending jobs.
  setTimeout(()=>void kickFinishedAnalysis(),1000).unref();
  setInterval(()=>void kickFinishedAnalysis(),30_000).unref();
}
