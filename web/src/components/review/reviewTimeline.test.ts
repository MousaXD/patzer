import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import type { AnalyzedMove } from '../../types';
import { parseReviewGamePositions } from './reviewGamePositions';
import { buildSavedReviewTimeline, savedPositionScore } from './reviewTimeline';

function replay(sans: string[], fen?: string) {
  const chess = new Chess(fen);
  for (const san of sans) chess.move(san);
  const positions = parseReviewGamePositions(chess.pgn());
  if (!positions) throw new Error('Invalid test fixture');
  return positions;
}

function scored(positions: ReturnType<typeof replay>, ply: number, uci: string, cp: number | null, classification = 'good') {
  return { ply, uci, eval_after_cp: cp, classification, fen_before: positions[ply - 1]?.fen, fen_after: positions[ply]?.fen } as AnalyzedMove;
}

describe('saved game timeline with partial engine coverage', () => {
  it('uses the exact first-before score for the initial position including Black-first setups', () => {
    const positions=replay(['e5','e4'],'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 12');
    const move={...scored(positions,1,'e7e5',-20),eval_before_cp:-83,mate_before:null};
    expect(savedPositionScore(positions,[move],0)).toEqual({ply:0,cp:-83,mate:null});
    expect(buildSavedReviewTimeline(positions,[move]).evals[0]).toEqual({ply:0,cp:-83,mate:null});
    expect(savedPositionScore(positions,[{...move,fen_after:positions[0]!.fen}],0)).toBeNull();
    expect(savedPositionScore(positions,[{...move,eval_before_cp:null}],0)?.cp).toBeNull();
  });
  it('keeps the complete PGN navigable when only its opening was scored', () => {
    const positions = replay(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6']);
    const timeline = buildSavedReviewTimeline(positions, [
      scored(positions, 1, 'e2e4', 25, 'book'),
      scored(positions, 2, 'e7e5', 18, 'best'),
    ]);
    expect(timeline.moves.map((move) => move.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6']);
    expect(timeline.moves.map((move) => move.ply)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(timeline.moves.map((move) => move.classification)).toEqual([
      'book', 'best', undefined, undefined, undefined, undefined,
    ]);
    expect(timeline.evals.map((sample) => sample.cp)).toEqual([25, 18, null, null, null, null]);
  });

  it('never attaches an unrelated engine score to a legal saved move', () => {
    const positions = replay(['e4', 'e5', 'Nf3']);
    const timeline = buildSavedReviewTimeline(positions, [
      scored(positions, 1, 'd2d4', 830, 'blunder'), scored(positions, 2, 'e7e5', 10),
    ]);
    expect(timeline.moves[0]?.classification).toBeUndefined();
    expect(timeline.evals[0]?.cp).toBeNull();
    expect(timeline.moves[1]?.classification).toBe('good');
    expect(timeline.evals[1]?.cp).toBe(10);
  });

  it('rejects an identical UCI from a different starting or resulting FEN', () => {
    const positions = replay(['e4']);
    const another = replay(['e4'], 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 12');
    const old = scored(another, 1, 'e2e4', 990, 'brilliant');
    for (const move of [old, { ...old, fen_before: positions[0]!.fen }, { ...old, fen_after: positions[1]!.fen }]) {
      const timeline = buildSavedReviewTimeline(positions, [move]);
      expect(timeline.moves[0]?.classification).toBeUndefined();
      expect(timeline.evals[0]?.cp).toBeNull();
    }
  });

  it('keeps Black-first PGNs and games with no engine analysis intact', () => {
    const positions = replay(['Kh2', 'Kb2'], '8/8/8/8/8/8/8/K6k b - - 0 12');
    expect(buildSavedReviewTimeline(positions)).toEqual({
      moves: [{ ply: 1, san: 'Kh2' }, { ply: 2, san: 'Kb2' }],
      evals: [{ ply: 1, cp: null }, { ply: 2, cp: null }],
    });
  });

  it('passes mate provenance only from a matching PGN move, not stale engine rows', () => {
    const positions = replay(['e4', 'e5', 'Nf3']);
    const cached = [
      { ...scored(positions, 1, 'e2e4', 9970), mate_after: 3 },
      { ...scored(positions, 2, 'd7d5', -9980), mate_after: -2 },
      { ...scored(positions, 3, 'g1f3', 9980), mate_after: null },
    ];
    const timeline = buildSavedReviewTimeline(positions, cached);
    expect(timeline.evals[0]).toMatchObject({ ply: 1, cp: 9970, mate: 3 });
    expect(timeline.evals[1]).toEqual({ ply: 2, cp: null });
    expect(timeline.evals[2]).toEqual({ ply: 3, cp: 9980 });
  });
});
