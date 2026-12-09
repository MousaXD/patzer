import { Chess } from 'chess.js';
import type Database from 'better-sqlite3';
import { SCORING_VERSION, classifyByWpDrop, cpLossForPly, cpToWinPct, refineClassification, winDropForPly } from '../../src/chess/classifier.js';
import { recalculateAnalysisFromMoves } from '../../src/chess/accuracyBackfill.js';
import { loadAnalysisGameSource, persistAnalysisIfFresh } from '../../src/chess/analysisSource.js';
import type { AnalysisResult, AnalyzedMove, PhaseSplit } from '../../src/types.js';

/** Synthetic numerical scores on a complete, legal replay. No claimed
 * engine provenance. The actual classifier and persistence admission gate
 * are used; arbitrary partial rows must be explicit negative fixtures. */
export function fixtureAnalysis(pgn: string, opts: { scores?: number[]; best?: Record<number,string>; pv?: Record<number,string[]>; book?: number[]; phases?: PhaseSplit } = {}): AnalysisResult {
  const board = new Chess();
  board.loadPgn(pgn,{strict:false});
  const moves: AnalyzedMove[] = board.history({verbose:true}).map((m,i)=>{
    const ply=i+1, sign=m.color==='w'?1:-1;
    const before=opts.scores?.[i]??0, after=opts.scores?.[i+1]??0;
    const loss=cpLossForPly(sign*before,sign*after);
    const position=new Chess(m.before);
    const chosen=opts.best?.[ply];
    const best=chosen ? new Chess(m.before).move(chosen) : null;
    const bestUci=best?.lan??null;
    const isBest=bestUci===m.lan;
    const classification=refineClassification({
      base:classifyByWpDrop(winDropForPly(sign*before,sign*after,cpToWinPct(sign*before),cpToWinPct(sign*after)),loss,isBest),
      isBest,cpLoss:loss,fenBefore:m.before,fenAfter:m.after,sideToMove:m.color==='w'?'white':'black',
      playerEvalBeforeCp:sign*before,playerEvalAfterCp:sign*after,ply,legalMoveCount:position.moves().length,
      candidatePlayerCps:[],inBook:opts.book?.includes(ply)??false,
    });
    return {ply,san:m.san,uci:m.lan,fen_before:m.before,fen_after:m.after,eval_before_cp:before,eval_after_cp:after,
      mate_before:null,mate_after:null,best_move_uci:bestUci,best_move_san:best?.san??null,best_pv:opts.pv?.[ply]??(best?[best.san]:[]),
      centipawn_loss:loss,classification};
  });
  const summary=recalculateAnalysisFromMoves(moves,{userColor:null,result:null,opponentRating:null},opts.phases??null);
  return {depth:8,moves,accuracy_white:summary.accuracyWhite,accuracy_black:summary.accuracyBlack,
    estimated_elo_white:summary.estimatedEloWhite,estimated_elo_black:summary.estimatedEloBlack,
    performance_white:summary.performanceWhite,performance_black:summary.performanceBlack,
    opening_eco:null,opening_name:null,key_moments:[],phase_split:summary.phaseSplit};
}
export function saveFixtureAnalysis(db: Database.Database,id:number,opts: Parameters<typeof fixtureAnalysis>[1] = {}) {
  const source=loadAnalysisGameSource(db,id);
  if(!source) throw Error('fixture game missing');
  const result=fixtureAnalysis(source.pgn,opts);
  if(!persistAnalysisIfFresh(db,id,result,source,SCORING_VERSION)) throw Error('fixture analysis rejected');
  return result;
}
