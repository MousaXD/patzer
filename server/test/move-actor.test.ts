import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import { extractKeyMoments } from '../src/chess/keyMoments.js';
import { isPuzzleMove } from '../src/chess/gamePuzzles.js';
import type { AnalyzedMove } from '../src/types.js';

function fixture(turn: 'w' | 'b', ply: number): AnalyzedMove {
  const chess = new Chess(`rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR ${turn} KQkq - 0 42`);
  const fen_before = chess.fen();
  const move = chess.move(turn === 'w' ? 'e4' : 'e5');
  return {
    ply, fen_before, fen_after: chess.fen(), san: move.san, uci: move.lan,
    eval_before_cp: 0, eval_after_cp: turn === 'w' ? -300 : 300,
    mate_before: null, mate_after: null, best_move_uci: turn === 'w' ? 'd2d4' : 'd7d5',
    best_move_san: turn === 'w' ? 'd4' : 'd5', best_pv: [], centipawn_loss: 300,
    classification: 'blunder',
  };
}

describe('recorded move actor', () => {
  it.each([
    ['w', 1, 'white'], ['b', 2, 'black'],
    ['b', 1, 'black'], ['w', 2, 'white'],
  ] as const)('uses FEN turn %s at ply %i', (turn, ply, color) => {
    const move = fixture(turn, ply);
    expect(extractKeyMoments([move])).toMatchObject([{ ply, side: color }]);
    expect(isPuzzleMove(move, color)).toBe(true);
    expect(isPuzzleMove(move, color === 'white' ? 'black' : 'white')).toBe(false);
  });

  it('does not fabricate a key-moment swing for missing evaluations', () => {
    expect(extractKeyMoments([{ ...fixture('b', 1), eval_before_cp:null }])).toEqual([]);
    expect(extractKeyMoments([{ ...fixture('w', 2), eval_after_cp:null }])).toEqual([]);
  });

  it('does not infer an actor for malformed FEN', () => {
    const move = { ...fixture('b', 1), fen_before: 'invalid b' };
    expect(extractKeyMoments([move])).toEqual([]);
    expect(isPuzzleMove(move, 'white')).toBe(false);
    expect(isPuzzleMove(move, 'black')).toBe(false);
  });
});
