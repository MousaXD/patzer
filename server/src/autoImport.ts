// Automatic Chess.com import. On a schedule, Patzer pulls each profile's recent
// Chess.com games, dedupes them into `games`, then analyzes and reviews the new
// ones in the background — so a game you finish on Chess.com shows up here
// (with its review) without a manual Import click. Only profiles with a
// `chesscom_username` set are synced; that username is the on/off switch.

import { db } from './db.js';
import { importChessComGames } from './chess/chesscomImport.js';
import { kickAutoReview } from './autoReview.js';
import {claimAutomaticImport,finishAutomaticImport,failAutomaticImport,providerImportPermit} from './chess/providerImportJobs.js';
import { kickFinishedAnalysis } from './finishedAnalysisWorker.js';

// Poll interval in minutes; 0 disables the timer (a one-off sync still runs on
// boot so a restart always catches up).
const SYNC_MINUTES = Number(process.env.CHESSCOM_SYNC_MINUTES ?? 15);
const IMPORT_LIMIT = 20; // most recent games fetched per user per tick

let running = false;
const bootSince=Date.now();

export function startChessComSync(): void {
  // First catch-up shortly after boot, then on the interval.
  setTimeout(() => void syncOnce(), 15_000).unref();
  if (SYNC_MINUTES > 0) setInterval(() => void syncOnce(), 30_000).unref();
}

/** One full sync pass: import → analyze new games → review. Exported so a
 *  manual "Import" can kick it immediately and for tests. */
export async function syncOnce(): Promise<void> {
  if (running) return;
  running = true;
  try {
    await importAll();
    await kickFinishedAnalysis();
  } catch (err) {
    console.error('[chesscom-sync]', err);
  } finally {
    running = false;
  }
  // Auto-review is deliberately fire-and-forget and isolated from the import
  // result: a review failure must never surface as (or block) a completed
  // import. kickAutoReview() sweeps on its own worker and never throws
  // synchronously; the guard is belt-and-braces.
  try {
    kickAutoReview();
  } catch {
    // no-op — keep the sync loop alive regardless of the review.
  }
}

async function importAll(): Promise<void> {
  // Bound each sweep. Failed providers back off durably; a changed link
  // gets its own new receipt. A zero interval retains one boot catch-up.
  const interval=SYNC_MINUTES>0?Math.max(60_000,SYNC_MINUTES*60_000):15*60_000;
  const count=(db.prepare("SELECT COUNT(*) n FROM profiles WHERE chesscom_username IS NOT NULL").get() as {n:number}).n;
  for(let i=0;i<count;i++){
    const claim=claimAutomaticImport(db,Date.now(),SYNC_MINUTES===0?bootSince:0);
    if(!claim)break;
    const permit=providerImportPermit(db,claim);
    try{
      const r=await importChessComGames(claim.owner,claim.username,IMPORT_LIMIT,permit,()=>finishAutomaticImport(db,claim,interval));
      if(r.imported>0)console.log('[chesscom-sync] imported',claim.owner,r.imported);
    }catch(e){
      failAutomaticImport(db,claim);
      console.warn('[chesscom-sync]',claim.owner,e instanceof Error?e.message:e);
    }finally{permit.close();}
  }
}
