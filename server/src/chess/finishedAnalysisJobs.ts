// Durable work is enqueued only by a committed local game finalization.
// Existing historical games are not silently scheduled for bulk analysis.
import type Database from 'better-sqlite3';
import {createHash,randomUUID} from 'node:crypto';
import {loadAnalysisGameSource,persistAnalysisIfFresh,type OwnedAnalysisGameSource} from './analysisSource.js';
import {recalculateAnalysisFromMoves} from './accuracyBackfill.js';
import {SCORING_VERSION} from './classifier.js';
import type {AnalysisResult} from '../types.js';

const LEASE_MS=60_000;
const MAX_RETRY_MS=6*60*60_000;
type Member={id:number;owner:number;epoch:number;digest:string};
type JobRow={game_id:number;peer_id:number|null;owner_id:number;peer_owner_id:number|null;receipt:string;failures:number;token:string|null;lease_until:number};
type Candidate={member:Member;source:OwnedAnalysisGameSource;analyzed:boolean;kind:string;external:string|null;opponent:number|null};
export interface FinishedAnalysisJob {
  id:number; token:string; failures:number; owners:number[];
  receipt:Member[]; work:Candidate[];
}

export function installFinishedAnalysisJobs(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS finished_analysis_jobs(
    game_id INTEGER PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
    peer_id INTEGER UNIQUE REFERENCES games(id) ON DELETE CASCADE,
    owner_id INTEGER NOT NULL,peer_owner_id INTEGER,
    receipt TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','complete','superseded')),
    failures INTEGER NOT NULL DEFAULT 0,next_attempt_at INTEGER NOT NULL DEFAULT 0,
    last_attempt_at INTEGER NOT NULL DEFAULT 0,token TEXT,lease_until INTEGER NOT NULL DEFAULT 0,
    CHECK((peer_id IS NULL)=(peer_owner_id IS NULL))
  );
  CREATE INDEX IF NOT EXISTS finished_analysis_ready ON finished_analysis_jobs(state,next_attempt_at,lease_until,game_id);
  CREATE INDEX IF NOT EXISTS finished_analysis_owners ON finished_analysis_jobs(owner_id,peer_owner_id,lease_until);
  CREATE TRIGGER IF NOT EXISTS trg_games_pair_identity_revision
  AFTER UPDATE OF opponent_user_id,external_id ON games
  WHEN OLD.opponent_user_id IS NOT NEW.opponent_user_id OR OLD.external_id IS NOT NEW.external_id
  BEGIN UPDATE games SET source_revision=source_revision+1 WHERE id=NEW.id; END;`);
}

// SQLite BLOB representations prevent malformed UTF-8 from aliasing an
// otherwise identical decoded JS string. Revision includes owner/pair ABA.
function candidate(db:Database.Database,id:number):Candidate|null{
  const source=loadAnalysisGameSource(db,id);
  if(!source||!source.user_color||!['win','loss','draw'].includes(source.result??''))return null;
  const row=db.prepare(`SELECT source,external_id,opponent_user_id,end_time,
    CAST(pgn AS BLOB) pgn_bytes,CAST(start_fen AS BLOB) fen_bytes,
    CAST(source AS BLOB) source_bytes,CAST(external_id AS BLOB) external_bytes,
    CAST(user_color AS BLOB) color_bytes,CAST(result AS BLOB) result_bytes,
    EXISTS(SELECT 1 FROM analyses WHERE game_id=g.id) analyzed
    FROM games g WHERE id=?`).get(id) as {source:string;external_id:string|null;opponent_user_id:number|null;analyzed:number;[key:string]:unknown}|undefined;
  if(!row||!['played','pvp'].includes(row.source)||typeof row.end_time!=='string'||!row.end_time)return null;
  // Pair comparison is only valid for canonical stored UTF-8 trajectories.
  if(!Buffer.isBuffer(row.pgn_bytes)||!row.pgn_bytes.equals(Buffer.from(source.pgn,'utf8'))
    ||(source.start_fen!==null&&(!Buffer.isBuffer(row.fen_bytes)||!row.fen_bytes.equals(Buffer.from(source.start_fen,'utf8')))))return null;
  const digest=createHash('sha256').update(JSON.stringify([
    'patzer-finished-receipt-v1',id,source.user_id,source.source_revision,
    row.opponent_user_id,row.end_time,row.source_bytes,row.external_bytes,row.pgn_bytes,row.fen_bytes,
    row.color_bytes,row.result_bytes,source.opponent_rating_before,source.user_rd_before,
  ])).digest('hex');
  return {member:{id,owner:source.user_id,epoch:source.analysis_epoch,digest},source,
    analyzed:!!row.analyzed,kind:row.source,external:row.external_id,opponent:row.opponent_user_id};
}
function validPair(rows:Candidate[]){
  if(rows.length===1)return rows[0]!.kind==='played';
  const [a,b]=rows;
  return !!a&&!!b&&rows.length===2&&a.kind==='pvp'&&b.kind==='pvp'&&
    a.member.owner!==b.member.owner&&a.opponent===b.member.owner&&b.opponent===a.member.owner&&
    !!a.external&&a.external===b.external&&a.source.pgn===b.source.pgn&&
    a.source.start_fen===b.source.start_fen&&a.source.user_color!==b.source.user_color&&
    ((a.source.result==='draw'&&b.source.result==='draw')||
     (a.source.result==='win'&&b.source.result==='loss')||(a.source.result==='loss'&&b.source.result==='win'));
}

/** Call inside the same transaction as the final receipt. Never replace a
 * previously queued identity or schedule an already analyzed game. */
export function enqueueFinishedAnalysis(db:Database.Database,ids:readonly number[]){
  if(!db.inTransaction)throw Error('finished_analysis_requires_transaction');
  const rows=[...ids].sort((a,b)=>a-b).map(id=>candidate(db,id));
  if(rows.some(r=>!r||r.analyzed)||!validPair(rows as Candidate[]))throw Error('finished_analysis_invalid_receipt');
  const members=(rows as Candidate[]).map(r=>r.member);
  const [first,second]=members;
  const receipt=JSON.stringify(members);
  db.prepare(`INSERT INTO finished_analysis_jobs(game_id,peer_id,owner_id,peer_owner_id,receipt)
    VALUES(?,?,?,?,?) ON CONFLICT(game_id) DO NOTHING`)
    .run(first!.id,second?.id??null,first!.owner,second?.owner??null,receipt);
  if((db.prepare('SELECT receipt FROM finished_analysis_jobs WHERE game_id=?').get(first!.id) as {receipt:string}).receipt!==receipt)
    throw Error('finished_analysis_receipt_conflict');
}

// A manual write may satisfy one side before a retry. Keep the original
// pair identity, do not overwrite that side, and never revive an ABA-deleted
// analysis or changed source. All unfinished members must still match.
function inspect(db:Database.Database,receipt:Member[]){
  const rows=receipt.map(m=>candidate(db,m.id));
  if(rows.some((r,i)=>!r||r.member.owner!==receipt[i]!.owner||r.member.digest!==receipt[i]!.digest||
    (!r.analyzed&&r.member.epoch!==receipt[i]!.epoch))||!validPair(rows as Candidate[]))return null;
  return (rows as Candidate[]).filter(r=>!r.analyzed);
}
export function claimFinishedAnalysis(db:Database.Database,now=Date.now()):FinishedAnalysisJob|null{
  return db.transaction(()=>{
    // Bound stale-receipt pruning per sweep. Both owners are reserved by
    // this durable claim, regardless of which perspective needs analysis.
    const rows=db.prepare(`SELECT j.* FROM finished_analysis_jobs j
      WHERE j.state='pending' AND j.lease_until<=? AND j.next_attempt_at<=?
      AND NOT EXISTS(SELECT 1 FROM finished_analysis_jobs a WHERE a.token IS NOT NULL AND a.lease_until>?
        AND (a.owner_id IN (j.owner_id,j.peer_owner_id) OR a.peer_owner_id IN (j.owner_id,j.peer_owner_id)))
      ORDER BY j.last_attempt_at,j.game_id LIMIT 32`).all(now,now,now) as JobRow[];
    for(const row of rows){
      let receipt:Member[]=[];
      try{const value:unknown=JSON.parse(row.receipt);
        if(Array.isArray(value)&&value.length===(row.peer_id===null?1:2)&&
          value.every((m,i)=>m&&m.id===(i?row.peer_id:row.game_id)&&m.owner===(i?row.peer_owner_id:row.owner_id)&&
            Number.isSafeInteger(m.epoch)&&m.epoch>=0&&typeof m.digest==='string'&&/^[0-9a-f]{64}$/.test(m.digest)))receipt=value;
      }catch{/* Malformed receipt cannot authorize work. */}
      const work=receipt.length?inspect(db,receipt):null;
      if(!work||!work.length){
        db.prepare("UPDATE finished_analysis_jobs SET state='superseded',token=NULL,lease_until=0 WHERE game_id=?").run(row.game_id);
        continue;
      }
      const token=randomUUID();
      db.prepare('UPDATE finished_analysis_jobs SET token=?,lease_until=?,last_attempt_at=? WHERE game_id=?')
        .run(token,now+LEASE_MS,now,row.game_id);
      return {id:row.game_id,token,failures:row.failures,owners:receipt.map(m=>m.owner).sort((a,b)=>a-b),receipt,work};
    }
    return null;
  }).immediate();
}
function current(db:Database.Database,job:FinishedAnalysisJob,now:number){
  const row=db.prepare("SELECT receipt FROM finished_analysis_jobs WHERE game_id=? AND token=? AND state='pending' AND lease_until>?")
    .get(job.id,job.token,now) as {receipt:string}|undefined;
  if(!row||row.receipt!==JSON.stringify(job.receipt))return false;
  const work=inspect(db,job.receipt);
  return !!work&&work.length===job.work.length&&work.every((r,i)=>r.member.id===job.work[i]!.member.id&&
    r.member.epoch===job.work[i]!.member.epoch&&r.member.digest===job.work[i]!.member.digest);
}
export function renewFinishedAnalysis(db:Database.Database,job:FinishedAnalysisJob,now=Date.now()){
  return db.transaction(()=>{
    if(!current(db,job,now))return false;
    return db.prepare('UPDATE finished_analysis_jobs SET lease_until=? WHERE game_id=? AND token=?')
      .run(now+LEASE_MS,job.id,job.token).changes===1;
  }).immediate();
}
export function failFinishedAnalysis(db:Database.Database,job:FinishedAnalysisJob,now=Date.now()){
  const failures=Math.min(30,job.failures+1);
  const delay=Math.min(MAX_RETRY_MS,60_000*2**Math.min(failures-1,12));
  return db.prepare("UPDATE finished_analysis_jobs SET failures=?,next_attempt_at=?,token=NULL,lease_until=0 WHERE game_id=? AND token=? AND lease_until>? AND state='pending'")
    .run(failures,now+delay,job.id,job.token,now).changes===1;
}
export function completeFinishedAnalysis(db:Database.Database,job:FinishedAnalysisJob,result:AnalysisResult,now=Date.now()){
  const rejected=new Error('finished_analysis_write_rejected');
  try{return db.transaction(()=>{
    if(!current(db,job,now))return false;
    for(const {member,source} of job.work){
      // Share chess evidence, not the other player's rating/performance
      // context. Derive each perspective from its own immutable receipt.
      const summary=recalculateAnalysisFromMoves(result.moves,{userColor:source.user_color,
        result:source.result,opponentRating:source.opponent_rating_before},result.phase_split);
      const personal={...result,performance_white:summary.performanceWhite,performance_black:summary.performanceBlack};
      if(!persistAnalysisIfFresh(db,member.id,personal,source,SCORING_VERSION))throw rejected;
    }
    if(db.prepare("UPDATE finished_analysis_jobs SET state='complete',token=NULL,lease_until=0,failures=0,next_attempt_at=0 WHERE game_id=? AND token=?")
      .run(job.id,job.token).changes!==1)throw rejected;
    return true;
  }).immediate();}catch(e){if(e===rejected)return false;throw e;}
}
