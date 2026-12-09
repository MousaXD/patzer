import { accuracyCoverage } from '../chess/currentUserAnalysis.js';
import { Hono } from 'hono';
import { readGrantUser } from '../mcp/grants.js';
import { computeProgress,type GoalRow } from '../chess/goals.js';
import { lifetimeInsights } from './insightsV2.js';
import { cohortInsights,parseCohort,cohortSelection } from '../chess/insightsCohort.js';
import { personalPracticeStats,blindPracticePrompt,revealBlindPractice } from './train.js';
import { studyCalendar } from '../chess/studyCalendar.js';
import { studyDay,dailyDone,dailyStreak,statsOf } from '../chess/tactics.js';
import { db } from '../db.js';
import { queueSummary } from '../chess/openingTrainer.js';
import { requireAuth } from '../auth/middleware.js';
import { admitStoredAnalysis } from '../chess/analysisSource.js';
import type { StoredAnalysisRow } from '../chess/analysisSource.js';
import type { AnalysisGameSource } from '../chess/analysisSource.js';
import { parseGamePage,gamePageCursor,gamePageBefore } from '../mcp/gamePage.js';
import { completedReplay as replay, loadBoundedGame } from '../mcp/completedGame.js';
import { MAX_ANALYSIS_JSON, MAX_ENGINE_PROVENANCE_JSON } from '../chess/analysisEvidence.js';

const router = new Hono();
router.use('*', requireAuth);
router.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  await next();
});
const envelope = { schema_version: 1, scope: 'completed_saved_games', score_perspective: 'white' };
const safeId = (s: string) => /^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s)) ? Number(s) : null;

