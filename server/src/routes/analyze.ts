import { acquireSharedHttpAnalysis } from '../chess/engineProcessBudget.js';
import { withEngineOwner } from '../chess/sharedEngineBudget.js';
import { recordedTermination } from '../chess/recordedTermination.js';
import { searchHistoryDigest } from '../chess/searchHistory.js';
import { Hono } from 'hono';
import { z } from 'zod';
import { Chess } from 'chess.js';
import { db } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { sessionBelongsTo } from '../auth/sessions.js';
import { applicationDrain } from '../applicationDrain.js';
import { requestedAnalysisStatus,requestedAnalysisList,enqueueRequestedAnalysis,cancelRequestedAnalysis } from '../chess/requestedAnalysisJobs.js';
import { mcpComputeGuard, mcpComputeStatus } from '../mcp/computeGuard.js';
import { createAnalysisEngine, engineBackend, type EngineBackend } from '../chess/engine.js';
import { rankedLegalCandidates } from '../chess/searchCandidates.js';
import { validBoardScore } from '../chess/engineScore.js';
import { configuredLocalFingerprint, type EngineMultiEval } from '../chess/stockfish.js';
import { sameLocalIdentity, reusableLocalIdentity } from '../chess/localEngineIdentity.js';
import { AD_HOC_OPTIONS, adHocProvenance, reusableAdHoc, type AdHocProvenance } from '../chess/adHocProvenance.js';
import { ownerAnalysisAdmission, AnalysisResultCache, stopEngineOnAbort } from '../chess/analysisAgentWork.js';
import { scoreVariationMove, VariationScoringError, type VariationMoveQuality } from '../chess/variationScoring.js';
import {
  classifyByWpDrop, refineClassification, normalizeEval, cpToWinPct,
  cpLossForPly, cpLossForAcpl, moveAccuracy, estimateElo, estimateGamePerformance, BOOK_PLIES,
  winDropForPly, SCORING_VERSION,
} from '../chess/classifier.js';
import { gameAccuracy, type MoveAccPoint } from '../chess/accuracy.js';
import { extractKeyMoments } from '../chess/keyMoments.js';
import { lookupOpeningByEpd, fenToEpd, lookupOpeningFromPgn } from '../chess/openings.js';
import { startFenOf } from '../chess/startFen.js';
import {
  admitStoredAnalysis, loadAnalysisSnapshot, persistAnalysisIfFresh, persistAnalysisSnapshotIfFresh,
  type OwnedAnalysisGameSource,
} from '../chess/analysisSource.js';
import { canonicalAnalysis, parseAnalysisPayload, type AnalysisPayloadRow } from '../chess/analysisEvidence.js';
import type { AnalysisResult, AnalyzedMove, ArchivedSearchEvidence, Color, EngineProvenance, EngineSearchCoverage, KeyMomentSummary, LocalEngineIdentity, PhaseSplit } from '../types.js';

const router = new Hono();
router.use('*', requireAuth);

const schema = z.object({
  game_id: z.number().int().positive(),
  depth: z.number().int().min(8).max(22).default(16),
  force: z.boolean().default(false),
});

// One active compute job per owner across full game, position and
// variation, independent of browser/MCP credential. Two shared HTTP slots;
// no queue of stale navigation requests. Native child budget remains separate.
// Reserve synchronously before any awaited admission. The optional shared
// ticket spans the whole request, while the native child row independently
// stays charged until observed exit even if teardown times out.
async function acquireHttpWork(owner:number,guard:ReturnType<typeof mcpComputeGuard>){
  const local=ownerAnalysisAdmission.tryAcquire(owner);
  if(!local)return null;
  let shared:Awaited<ReturnType<typeof acquireSharedHttpAnalysis>>;
  let success=false;
  try{
    guard.start();
    shared=await acquireSharedHttpAnalysis(db.name,owner,guard.signal);
    if(shared===null||guard.signal.aborted)return null;
    guard.assert();
    success=true;
    return {
      async run<T>(work:()=>T):Promise<Awaited<T>>{return await withEngineOwner(db.name,owner,work,shared?.token);},
      release(){try{shared?.release();}finally{local();}}
    };
  }finally{
    if(!success){try{shared?.release();}finally{guard.close();local();}}
  }
}

interface PositionResult {
  fen: string;
  depth: number;
  cp: number | null;
  mate: number | null;
  score_perspective: 'side_to_move';
  engine_provenance: AdHocProvenance;
  lines: Array<{ uci: string; san: string; pv_san: string[]; cp: number | null; mate: number | null; multipv: number }>;
}
// Cache only observed matching local results. The fingerprint contains the
// executable bytes, sent option policy, scoring version and search shape.
const positionCache = new AnalysisResultCache<PositionResult>(128, 60_000);
const variationCache = new AnalysisResultCache<VariationMoveQuality>(128, 60_000);
const MAX_PGN_LENGTH = 256_000;
const MAX_PGN_PLIES = 2048;

function gameOptions() {
  return {
    threads: Math.trunc(Math.max(1, Math.min(16, Number(process.env.STOCKFISH_THREADS) || 2))),
    hash_mb: Math.trunc(Math.max(16, Math.min(4096, Number(process.env.STOCKFISH_HASH) || 128))),
    skill_level: 20,
  };
}

function reusableGameProvenance(analysis: AnalysisResult, depth: number): boolean {
  const p = analysis.engine_provenance;
  if (!p || p.version !== 4 || engineBackend() !== 'local' || p.configured_backend !== 'local'
    || p.actual_backend !== 'local' || !p.local?.uci_name || !p.local.binary_sha256
    || p.requested_depth < depth
    || !analysis.moves.length || !analysis.moves.every(m => m.eval_before_cp !== null && m.eval_after_cp !== null)
    || !p.positions.some(position => position.kind === 'search')) return false;
  // All searched roots must supply the requested number of legal candidates,
  // capped at actual legal moves (e.g. a forced reply has only one).
  try {
    if (!p.positions.every((position, i) => {
      if (position.kind !== 'search') return true;
      const fen = i === analysis.moves.length ? analysis.moves[i-1]!.fen_after : analysis.moves[i]!.fen_before;
      const legal = new Chess(fen).moves().length;
      return legal > 0 && position.depth >= depth && position.candidate_count >= Math.min(p.requested_multipv, legal);
    })) return false;
  } catch { return false; }
  return reusableLocalIdentity(p.local, configuredLocalFingerprint(), gameOptions(), 3);
}

