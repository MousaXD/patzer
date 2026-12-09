// Explicit, durable study intent for a single imported game. No scan or
// migration enrolls historical Lichess/PGN records and no credentials persist.
import type Database from 'better-sqlite3';
import {Chess} from 'chess.js';
import {recordedTermination} from './recordedTermination.js';
import { analysisSourceHash,loadAnalysisGameSource } from './analysisSource.js';
import { SCORING_VERSION } from './classifier.js';

export function installRequestedAnalysisJobs(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS requested_analysis_jobs(
    operation_id TEXT PRIMARY KEY,
    game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_created_at TEXT NOT NULL,
    source_revision INTEGER NOT NULL,analysis_epoch INTEGER NOT NULL,
    scoring_version INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','complete','cancelled','obsolete')),
    requested_at INTEGER NOT NULL,
    completed_epoch INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS requested_analysis_pending ON requested_analysis_jobs(game_id) WHERE state='pending';
  CREATE INDEX IF NOT EXISTS requested_analysis_owner ON requested_analysis_jobs(owner_id,state);
  CREATE INDEX IF NOT EXISTS requested_analysis_game ON requested_analysis_jobs(game_id,requested_at DESC);`);
}
// All authorities in this predicate are immutable for a given intent. Never
// transfer an old authorization to a replacement PGN or account.
export const REQUESTED_CURRENT_SQL=`r.owner_id=g.user_id AND r.source_revision=g.source_revision
  AND r.analysis_epoch=g.analysis_epoch AND r.scoring_version=${SCORING_VERSION}
  AND r.state='pending' AND EXISTS(SELECT 1 FROM users u WHERE u.id=r.owner_id AND u.created_at=r.account_created_at)`;
type Owner={id:number;created_at:string};
export type RequestedCommand={operation_id:string;source_revision:number;analysis_epoch:number};
type Receipt=RequestedCommand&{game_id:number;owner_id:number;account_created_at:string;scoring_version:number;state:string;requested_at:number;completed_epoch:number|null};
export type RequestedStatus={operation_id:string|null;state:'available'|'unavailable'|'queued'|'running'|'retry'|'complete'|'obsolete'|'cancel_requested'|'cancelled';failures:number;next_attempt_at:number|null;depth:14;can_request:boolean};
function owned(db:Database.Database,owner:Owner,id:number){
  return db.prepare(`SELECT g.source,g.source_revision,g.analysis_epoch,EXISTS(SELECT 1 FROM analyses a WHERE a.game_id=g.id) analyzed
    FROM games g JOIN users u ON u.id=g.user_id WHERE g.id=? AND g.user_id=? AND u.created_at=?`)
    .get(id,owner.id,owner.created_at) as {source:string;source_revision:number;analysis_epoch:number;analyzed:number}|undefined;
}
function latest(db:Database.Database,owner:Owner,id:number){
  return db.prepare('SELECT * FROM requested_analysis_jobs WHERE game_id=? AND owner_id=? AND account_created_at=? ORDER BY requested_at DESC,rowid DESC LIMIT 1')
    .get(id,owner.id,owner.created_at) as Receipt|undefined;
}
function matching(db:Database.Database,owner:Owner,id:number,operation:string){
  return db.prepare('SELECT * FROM requested_analysis_jobs WHERE game_id=? AND owner_id=? AND account_created_at=? AND operation_id=?')
    .get(id,owner.id,owner.created_at,operation) as Receipt|undefined;
}
export function requestedAnalysisStatus(db:Database.Database,owner:Owner,id:number,now=Date.now()):RequestedStatus|null{
  const g=owned(db,owner,id);
  if(!g)return null;
  const r=latest(db,owner,id);
  const j=db.prepare('SELECT token,lease_until,failures,next_attempt_at FROM auto_analysis_jobs WHERE game_id=? AND owner_id=?')
    .get(id,owner.id) as {token:string|null;lease_until:number;failures:number;next_attempt_at:number}|undefined;
  const eligible=!g.analyzed&&['lichess','imported'].includes(g.source);
  const base={operation_id:r?.operation_id??null,failures:0,next_attempt_at:null,depth:14 as const,can_request:false};
  const can_request=eligible&&!(j?.token&&j.lease_until>now);
  if(!r)return {...base,state:eligible?'available':'unavailable',can_request};
  if(r.state==='complete')return {...base,state:g.analyzed&&g.source_revision===r.source_revision&&g.analysis_epoch===r.completed_epoch?'complete':'obsolete',can_request};
  // A cancellation request fences writes immediately. A still-attached
  // worker's lease is not evidence of native exit even after expiry.
  if(r.state==='cancelled')return {...base,state:j?.token?'cancel_requested':'cancelled',can_request};
  if(r.state!=='pending'||g.source_revision!==r.source_revision||g.analysis_epoch!==r.analysis_epoch||g.analyzed||r.scoring_version!==SCORING_VERSION||!['lichess','imported'].includes(g.source))
    return {...base,state:'obsolete',can_request};
  if(j?.token&&j.lease_until>now)return {...base,state:'running',failures:j.failures};
  if(j&&j.next_attempt_at>now)return {...base,state:'retry',failures:j.failures,next_attempt_at:j.next_attempt_at};
  return {...base,state:'queued',failures:j?.failures??0};
}
export function enqueueRequestedAnalysis(db:Database.Database,owner:Owner,id:number,command:RequestedCommand,now=Date.now()){
  return db.transaction(()=>{
    const g=owned(db,owner,id);
    if(!g)return 'not_found' as const;
    const previous=matching(db,owner,id,command.operation_id);
    if(previous)return latest(db,owner,id)?.operation_id===command.operation_id&&previous.source_revision===command.source_revision&&previous.analysis_epoch===command.analysis_epoch?'ok' as const:'conflict' as const;
    if(!['lichess','imported'].includes(g.source)||g.analyzed||g.source_revision!==command.source_revision||g.analysis_epoch!==command.analysis_epoch)
      return 'conflict' as const;
    const current=latest(db,owner,id);
    if(current?.state==='pending'&&current.source_revision===g.source_revision&&current.analysis_epoch===g.analysis_epoch&&current.scoring_version===SCORING_VERSION)
      return 'conflict' as const;
    if(db.prepare('SELECT 1 FROM auto_analysis_jobs WHERE game_id=? AND token IS NOT NULL AND lease_until>?').get(id,now))
      return 'busy' as const;
    const source=loadAnalysisGameSource(db,id);
    if(!source||!analysisSourceHash(source))return 'invalid' as const;
    // No empty-board requests. The normal explicit interactive analysis
    // remains available for historical scores and other saved game types.
    try{
      const chess=new Chess();chess.loadPgn(source.pgn,{strict:false});
      const plies=chess.history().length;
      if(!plies||plies>2048||!recordedTermination(chess).valid)return 'invalid' as const;
    }catch{return 'invalid' as const;}
    const count=db.prepare(`SELECT COUNT(*) n FROM requested_analysis_jobs r JOIN games g ON g.id=r.game_id WHERE ${REQUESTED_CURRENT_SQL}
      AND NOT EXISTS(SELECT 1 FROM analyses a WHERE a.game_id=g.id) AND (? IS NULL OR r.owner_id=?)`);
    if((count.get(owner.id,owner.id) as {n:number}).n>=20||(count.get(null,null) as {n:number}).n>=200)return 'busy' as const;
    if(db.prepare('SELECT 1 FROM requested_analysis_jobs WHERE operation_id=?').get(command.operation_id))return 'conflict' as const;
    db.prepare("UPDATE requested_analysis_jobs SET state='obsolete' WHERE game_id=? AND state='pending'").run(id);
    // Only an expired or unattached receipt can be replaced. Its old token
    // cannot commit and a newly claimed job binds the new explicit operation.
    db.prepare('DELETE FROM auto_analysis_jobs WHERE game_id=?').run(id);
    db.prepare(`INSERT INTO requested_analysis_jobs(operation_id,game_id,owner_id,account_created_at,source_revision,analysis_epoch,scoring_version,state,requested_at)
      VALUES(?,?,?,?,?,?,?,'pending',?)`).run(command.operation_id,id,owner.id,owner.created_at,command.source_revision,command.analysis_epoch,SCORING_VERSION,now);
    return 'ok' as const;
  }).immediate();
}
export function cancelRequestedAnalysis(db:Database.Database,owner:Owner,id:number,operation:string){
  return db.transaction(()=>{
    if(!owned(db,owner,id))return 'not_found' as const;
    const r=matching(db,owner,id,operation);
    if(!r||latest(db,owner,id)?.operation_id!==operation)return 'conflict' as const;
    if(r.state==='cancelled')return 'ok' as const;
    if(r.state!=='pending')return 'conflict' as const;
    db.prepare("UPDATE requested_analysis_jobs SET state='cancelled' WHERE operation_id=? AND state='pending'").run(operation);
    return 'ok' as const;
  }).immediate();
}
