// Durable Chess.com analysis receipts, selected by the common dispatcher.
import type Database from 'better-sqlite3';
import {randomUUID} from 'node:crypto';
import {loadAnalysisGameSource,persistAnalysisIfFresh,type OwnedAnalysisGameSource} from './analysisSource.js';
import {REQUESTED_CURRENT_SQL,installRequestedAnalysisJobs} from './requestedAnalysisJobs.js';
import {SCORING_VERSION} from './classifier.js';
import type {AnalysisResult} from '../types.js';

import {durableCandidates,DURABLE_LEASE_MS as LEASE_MS} from './durableAnalysisSchedule.js';
const RETRY_BASE_MS=60_000;
const RETRY_MAX_MS=6*60*60*1000;
export function installAutoAnalysisJobs(db:Database.Database){
  installRequestedAnalysisJobs(db);
  db.exec(`CREATE TABLE IF NOT EXISTS auto_analysis_jobs(
    game_id INTEGER PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
    owner_id INTEGER NOT NULL,
    source_revision INTEGER NOT NULL,
    analysis_epoch INTEGER NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    last_attempt_at INTEGER NOT NULL,
    token TEXT,
    lease_until INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS auto_analysis_jobs_owner ON auto_analysis_jobs(owner_id,lease_until,last_attempt_at);
  CREATE TABLE IF NOT EXISTS durable_analysis_owner_backoff(
    owner_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    until_ms INTEGER NOT NULL
  )`);
}
export interface AutoAnalysisJob {id:number;source:OwnedAnalysisGameSource;token:string;failures:number;requestId:string|null}
export function claimAutoAnalysis(db:Database.Database,at?:number):AutoAnalysisJob|null {
  return db.transaction(()=>{
    const now=at??Date.now();
    const next=durableCandidates(db,now,'auto',1)[0];
    if(!next)return null;
    const source=loadAnalysisGameSource(db,next.id);
    if(!source)return null;
    const intent=db.prepare(`SELECT r.operation_id FROM requested_analysis_jobs r JOIN games g ON g.id=r.game_id
      WHERE g.id=? AND g.source IN ('lichess','imported') AND ${REQUESTED_CURRENT_SQL}`).get(next.id) as {operation_id:string}|undefined;
    const token=randomUUID();
    const row=db.prepare(`INSERT INTO auto_analysis_jobs(game_id,owner_id,source_revision,analysis_epoch,last_attempt_at,token,lease_until)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(game_id) DO UPDATE SET
        failures=CASE WHEN owner_id=excluded.owner_id AND source_revision=excluded.source_revision
          AND analysis_epoch=excluded.analysis_epoch THEN failures ELSE 0 END,
        owner_id=excluded.owner_id,source_revision=excluded.source_revision,analysis_epoch=excluded.analysis_epoch,
        last_attempt_at=excluded.last_attempt_at,token=excluded.token,lease_until=excluded.lease_until,next_attempt_at=0
      RETURNING failures`).get(next.id,source.user_id,source.source_revision,source.analysis_epoch,now,token,now+LEASE_MS) as {failures:number};
    if(intent)db.prepare('UPDATE requested_analysis_jobs SET progress_done=0,progress_total=NULL WHERE operation_id=?').run(intent.operation_id);
    return {id:next.id,source,token,failures:row.failures,requestId:intent?.operation_id??null};
  }).immediate();
}
function owns(db:Database.Database,job:AutoAnalysisJob,now:number){
  return !!db.prepare(`SELECT 1 FROM auto_analysis_jobs WHERE game_id=? AND token=? AND lease_until>?`)
    .get(job.id,job.token,now);
}
function current(db:Database.Database,job:AutoAnalysisJob,now:number){
  if(!owns(db,job,now))return false;
  return !!db.prepare(`SELECT 1 FROM games g WHERE id=? AND user_id=? AND source_revision=? AND analysis_epoch=?
    AND NOT EXISTS(SELECT 1 FROM analyses a WHERE a.game_id=g.id)
    AND ((? IS NULL AND g.source='chesscom') OR (g.source IN ('lichess','imported') AND EXISTS(
      SELECT 1 FROM requested_analysis_jobs r WHERE r.game_id=g.id AND r.operation_id=? AND ${REQUESTED_CURRENT_SQL}
    )))`).get(job.id,job.source.user_id,job.source.source_revision,job.source.analysis_epoch,job.requestId,job.requestId);
}
export function renewAutoAnalysis(db:Database.Database,job:AutoAnalysisJob,at?:number){
  return db.transaction(()=>{
    const now=at??Date.now();
    if(!current(db,job,now))return false;
    return db.prepare('UPDATE auto_analysis_jobs SET lease_until=? WHERE game_id=? AND token=?').run(now+LEASE_MS,job.id,job.token).changes===1;
  }).immediate();
}
/** Progress is an observation of this attempt, not durable partial analysis.
 * Expired tokens and changed sources never advance the replacement job. */