const positionSchema = z.object({
  fen: z.string().min(10).max(128),
  depth: z.number().int().min(8).max(22).default(16),
  lines: z.number().int().min(1).max(5).default(3),
});

// Read-only variation scoring: no game_id, PGN writes, or stored analysis.
const variationSchema = z.object({
  fen_before: z.string().min(10).max(128),
  move_uci: z.string().regex(/^[a-h][1-8][a-h][1-8][qrbn]?$/),
  depth: z.number().int().min(8).max(22).default(16),
  ply: z.number().int().min(1).max(1024).optional(),
}).strict();

export interface AnalysisRow extends AnalysisPayloadRow {
  accuracy_white: number;
  accuracy_black: number;
}

/** For the automatic report worker, after checkReviewAnalysisSource. */
export function rowToAnalysis(row: AnalysisRow): AnalysisResult {
  return canonicalAnalysis(parseAnalysisPayload(row) as AnalysisResult);
}

// Deliberate persistent, single-game study consent. Existing request-bound
// /analyze and all MCP grants retain their original behavior.
const backgroundCommand=z.object({operation_id:z.string().uuid(),source_revision:z.number().int().nonnegative(),
  analysis_epoch:z.number().int().nonnegative(),confirm:z.literal(true)}).strict();
const backgroundCancel=z.object({operation_id:z.string().uuid()}).strict();
router.get('/background',c=>{
  c.header('Cache-Control','private, no-store');
  if(c.get('grantScope'))return c.json({error:'forbidden'},403);
  return c.json(requestedAnalysisList(db,c.get('user')));
});
router.get('/background/:id',c=>{
  c.header('Cache-Control','private, no-store');
  const id=Number(c.req.param('id')),owner=c.get('user');
  if(c.get('grantScope'))return c.json({error:'forbidden'},403);
  if(!Number.isSafeInteger(id)||id<1)return c.json({error:'invalid_input'},400);
  const status=db.transaction(()=>requestedAnalysisStatus(db,owner,id))();
  return status?c.json(status):c.json({error:'not_found'},404);
});
router.post('/background/:id',async c=>{
  c.header('Cache-Control','private, no-store');
  if(c.get('grantScope'))return c.json({error:'forbidden'},403);
  const id=Number(c.req.param('id')),owner=c.get('user'),cookie=c.get('authenticatedCookie');
  const command=backgroundCommand.safeParse(await c.req.json().catch(()=>null));
  if(!Number.isSafeInteger(id)||id<1||!command.success)return c.json({error:'invalid_input'},400);
  if(applicationDrain.draining)return c.json({error:'unavailable'},503);
  return db.transaction(()=>{
    if(!cookie||!sessionBelongsTo(cookie,owner.id))return c.json({error:'unauthorized'},401);
    const result=enqueueRequestedAnalysis(db,owner,id,command.data);
    if(result==='not_found')return c.json({error:'not_found'},404);
    if(result==='busy')return c.json({error:'analysis_queue_full'},429);
    if(result==='invalid')return c.json({error:'invalid_pgn'},422);
    if(result==='conflict')return c.json({error:'analysis_intent_conflict'},409);
    return c.json(requestedAnalysisStatus(db,owner,id));
  }).immediate();
});
router.post('/background/:id/cancel',async c=>{
  c.header('Cache-Control','private, no-store');
  if(c.get('grantScope'))return c.json({error:'forbidden'},403);
  const id=Number(c.req.param('id')),owner=c.get('user'),cookie=c.get('authenticatedCookie');
  const command=backgroundCancel.safeParse(await c.req.json().catch(()=>null));
  if(!Number.isSafeInteger(id)||id<1||!command.success)return c.json({error:'invalid_input'},400);
  return db.transaction(()=>{
    if(!cookie||!sessionBelongsTo(cookie,owner.id))return c.json({error:'unauthorized'},401);
    const result=cancelRequestedAnalysis(db,owner,id,command.data.operation_id);
    if(result==='not_found')return c.json({error:'not_found'},404);
    if(result==='conflict')return c.json({error:'analysis_intent_conflict'},409);
    return c.json(requestedAnalysisStatus(db,owner,id));
  }).immediate();
});

