// Durable admission for the existing Chess.com automatic-analysis sweep.
// Manual analysis keeps its own admission policy; the exact source CAS
// protects against its concurrent writes. This is not a universal broker.
import type Database from 'better-sqlite3';
import {randomUUID} from 'node:crypto';
import {loadAnalysisGameSource,persistAnalysisIfFresh,type OwnedAnalysisGameSource} from './analysisSource.js';
import {SCORING_VERSION} from './classifier.js';
import type {AnalysisResult} from '../types.js';

const LEASE_MS=60_000;
const RETRY_BASE_MS=60_000;
const RETRY_MAX_MS=6*60*60*1000;
export function installAutoAnalysisJobs(db:Database.Database){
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
  CREATE INDEX IF NOT EXISTS auto_analysis_jobs_owner ON auto_analysis_jobs(owner_id,lease_until,last_attempt_at)`);
}
export interface AutoAnalysisJob {id:number;source:OwnedAnalysisGameSource;token:string;failures:number}
export function claimAutoAnalysis(db:Database.Database,now=Date.now()):AutoAnalysisJob|null {
  return db.transaction(()=>{
    // Oldest eligible game of the least-recently-served owner. A persistent
    // cooldown skips a failing game without forgetting its retry eligibility.
    const next=db.prepare(`SELECT g.id FROM games g
      LEFT JOIN analyses a ON a.game_id=g.id
      LEFT JOIN auto_analysis_jobs j ON j.game_id=g.id
      WHERE g.source='chesscom' AND a.game_id IS NULL
        AND (j.game_id IS NULL OR j.owner_id<>g.user_id OR j.source_revision<>g.source_revision
             OR j.analysis_epoch<>g.analysis_epoch OR (j.lease_until<=? AND j.next_attempt_at<=?))
        AND NOT EXISTS (SELECT 1 FROM auto_analysis_jobs active WHERE active.owner_id=g.user_id
          AND active.token IS NOT NULL AND active.lease_until>?)
      ORDER BY COALESCE((SELECT MAX(last_attempt_at) FROM auto_analysis_jobs served WHERE served.owner_id=g.user_id),0),
        g.id ASC LIMIT 1`).get(now,now,now) as {id:number}|undefined;
    if(!next)return null;
    const source=loadAnalysisGameSource(db,next.id);
    if(!source)return null;
    const token=randomUUID();
    const row=db.prepare(`INSERT INTO auto_analysis_jobs(game_id,owner_id,source_revision,analysis_epoch,last_attempt_at,token,lease_until)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(game_id) DO UPDATE SET
        failures=CASE WHEN owner_id=excluded.owner_id AND source_revision=excluded.source_revision
          AND analysis_epoch=excluded.analysis_epoch THEN failures ELSE 0 END,
        owner_id=excluded.owner_id,source_revision=excluded.source_revision,analysis_epoch=excluded.analysis_epoch,
        last_attempt_at=excluded.last_attempt_at,token=excluded.token,lease_until=excluded.lease_until,next_attempt_at=0
      RETURNING failures`).get(next.id,source.user_id,source.source_revision,source.analysis_epoch,now,token,now+LEASE_MS) as {failures:number};
    return {id:next.id,source,token,failures:row.failures};
  }).immediate();
}
function owns(db:Database.Database,job:AutoAnalysisJob,now:number){
  return !!db.prepare(`SELECT 1 FROM auto_analysis_jobs WHERE game_id=? AND token=? AND lease_until>?`)
    .get(job.id,job.token,now);
}
function current(db:Database.Database,job:AutoAnalysisJob,now:number){
  if(!owns(db,job,now))return false;
  return !!db.prepare(`SELECT 1 FROM games g WHERE id=? AND user_id=? AND source='chesscom' AND source_revision=? AND analysis_epoch=?
    AND NOT EXISTS(SELECT 1 FROM analyses a WHERE a.game_id=g.id)`).get(job.id,job.source.user_id,job.source.source_revision,job.source.analysis_epoch);
}
export function renewAutoAnalysis(db:Database.Database,job:AutoAnalysisJob,now=Date.now()){
  return db.transaction(()=>{
    if(!current(db,job,now))return false;
    return db.prepare('UPDATE auto_analysis_jobs SET lease_until=? WHERE game_id=? AND token=?').run(now+LEASE_MS,job.id,job.token).changes===1;
  }).immediate();
}
export function failAutoAnalysis(db:Database.Database,job:AutoAnalysisJob,now=Date.now()){
  const failures=Math.min(30,job.failures+1);
  const delay=Math.min(RETRY_MAX_MS,RETRY_BASE_MS*2**Math.min(failures-1,12));
  return db.prepare(`UPDATE auto_analysis_jobs SET failures=?,next_attempt_at=?,token=NULL,lease_until=0
    WHERE game_id=? AND token=? AND lease_until>?`).run(failures,now+delay,job.id,job.token,now).changes===1;
}
export function completeAutoAnalysis(db:Database.Database,job:AutoAnalysisJob,result:AnalysisResult,now=Date.now()){
  return db.transaction(()=>{
    if(!current(db,job,now))return false;
    if(!persistAnalysisIfFresh(db,job.id,result,job.source,SCORING_VERSION))return false;
    // Same transaction as the fenced analysis. Retain last-attempt history
    // for fair owner ordering; never label a failed or stale write complete.
    if(db.prepare('UPDATE auto_analysis_jobs SET token=NULL,lease_until=0,failures=0,next_attempt_at=0 WHERE game_id=? AND token=?').run(job.id,job.token).changes!==1)
      throw Error('auto_analysis_lease_lost');
    return true;
  }).immediate();
}
