import { rankedLegalCandidates } from './searchCandidates.js';
import { validBoardScore } from './engineScore.js';
import { Chess } from 'chess.js';
import {
  classifyByWpDrop, cpLossForPly, cpToWinPct,
  normalizeEval, refineClassification, SCORING_VERSION, winDropForPly,
} from './classifier.js';
import type { AnalysisEngine } from './engine.js';
import type { EngineMultiEval } from './stockfish.js';
import type { Classification } from '../types.js';
import { AD_HOC_OPTIONS, adHocProvenance, type AdHocProvenance } from './adHocProvenance.js';

export interface VariationMoveRequest {
  fen_before: string;
  move_uci: string;
  depth: number;
  /** 1-based absolute ply. Defaults to the ply encoded by the FEN move number. */
  ply?: number;
}

export interface VariationMoveQuality {
  source: 'variation';
  scoring_version: number;
  fen_before: string;
  fen_after: string;
  ply: number;
  san: string;
  uci: string;
  from: string;
  to: string;
  classification: Classification;
  centipawn_loss: number;
  win_pct_drop: number;
  eval_before_cp: number;
  eval_after_cp: number;
  mate_before: number | null;
  mate_after: number | null;
  best_move_uci: string;
  best_move_san: string | null;
  best_pv: string[];
  is_best: boolean;
  legal_move_count: number;
  depth_before: number;
  depth_after: number | null;
  candidate_count: number;
  terminal: 'checkmate' | 'draw' | null;
  /** Claimable is not a terminal result or a fabricated zero score. */
  draw_claim_available: boolean;
  engine_provenance: AdHocProvenance;
}

export type VariationErrorCode =
  | 'invalid_fen' | 'invalid_move' | 'terminal_position'
  | 'engine_error' | 'engine_timeout';

export class VariationScoringError extends Error {
  constructor(public readonly code: VariationErrorCode) {
    super(code);
    this.name = 'VariationScoringError';
  }
}

const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

/** Convert a PV to SAN only while each move remains legal. */
function sanPv(fen: string, pv: readonly string[], limit: number): string[] {
  const board = new Chess(fen);
  const result: string[] = [];
  for (const uci of pv.slice(0, limit)) {
    if (!UCI.test(uci)) break;
    try {
      const move = board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
      if (!move) break;
      result.push(move.san);
    } catch { break; }
  }
  return result;
}

function inferredPly(fen: string): number {
  const parts = fen.split(/\s+/);
  const n = Number(parts[5]);
  if (!Number.isInteger(n) || n < 1) throw new VariationScoringError('invalid_fen');
  return (n - 1) * 2 + (parts[1] === 'b' ? 2 : 1);
}

/**
 * Evaluate one exploratory move, without importing any database module or
 * persisting changes. The only classification policy is the existing server
 * classifier; in particular, no opening-book label is inferred for a variation.
 *
 * The engine is factory-injected so the route uses the configured engine, and
 * tests exercise Stockfish-compatible PV/evaluation contracts without binaries.
 */