router.post('/', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const { game_id, depth, force } = parsed.data;

  const snapshot = loadAnalysisSnapshot(db, game_id, user.id);
  if (!snapshot) return c.json({ error: 'not_found' }, 404);
  const { game, analysis: existing } = snapshot;
  const guard = mcpComputeGuard(c, user.id, { id: game_id, revision: game.source_revision });
  const denied = guard.check();
  if (denied) return c.json({ error: denied }, mcpComputeStatus(denied));

  const sourceCurrent=(epoch:number)=>!!db.prepare(`SELECT 1 FROM games
    WHERE id=? AND user_id=? AND source_revision=? AND analysis_epoch=?`)
    .get(game_id,user.id,game.source_revision,epoch);
  if (ownerAnalysisAdmission.hasOwner(user.id)) return c.json({ error: guard.protectedRequest?'mcp_compute_busy':'already_analyzing' }, 429);

  if (!force && existing && existing.depth >= depth) {
    const admitted = admitStoredAnalysis(game, existing);
    if (admitted.status === 'valid' && reusableGameProvenance(admitted.analysis, depth)) {
      const issue = guard.check();
      if (issue) return c.json({ error: issue }, mcpComputeStatus(issue));
      if(!sourceCurrent(game.analysis_epoch))return c.json({error:'analysis_source_changed',stale:true},409);
      return c.json({ analysis: { ...admitted.analysis, ...admitted.stamp, analysis_epoch:game.analysis_epoch,
        score_perspective: 'white', engine_provenance: admitted.analysis.engine_provenance ?? null,
        legacy_key_moment_actor_corrected: admitted.legacyActorCorrected }, cached: true });
    }
  }

  let admission:Awaited<ReturnType<typeof acquireHttpWork>>;
  try{admission=await acquireHttpWork(user.id,guard);}
  catch{const issue=guard.check();return issue?c.json({error:issue},mcpComputeStatus(issue)):c.json({error:'engine_error'},503);}
  if(!admission){
    const issue=guard.check();
    return issue?c.json({error:issue},mcpComputeStatus(issue)):guard.signal.aborted?c.json({error:'analysis_cancelled'},503):c.json({error:'engine_busy'},429);
  }

  const sourceController=new AbortController();
  let obsolete=false;
  const checkSource=()=>{
    try {if(sourceCurrent(game.analysis_epoch))return true;}catch{/* fail closed */}
    obsolete=true;sourceController.abort();return false;
  };
  const watch=setInterval(checkSource,200);watch.unref();
  const signal=AbortSignal.any([guard.signal,sourceController.signal]);
  const work = admission.run(async () => {
    guard.assert();
    if(!checkSource())throw Error('analysis_source_changed');
    const result = await analyzePgnFull(game.pgn, depth, {
      score: scoreFromResultForUser(game.result, game.user_color),
      userColor: game.user_color,
      opponentRating: game.opponent_rating_before,
      // Opponent RD is not stored on the games row. Passing our own RD would
      // silently corrupt the performance-blend confidence weighting. Use null;
      // estimateGamePerformance defaults to RD=350 (low confidence).
      opponentRd: null,
    }, signal);
    clearInterval(watch);
    if(!checkSource())throw Error('analysis_source_changed');
    signal.throwIfAborted();
    const persist = () => {
      guard.assert();
      const value = persistAnalysisSnapshotIfFresh(db, game_id, result, game, SCORING_VERSION);
      guard.assert();
      return value;
    };
    const saved = db.transaction(persist).immediate();
    if (saved.status !== 'saved') throw new Error(saved.status === 'stale'
      ? 'analysis_source_changed' : 'analysis_invalid_evidence');
    return { ...saved.analysis, ...saved.stamp, analysis_epoch:Math.max(game.analysis_epoch+1,saved.stamp.analysis_generation), score_perspective: 'white', engine_provenance: saved.analysis.engine_provenance ?? null,
      legacy_key_moment_actor_corrected: false };
  });
  try {
    const result = await work;
    const issue = guard.check();
    if (issue) return c.json({ error: issue }, mcpComputeStatus(issue));
    if(!sourceCurrent(result.analysis_epoch))return c.json({error:'analysis_source_changed',stale:true},409);
    return c.json({ analysis: result, cached: false });
  } catch (error) {
    const issue = guard.check();
    if (issue) return c.json({ error: issue }, mcpComputeStatus(issue));
    const code = obsolete?'analysis_source_changed':error instanceof Error ? error.message : '';
    if (code === 'engine_busy') return c.json({ error: code }, 429);
    if (code === 'pgn_too_large') return c.json({ error: code }, 413);
    if (code === 'invalid_pgn') return c.json({ error: code }, 400);
    if (code === 'analysis_source_changed') return c.json({ error: code, stale: true }, 409);
    if (code === 'analysis_invalid_evidence') return c.json({ error: code }, 503);
    return c.json({ error: 'analysis_failed' }, 503);
  } finally {
    clearInterval(watch);
    guard.close();
    admission.release();
  }
});

// Ad-hoc position multi-PV. Used by the explorer / coach side panel to ask
// "what does the engine think of this FEN?" without touching games/analyses.
// We spin up a fresh Stockfish per call and always quit it in `finally` — the
// engine is cheap to start (~50 ms) and this keeps long-lived state out of
// the route. Single-flight per user prevents tab-flipping from stacking
// concurrent searches.
router.post('/position', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => null);
  const parsed = positionSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const { fen, depth, lines } = parsed.data;

  // chess.js throws on invalid FEN. We trust its parser as the FEN validator
  // since we'll need a Chess instance to convert UCI → SAN anyway.
  let probe: Chess;
  try {
    probe = new Chess(fen);
  } catch {
    return c.json({ error: 'invalid_fen' }, 400);
  }

  const guard = mcpComputeGuard(c, user.id);
  const denied = guard.check();
  if (denied) return c.json({ error: denied }, mcpComputeStatus(denied));
  const backend = engineBackend();
  const digest = backend === 'local' ? configuredLocalFingerprint() : null;
  const cacheKey = digest ? JSON.stringify([digest, AD_HOC_OPTIONS, SCORING_VERSION, user.id, depth, lines, fen]) : null;
  const cached = cacheKey ? positionCache.get(cacheKey) : undefined;
  if (cached) {
    const issue = guard.check();
    return issue ? c.json({ error: issue }, mcpComputeStatus(issue)) : c.json(cached);
  }
  if (ownerAnalysisAdmission.hasOwner(user.id)) return c.json({ error: guard.protectedRequest?'mcp_compute_busy':'already_analyzing' }, 429);
  let admission:Awaited<ReturnType<typeof acquireHttpWork>>;
  try{admission=await acquireHttpWork(user.id,guard);}
  catch{const issue=guard.check();return issue?c.json({error:issue},mcpComputeStatus(issue)):c.json({error:'engine_error'},503);}
  if(!admission){
    const issue=guard.check();
    return issue?c.json({error:issue},mcpComputeStatus(issue)):guard.signal.aborted?c.json({error:'analysis_cancelled'},503):c.json({error:'engine_busy'},429);
  }

  const work = admission.run(async () => {
    guard.assert();
    // A 150-halfmove FEN proves an automatic draw without any engine
    // request or invented observation. Checkmate takes precedence.
    if(Number(probe.fen().split(' ')[4])>=150&&!probe.isCheckmate()){
      return {fen,depth:0,cp:0,mate:null,score_perspective:'side_to_move',
        engine_provenance:adHocProvenance(backend,'side_to_move',depth,[{requested_multipv:lines,evaluation:null,terminal:true}]),
        lines:[]} satisfies PositionResult;
    }
    const engine = createAnalysisEngine(backend);
    const signal = guard.signal;
    const onAbort = () => { void engine.quit().catch(() => undefined); };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      if (signal.aborted) throw new Error('analysis_cancelled');
      await engine.start();
      await engine.setOption('Threads', String(AD_HOC_OPTIONS.threads));
      await engine.setOption('Hash', String(AD_HOC_OPTIONS.hash_mb));
      const result = await engine.evaluateMulti(fen, depth, lines);
      // Terminal checkmates/stalemates must carry mate 0 / cp 0, not a blank
      // score that the client could mistake for an evaluated 0.00 position.
      if (!validPositionScore(result, probe)) throw new Error('engine_invalid_score');
      // Build the response: convert UCI → SAN by replaying the PV against a
      // fresh Chess for each candidate. Cap PV at 8 plies — beyond that the
      // engine's projection is noisy and the payload bloats.
      const terminal = probe.isCheckmate() || probe.isStalemate() || probe.isInsufficientMaterial();
      const ranked = terminal ? [] : rankedLegalCandidates(result, probe, lines);
      const linesOut = ranked.map((cand) => {
        const first = cand.pv[0] ?? '';
        let uci = first;
        let san: string | null = null;
        const replay = new Chess(probe.fen());
        const pvSan: string[] = [];
        for (const u of cand.pv.slice(0, 8)) {
          try {
            const m = replay.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u.slice(4) || undefined });
            if (!m) break;
            if (san === null) san = m.san;
            pvSan.push(m.san);
          } catch { break; } // A truncated/illegal remote PV must not fail the request.
        }
        return {
          uci,
          san: san ?? '',
          pv_san: pvSan,
          cp: cand.cp,
          mate: cand.mate,
          multipv: cand.multipv,
        };
      });
      return {
        fen,
        depth: result.depth,
        cp: result.cp, mate: result.mate,
        score_perspective: 'side_to_move',
        engine_provenance: adHocProvenance(engine.kind, 'side_to_move', depth, [
          { requested_multipv: lines, evaluation: { ...result, candidates: ranked }, terminal },
        ]),
        lines: linesOut,
      } satisfies PositionResult;
    } finally {
      signal.removeEventListener('abort', onAbort);
      await engine.quit();
    }
  });
  try {
    const result = await work;
    const issue = guard.check();
    if (issue) return c.json({ error: issue }, mcpComputeStatus(issue));
    if(guard.signal.aborted)return c.json({error:'analysis_cancelled'},503);
    if (cacheKey && reusableAdHoc(result.engine_provenance, digest))
      positionCache.set(cacheKey, result);
    return c.json(result);
  } catch (error) {
    const issue = guard.check();
    if (issue) return c.json({ error: issue }, mcpComputeStatus(issue));
    if(error instanceof Error&&error.message==='engine_busy')return c.json({error:'engine_busy'},429);
    // Never send local binary paths or process diagnostics to the browser.
    return c.json({ error: 'engine_error' }, 503);
  } finally {
    guard.close();
    admission.release();
  }
});

