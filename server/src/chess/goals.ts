import { personalAnalysisSummary, emptyTaxonomy, type PatternKey } from './personalAnalysisSummary.js';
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

export type FocusPosition={game_id:number;ply:number;source_revision:number;analysis_generation:number;analysis_epoch:number};
export type FocusObjective={focus_version:1;pattern:PatternKey;affected_games:number;eligible_games:number;positions:FocusPosition[]};
export function focusObjective(db:Database.Database,owner:number):FocusObjective|null {
  const categories=Object.keys(emptyTaxonomy()) as PatternKey[];
  const samples=categories.map(pattern=>({pattern,affected_games:0,positions:[] as FocusPosition[]}));
  let eligible_games=0;
  const rows=db.prepare(`SELECT ${USER_ANALYSIS_COLUMNS} FROM analyses a JOIN games g ON g.id=a.game_id
    WHERE g.user_id=? AND g.start_fen IS NULL AND (${CURRENT_USER_EVIDENCE_SQL})
    ORDER BY g.end_time DESC,g.id DESC`).iterate(owner) as Iterable<UserAnalysisRow>;
  for(const row of rows){
    const summary=personalAnalysisSummary(row,db);
    if(!summary||!Object.values(summary.quality).some(n=>n>0))continue;
    eligible_games++;
    for(const sample of samples){
      if(summary.taxonomy[sample.pattern]<=0)continue;
      sample.affected_games++;
      const example=summary.patternExamples[sample.pattern];
      if(example?.practice_available&&row.analysis_generation!==null&&sample.positions.length<3)sample.positions.push({game_id:row.game_id,ply:example.ply,
        source_revision:row.current_source_revision,analysis_generation:row.analysis_generation,analysis_epoch:row.current_analysis_epoch});
    }
  }
  const selected=samples.filter(s=>s.affected_games>=3&&s.positions.length>0).sort((a,b)=>b.affected_games-a.affected_games)[0];
  return selected?{focus_version:1,...selected,eligible_games}:null;
}

// Progress queries — each kind reads only events that happened on or after
// the goal's creation timestamp. Goals are weekly snapshots; pre-existing
// activity doesn't count toward the current week.
export function computeProgress(db: Database.Database, userId: number, row: GoalRow): number {
  switch (row.kind as GoalKind) {
    case 'puzzles_solve': {
      const meta=parseMeta(row.metadata);
      if(meta?.focus_version===1){
        if(!Array.isArray(meta.positions)||meta.positions.length>3)return 0;
        const found=new Set<string>();
        const query=db.prepare(`SELECT 1 FROM personal_practice_events WHERE user_id=? AND game_id=? AND ply=?
          AND source_revision=? AND analysis_generation=? AND analysis_epoch=? AND operation_id IS NOT NULL AND request_hash IS NOT NULL
          AND id>? AND reported_solved=1 AND (verification='canonical_line' OR alternative_kind IN ('terminal_mate','terminal_draw'))
          AND datetime(created_at)>=datetime(?) AND datetime(created_at)<datetime(?) LIMIT 1`);
        for(const p of meta.positions as FocusPosition[]){
          if(!p||![p.game_id,p.ply,p.source_revision,p.analysis_generation,p.analysis_epoch].every(Number.isSafeInteger))continue;
          if(query.get(userId,p.game_id,p.ply,p.source_revision,p.analysis_generation,p.analysis_epoch,typeof meta.event_floor==='number'?meta.event_floor:0,row.created_at,row.completes_at))found.add(`${p.game_id}:${p.ply}`);
        }
        return found.size;
      }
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
