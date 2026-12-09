// Automatic Chess.com import. On a schedule, Patzer pulls each profile's recent
// Chess.com games, dedupes them into `games`, then analyzes and reviews the new
// ones in the background — so a game you finish on Chess.com shows up here
// (with its review) without a manual Import click. Only profiles with a
// `chesscom_username` set are synced; that username is the on/off switch.

import { kickAutoReview } from './autoReview.js';
import {enableAutomaticImports,kickHistoryImports} from './chess/historyImportJobs.js';
import { kickFinishedAnalysis } from './finishedAnalysisWorker.js';
import {applicationDrain,scheduleUntilDrain} from './applicationDrain.js';

// Poll interval in minutes; 0 disables the timer (a one-off sync still runs on
// boot so a restart always catches up).
const SYNC_MINUTES = Number(process.env.CHESSCOM_SYNC_MINUTES ?? 15);

let running = false;
const bootSince=Date.now();
let configured=false;

export function startChessComSync(): void {
  // First catch-up shortly after boot, then on the interval.
  scheduleUntilDrain(()=>void syncOnce(),15_000,SYNC_MINUTES>0?30_000:undefined);
}

/** One full sync pass: import → analyze new games → review. Exported so a
 *  manual "Import" can kick it immediately and for tests. */
export async function syncOnce(): Promise<void> {
  if (running) return;
  const release=applicationDrain.enter();
  if(!release)return;
  running = true;
  try {
    if(!configured){
      enableAutomaticImports(SYNC_MINUTES>0?Math.max(60_000,Math.floor(SYNC_MINUTES*60_000)):15*60_000,bootSince,!(SYNC_MINUTES>0));
      configured=true;
    }
    await kickHistoryImports();
    await kickFinishedAnalysis();
  } catch {
    console.error('[chesscom-sync] sweep_failed');
  } finally {
    running = false;
    release();
  }
  // Auto-review is deliberately fire-and-forget and isolated from the import
  // result: a review failure must never surface as (or block) a completed
  // import. kickAutoReview() sweeps on its own worker and never throws
  // synchronously; the guard is belt-and-braces.
  try {
    if(!applicationDrain.draining)kickAutoReview();
  } catch {
    // no-op — keep the sync loop alive regardless of the review.
  }
}