// Ad-hoc score for a new exploratory variation. Shares the authenticated
// position-evaluation concurrency budget; no persistence or PGN mutation.
router.post('/variation-move', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => null);
  const parsed = variationSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const r = parsed.data;
  const guard=mcpComputeGuard(c,user.id);
  const denied=guard.check();
  if(denied)return c.json({error:denied},mcpComputeStatus(denied));
  const backend = engineBackend();
  const digest = backend === 'local' ? configuredLocalFingerprint() : null;
  const cacheKey = digest ? JSON.stringify([digest, AD_HOC_OPTIONS, SCORING_VERSION, user.id, r.fen_before, r.move_uci, r.depth, r.ply ?? null, 'matched-multipv-v2', 3, 3]) : null;
  const cached = cacheKey ? variationCache.get(cacheKey) : undefined;
  if(cached){
    const issue=guard.check();
    if(issue)return c.json({error:issue},mcpComputeStatus(issue));
    if(guard.signal.aborted)return c.json({error:'analysis_cancelled'},503);
    return c.json({quality:{...cached,score_perspective:'white'}});
  }
  if (ownerAnalysisAdmission.hasOwner(user.id)) return c.json({ error: guard.protectedRequest?'mcp_compute_busy':'already_analyzing' }, 429);
  const signal = guard.signal;
  if (signal.aborted) return c.json({ error: 'analysis_cancelled' }, 503);
  let admission:Awaited<ReturnType<typeof acquireHttpWork>>;
  try{admission=await acquireHttpWork(user.id,guard);}
  catch{const issue=guard.check();return issue?c.json({error:issue},mcpComputeStatus(issue)):c.json({error:'engine_error'},503);}
  if(!admission){
    const issue=guard.check();
    return issue?c.json({error:issue},mcpComputeStatus(issue)):guard.signal.aborted?c.json({error:'analysis_cancelled'},503):c.json({error:'engine_busy'},429);
  }
  let removeAbort: () => void = () => {};
  const work = admission.run(()=>{
    guard.assert();
    signal.throwIfAborted();
    return scoreVariationMove(parsed.data, () => {
    guard.assert();
    signal.throwIfAborted();
    const engine = createAnalysisEngine(backend);
    // The scorer still owns the final quit and the 30-second timeout. This
    // listener releases local Stockfish promptly after abandoned navigation.
    removeAbort = stopEngineOnAbort(signal, engine);
    return engine;
    });
  });
  try {
    const quality = await work;
    const issue=guard.check();
    if(issue)return c.json({error:issue},mcpComputeStatus(issue));
    if(signal.aborted)return c.json({error:'analysis_cancelled'},503);
    if (cacheKey && !signal.aborted && reusableAdHoc(quality.engine_provenance, digest))
      variationCache.set(cacheKey, quality);
    return c.json({ quality: { ...quality, score_perspective: 'white' } });
  } catch (error) {
    const issue=guard.check();if(issue)return c.json({error:issue},mcpComputeStatus(issue));
    if(error instanceof Error&&error.message==='engine_busy')return c.json({error:'engine_busy'},429);
    if (error instanceof VariationScoringError) {
      const status = error.code === 'engine_timeout' ? 504
        : error.code === 'engine_error' ? 503 : 400;
      return c.json({ error: error.code }, status);
    }
    // Never expose local binary paths or process error messages to the client.
    return c.json({ error: 'engine_error' }, 503);
  } finally {
    guard.close();
    removeAbort();
    admission.release();
  }
});

