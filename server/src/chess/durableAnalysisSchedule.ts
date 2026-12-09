// A single transactional selection policy for the existing durable receipts.
// No credential or HTTP response is persisted. Interactive analysis stays
// request-bound in the shared native admission FIFO, never replayed on boot.
import type Database from 'better-sqlite3';
import {REQUESTED_CURRENT_SQL} from './requestedAnalysisJobs.js';

export type DurableCandidate={kind:'auto'|'finished';id:number;owner:number;peer:number|null};
export const DURABLE_LEASE_MS=60_000;
const MAX_ACTIVE=2;

// First find each owner's oldest eligible game (stable game ID ordering).
// Then choose among compatible heads by least-recently-served owner.
// Do not use service recency to define owner heads: alternating single-owner
// work can otherwise keep a pair from ever becoming both owners' head.
// A blocked pair reserves its precedence, not a native resource. This is
// non-preemptive, with cooldown making failed jobs temporarily ineligible.
export function durableCandidates(db:Database.Database,now:number,kind?:DurableCandidate['kind'],limit=32):DurableCandidate[]{
  return db.prepare(`WITH
    active AS (
      SELECT owner_id owner,NULL peer FROM auto_analysis_jobs WHERE token IS NOT NULL AND lease_until>@now
      UNION ALL SELECT owner_id,peer_owner_id FROM finished_analysis_jobs WHERE token IS NOT NULL AND lease_until>@now
    ),
    served AS (
      SELECT owner_id owner,last_attempt_at served_at FROM auto_analysis_jobs
      UNION ALL SELECT owner_id,last_attempt_at FROM finished_analysis_jobs
      UNION ALL SELECT peer_owner_id,last_attempt_at FROM finished_analysis_jobs WHERE peer_owner_id IS NOT NULL
    ),
    service AS (SELECT owner,MAX(served_at) served_at FROM served GROUP BY owner),
    candidates AS (
      SELECT 'auto' kind,g.id,g.user_id owner,NULL peer
      FROM games g LEFT JOIN analyses a ON a.game_id=g.id
      LEFT JOIN auto_analysis_jobs j ON j.game_id=g.id
      WHERE (g.source='chesscom' OR (g.source IN ('lichess','imported') AND EXISTS(
          SELECT 1 FROM requested_analysis_jobs r WHERE r.game_id=g.id AND ${REQUESTED_CURRENT_SQL}
        ))) AND a.game_id IS NULL AND
        (j.game_id IS NULL OR (j.lease_until<=@now AND (j.owner_id<>g.user_id OR j.source_revision<>g.source_revision
        OR j.analysis_epoch<>g.analysis_epoch OR j.next_attempt_at<=@now)))
      UNION ALL SELECT 'finished',game_id,owner_id,peer_owner_id
      FROM finished_analysis_jobs WHERE state='pending' AND lease_until<=@now AND next_attempt_at<=@now
    ),
    ranked AS (
      SELECT c.*,MAX(COALESCE(s.served_at,0),COALESCE(p.served_at,0)) served_at,
        ROW_NUMBER() OVER(ORDER BY c.id,c.kind) rank
      FROM candidates c LEFT JOIN service s ON s.owner=c.owner LEFT JOIN service p ON p.owner=c.peer
    ),
    owner_heads AS (SELECT owner,MIN(rank) head FROM (SELECT owner,rank FROM ranked
      UNION ALL SELECT peer,rank FROM ranked WHERE peer IS NOT NULL) GROUP BY owner)
    SELECT kind,id,r.owner,r.peer FROM ranked r
      JOIN owner_heads h ON h.owner=r.owner AND h.head=r.rank
      LEFT JOIN owner_heads ph ON ph.owner=r.peer
    WHERE (@kind IS NULL OR r.kind=@kind) AND (SELECT COUNT(*) FROM active)<@capacity
      AND NOT EXISTS(SELECT 1 FROM active a WHERE a.owner IN (r.owner,r.peer) OR a.peer IN (r.owner,r.peer))
      AND NOT EXISTS(SELECT 1 FROM durable_analysis_owner_backoff b WHERE b.owner_id IN (r.owner,r.peer) AND b.until_ms>@now)
      AND (r.peer IS NULL OR ph.head=r.rank)
    ORDER BY r.served_at,r.rank LIMIT @limit`).all({now,kind:kind??null,capacity:MAX_ACTIVE,limit}) as DurableCandidate[];
}

// Busy admission is not evidence of a failed game. Keep it eligible after a
// short bounded delay, preserve the failure counter and service history.
export function deferDurableAnalysis(db:Database.Database,kind:DurableCandidate['kind'],id:number,token:string,at?:number){
  const table=kind==='auto'?'auto_analysis_jobs':'finished_analysis_jobs';
  return db.transaction(()=>{
    const now=at??Date.now();
    const row=db.prepare(`UPDATE ${table} SET token=NULL,lease_until=0,next_attempt_at=? WHERE game_id=? AND token=? AND lease_until>?
      RETURNING owner_id,${kind==='finished'?'peer_owner_id':'NULL'} peer`)
      .get(now+5000,id,token,now) as {owner_id:number;peer:number|null}|undefined;
    if(!row)return false;
    // Do not retry a different game for the same blocked owner immediately.
    // Both sides of a paired job share the cooldown; unrelated work can run.
    const record=db.prepare(`INSERT INTO durable_analysis_owner_backoff(owner_id,until_ms) VALUES(?,?)
      ON CONFLICT(owner_id) DO UPDATE SET until_ms=MAX(until_ms,excluded.until_ms)`);
    record.run(row.owner_id,now+5000);
    if(row.peer!==null)record.run(row.peer,now+5000);
    return true;
  }).immediate();
}
