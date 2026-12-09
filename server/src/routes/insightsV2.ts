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
import { learningRetention } from '../chess/learningRetention.js';
import { db } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { USER_ANALYSIS_COLUMNS, CURRENT_USER_EVIDENCE_SQL, type UserAnalysisRow } from '../chess/currentUserAnalysis.js';
import { personalAnalysisSummary, PHASES, emptyQuality, emptyTaxonomy, type PatternKey,type PatternExample } from '../chess/personalAnalysisSummary.js';
import { cohortPopulation,cohortCoverage,cohortInsights,cohortRates,parseCohort } from '../chess/insightsCohort.js';
import type { Classification, GamePhase, Color } from '../types.js';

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

/** How many of your brilliant moves the page lists. */
const BRILLIANT_LIST = 10;

export function lifetimeInsights(userId:number) {
  return db.transaction(() => {

    const population=cohortPopulation(userId);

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
    `).all(userId) as DayRow[];

    // Bound the wire and Node heap, without dropping the real first/last
    // rating, global extrema or lifetime count. Each consecutive index
    // bucket retains its actual low/high rows. SQLite scans full owner history
    // within this snapshot; this is not a constant-time lifetime query.
    const trajectory: Record<string, { t: string; r: number }[]> = { bullet: [], blitz: [], rapid: [], daily: [] };
    const rating_trajectory_counts: Record<string,number> = { bullet:0,blitz:0,rapid:0,daily:0 };
    const rowsForRating = db.prepare(`
      WITH ordered AS (
        SELECT id,time_class,created_at,rating_after,
          ROW_NUMBER() OVER (PARTITION BY time_class ORDER BY julianday(created_at),id) AS rn,
          COUNT(*) OVER (PARTITION BY time_class) AS n
        FROM rating_history WHERE user_id=? AND time_class IN ('bullet','blitz','rapid','daily')
          AND julianday(created_at) IS NOT NULL
      ), buckets AS (
        SELECT *, CASE WHEN n<=320 THEN rn
          WHEN rn=1 THEN 0 WHEN rn=n THEN 160
          ELSE 1+((rn-2)*159)/(n-2) END AS bucket
        FROM ordered
      ), ranked AS (
        SELECT *,
          ROW_NUMBER() OVER (PARTITION BY time_class,bucket ORDER BY rating_after ASC,rn ASC) AS lo,
          ROW_NUMBER() OVER (PARTITION BY time_class,bucket ORDER BY rating_after DESC,rn ASC) AS hi
        FROM buckets
      )
      SELECT time_class,strftime('%Y-%m-%dT%H:%M:%fZ',created_at) AS created_at,rating_after,n FROM ranked
      WHERE lo=1 OR hi=1 ORDER BY time_class,rn
    `).iterate(userId) as IterableIterator<{time_class:string;created_at:string;rating_after:number;n:number}>;
    for (const r of rowsForRating) {
      trajectory[r.time_class]!.push({t:r.created_at,r:Math.round(r.rating_after)});
      rating_trajectory_counts[r.time_class]=r.n;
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
      WHERE g.user_id = ? AND g.start_fen IS NULL
      GROUP BY COALESCE(NULLIF(g.time_class, ''), 'other')
    `).all(userId) as TcRow[];
    const time_class_stats: Record<string, { games: number; results_known:number; other_results:number; analyzed_games: number; accuracy_games: number; wins: number; draws: number; losses: number; avg_accuracy: number | null }> = Object.create(null);
    const timeAccuracySums = new Map<string,number>();
    for (const r of tcRows) {
      const k = r.time_class ?? 'other';
      time_class_stats[k] = {
        games: r.total,
        results_known:r.wins+r.draws+r.losses,
        other_results:r.total-r.wins-r.draws-r.losses,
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
    `).iterate(userId) as IterableIterator<AnalysisRow>;
    let analyzedCount = 0;
    let measuredAccuracyCount=0,evaluatedActorMoves=0,accuracySum=0;
    // An analyzed game does not imply a playable *personal* puzzle. A next-step
    // link to personal practice needs an attributable mistake with an actual
    // legal first solution, not merely a nonzero count of engine reports.
    let personalPuzzlePositions = false;

    // Taxonomy buckets — every bucket counts user-side moves only.
    const tax = emptyTaxonomy();
    type Example=PatternExample&{game_id:number;source_revision:number;analysis_generation:number;analysis_epoch:number};
    const patterns=Object.fromEntries(Object.keys(tax).map(key=>[key,{affected_games:0,eligible_games:0,tagged_moves:0,eligible_user_moves:0,opportunity_moves:key==='opening_pitfalls'||key==='endgame_drift'?0:null,examples:[] as Example[],practice_example:null as Example|null}])) as Record<PatternKey,{affected_games:number;eligible_games:number;tagged_moves:number;eligible_user_moves:number;opportunity_moves:number|null;examples:Example[];practice_example:Example|null}>;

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
    `).all(userId) as {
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
    const quality = emptyQuality();
    const brilliant: { game_id: number; ply: number; san: string; move_number:number; side:Color; end_time: string | null; opponent: string }[] = [];

    // Accuracy trend — most recent N games (ascending for the chart)
    const accTrend: { t: string; acc: number; result: string | null }[] = [];

    for (const r of rows) {
      const summary=personalAnalysisSummary(r,db);
      if (!summary) continue;
      analyzedCount++;
      const {accuracy}=summary;
      if(accuracy!==null){measuredAccuracyCount++;accuracySum+=accuracy;}
      const timeKey=r.time_class || 'other';
      const tc=time_class_stats[timeKey];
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
      for (const phase of PHASES) {
        const acc=summary.phaseAccuracy[phase];
        if (acc!==undefined) {phaseAcc[phase].sum+=acc;phaseAcc[phase].n++;}
      }
      if (accuracy!==null && r.end_time && accTrend.length<50)
        accTrend.push({t:r.end_time,acc:accuracy,result:r.result});
      personalPuzzlePositions ||= summary.hasPuzzle;
      for(const key of Object.keys(quality) as Classification[]) quality[key]+=summary.quality[key];
      const measuredMoves=Object.values(summary.quality).reduce((a,b)=>a+b,0);
      evaluatedActorMoves+=measuredMoves;
      for(const key of Object.keys(tax) as PatternKey[]){
        const n=summary.taxonomy[key],pattern=patterns[key];tax[key]+=n;
        if(measuredMoves>0)pattern.eligible_games++;
        pattern.eligible_user_moves+=measuredMoves;
        if(pattern.opportunity_moves!==null){
          const phase=key==='opening_pitfalls'?'opening':'endgame';
          pattern.opportunity_moves+=Object.values(summary.phaseQuality[phase]).reduce((a,b)=>a+b,0);
        }
        pattern.tagged_moves+=n;
        if(n>0){
          pattern.affected_games++;
          const example=summary.patternExamples[key];
          if(example){
            const stamped={...example,game_id:r.game_id,source_revision:r.current_source_revision,analysis_generation:r.analysis_generation!,analysis_epoch:r.current_analysis_epoch};
            if(pattern.examples.length<10)pattern.examples.push(stamped);
            if(!pattern.practice_example&&example.practice_available)pattern.practice_example=stamped;
          }
        }
      }
      for(const move of summary.brilliant.slice(0,BRILLIANT_LIST-brilliant.length)) {
        brilliant.push({game_id:r.game_id,...move,end_time:r.end_time,opponent:r.user_color==='white'?r.black:r.white});
      }
    }

    for (const [key,tc] of Object.entries(time_class_stats)) {
      if (tc.accuracy_games) tc.avg_accuracy=Math.round((timeAccuracySums.get(key)!/tc.accuracy_games)*10)/10;
    }
    const opening_repertoire = openingRows.map(e=>{
      const measured=openingEvidence.get(JSON.stringify([e.eco,e.color]))!;
      return {
        eco:e.eco,name:e.name,color:e.color,played:e.played,wins:e.wins,draws:e.draws,losses:e.losses,
        results_known:e.wins+e.draws+e.losses,other_results:e.played-e.wins-e.draws-e.losses,
        score_pct_known_results:e.wins+e.draws+e.losses?Math.round(1000*(e.wins+e.draws/2)/(e.wins+e.draws+e.losses))/10:null,
        analyzed_games:measured.analyzed,accuracy_games:measured.measured,
        avg_accuracy:measured.measured?Math.round(measured.sum/measured.measured*10)/10:null,
      };
    });

    return {
      games_total: population.saved_total,
      games_eligible: population.no_recorded_custom_start,
      games_analyzed: analyzedCount,
      coverage:cohortCoverage(population,analyzedCount,measuredAccuracyCount,evaluatedActorMoves),
      ...cohortRates(population,measuredAccuracyCount,accuracySum),
      personal_puzzle_positions: personalPuzzlePositions,
      activity_heatmap: heatmap,
      rating_trajectory: trajectory,
      rating_trajectory_counts,
      retention:learningRetention(userId),
      time_class_stats,
      opening_repertoire,
      mistake_taxonomy: tax,
      pattern_evidence:{version:1,denominator:"admitted_no_recorded_custom_start_measured_actor_moves",semantics:{
        hung_pieces:"high_centipawn_cost_not_material_proof",back_rank:"board_signature_not_proven_tactical_weakness",
        missed_mate:"classifier_miss_not_proven_forced_mate",opening_pitfalls:"mistake_or_blunder_in_opening_phase",
        endgame_drift:"mistake_or_blunder_in_endgame_phase",one_move_blunders:"high_cost_blunder_from_near_equal_score",
        promising_to_losing:"player_perspective_score_drop_from_advantage_to_at_most_small_advantage"
      },categories:patterns},
      rating_origin:"local_rating_history",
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
}
router.get('/',c=>c.json(lifetimeInsights(c.get('user').id)));
router.get('/cohort',c=>{
  const filter=parseCohort(new URL(c.req.url).searchParams);
  return filter===null?c.json({error:'invalid_input'},400):c.json(cohortInsights(c.get('user').id,filter));
});

export default router;
