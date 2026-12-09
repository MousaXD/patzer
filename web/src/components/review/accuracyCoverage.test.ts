import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import type { AnalyzedMove } from '../../types';
import { reviewAccuracyCoverage } from './accuracyCoverage';

describe('Review accuracy evidence coverage', () => {
  it('counts every eligible decision and distinguishes an unscored choice from zero eligible choices', () => {
    const board = new Chess();
    const moves = ['e4', 'e5', 'Nf3', 'Nc6'].map((san, index) => {
      const before=board.fen();
      const played=board.move(san);
      return {
        ply:index+1, san:played.san, uci:played.lan,
        fen_before:before, fen_after:board.fen(),
        classification:index===0?'book':index===2?'inaccuracy':'best',
        eval_before_cp:index===2?null:0, eval_after_cp:0,
        best_move_uci:played.lan, best_move_san:played.san, best_pv:[],
        centipawn_loss:0, mate_before:null, mate_after:null,
      } as AnalyzedMove;
    });
    expect(reviewAccuracyCoverage(moves,'white')).toMatchObject({
      plies:2, evaluated:1, eligible:1, available:false,
    });
    expect(reviewAccuracyCoverage(moves,'black')).toMatchObject({
      plies:2, evaluated:2, eligible:2, available:false,
    });
    expect(reviewAccuracyCoverage([moves[0]!],'white')).toMatchObject({
      plies:1, evaluated:1, eligible:0, available:false,
    });
  });
});
