import type { AnalyzedMove } from '../../types';
import type { EvalSample } from './evalGraphModel';
import type { ReplayPosition } from './reviewGamePositions';

interface TimelineMove {
  ply: number;
  san: string;
  classification?: string;
}

/** Starting score and subsequent scores use the same exact before/after
 * trajectory admission. A missing score is not a fabricated 0.00. */
export function savedPositionScore(positions: readonly ReplayPosition[], analyzed: readonly AnalyzedMove[], ply: number): EvalSample | null {
  const index=ply===0?0:ply-1;
  const move=analyzed[index];
  if(!move||move.ply!==index+1||move.uci!==positions[index+1]?.uci||move.fen_before!==positions[index]?.fen||move.fen_after!==positions[index+1]?.fen)return null;
  const cp=ply===0?move.eval_before_cp:move.eval_after_cp;
  const mate=ply===0?move.mate_before:move.mate_after;
  return {ply,cp:typeof cp==='number'&&Number.isFinite(cp)?cp:null,mate:mate??null};
}

/** The saved PGN, not the number of evaluated moves, defines the full review.
 * Long or interrupted analyses can contain only a prefix of the real game.
 * Keep every legal move navigable, with genuinely missing scores left unknown.
 */
export function buildSavedReviewTimeline(
  positions: readonly ReplayPosition[],
  analyzed: readonly AnalyzedMove[] = [],
): { moves: TimelineMove[]; evals: EvalSample[] } {
  const moves: TimelineMove[] = [];
  const evals: EvalSample[] = [];
  const initial=savedPositionScore(positions,analyzed,0);
  if(initial?.cp!=null)evals.push(initial);
  for (let ply = 1; ply < positions.length; ply++) {
    const position = positions[ply]!;
    const match = analyzed[ply - 1];
    const scored = match?.ply === ply && match.uci === position.uci
      && match.fen_before === positions[ply - 1]?.fen && match.fen_after === position.fen;
    moves.push({
      ply,
      san: position.san ?? '',
      ...(scored ? { classification: match.classification } : {}),
    });
    evals.push({
      ply,
      cp: scored ? (match.eval_after_cp ?? null) : null,
      // Mate provenance has the same ply/uci requirements as the evaluation.
      ...(scored && match?.mate_after != null ? { mate: match.mate_after } : {}),
    });
  }
  return { moves, evals };
}
