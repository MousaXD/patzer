// Insights v2 — the "Beyond Chess.com" analytics surface.
// Returns six aggregates so the frontend renders one fast page:
//   - activity_heatmap   year-of-games calendar
//   - rating_trajectory  per-time-class rating points
//   - opening_repertoire top openings × side with W/D/L + accuracy
//   - mistake_taxonomy   bucketed personal mistake patterns
//   - time_class_stats   per-time-class W/D/L + accuracy
//   - accuracy_trend     last-N-games accuracy series
//   - move_quality       how often each move classification was yours,
//                        plus your most recent brilliant moves
//
// Games played from a position (games.start_fen) are left out: they never
// had an opening, and a won position would flatter the numbers.
//
// All templated (no LLM); fast page render.

import { Hono } from 'hono';
import { db } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { admitUserAnalysis, measuredUserAccuracy, hasMeasuredAccuracy, USER_ANALYSIS_COLUMNS, CURRENT_USER_EVIDENCE_SQL, type UserAnalysisRow } from '../chess/currentUserAnalysis.js';
import { isPuzzleMove, puzzleLine } from '../chess/gamePuzzles.js';
import type { Classification, GamePhase, Color } from '../types.js';
import { phaseFor, hasBackRankSignature } from '../chess/phases.js';
import { moveActor } from '../chess/moveActor.js';

const router = new Hono();
router.use('*', requireAuth);

interface AnalysisRow extends UserAnalysisRow {
  end_time: string | null;
  time_class: string | null;
  eco: string | null;
  opening_name: string | null;
  white: string;
  black: string;
}

const CLASSIFICATIONS: Classification[] = [
  'brilliant', 'great', 'best', 'excellent', 'good', 'book', 'forced', 'inaccuracy', 'mistake', 'miss', 'blunder',
];
/** How many of your brilliant moves the page lists. */
const BRILLIANT_LIST = 10;