export function scoreFromResultForUser(result: string | null, color: 'white' | 'black' | null): 0 | 0.5 | 1 | null {
  if (!result || !color) return null;
  if (result === 'win') return 1;
  if (result === 'loss') return 0;
  if (result === 'draw') return 0.5;
  // PGN-style result strings (1-0, 0-1, ½-½) — convert to player perspective.
  if (result === '1-0') return color === 'white' ? 1 : 0;
  if (result === '0-1') return color === 'black' ? 1 : 0;
  if (result === '1/2-1/2') return 0.5;
  return null;
}

interface PerformanceContext {
  score: 0 | 0.5 | 1 | null;
  userColor: 'white' | 'black' | null;
  opponentRating: number | null;
  opponentRd: number | null;
}

// Backwards-compatible export: callers in ws/play.ts use this signature.
export async function analyzePgn(pgn: string, depth: number): Promise<AnalysisResult> {
  return analyzePgnFull(pgn, depth, {
    score: null,
    userColor: null,
    opponentRating: null,
    opponentRd: null,
  });
}

export async function analyzePgnFull(
  pgn: string,
  depth: number,
  perf: PerformanceContext,
  signal?: AbortSignal,
  backend?: EngineBackend,
  onProgress?:(done:number,total:number)=>void,
): Promise<AnalysisResult> {
  if (pgn.length > MAX_PGN_LENGTH) throw new Error('pgn_too_large');
  const chess = new Chess();
  try { chess.loadPgn(pgn, { strict: false }); }
  catch { throw new Error('invalid_pgn'); }
  const history = chess.history({ verbose: true });
  if (history.length > MAX_PGN_PLIES) throw new Error('pgn_too_large');

  const termination=recordedTermination(chess);
  if(!termination.valid)throw Error('invalid_pgn');
  onProgress?.(0,history.length);
  const engine = createAnalysisEngine(backend);
  const onAbort = () => { void engine.quit().catch(() => undefined); };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
  if (signal?.aborted) throw new Error('analysis_cancelled');
  await engine.start();
  await engine.setOption('Skill Level', 20);
  // Operational tunables — bigger boxes can spend more. Defaults match v6.
  const { threads, hash_mb: hashMb } = gameOptions();
  await engine.setOption('Threads', String(threads));
  await engine.setOption('Hash', String(hashMb));
  // `ucinewgame` clears the transposition table so this analysis isn't
  // polluted by state from whatever the engine was doing last (the engine
  // is reused across plies of *this* PGN but should start fresh per game).
  await engine.newGame();

  // Replay through positions — from the game's own start for a game played
  // from a position.
  const replay = new Chess(startFenOf(chess));
  const rootFen=replay.fen();
  const prefix:string[]=[];
  const evaluate=()=>engine.evaluateMulti(replay.fen(),depth,3,
    engine.kind==='local'?{startFen:rootFen,moves:[...prefix]}:undefined);
  const moves: AnalyzedMove[] = [];
  const positions: EngineSearchCoverage[] = [];
  let localIdentity: LocalEngineIdentity | null = null;
  let unobservedSearch = false;
  let historyObserved=engine.kind==='local';
  let anyHistoryObserved=false;
  const recordCoverage = (evaluation: EngineMultiEval, claimedDraw = false, automaticDraw=false) => {
    const terminal = evaluation.depth === 0 &&
      (replay.isCheckmate() || replay.isStalemate() || replay.isInsufficientMaterial());
    const kind = claimedDraw ? 'claimed_draw' : automaticDraw?'automatic_draw':terminal ? 'terminal' : 'search';
    const evidence = archiveSearchEvidence(evaluation, replay, kind === 'search');
    if(kind==='search') {
      if(evaluation.history_sha256!==undefined) {
        anyHistoryObserved=true;
        if(evaluation.history_sha256!==searchHistoryDigest(rootFen,prefix)) throw Error('engine_invalid_history');
      } else historyObserved=false;
    }
    positions.push({ rank_one_nodes:kind==='search'&&evaluation.search_limit?.kind==='depth'&&evaluation.search_limit.value===depth?evaluation.rank_one_nodes??null:null, history_sha256:kind==='search'?evaluation.history_sha256??null:null, depth: evaluation.depth, candidate_count: evidence.candidates.length, kind,
      ...(history.length ? { evidence } : {}) });
    if (evaluation.local_identity) {
      if (localIdentity && !sameLocalIdentity(localIdentity, evaluation.local_identity)) unobservedSearch = true;
      localIdentity = evaluation.local_identity;
    } else if (kind === 'search') unobservedSearch = true;
  };

  // Pre-evaluate starting position with MultiPV=3 so we can detect "Great"
  // (only-good-move) and gap-aware "Brilliant" via the second-best candidate.
  let prevEval = history.length===0&&replay.isInsufficientMaterial()?{cp:0,mate:null,bestMoveUci:null,pv:[],depth:0,candidates:[]}:await evaluate();
  // isGameOver() also includes claimable repetition/50-move positions; it
  // does not authorize inventing 0cp when an engine returns no evaluation.
  // True terminals must supply a factual cp 0 or mate 0 as well.
  if (!validPositionScore(prevEval, replay)) throw new Error('engine_invalid_score');
  recordCoverage(prevEval);
  // Depth each search actually reached. The local engine always reaches the
  // requested depth; a time-capped remote one (chess-api.com) stops short.
  const reachedDepths: number[] = [prevEval.depth];
  let prevWhiteCp = normalizeEval(prevEval.cp, prevEval.mate, replay.turn());

  // Per-side per-move accuracy + win-pct timeline for the new aggregator.
  const whitePoints: MoveAccPoint[] = [];
  const blackPoints: MoveAccPoint[] = [];
  let whiteCplSum = 0, whiteCplN = 0;
  let blackCplSum = 0, blackCplN = 0;

  // ECO-based book tracking. Once a position falls out of the bundled ECO map,
  // every subsequent ply is non-book even if it transposes back into a known
  // line (chess.com's behaviour — book ends as soon as you leave theory).
  let stillInBook = true;

  for (let i = 0; i < history.length; i++) {
    if (signal?.aborted) throw new Error('analysis_cancelled');
    const move = history[i];
    if (!move) continue;
    const sideToMove: Color = replay.turn() === 'w' ? 'white' : 'black';
    const fenBefore = replay.fen();
    const beforeEvidence = positions[i]!.evidence!;
    const bestUci = beforeEvidence.best;
    const pvProbe = new Chess(fenBefore);
    const bestSan = bestUci ? new Chess(fenBefore).move(bestUci).san : null;
    const pvSan = beforeEvidence.pv.map(uci => pvProbe.move(uci).san);
    const legalMoveCount = replay.moves().length;
    const candidatePlayerCps = beforeEvidence.candidates.map(([, cp, mate]) => normalizeEval(cp, mate, 'w'));

    replay.move({ from: move.from, to: move.to, promotion: move.promotion });
    prefix.push(move.lan);
    const fenAfter = replay.fen();

    // FEN alone contains no repetition history. If the recorded game ends in
    // an actually claimed threefold/50-move draw, the chess.js replay knows
    // that history and proves the final score is 0. Do not let a FEN-only
    // engine search overwrite this fact. A claimable repetition in an
    // unfinished game is NOT automatically treated as an accepted draw.
    const automaticDraw=i===history.length-1&&termination.automatic!==null;
    const claimedDraw = !automaticDraw && i === history.length - 1
      && chess.header().Result === '1/2-1/2'
      && (replay.isThreefoldRepetition() || replay.isDrawByFiftyMoves());
    const nextEval = claimedDraw||automaticDraw
      ? { cp: 0, mate: null, bestMoveUci: null, pv: [], depth: 0, candidates: [] }
      : await evaluate();
    if (!validPositionScore(nextEval, replay, claimedDraw||automaticDraw)) throw new Error('engine_invalid_score');
    recordCoverage(nextEval, claimedDraw,automaticDraw&&termination.automatic!=='insufficient_material');
    reachedDepths.push(nextEval.depth);
    const nextWhiteCp = normalizeEval(nextEval.cp, nextEval.mate, replay.turn());

    const wpBefore = cpToWinPct(prevWhiteCp);
    const wpAfter = cpToWinPct(nextWhiteCp);

    const playerWinBefore = sideToMove === 'white' ? wpBefore : 100 - wpBefore;
    const playerWinAfter = sideToMove === 'white' ? wpAfter : 100 - wpAfter;
    // `acc` is recomputed below from wpDrop, which is mate-aware. Holding the
    // value here keeps the existing flow but the consumer uses the corrected
    // input.

    const playerEvalBeforeCp = sideToMove === 'white' ? prevWhiteCp : -prevWhiteCp;
    const playerEvalAfterCp = sideToMove === 'white' ? nextWhiteCp : -nextWhiteCp;
    const cpLoss = cpLossForPly(playerEvalBeforeCp, playerEvalAfterCp);
    // Capped variant for ACPL aggregation — a single mate-flip ply otherwise
    // adds 1000/N to the average and tanks estimated Elo by ~400.
    const cpLossAcpl = cpLossForAcpl(playerEvalBeforeCp, playerEvalAfterCp);
    // Mate-in-N (white perspective) for the eval bar / graph. The raw cp value
    // is ±~10000 when the engine sees mate; consumers need the actual M-count
    // to render "M3" instead of decoding the spike heuristically. The engine
    // returns mate in side-to-move perspective at each position.
    const mateBefore = prevEval.mate !== null
      ? (sideToMove === 'white' ? prevEval.mate : -prevEval.mate)
      : null;
    const mateAfter = nextEval.mate !== null
      ? (sideToMove === 'white' ? -nextEval.mate : nextEval.mate)
      : null;
    // Mate-aware win-drop: a "+M3 → +M2" sequence is still mating, so the
    // 0.5% drift through the sigmoid shouldn't bleed into accuracy. Spec bug #4.
    const wpDrop = winDropForPly(playerEvalBeforeCp, playerEvalAfterCp, playerWinBefore, playerWinAfter);
    const isBest = bestUci === move.from + move.to + (move.promotion ?? '');
    const baseCls = classifyByWpDrop(wpDrop, cpLoss, isBest);

    // ECO-based book: probe the position BEFORE the played move against the
    // bundled map. Once we fall out, we stay out for the rest of the game.
    let inBookEpd = false;
    if (stillInBook) {
      const epdBefore = fenToEpd(fenBefore);
      if (lookupOpeningByEpd(epdBefore)) {
        inBookEpd = true;
      } else {
        stillInBook = false;
      }
    }
    // Safety ceiling — chess.com almost never tags book past ply 20.
    if ((i + 1) > 20) inBookEpd = false;

    beforeEvidence.book_eligible = inBookEpd;
    const cls = refineClassification({
      base: baseCls,
      isBest,
      cpLoss,
      fenBefore,
      fenAfter,
      sideToMove,
      playerEvalBeforeCp,
      playerEvalAfterCp,
      ply: i + 1,
      legalMoveCount,
      candidatePlayerCps,
      pvAfterPlayed: positions[i + 1]!.evidence!.pv,
      inBook: inBookEpd,
    });

    const isBookMove = cls === 'book';
    const isForcedMove = cls === 'forced';
    // Book + Forced are both excluded from the accuracy aggregate: they were
    // not the player's choice, so penalising them is unfair (chess.com same).
    const excludeFromAggregate = isBookMove || isForcedMove;
    const acc = moveAccuracy(playerWinBefore, playerWinBefore - wpDrop);
    const point: MoveAccPoint = { acc, winPctBefore: playerWinBefore, winPct: playerWinAfter, isBook: excludeFromAggregate };
    if (sideToMove === 'white') {
      whitePoints.push(point);
      if (!excludeFromAggregate) { whiteCplSum += cpLossAcpl; whiteCplN++; }
    } else {
      blackPoints.push(point);
      if (!excludeFromAggregate) { blackCplSum += cpLossAcpl; blackCplN++; }
    }

    moves.push({
      ply: i + 1,
      san: move.san,
      uci: move.from + move.to + (move.promotion ?? ''),
      fen_before: fenBefore,
      fen_after: fenAfter,
      eval_before_cp: prevWhiteCp,
      eval_after_cp: nextWhiteCp,
      mate_before: mateBefore,
      mate_after: mateAfter,
      best_move_uci: bestUci,
      best_move_san: bestSan,
      best_pv: pvSan,
      centipawn_loss: cpLoss,
      classification: cls,
    });

    prevEval = nextEval;
    prevWhiteCp = nextWhiteCp;
    onProgress?.(moves.length,history.length);
  }

  // Independent Stockfish-based accuracy (volatility-weighted + harmonic mean).
  const accuracy_white = Math.round(gameAccuracy(whitePoints) * 10) / 10;
  const accuracy_black = Math.round(gameAccuracy(blackPoints) * 10) / 10;
  const acplWhite = whiteCplN ? whiteCplSum / whiteCplN : 0;
  const acplBlack = blackCplN ? blackCplSum / blackCplN : 0;

  // A side may have played book or forced moves without making a single
  // scorable choice. No eligible moves means no Elo/performance evidence,
  // regardless of whether it played one move or twenty.
  const estimated_elo_white = whiteCplN ? estimateElo(accuracy_white, acplWhite) : null;
  const estimated_elo_black = blackCplN ? estimateElo(accuracy_black, acplBlack) : null;

  // Per-game performance rating (chess.com Game Review "Your performance").
  // Only computed on the user's side when we know the score + opponent rating.
  let performance_white: number | null = null;
  let performance_black: number | null = null;
  if (perf.userColor !== null && perf.score !== null && (perf.userColor === 'white' ? whiteCplN : blackCplN)) {
    const userPerf = estimateGamePerformance({
      accuracy: perf.userColor === 'white' ? accuracy_white : accuracy_black,
      acpl: perf.userColor === 'white' ? acplWhite : acplBlack,
      opponentRating: perf.opponentRating,
      opponentRd: perf.opponentRd,
      score: perf.score,
    });
    if (perf.userColor === 'white') performance_white = userPerf;
    else performance_black = userPerf;
  }
  // Fallback for the side without a known opponent rating: own-strength estimate.
  if (performance_white === null && whiteCplN) {
    performance_white = estimateGamePerformance({
      accuracy: accuracy_white, acpl: acplWhite,
      opponentRating: null, opponentRd: null, score: perf.score ?? 0.5,
    });
  }
  if (performance_black === null && blackCplN) {
    performance_black = estimateGamePerformance({
      accuracy: accuracy_black, acpl: acplBlack,
      opponentRating: null, opponentRd: null, score: perf.score ?? 0.5,
    });
  }

  if (signal?.aborted) throw new Error('analysis_cancelled');
  const opening = lookupOpeningFromPgn(pgn);
  const phase_split = computePhaseSplit(moves, opening?.plies ?? 0);
  const km = extractKeyMoments(moves, 5);
  const key_moments: KeyMomentSummary[] = km.map((m) => ({
    ply: m.ply,
    side: m.side,
    san: m.san,
    fen_before: m.fen_before,
    classification: m.classification,
    cp_loss: m.cp_loss,
    win_pct_delta: m.win_pct_delta,
    best_san: m.best_san,
    best_pv: m.best_pv,
  }));

  if (signal?.aborted) throw new Error('analysis_cancelled');
  const historyArchived=history.length>0&&historyObserved&&!unobservedSearch&&!!localIdentity&&positions.some(p=>p.kind==='search');
  // Never relabel mixed/contradictory history evidence as FEN-only.
  if(history.length&&anyHistoryObserved&&!historyArchived) throw Error('engine_inconsistent_history');
  const nodesArchived=historyArchived&&positions.every(p=>p.kind!=='search'||(Number.isSafeInteger(p.rank_one_nodes)&&p.rank_one_nodes!>0));
  for(const p of positions){if(!historyArchived)delete p.history_sha256;if(!nodesArchived)delete p.rank_one_nodes;}
  return {
    // Record what the engine really did, so the stored depth isn't a claim the
    // remote backend never met — and so switching back to local re-analyzes
    // (the cache only reuses an analysis at >= the requested depth).
    depth: Math.min(depth, medianDepth(reachedDepths)),
    moves,
    accuracy_white,
    accuracy_black,
    estimated_elo_white,
    estimated_elo_black,
    performance_white,
    performance_black,
    opening_eco: opening?.eco ?? null,
    opening_name: opening?.name ?? null,
    key_moments,
    phase_split,
    engine_provenance: {
      version: nodesArchived?4:historyArchived ? 3 : history.length ? 2 : 1,
      ...(history.length ? { evidence_score_perspective: 'side_to_move' as const, position_mode: historyArchived ? 'uci_history' as const : 'fen_only' as const } : {}),
      configured_backend: engine.kind,
      actual_backend: localIdentity && !unobservedSearch ? 'local' : 'unknown',
      local: localIdentity && !unobservedSearch ? localIdentity : null,
      score_perspective: 'white', requested_depth: depth, requested_multipv: 3,
      positions,
    },
  };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try{await engine.quit();}catch(error){if(onProgress)throw Error("analysis_cleanup_unconfirmed",{cause:error});throw error;}
    // The request can disappear during shutdown, after the last ply was
    // scored but before this promise resolves. Never hand that abandoned
    // result to the route for persistence.
    if (signal?.aborted) throw new Error('analysis_cancelled');
  }
}

