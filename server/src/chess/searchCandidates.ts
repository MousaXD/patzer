import type { Chess } from 'chess.js';
import type { EngineMultiEval } from './stockfish.js';
import { validRawScore } from './engineScore.js';
import { normalizeEval } from './classifier.js';

/** Accept only contiguous distinct legal root ranks with coherent scores.
 * Missing or malformed alternatives never manufacture a candidate gap. */
export function rankedLegalCandidates(e: EngineMultiEval, board: Chess, limit: number) {
  const ranked: EngineMultiEval['candidates'] = [];
  let previous=Infinity;
  const seen = new Set<string>();
  const legal = new Set(board.moves({verbose:true}).map(m=>m.lan));
  for (let rank=1;rank<=limit;rank++) {
    const candidates=e.candidates.filter(c=>c.multipv===rank);
    if(candidates.length!==1) break;
    const candidate=candidates[0]!;
    const uci=candidate.pv[0];
    if(!uci || !legal.has(uci) || seen.has(uci) || !validRawScore(candidate)) break;
    if(rank===1 && (uci!==e.bestMoveUci || candidate.cp!==e.cp || candidate.mate!==e.mate)) break;
    const score=normalizeEval(candidate.cp,candidate.mate,'w');
    if(score>previous)break;
    previous=score;seen.add(uci);ranked.push(candidate);
  }
  return ranked;
}