export async function scoreVariationMove(
  request: VariationMoveRequest,
  makeEngine: () => AnalysisEngine,
  timeoutMs = 30_000,
): Promise<VariationMoveQuality> {
  let before: Chess;
  try { before = new Chess(request.fen_before); }
  catch { throw new VariationScoringError('invalid_fen'); }
  if (before.isCheckmate()||before.isStalemate()||before.isInsufficientMaterial()||Number(before.fen().split(' ')[4])>=150) throw new VariationScoringError('terminal_position');
  if (!UCI.test(request.move_uci)) throw new VariationScoringError('invalid_move');

  const sideToMove = before.turn() === 'w' ? 'white' : 'black';
  const legalMoveCount = before.moves().length;
  const ply = request.ply ?? inferredPly(before.fen());
  if (!Number.isInteger(ply) || ply < 1 || ply > 1024) throw new VariationScoringError('invalid_move');

  const after = new Chess(before.fen());
  let played: ReturnType<Chess['move']>;
  try {
    played = after.move({
      from: request.move_uci.slice(0, 2),
      to: request.move_uci.slice(2, 4),
      promotion: request.move_uci.slice(4) || undefined,
    });
  } catch { throw new VariationScoringError('invalid_move'); }
  if (!played) throw new VariationScoringError('invalid_move');
  // chess.js can implicitly promote to a queen; never silently score a
  // different move than the UCI the caller actually submitted.
  if (Boolean(played.promotion) !== (request.move_uci.length === 5)) {
    throw new VariationScoringError('invalid_move');
  }
  const fenBefore = before.fen();
  const fenAfter = after.fen();
  const terminal = after.isCheckmate() ? 'checkmate' : (after.isStalemate()||after.isInsufficientMaterial()||Number(after.fen().split(' ')[4])>=150) ? 'draw' : null;
  const draw_claim_available=terminal===null&&after.isDrawByFiftyMoves();

  const engine = makeEngine();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = (async (): Promise<VariationMoveQuality> => {
    await engine.start();
    await engine.setOption('Threads', String(AD_HOC_OPTIONS.threads));
    await engine.setOption('Hash', String(AD_HOC_OPTIONS.hash_mb));
    await engine.newGame();
    const pre = await engine.evaluateMulti(fenBefore, request.depth, 3);
    if (!validBoardScore(pre, before) || !pre.bestMoveUci || !UCI.test(pre.bestMoveUci)) {
      throw new VariationScoringError('engine_error');
    }

    // A checkmated player has a mate score of zero FROM THEIR perspective;
    // a drawn terminal position is zero centipawns. No second engine search
    // is necessary or reliable once no legal continuation exists.
    const post: EngineMultiEval = terminal
      ? { cp: terminal === 'draw' ? 0 : null, mate: terminal === 'checkmate' ? 0 : null,
          bestMoveUci: null, pv: [], depth: 0, candidates: [] }
      : await engine.evaluateMulti(fenAfter, request.depth, 3);
    if (!validBoardScore(post, after, terminal === 'draw')) throw new VariationScoringError('engine_error');

    const whiteBefore = normalizeEval(pre.cp, pre.mate, before.turn());
    const whiteAfter = normalizeEval(post.cp, post.mate, after.turn());
    const playerBefore = sideToMove === 'white' ? whiteBefore : -whiteBefore;
    const playerAfter = sideToMove === 'white' ? whiteAfter : -whiteAfter;
    const playerWinBefore = sideToMove === 'white' ? cpToWinPct(whiteBefore) : 100 - cpToWinPct(whiteBefore);
    const playerWinAfter = sideToMove === 'white' ? cpToWinPct(whiteAfter) : 100 - cpToWinPct(whiteAfter);
    const winDrop = winDropForPly(playerBefore, playerAfter, playerWinBefore, playerWinAfter);
    const cpLoss = cpLossForPly(playerBefore, playerAfter);
    const isBest = pre.bestMoveUci === request.move_uci;
    const base = classifyByWpDrop(winDrop, cpLoss, isBest);

    // Before-position MultiPV scores use the mover's perspective, regardless
    // of whether it is White or Black to move. A mate always dominates cp.
    const candidates=rankedLegalCandidates(pre,before,3);
    const afterCandidates=terminal?[]:rankedLegalCandidates(post,after,3);
    const candidatePlayerCps=candidates.map(c=>normalizeEval(c.cp,c.mate,'w'));

    const classification = refineClassification({
      base,
      isBest,
      cpLoss,
      fenBefore,
      fenAfter,
      sideToMove,
      playerEvalBeforeCp: playerBefore,
      playerEvalAfterCp: playerAfter,
      ply,
      legalMoveCount,
      candidatePlayerCps,
      pvAfterPlayed: post.pv,
      // Do not falsely stamp user-created exploratory moves as opening book.
      inBook: false,
    });

    const firstSan = sanPv(fenBefore, [pre.bestMoveUci], 1)[0] ?? null;
    if (!firstSan) throw new VariationScoringError('engine_error');
    return {
      source: 'variation',
      scoring_version: SCORING_VERSION,
      fen_before: fenBefore,
      fen_after: fenAfter,
      ply,
      san: played.san,
      uci: request.move_uci,
      from: played.from,
      to: played.to,
      classification,
      centipawn_loss: cpLoss,
      win_pct_drop: winDrop,
      eval_before_cp: whiteBefore,
      eval_after_cp: whiteAfter,
      mate_before: pre.mate === null ? null : (sideToMove === 'white' ? pre.mate : -pre.mate),
      mate_after: post.mate === null ? null : (sideToMove === 'white' ? -post.mate : post.mate),
      best_move_uci: pre.bestMoveUci,
      best_move_san: firstSan,
      best_pv: sanPv(fenBefore, pre.pv, 8),
      is_best: isBest,
      legal_move_count: legalMoveCount,
      depth_before: pre.depth,
      depth_after: terminal ? null : post.depth,
      candidate_count: candidates.length,
      terminal, draw_claim_available,
      engine_provenance: adHocProvenance(engine.kind, 'white', request.depth, [
        { requested_multipv: 3, evaluation: { ...pre,candidates } },
        { requested_multipv: 3, evaluation: terminal ? null : {...post,candidates:afterCandidates} },
      ]),
    };
  })();

  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new VariationScoringError('engine_timeout')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    // Local Stockfish.quit owns bounded stop/kill/observed-exit handling;
    // rejections of outstanding work are consumed by Promise.race.
    try { await engine.quit(); } catch { /* preserve original error */ }
  }
}
