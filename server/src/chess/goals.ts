import { personalAnalysisSummary } from './personalAnalysisSummary.js';
// Shared goal reconciliation. Accept the initialized database rather than importing
// db.ts: startup maintenance and HTTP handlers use the same scoring rules.
import type Database from 'better-sqlite3';
import { USER_ANALYSIS_COLUMNS, CURRENT_USER_EVIDENCE_SQL, type UserAnalysisRow } from './currentUserAnalysis.js';

export type GoalKind = 'puzzles_solve' | 'opening_play' | 'review_games' | 'accuracy' | 'win_streak';

export interface GoalRow {
  id: number;
  user_id: number;
  kind: string;
  title: string;
  description: string;
  target: number;
  metadata: string | null;
  status: 'active' | 'completed' | 'expired';
  created_at: string;
  completes_at: string;
  completed_at: string | null;
}

// Read one joined snapshot at a time. Weekly progress must not latch a
// false achievement from a matching revision, forged scalar, or stale PGN.
function analyzedProgress(db: Database.Database, userId: number, row: GoalRow, minimum: number | null): number {
  const candidates = db.prepare(`
    SELECT ${USER_ANALYSIS_COLUMNS}
    FROM analyses a JOIN games g ON g.id = a.game_id
    WHERE g.user_id = ? AND datetime(a.created_at) >= datetime(?)
      AND datetime(a.created_at) < datetime(?) AND (${CURRENT_USER_EVIDENCE_SQL})
  `).iterate(userId, row.created_at, row.completes_at) as IterableIterator<UserAnalysisRow>;
  let count = 0;
  for (const candidate of candidates) {
    const evidence = personalAnalysisSummary(candidate,db);
    if (!evidence || !evidence.nonempty || !evidence.completeScores) continue;
    if (minimum !== null) {
      const accuracy = evidence.accuracy;
      if (accuracy === null || accuracy < minimum) continue;
    }
    count++;
    // Plan displays capped progress and closure only needs the target.
    if (count >= row.target) break;
  }
  return count;
}

export function measuredAnalysisCount(db: Database.Database, userId: number, limit = 5): number {
  const rows = db.prepare(`
    SELECT ${USER_ANALYSIS_COLUMNS} FROM analyses a JOIN games g ON g.id=a.game_id
    WHERE g.user_id=? AND g.user_color IN ('white','black') AND (${CURRENT_USER_EVIDENCE_SQL})
  `).iterate(userId) as IterableIterator<UserAnalysisRow>;
  let count=0;
  for (const row of rows) {
    const evidence=personalAnalysisSummary(row,db);
    if (evidence && evidence.accuracy!==null && ++count>=limit) break;
  }
  return count;
}

export function parseMeta(s: string | null): Record<string, unknown> | null {
  if (!s) return null;
  try { return JSON.parse(s) as Record<string, unknown>; } catch { return null; }
}

