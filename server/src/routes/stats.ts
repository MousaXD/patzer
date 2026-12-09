import { personalAnalysisSummary } from '../chess/personalAnalysisSummary.js';
import { Hono } from 'hono';
import { db } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { USER_ANALYSIS_COLUMNS, CURRENT_USER_EVIDENCE_SQL, type UserAnalysisRow } from '../chess/currentUserAnalysis.js';

const router = new Hono();
router.use('*', requireAuth);

interface ResultRow { result: string }

router.get('/me', (c) => {
  const me = c.get('user');

  // One read snapshot for counts, evidence and streak across cooperating writers.
  return db.transaction(()=>{
  const counts = db.prepare(`
    SELECT
      COUNT(CASE WHEN result IS NOT NULL THEN 1 END) AS total,
      COUNT(*) AS saved_total,
      COUNT(CASE WHEN result IN ('win','loss','draw') THEN 1 END) AS results_known,
      SUM(CASE WHEN result = 'win' THEN 1 ELSE 0 END) AS wins,
      SUM(CASE WHEN result = 'loss' THEN 1 ELSE 0 END) AS losses,
      SUM(CASE WHEN result = 'draw' THEN 1 ELSE 0 END) AS draws
    FROM games WHERE user_id = ?
  `).get(me.id) as { total: number; saved_total:number;results_known:number;wins: number; losses: number; draws: number };

  // Average accuracy across analyses (player's side)
  const accs = db.prepare(`
    SELECT ${USER_ANALYSIS_COLUMNS}
    FROM analyses a JOIN games g ON g.id = a.game_id
    WHERE g.user_id = ? AND g.user_color IN ('white','black') AND (${CURRENT_USER_EVIDENCE_SQL})
  `).iterate(me.id) as IterableIterator<UserAnalysisRow>;
  let accSum = 0; let accN = 0;
  for (const r of accs) {
    const v=personalAnalysisSummary(r,db)?.accuracy ?? null;
    if (v !== null) { accSum += v; accN++; }
  }
  const avg_accuracy = accN > 0 ? Math.round((accSum / accN) * 10) / 10 : null;

  // Streak: count consecutive results (win or loss) from most recent backward
  const recent = db.prepare(`SELECT result FROM games WHERE user_id = ? AND result IS NOT NULL ORDER BY end_time DESC, id DESC LIMIT 30`).all(me.id) as ResultRow[];
  let streakKind: 'win' | 'loss' | 'draw' | null = null;
  let streak = 0;
  for (const r of recent) {
    const k = (r.result === 'win' || r.result === 'loss' || r.result === 'draw') ? r.result as 'win'|'loss'|'draw' : null;
    if (!k) break;
    if (streakKind === null) { streakKind = k; streak = 1; }
    else if (k === streakKind) streak++;
    else break;
  }

  return c.json({
    total: counts.total ?? 0,
    saved_total:counts.saved_total,
    results_known:counts.results_known,
    other_results:counts.saved_total-counts.results_known,
    wins: counts.wins ?? 0,
    losses: counts.losses ?? 0,
    draws: counts.draws ?? 0,
    avg_accuracy,
    accuracy_games: accN,
    // Home includes every saved starting position. Insights v2 intentionally
    // uses only games without a recorded custom start; a different average
    // there is a different sample, not conflicting evidence.
    measurement_scope: {
      saved: 'all_saved_games',
      known_results: 'all_saved_known_outcomes_including_custom_starts',
      accuracy: 'current_admitted_player_side_all_saved_starts',
    },
    streak: streakKind ? { kind: streakKind, count: streak } : null,
  });
  })();
});

export default router;