export function recordRequestedProgress(db:Database.Database,job:AutoAnalysisJob,done:number,total:number,at?:number){
  if(!job.requestId||!Number.isSafeInteger(done)||!Number.isSafeInteger(total)||total<1||total>2048||done<0||done>total)return false;
  return db.transaction(()=>{
    if(!current(db,job,at??Date.now()))return false;
    return db.prepare(`UPDATE requested_analysis_jobs SET progress_done=?,progress_total=? WHERE operation_id=?
      AND state='pending' AND progress_done<=? AND (progress_total IS NULL OR progress_total=?)`).run(done,total,job.requestId,done,total).changes===1;
  }).immediate();
}
// Settle a cancelled/obsolete explicit intent after its worker returns.
// The token must still be ours; never release an intervening claim.
export function settleObsoleteRequestedAnalysis(db:Database.Database,job:AutoAnalysisJob,at?:number){
  if(!job.requestId)return false;
  return db.transaction(()=>{
    const now=at??Date.now();
    if(!db.prepare('SELECT 1 FROM auto_analysis_jobs WHERE game_id=? AND token=?').get(job.id,job.token))return false;
    const intent=db.prepare('SELECT state FROM requested_analysis_jobs WHERE operation_id=?').get(job.requestId) as {state:string}|undefined;
    // A mere expiry of an otherwise still pending request is NOT obsolescence.
    if(intent?.state==='pending'&&!owns(db,job,now))return false;
    if(current(db,job,now))return false;
    db.prepare("UPDATE requested_analysis_jobs SET state='obsolete' WHERE operation_id=? AND state='pending'").run(job.requestId);
    return db.prepare('UPDATE auto_analysis_jobs SET token=NULL,lease_until=0,next_attempt_at=0 WHERE game_id=? AND token=?').run(job.id,job.token).changes===1;
  }).immediate();
}
export function failAutoAnalysis(db:Database.Database,job:AutoAnalysisJob,at?:number){
  const failures=Math.min(30,job.failures+1);
  const delay=Math.min(RETRY_MAX_MS,RETRY_BASE_MS*2**Math.min(failures-1,12));
  return db.transaction(()=>{
    const now=at??Date.now();
    return db.prepare(`UPDATE auto_analysis_jobs SET failures=?,next_attempt_at=?,token=NULL,lease_until=0
      WHERE game_id=? AND token=? AND lease_until>?`).run(failures,now+delay,job.id,job.token,now).changes===1;
  }).immediate();
}
export function completeAutoAnalysis(db:Database.Database,job:AutoAnalysisJob,result:AnalysisResult,at?:number){
  const rejected=Error('auto_analysis_lease_lost');
  try{return db.transaction(()=>{
    const now=at??Date.now();
    if(!current(db,job,now))return false;
    if(!persistAnalysisIfFresh(db,job.id,result,job.source,SCORING_VERSION))return false;
    if(job.requestId&&db.prepare(`UPDATE requested_analysis_jobs SET state='complete',
      completed_epoch=(SELECT analysis_epoch FROM games WHERE id=?) WHERE operation_id=? AND state='pending'`).run(job.id,job.requestId).changes!==1)throw rejected;
    // Same transaction as the fenced analysis. Retain last-attempt history
    // for fair owner ordering; never label a failed or stale write complete.
    // Validation and evidence materialization can consume the remainder
    // of a lease. Roll back the entire write if it expired during commit.
    if(db.prepare('UPDATE auto_analysis_jobs SET token=NULL,lease_until=0,failures=0,next_attempt_at=0 WHERE game_id=? AND token=? AND lease_until>?')
      .run(job.id,job.token,at??Date.now()).changes!==1)throw rejected;
    return true;
  }).immediate();}catch(e){if(e===rejected)return false;throw e;}
}
