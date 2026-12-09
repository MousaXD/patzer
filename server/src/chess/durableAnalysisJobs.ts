import type Database from 'better-sqlite3';
import {claimAutoAnalysis,type AutoAnalysisJob} from './autoAnalysisJobs.js';
import {claimFinishedAnalysis,type FinishedAnalysisJob} from './finishedAnalysisJobs.js';
import {durableCandidates} from './durableAnalysisSchedule.js';

export type DurableAnalysisClaim={kind:'auto';job:AutoAnalysisJob}|{kind:'finished';job:FinishedAnalysisJob};
export function claimDurableAnalysis(db:Database.Database,at?:number):DurableAnalysisClaim|null{
  return db.transaction(():DurableAnalysisClaim|null=>{
    // Selection and claim share the writer transaction. Prune obsolete
    // finished receipts in bounded passes rather than starving valid work.
    for(let i=0;i<32;i++){
      const now=at??Date.now();
      const next=durableCandidates(db,now,undefined,1)[0];
      if(!next)return null;
      if(next.kind==='auto'){
        const job=claimAutoAnalysis(db,now);
        return job?{kind:'auto',job}:null;
      }
      const job=claimFinishedAnalysis(db,now,next.id);
      if(job)return {kind:'finished',job};
    }
    return null;
  }).immediate();
}