// Progress queries — each kind reads only events that happened on or after
// the goal's creation timestamp. Goals are weekly snapshots; pre-existing
// activity doesn't count toward the current week.
export function computeProgress(db: Database.Database, userId: number, row: GoalRow): number {
  switch (row.kind as GoalKind) {
    case 'puzzles_solve': {
      const r = db.prepare(`
        SELECT
          (SELECT COUNT(*) FROM (
            SELECT game_id,ply,fen,solution_uci FROM personal_practice_events
              WHERE user_id=? AND counted=1 AND reported_solved=1 AND datetime(created_at)>=datetime(?) AND datetime(created_at)<datetime(?)
            UNION
            SELECT game_id,ply,fen,solution_uci FROM puzzle_attempts
              WHERE user_id=? AND solved=1 AND datetime(created_at)>=datetime(?) AND datetime(created_at)<datetime(?)
            UNION
            SELECT game_id,ply,fen,solution_uci FROM personal_practice_legacy_snapshots
              WHERE user_id=? AND solved=1 AND datetime(created_at)>=datetime(?) AND datetime(created_at)<datetime(?)
          ))
          +
          (SELECT COUNT(*) FROM (
            SELECT puzzle_id FROM tactics_attempts WHERE user_id=? AND solved=1 AND datetime(created_at)>=datetime(?) AND datetime(created_at)<datetime(?)
            UNION
            SELECT puzzle_id FROM tactics_daily_completions WHERE user_id=? AND solved=1 AND datetime(completed_at)>=datetime(?) AND datetime(completed_at)<datetime(?)
            UNION
            SELECT puzzle_id FROM tactics_practice_receipts WHERE user_id=? AND recall_counted=1 AND solved=1 AND verification IN ('canonical_line','terminal_mate') AND datetime(created_at)>=datetime(?) AND datetime(created_at)<datetime(?)
          )) AS c
      `).get(userId, row.created_at, row.completes_at, userId,row.created_at,row.completes_at,userId,row.created_at,row.completes_at,
        userId, row.created_at, row.completes_at,userId,row.created_at,row.completes_at,userId,row.created_at,row.completes_at) as { c: number };
      return r.c;
    }
    case 'opening_play': {
      const meta = parseMeta(row.metadata);
      const eco = typeof meta?.eco === 'string' ? meta.eco : null;
      const color = typeof meta?.color === 'string' ? meta.color : null;
      if (!eco || !color) return 0;
      const r = db.prepare(`
        SELECT COUNT(*) AS c FROM games
        WHERE user_id = ? AND eco = ? AND user_color = ? AND start_fen IS NULL
          AND result IN ('win', 'loss', 'draw') AND end_time IS NOT NULL
          AND datetime(end_time) >= datetime(?) AND datetime(end_time) < datetime(?)
      `).get(userId, eco, color, row.created_at, row.completes_at) as { c: number };
      return r.c;
    }
    case 'review_games':
      return analyzedProgress(db,userId,row,null);
    case 'accuracy': {
      const meta = parseMeta(row.metadata);
      const min = typeof meta?.min_accuracy === 'number' && Number.isFinite(meta.min_accuracy) && meta.min_accuracy >= 0 && meta.min_accuracy <= 100 ? meta.min_accuracy : 75;
      return analyzedProgress(db,userId,row,min);
    }
    case 'win_streak': {
      // A weekly goal is earned by the *best* run within its window, not the
      // current ongoing run. Later losses must not erase a streak already
      // achieved, especially if the player only opens Plan days afterward.
      interface ResRow { result: string | null }
      const rows = db.prepare(`
        SELECT result FROM games
        WHERE user_id = ? AND end_time IS NOT NULL
          AND datetime(end_time) >= datetime(?) AND datetime(end_time) < datetime(?)
          AND result IN ('win','loss','draw')
        ORDER BY datetime(end_time) ASC, id ASC
      `).all(userId, row.created_at, row.completes_at) as ResRow[];
      let streak = 0;
      let best = 0;
      for (const g of rows) {
        if (g.result === 'win') streak++;
        else streak = 0;
        if (streak > best) best = streak;
      }
      return best;
    }
  }
  return 0;
}


/** Reconcile active goals before closing them; never rewrite legacy expired rows. */
export function reconcileGoals(db: Database.Database, userId?: number, regenerate = false): void {
  db.transaction(() => {
    const rows = db.prepare(`SELECT *, datetime(completes_at) <= datetime('now') AS overdue
      FROM goals WHERE status='active' AND (? IS NULL OR user_id=?)
        AND (? OR datetime(completes_at) <= datetime('now'))`)
      .all(userId ?? null, userId ?? null, regenerate ? 1 : 0) as (GoalRow & { overdue: number })[];
    for (const row of rows) {
      if (!row.overdue && !regenerate) continue;
      if (computeProgress(db, row.user_id, row) >= row.target) {
        db.prepare(`UPDATE goals SET status='completed',
          completed_at=CASE WHEN ? THEN completes_at ELSE datetime('now') END
          WHERE id=? AND user_id=? AND status='active'`).run(row.overdue, row.id, row.user_id);
      } else {
        db.prepare(`UPDATE goals SET status='expired' WHERE id=? AND user_id=? AND status='active'`)
          .run(row.id, row.user_id);
      }
    }
  }).immediate();
}