function validPositionScore(e: { cp: number | null; mate: number | null; depth: number }, board: Chess, claimedDraw = false): boolean {
  return Number.isInteger(e.depth) && e.depth >= 0 && e.depth <= 255
    && validBoardScore(e, board, claimedDraw);
}


/** Capture only legal, bounded evidence that will actually enter the
 * classification decision. A malformed optional line cannot add candidates
 * or manufacture a score. Root scores were already validated separately. */
function archiveSearchEvidence(evaluation: EngineMultiEval, board: Chess, searched: boolean): ArchivedSearchEvidence {
  const legal = new Set(board.moves({ verbose: true }).map(m => m.lan));
  const best = searched && evaluation.bestMoveUci && legal.has(evaluation.bestMoveUci)
    ? evaluation.bestMoveUci : null;
  const pv: string[] = [];
  if (best && evaluation.pv[0] === best) {
    const probe = new Chess(board.fen());
    for (const uci of evaluation.pv.slice(0, 6)) {
      try {
        if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) break;
        const move = probe.move(uci);
        if (move.lan !== uci) break;
        pv.push(uci);
      } catch { break; }
    }
  }
  const candidates: ArchivedSearchEvidence['candidates'] = searched
    ? rankedLegalCandidates(evaluation, board, 3).map(c => [c.pv[0]!, c.cp, c.mate])
    : [];
  return { cp: evaluation.cp, mate: evaluation.mate, best, pv, candidates, book_eligible: null };
}