// Explicitly consented, bounded aggregate read. Never assign a daily puzzle,
// seed goals or run an engine. The explicitly requested blind projection
// is separate from aggregates and reveals no notes or answers.
router.get('/learning',c=>{
  return db.transaction(()=>{
    const grant=readGrantUser(c);
    if(!grant?.learning_reads||grant.user.id!==c.get('user').id)return c.json({error:'unauthorized'},401);
    const owner=grant.user.id;
    const query=c.req.query(),keys=Object.keys(query);
    const cohortRequested=keys.includes('cohort');
    let cohortFilter:ReturnType<typeof parseCohort>=null;
    if(cohortRequested){
      const params=new URL(c.req.url).searchParams;
      if(params.getAll('cohort').length!==1||params.get('cohort')!=='1')return c.json({error:'invalid_input'},400);
      params.delete('cohort');
      cohortFilter=parseCohort(params);
      if(cohortFilter===null)return c.json({error:'invalid_input'},400);
    }
    if(keys.length&&!cohortRequested){
      const required=['practice_game_id','practice_ply','source_revision','analysis_generation','analysis_epoch'];
      const reveal=keys.includes('practice_reveal');
      if(reveal)required.push('practice_reveal','exercise_ref');
      const allowed=reveal?[...required,'answer_uci']:required;
      if(required.some(k=>!keys.includes(k))||keys.some(k=>!allowed.includes(k)||c.req.queries(k)?.length!==1))return c.json({error:'invalid_input'},400);
      if(reveal&&(query.practice_reveal!=='1'||!/^[a-f0-9]{64}$/.test(query.exercise_ref??'')||
        (query.answer_uci!==undefined&&!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(query.answer_uci))))return c.json({error:'invalid_input'},400);
      const id=safeId(query.practice_game_id??''),ply=safeId(query.practice_ply??'');
      const revision=query.source_revision==='0'?0:safeId(query.source_revision??'');
      const generation=safeId(query.analysis_generation??''),epoch=safeId(query.analysis_epoch??'');
      if(id===null||id>2147483647||ply===null||ply>2048||revision===null||generation===null||epoch===null)return c.json({error:'invalid_input'},400);
      const game=loadBoundedGame(id,owner);
      const prompt=game&&replay(game)?blindPracticePrompt(owner,id,ply):null;
      if(!prompt)return c.json({error:'not_found'},404);
      if(prompt.source_revision!==revision||prompt.analysis_generation!==generation||prompt.analysis_epoch!==epoch)return c.json({error:'stale_practice_prompt'},409);
      if(reveal){
        const result=revealBlindPractice(owner,id,ply,query.exercise_ref!,query.answer_uci);
        return result?c.json(result):c.json({error:'stale_practice_prompt'},409);
      }
      return c.json(prompt);
    }
    const size=db.prepare(`SELECT COUNT(*) AS games,COUNT(a.game_id) AS analyses,
      COALESCE(SUM(length(CAST(g.pgn AS BLOB))+COALESCE(length(CAST(a.moves_json AS BLOB)),0)+
      COALESCE(length(CAST(a.key_moments_json AS BLOB)),0)+COALESCE(length(CAST(a.phase_split_json AS BLOB)),0)+
      COALESCE(length(CAST(a.engine_provenance_json AS BLOB)),0)),0) AS bytes
      FROM games g LEFT JOIN analyses a ON a.game_id=g.id WHERE g.user_id=?`).get(owner) as {games:number;analyses:number;bytes:number};
    if(size.games>2000||size.analyses>300||size.bytes>32*1024*1024)return c.json({error:'learning_scope_limit'},413);
    if(cohortFilter!==null)return c.json(cohortInsights(owner,cohortFilter));
    for(const table of ['rating_history','puzzle_attempts','personal_practice_events','personal_practice_legacy_snapshots','tactics_attempts','tactics_daily_completions','tactics_recall','tactics_practice_receipts','opening_misses','opening_practice_events'] as const){
      const row=db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id=?`).get(owner) as {n:number};
      if(row.n>5000)return c.json({error:'learning_scope_limit'},413);
    }
    // Read existing active objectives only; never auto-seed or latch status.
    const objectives=db.prepare("SELECT id,user_id,kind,target,status,created_at,completes_at,completed_at,CASE WHEN length(CAST(metadata AS BLOB))<=4096 THEN metadata ELSE NULL END AS metadata,COALESCE(length(CAST(metadata AS BLOB)),0) AS metadata_bytes,'' AS title,'' AS description FROM goals WHERE user_id=? AND status='active' ORDER BY id LIMIT 21").all(owner) as (GoalRow&{metadata_bytes:number})[];
    if(objectives.length>20||objectives.some(row=>row.metadata_bytes>4096))return c.json({error:'learning_scope_limit'},413);
    const plan=objectives.map(row=>({id:row.id,kind:row.kind,target:row.target,progress:Math.min(row.target,computeProgress(db,owner,row)),recorded_status:row.status,window_start:row.created_at,window_end:row.completes_at}));
    const calendar=studyCalendar(owner),timezone=calendar?.timezone??null,day=calendar?.day??studyDay('UTC');
    const insights=lifetimeInsights(owner),practice=personalPracticeStats(owner,day),tactics=statsOf(owner);
    const payload={schema_version:1,scope:'owner_learning_aggregates',study_day:day,study_timezone:timezone,retention:insights.retention,plan:{scope:'existing_active_objectives',goals:plan},
      insights:{games_total:insights.games_total,games_eligible:insights.games_eligible,games_analyzed:insights.games_analyzed,coverage:insights.coverage,score_pct_known_results:insights.score_pct_known_results,avg_accuracy:insights.avg_accuracy,
        time_class_stats:insights.time_class_stats,opening_population:insights.opening_population,opening_eco_evidence:insights.opening_eco_evidence,opening_repertoire:insights.opening_repertoire.map(({name,...row})=>row),
        phase_measurements:insights.phase_measurements,phase_accuracy:insights.phase_accuracy,phase_samples:insights.phase_samples,move_quality:insights.move_quality.counts,mistake_taxonomy:insights.mistake_taxonomy,pattern_evidence:{...insights.pattern_evidence,categories:Object.fromEntries(Object.entries(insights.pattern_evidence.categories).map(([key,value])=>[key,{...value,examples:value.examples.map(({san,...example})=>example),practice_example:value.practice_example?(({san,...example})=>example)(value.practice_example):null}]))},rating_origin:insights.rating_origin},
      personal_practice:{current_total:practice.current_total,current_solved:practice.current_solved,current_accuracy:practice.current_accuracy,due:practice.due,recall_scheduled:practice.recall_scheduled,outdated_attempts:practice.outdated_attempts,practice_events:practice.practice_events,legacy_practice_snapshots:practice.legacy_practice_snapshots},
      openings:{...queueSummary(owner,day),...insights.retention.openings},
      tactics:{recall:insights.retention.tactics,rating:tactics.rating,provisional:tactics.provisional,played:tactics.played,solved:tactics.solved,daily_done:dailyDone(owner,day),daily_streak:dailyStreak(owner,day)}};
    if(Buffer.byteLength(JSON.stringify(payload))>65536)return c.json({error:'learning_scope_limit'},413);
    return c.json(payload);
  })();
});

router.get('/games', (c) => db.transaction(() => {
  const owner=c.get('user').id;
  const query=parseGamePage(new URL(c.req.url).searchParams);
  if(!query)return c.json({error:'invalid_input'},400);
  const {limit,filter,cursor}=query;
  const before=cursor?gamePageBefore(owner,filter,cursor):null;
  if(cursor&&before===null)return c.json({error:'invalid_cursor'},400);
  const selection=cohortSelection(owner,filter);
  const clauses=[selection.where,"g.result IN ('win','loss','draw')",
    'length(CAST(g.pgn AS BLOB)) <= 256000',
    '(g.start_fen IS NULL OR length(CAST(g.start_fen AS BLOB)) <= 128)'];
  const values=selection.values;
  if(filter.result){clauses.push('g.result=?');values.push(filter.result);}
  if(before!==null){clauses.push('g.id<?');values.push(before);}
  // Advance over the candidate window, not only the rows that replay.
  // A page of entirely invalid rows still permits progress to older games.
  const rows=db.prepare(`SELECT g.id,g.pgn,g.start_fen,g.user_color,g.result,g.source_revision,g.analysis_epoch,
      g.opponent_rating_before,g.user_rd_before,g.source,g.end_time IS NOT NULL AS finalized FROM games g
      WHERE ${clauses.join(' AND ')} ORDER BY g.id DESC LIMIT ?`)
    .all(...values,limit+1) as (AnalysisGameSource & {analysis_epoch:number;id:number;source:string;finalized:number})[];
  const window=rows.slice(0,limit);
  const games=window.flatMap(row=>{
    const game=replay(row);
    return game?[{id:row.id,result:row.result,player_color:game.player_color,
      total_plies:game.total_plies,source_revision:row.source_revision}]:[];
  });
  const hasMore=rows.length>limit;
  return c.json({...envelope,games,limit,has_more:hasMore,
    omitted_in_window:window.length-games.length,
    next_cursor:hasMore&&window.length?gamePageCursor(owner,filter,window.at(-1)!.id):null,
    order:'saved_id_desc',filter_basis:'stored_metadata_and_verified_completed_replay'});
})());

function project(id: number, owner: number) {
  const snapshot = db.transaction(() => {
    const game = loadBoundedGame(id, owner);
    if (!game) return null;
    // Explicit columns and SQL byte limits prevent large prose/notes or
    // oversized JSON from crossing into JS. Distinguish oversized from absent.
    const analysis = db.prepare(`SELECT depth, accuracy_white, accuracy_black,
      estimated_elo_white, estimated_elo_black, performance_white, performance_black,
      opening_eco, opening_name,
      moves_json, key_moments_json, phase_split_json, source_hash, source_revision,
      analysis_generation, scoring_version, engine_provenance_json FROM analyses WHERE game_id = ?
      AND length(CAST(moves_json AS BLOB)) <= ?
      AND COALESCE(length(CAST(key_moments_json AS BLOB)),0) <= ?
      AND COALESCE(length(CAST(phase_split_json AS BLOB)),0) <= ?
      AND COALESCE(length(CAST(opening_eco AS BLOB)),0) <= 32
      AND COALESCE(length(CAST(opening_name AS BLOB)),0) <= 256
      AND COALESCE(length(CAST(source_hash AS BLOB)),0) <= 64
      AND COALESCE(length(CAST(engine_provenance_json AS BLOB)),0) <= ?`)
      .get(id, MAX_ANALYSIS_JSON, MAX_ANALYSIS_JSON, MAX_ANALYSIS_JSON, MAX_ENGINE_PROVENANCE_JSON) as StoredAnalysisRow | undefined;
    const oversized = !analysis && !!db.prepare('SELECT 1 FROM analyses WHERE game_id=?').get(id);
    return { game, analysis, oversized };
  })();
  if (!snapshot) return null;
  const game = replay(snapshot.game);
  if (!game) return null;
  const evidence = snapshot.oversized ? { status: 'invalid' as const, reason: 'analysis_malformed' as const }
    : admitStoredAnalysis(snapshot.game, snapshot.analysis);
  const analysis = evidence.status === 'valid' ? evidence.analysis : null;
  const provenance = analysis?.engine_provenance;
  const coverage = analysis ? accuracyCoverage(analysis.moves) : null;
  // Summarize validated coverage rather than returning the entire timeline.
  // A current source is not a claim that an unknown historical build is known.
  const searched = provenance?.positions.filter(p => p.kind === 'search') ?? [];
  const engine = provenance ? {
    version: provenance.version,
    configured_backend: provenance.configured_backend,
    actual_backend: provenance.actual_backend,
    local: provenance.local,
    score_perspective: provenance.score_perspective,
    requested_depth: provenance.requested_depth,
    requested_multipv: provenance.requested_multipv,
    search_evidence: provenance.version !== 1 ? {
      archived: true, rank_one_nodes_observed:provenance.version===4, score_perspective: provenance.evidence_score_perspective, position_mode: provenance.position_mode,
    } : { archived: false },
    coverage: {
      positions: provenance.positions.length,
      searched: searched.length,
      min_search_depth: searched.length ? Math.min(...searched.map(p => p.depth)) : null,
      reached_requested_depth: searched.filter(p => p.depth >= provenance.requested_depth).length,
    },
  } : null;
  const moments = analysis?.key_moments.slice(0, 10).flatMap(moment => {
    const move = analysis.moves[moment.ply - 1];
    if (!move || move.eval_before_cp === null || move.eval_after_cp === null) return [];
    return [{ ply: move.ply, side: moment.side, move_number: Number(move.fen_before.split(' ')[5]),
      san: move.san, uci: move.uci, fen_before: move.fen_before, fen_after: move.fen_after,
      classification: move.classification, centipawn_loss: move.centipawn_loss,
      eval_before_cp: move.eval_before_cp, eval_after_cp: move.eval_after_cp,
      mate_before: move.mate_before, mate_after: move.mate_after,
      best_move_uci: move.best_move_uci, best_move_san: move.best_move_san,
      best_pv: move.best_pv.slice(0, 8) }];
  }) ?? [];
  return { ...envelope, game_id: id, source_revision: snapshot.game.source_revision,
    game, evidence_status: evidence.status === 'valid' ? 'current' : evidence.status,
    evidence_reason: 'reason' in evidence ? evidence.reason : null,
    analysis: evidence.status === 'valid' ? { ...evidence.stamp, analysis_epoch:snapshot.game.analysis_epoch, depth: evidence.analysis.depth,
      engine_provenance: engine, total_plies: evidence.analysis.moves.length,
      evaluated_plies: evidence.analysis.moves.filter(m=>m.eval_before_cp!==null&&m.eval_after_cp!==null).length,
      accuracy_coverage: coverage!,
      accuracy_pct: {
        white: coverage!.white.available ? evidence.analysis.accuracy_white : null,
        black: coverage!.black.available ? evidence.analysis.accuracy_black : null,
      },
      score_coverage: evidence.analysis.moves.every(m=>m.eval_before_cp!==null&&m.eval_after_cp!==null) ? 'complete' : 'partial', key_moments: moments } : null };
}

router.get('/games/:id', (c) => {
  const id = safeId(c.req.param('id'));
  const data = id === null ? null : project(id, c.get('user').id);
  return data ? c.json(data) : c.json({ error: 'not_found' }, 404);
});
router.get('/games/:id/review', (c) => {
  const id = safeId(c.req.param('id'));
  const data = id === null ? null : project(id, c.get('user').id);
  if (!data) return c.json({ error: 'not_found' }, 404);
  // This endpoint intentionally never returns or generates cached prose.
  return c.json({ ...data, review: null, prose_status: 'not_exposed' });
});

export default router;