router.get('/', (c) => {
  const me = c.get('user');
  const payload = db.transaction(() => {

    const gamesTotal = db.prepare(`
      SELECT COUNT(*) AS total,
             COALESCE(SUM(CASE WHEN start_fen IS NULL THEN 1 ELSE 0 END), 0) AS eligible
      FROM games WHERE user_id = ?
    `).get(me.id) as { total: number; eligible: number };

    // Activity heatmap — last 365 days. Aggregated server-side so the wire
    // payload is at most ~365 rows even on heavy users.
    interface DayRow { day: string; games: number; wins: number }
    const heatmap = db.prepare(`
      SELECT substr(end_time, 1, 10) AS day,
             COUNT(*) AS games,
             SUM(CASE WHEN result='win' THEN 1 ELSE 0 END) AS wins
      FROM games
      WHERE user_id = ? AND end_time IS NOT NULL AND start_fen IS NULL
        AND substr(end_time, 1, 10) BETWEEN date('now','-364 days') AND date('now')
      GROUP BY day
      ORDER BY day ASC
    `).all(me.id) as DayRow[];

    // Rating trajectory — per time_class series of (date, rating_after).
    interface TrajRow { time_class: string; created_at: string; rating_after: number }
    const trajRows = db.prepare(`
      SELECT time_class, created_at, rating_after
      FROM rating_history
      WHERE user_id = ?
      ORDER BY created_at ASC
    `).all(me.id) as TrajRow[];
    const trajectory: Record<string, { t: string; r: number }[]> = { bullet: [], blitz: [], rapid: [], daily: [] };
    for (const r of trajRows) {
      const arr = trajectory[r.time_class];
      if (arr) arr.push({ t: r.created_at, r: Math.round(r.rating_after) });
    }

    // Per-time-class W/D/L + average accuracy from analyses (player's side).
    interface TcRow {
      time_class: string | null;
      wins: number; draws: number; losses: number; total: number;
    }
    const tcRows = db.prepare(`
      SELECT COALESCE(NULLIF(g.time_class, ''), 'other') AS time_class,
             SUM(CASE WHEN g.result='win' THEN 1 ELSE 0 END) AS wins,
             SUM(CASE WHEN g.result='draw' THEN 1 ELSE 0 END) AS draws,
             SUM(CASE WHEN g.result='loss' THEN 1 ELSE 0 END) AS losses,
             COUNT(*) AS total
      FROM games g
      WHERE g.user_id = ? AND g.result IS NOT NULL AND g.start_fen IS NULL
      GROUP BY COALESCE(NULLIF(g.time_class, ''), 'other')
    `).all(me.id) as TcRow[];
    const time_class_stats: Record<string, { games: number; analyzed_games: number; accuracy_games: number; wins: number; draws: number; losses: number; avg_accuracy: number | null }> = Object.create(null);
    const timeAccuracySums = new Map<string,number>();
    for (const r of tcRows) {
      const k = r.time_class ?? 'other';
      time_class_stats[k] = {
        games: r.total,
        analyzed_games: 0,
        accuracy_games: 0,
        wins: r.wins,
        draws: r.draws,
        losses: r.losses,
        avg_accuracy: null,
      };
    }

    // Every current-version analysis contributes to overall mistake taxonomy,
    // phase accuracy and move quality. Stream rows to bound Node memory: the
    // previous LIMIT 200/500 silently excluded older analyzed games.
    const rows = db.prepare(`
      SELECT ${USER_ANALYSIS_COLUMNS}, g.end_time, g.time_class,
             g.eco, g.opening_name AS game_opening_name, g.white, g.black
      FROM analyses a JOIN games g ON g.id = a.game_id
      WHERE g.user_id = ? AND (${CURRENT_USER_EVIDENCE_SQL}) AND g.start_fen IS NULL
      ORDER BY g.end_time DESC, g.id DESC
    `).iterate(me.id) as IterableIterator<AnalysisRow>;
    let analyzedCount = 0;
    // An analyzed game does not imply a playable *personal* puzzle. A next-step
    // link to personal practice needs an attributable mistake with an actual
    // legal first solution, not merely a nonzero count of engine reports.
    let personalPuzzlePositions = false;

    // Taxonomy buckets — every bucket counts user-side moves only.
    const tax = {
      hung_pieces: 0,
      back_rank: 0,
      missed_mate: 0,
      opening_pitfalls: 0,
      endgame_drift: 0,
      one_move_blunders: 0,
      promising_to_losing: 0,
    };

    // Opening repertoire counts ALL games with an ECO, including imported
    // Chess.com games that have not been individually analyzed by Stockfish.
    // Only the accuracy average requires a current-version analysis.
    const openingRows = db.prepare(`
      SELECT g.eco, COALESCE(MIN(NULLIF(g.opening_name, '')), g.eco) AS name,
             g.user_color AS color, COUNT(*) AS played,
             SUM(CASE WHEN g.result='win' THEN 1 ELSE 0 END) AS wins,
             SUM(CASE WHEN g.result='draw' THEN 1 ELSE 0 END) AS draws,
             SUM(CASE WHEN g.result='loss' THEN 1 ELSE 0 END) AS losses
      FROM games g
      WHERE g.user_id = ? AND g.start_fen IS NULL
        AND g.eco IS NOT NULL AND g.user_color IN ('white', 'black')
      GROUP BY g.eco, g.user_color
      ORDER BY played DESC, g.eco ASC
      LIMIT 10
    `).all(me.id) as {
      eco: string; name: string; color: Color; played: number;
      wins: number; draws: number; losses: number;
    }[];
    const openingEvidence = new Map(openingRows.map(e=>[JSON.stringify([e.eco,e.color]),{analyzed:0,measured:0,sum:0}]));


    // Phase accuracy avg over the user's side
    const phaseAcc: Record<GamePhase, { sum: number; n: number }> = {
      opening: { sum: 0, n: 0 }, middlegame: { sum: 0, n: 0 }, endgame: { sum: 0, n: 0 },
    };

    // Move quality — your moves only, per classification; the brilliant ones
    // (newest game first) also as a list to jump back to.
    const quality = Object.fromEntries(CLASSIFICATIONS.map((k) => [k, 0])) as Record<Classification, number>;
    const brilliant: { game_id: number; ply: number; san: string; end_time: string | null; opponent: string }[] = [];

    // Accuracy trend — most recent N games (ascending for the chart)
    const accTrend: { t: string; acc: number; result: string | null }[] = [];

    for (const r of rows) {
      const admitted=admitUserAnalysis(r);
      if (admitted.status !== 'valid') continue;
      const {moves,phase_split:split}=admitted.analysis;
      analyzedCount++;
      const accuracy=measuredUserAccuracy(r,admitted.analysis);
      const timeKey=r.time_class || 'other';
      const tc=r.result!==null ? time_class_stats[timeKey] : undefined;
      if (tc) {
        tc.analyzed_games++;
        if (accuracy!==null) {
          tc.accuracy_games++;
          timeAccuracySums.set(timeKey,(timeAccuracySums.get(timeKey)??0)+accuracy);
        }
      }
      const opening=openingEvidence.get(JSON.stringify([r.eco,r.user_color]));
      if (opening) {
        opening.analyzed++;
        if (accuracy!==null) {opening.measured++;opening.sum+=accuracy;}
      }
      if (r.user_color !== 'white' && r.user_color !== 'black') continue;
      const userColor: Color = r.user_color;
      // The validator can only verify aggregate scores when every position's
      // archived evaluations exist. A phase without own scored choices is
      // unavailable, not a perfect 100% or zero-accuracy phase.
      if (accuracy!==null) {
        for (const phase of ['opening','middlegame','endgame'] as const) {
          const segment=split?.[phase];
          if (!segment || !hasMeasuredAccuracy(moves.slice(segment.from_ply-1,segment.to_ply),userColor)) continue;
          const acc=userColor==='white'?segment.accuracy_white:segment.accuracy_black;
          phaseAcc[phase].sum+=acc;phaseAcc[phase].n++;
        }
        if (r.end_time && accTrend.length < 50) accTrend.push({t:r.end_time,acc:accuracy,result:r.result});
      }

      // Per-move taxonomy
      let userBlundersThisGame = 0;
      for (const m of moves) {
        // A relative ply index is not an actor (e.g. a Black-first PGN
        // whose start_fen metadata is absent). Invalid/missing FEN is unknown.
        const side = moveActor(m.fen_before);
        if (side !== userColor || m.eval_before_cp === null || m.eval_after_cp === null) continue;
        if (!personalPuzzlePositions && isPuzzleMove(m, userColor) && typeof m.fen_before === 'string') {
          try {
            // Validate only until one position is playable. Chess.js may throw
            // for an old corrupt FEN; that must never break the Insights page.
            personalPuzzlePositions = puzzleLine(
              m.fen_before, m.best_move_uci!, Array.isArray(m.best_pv) ? m.best_pv : [],
            ).uci.length > 0;
          } catch { /* malformed legacy position is not a playable puzzle */ }
        }
        if (m.classification in quality) quality[m.classification]++;
        if (m.classification === 'brilliant' && brilliant.length < BRILLIANT_LIST) {
          brilliant.push({ game_id: r.game_id, ply: m.ply, san: m.san, end_time: r.end_time, opponent: userColor === 'white' ? r.black : r.white });
        }
        const phase = phaseFor(m.ply, split);
        if (m.classification === 'blunder' || m.classification === 'mistake') {
          // Legacy response key `hung_pieces` is a >=200cp engine-evaluation
          // loss, NOT a verified hanging piece or loss of physical material.
          // Keep the API key stable; the UI labels the measured event precisely.
          if (m.centipawn_loss >= 200) tax.hung_pieces++;
          if (m.classification === 'blunder' && hasBackRankSignature(m.fen_after, userColor)) tax.back_rank++;
          // Legacy `opening_pitfalls` covers all mistakes in the opening phase,
          // not only opening traps or a fixed "before move 15" range. `phaseFor`
          // respects stored phase boundaries and falls back when unavailable.
          if (phase === 'opening') tax.opening_pitfalls++;
          if (phase === 'endgame') tax.endgame_drift++;
          if (m.classification === 'blunder') {
            userBlundersThisGame++;
            // "One-move blunder": cp_loss ≥ 300 and prior eval was at most slightly worse.
            if (m.centipawn_loss >= 300 && (m.eval_before_cp != null) && Math.abs(m.eval_before_cp) < 200) {
              tax.one_move_blunders++;
            }
          }
        }
        if (m.classification === 'miss') {
          // chess.com defines Miss as "you had a winning shot and didn't take it";
          // surface separately as missed-mate-or-win.
          tax.missed_mate++;
        }
        // Promising → losing flip: prior eval ≥ +150 (from user POV), now ≤ +50.
        if (m.eval_before_cp != null && m.eval_after_cp != null) {
          const sign = userColor === 'white' ? 1 : -1;
          const before = m.eval_before_cp * sign;
          const after = m.eval_after_cp * sign;
          if (before >= 150 && after <= 50) tax.promising_to_losing++;
        }
      }
      void userBlundersThisGame;
    }

    for (const [key,tc] of Object.entries(time_class_stats)) {
      if (tc.accuracy_games) tc.avg_accuracy=Math.round((timeAccuracySums.get(key)!/tc.accuracy_games)*10)/10;
    }
    const opening_repertoire = openingRows.map(e=>{
      const measured=openingEvidence.get(JSON.stringify([e.eco,e.color]))!;
      return {
        eco:e.eco,name:e.name,color:e.color,played:e.played,wins:e.wins,draws:e.draws,losses:e.losses,
        analyzed_games:measured.analyzed,accuracy_games:measured.measured,
        avg_accuracy:measured.measured?Math.round(measured.sum/measured.measured*10)/10:null,
      };
    });

    return {
      games_total: gamesTotal.total,
      games_eligible: gamesTotal.eligible,
      games_analyzed: analyzedCount,
      personal_puzzle_positions: personalPuzzlePositions,
      activity_heatmap: heatmap,
      rating_trajectory: trajectory,
      time_class_stats,
      opening_repertoire,
      mistake_taxonomy: tax,
      phase_accuracy: {
        opening: phaseAcc.opening.n ? Math.round((phaseAcc.opening.sum / phaseAcc.opening.n) * 10) / 10 : 0,
        middlegame: phaseAcc.middlegame.n ? Math.round((phaseAcc.middlegame.sum / phaseAcc.middlegame.n) * 10) / 10 : 0,
        endgame: phaseAcc.endgame.n ? Math.round((phaseAcc.endgame.sum / phaseAcc.endgame.n) * 10) / 10 : 0,
      },
      // An absent phase must not be presented as a genuine 0% accuracy.
      // Each count is analyzed games with a measured player-side phase.
      phase_samples: {
        opening: phaseAcc.opening.n,
        middlegame: phaseAcc.middlegame.n,
        endgame: phaseAcc.endgame.n,
      },
      accuracy_trend: accTrend.slice(0, 50).reverse(),
      move_quality: { counts: quality, brilliant },
    };
  })();
  return c.json(payload);
});

export default router;