function medianDepth(depths: number[]): number {
  // Terminal positions (mate / stalemate) report depth 0 — they aren't searches.
  const d = depths.filter((x) => x > 0).sort((a, b) => a - b);
  return d.length ? d[Math.floor(d.length / 2)]! : 0;
}

/** Upsert a full analysis row for a game, and backfill the game's opening so
 *  list endpoints can show it without joining `analyses`. */
export function saveAnalysis(
  gameId: number, result: AnalysisResult, source: OwnedAnalysisGameSource,
): boolean {
  return persistAnalysisIfFresh(db, gameId, result, source, SCORING_VERSION);
}

// Phase split: opening = first N plies (ECO depth, fallback BOOK_PLIES);
// endgame = first ply where total non-pawn material ≤ 12 AND queens absent
// or material ≤ ~23 (roughly: a rook + minor on each side or less).
// Each phase gets per-side accuracy + ACPL. Phases shorter than 4 plies
// are returned as null (chess.com hides them).
function computePhaseSplit(moves: AnalyzedMove[], openingPlies: number): PhaseSplit {
  const totalPlies = moves.length;
  if (totalPlies === 0) {
    return { opening: null, middlegame: null, endgame: null };
  }
  const openingTo = Math.min(totalPlies, Math.max(BOOK_PLIES, openingPlies || BOOK_PLIES));

  // Find endgame start: first ply where non-pawn material totals ≤ 13 AND
  // either side has lost their queen (or both sides have ≤ 1 minor + rook).
  let endgameFrom = totalPlies + 1; // sentinel "no endgame"
  for (let i = 0; i < moves.length; i++) {
    const fen = moves[i]!.fen_after.split(' ')[0] ?? '';
    let whiteMin = 0, whiteRook = 0, whiteQueen = 0;
    let blackMin = 0, blackRook = 0, blackQueen = 0;
    for (const ch of fen) {
      if (ch === '/' || /\d/.test(ch)) continue;
      if (ch === 'N' || ch === 'B') whiteMin++;
      else if (ch === 'R') whiteRook++;
      else if (ch === 'Q') whiteQueen++;
      else if (ch === 'n' || ch === 'b') blackMin++;
      else if (ch === 'r') blackRook++;
      else if (ch === 'q') blackQueen++;
    }
    const nonPawnMaterial =
      (whiteMin * 3 + whiteRook * 5 + whiteQueen * 9) +
      (blackMin * 3 + blackRook * 5 + blackQueen * 9);
    const noQueens = whiteQueen === 0 && blackQueen === 0;
    if (nonPawnMaterial <= 26 && (noQueens || nonPawnMaterial <= 16)) {
      endgameFrom = i + 1;
      break;
    }
  }

  // A custom FEN can begin in the endgame (or reach one unusually early).
  // The phases must partition the moves, not count those moves twice.
  const actualOpeningTo = Math.min(openingTo, endgameFrom - 1);
  const middleFrom = actualOpeningTo + 1;
  const middleTo = Math.min(totalPlies, endgameFrom - 1);

  function summarize(fromPly: number, toPly: number) {
    if (fromPly > toPly) return null;
    const slice = moves.filter((m) => m.ply >= fromPly && m.ply <= toPly);
    if (slice.length < 4) return null;
    const wPoints: MoveAccPoint[] = [];
    const bPoints: MoveAccPoint[] = [];
    let wAcpl = 0, wN = 0, bAcpl = 0, bN = 0;
    for (const m of slice) {
      // Plies are numbered relative to the saved PGN, not necessarily from
      // White's first turn. A SetUp/FEN game may begin with Black to move.
      const isWhite = m.fen_before.split(' ')[1] === 'w';
      // Match full-game aggregation: neither memorized book moves nor forced
      // replies are a player's choice, so neither belongs in phase accuracy/ACPL.
      const excludedFromAggregate = m.classification === 'book' || m.classification === 'forced';
      const wpBeforeWhite = cpToWinPct(m.eval_before_cp ?? 0);
      const wpAfterWhite = cpToWinPct(m.eval_after_cp ?? 0);
      const wpBefore = isWhite ? wpBeforeWhite : 100 - wpBeforeWhite;
      const wpAfter = isWhite ? wpAfterWhite : 100 - wpAfterWhite;
      // Mate-aware: skip the sigmoid drift on "+M3 → +M2" sequences.
      const playerEvalBefore = isWhite ? (m.eval_before_cp ?? 0) : -(m.eval_before_cp ?? 0);
      const playerEvalAfter = isWhite ? (m.eval_after_cp ?? 0) : -(m.eval_after_cp ?? 0);
      const wpDrop = winDropForPly(playerEvalBefore, playerEvalAfter, wpBefore, wpAfter);
      const acc = moveAccuracy(wpBefore, wpBefore - wpDrop);
      const point: MoveAccPoint = { acc, winPctBefore: wpBefore, winPct: wpAfter, isBook: excludedFromAggregate };
      if (isWhite) {
        wPoints.push(point);
        // Full-game ACPL uses cpLossForAcpl (300cp max), while the move's
        // displayed CPL intentionally retains the 1000cp cap. Match the
        // full-game reduction instead of averaging the unbounded label CPL.
        if (!excludedFromAggregate) { wAcpl += Math.min(300, m.centipawn_loss); wN++; }
      } else {
        bPoints.push(point);
        if (!excludedFromAggregate) { bAcpl += Math.min(300, m.centipawn_loss); bN++; }
      }
    }
    return {
      from_ply: fromPly,
      to_ply: toPly,
      accuracy_white: Math.round(gameAccuracy(wPoints) * 10) / 10,
      accuracy_black: Math.round(gameAccuracy(bPoints) * 10) / 10,
      acpl_white: wN ? Math.round(wAcpl / wN) : 0,
      acpl_black: bN ? Math.round(bAcpl / bN) : 0,
    };
  }

  return {
    opening: summarize(1, actualOpeningTo),
    middlegame: summarize(middleFrom, middleTo),
    endgame: endgameFrom <= totalPlies ? summarize(endgameFrom, totalPlies) : null,
  };
}

export default router;
