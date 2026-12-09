import type { AnalyzedMove } from '../../types';
import { moveActorFromFen } from './moveHistoryModel';

export function reviewAccuracyCoverage(moves: readonly AnalyzedMove[], side:'white'|'black') {
  const actors=moves.map(m=>moveActorFromFen(m.fen_before));
  const own=moves.filter((_,i)=>actors[i]===side);
  const evaluated=own.filter(m=>Number.isFinite(m.eval_before_cp)&&Number.isFinite(m.eval_after_cp));
  // A missed engine evaluation still belongs in the denominator of
  // decisions made; availability separately requires complete coverage.
  const eligible=own.filter(m=>m.classification!=='book'&&m.classification!=='forced').length;
  return {plies:own.length,evaluated:evaluated.length,eligible,
    available:eligible>0&&actors.every(Boolean)&&moves.every(m=>Number.isFinite(m.eval_before_cp)&&Number.isFinite(m.eval_after_cp))};
}
