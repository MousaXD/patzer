import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import type { AnalyzedMove } from '../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, number>) =>
      `${key}${options?.before == null ? '' : ` (${options.before}% → ${options.after}%)`}`,
  }),
}));
vi.mock('./CoachPanel', () => ({ default: () => null }));

import MoveExplanation, { moverWinPct, whiteWinPct } from './MoveExplanation';

const move: AnalyzedMove = {
  ply: 15, san: 'Bb3', uci: 'c4b3', classification: 'mistake',
  fen_before: new Chess().fen(), fen_after: '', centipawn_loss: 75,
  eval_before_cp: 125, eval_after_cp: -90, best_move_san: 'Bd5',
  best_move_uci: 'c4d5', best_pv: [],
};

const render = (sample: AnalyzedMove, userColor: 'white' | 'black' | null = 'white') => renderToStaticMarkup(createElement(MoveExplanation, {
  move: sample, userColor, coachConfigured: false, coachRequest: null,
}));

describe('Game Review win-chance source integrity', () => {
  it('offers an actionable best-move preview only when the parent verified a safe alternative', () => {
    expect(render(move)).not.toContain('data-review-show-best-move');
    // This fixture must use a real FEN and legal move: passing an onClick
    // callback alone cannot authenticate an invented move description.
    const game=new Chess();
    game.move('e4');
    const fen_before=game.fen();
    game.move('e5');
    const legalMove={ ...move, ply:2, san:'e5', uci:'e7e5', fen_before, fen_after:game.fen(),
      best_move_uci:'c7c5', best_move_san:'c5', best_pv:['c5','Nf3'] };
    const withPreview = renderToStaticMarkup(createElement(MoveExplanation, {
      move:legalMove, userColor:'white', coachConfigured:false, coachRequest:null,
      onShowBestMove:() => {},
    }));
    expect(withPreview).toContain('data-review-show-best-move');
    expect(withPreview).toContain('review.why.showBestOnBoard');
    const sameMove = renderToStaticMarkup(createElement(MoveExplanation, {
      move: { ...legalMove, best_move_uci:'e7e5', best_move_san:'e5' }, userColor:'white',
      coachConfigured:false, coachRequest:null, onShowBestMove:()=>{},
    }));
    expect(sameMove).not.toContain('data-review-show-best-move');
    const fabricated = renderToStaticMarkup(createElement(MoveExplanation, {
      move: { ...legalMove, best_move_san:'Qh5', best_pv:['Qh5'] }, userColor:'white',
      coachConfigured:false, coachRequest:null, onShowBestMove:()=>{},
    }));
    expect(fabricated).not.toContain('data-review-show-best-move');
    expect(fabricated).not.toContain('Qh5');
  });
  it('shows a compact truthful coaching-unavailable note without a nested empty coach card', () => {
    const html=render(move);
    expect(html).toContain('data-review-coach-unavailable');
    expect(html).toContain('review.why.coachUnavailable');
    expect(html).not.toContain('review.why.coachSays');
    expect(html).not.toContain('coach.notConfigured');
  });

  it('keeps the configured AI coaching surface and suppresses the unavailable note', () => {
    const html=renderToStaticMarkup(createElement(MoveExplanation, {
      move, userColor:'white', coachConfigured:true, coachRequest:null,
    }));
    expect(html).toContain('review.why.coachSays');
    expect(html).not.toContain('data-review-coach-unavailable');
  });

  it('keeps real numerical evaluations and the existing point-of-view formula', () => {
    expect(whiteWinPct(0)).toBeCloseTo(50);
    expect(whiteWinPct(9000)).toBe(100);
    expect(whiteWinPct(-9000)).toBe(0);
    const white = moverWinPct(move);
    expect(white).not.toBeNull();
    expect(white!.drop).toBe(Math.max(0, white!.before - white!.after));
    const game = new Chess();
    game.move('e4');
    const black = moverWinPct({ fen_before: game.fen(), eval_before_cp: 100, eval_after_cp: -100 });
    expect(black!.before).toBeLessThan(black!.after);
    expect(render(move)).toContain('review.why.mistake');
  });

  it.each([
    { eval_before_cp: null, eval_after_cp: 75 },
    { eval_before_cp: 75, eval_after_cp: null },
    { eval_before_cp: null, eval_after_cp: null },
    { eval_before_cp: Number.NaN, eval_after_cp: 75 },
  ])('never substitutes 50% for an absent/nonfinite score: %j', (scores) => {
    const incomplete = { ...move, ...scores };
    expect(moverWinPct(incomplete)).toBeNull();
    const html = render(incomplete);
    expect(html).toContain('review.why.evaluationUnavailable');
    expect(html).not.toContain('review.why.mistake');
    expect(html).not.toContain('review.why.winChance');
    expect(html).not.toContain('50%');
    expect(html).not.toContain('NaN');
  });

  it.each(['book', 'best', 'forced'] as const)('retains evidence-independent %s explanations', (classification) => {
    const html = render({ ...move, classification, eval_before_cp: null, eval_after_cp: null });
    expect(html).toContain(`review.why.${classification}`);
    expect(html).not.toContain('review.why.evaluationUnavailable');
    expect(html).not.toContain('review.why.winChance');
  });

  it('uses the real mover and fullmove number for Black-first FEN games', () => {
    const blackFirst = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 12';
    const first = { ...move, ply: 1, san: 'e5', fen_before: blackFirst, eval_before_cp: 100, eval_after_cp: -100 };
    const black = moverWinPct(first);
    expect(black!.before).toBeLessThan(black!.after);
    const html = render(first, null);
    expect(html).toContain('12…e5');
    expect(html).toContain('review.why.blackMove');
    expect(html).not.toContain('review.why.whiteMove');
    const board = new Chess(blackFirst);
    board.move('e5');
    const second = render({ ...first, ply: 2, san: 'e4', fen_before: board.fen() }, null);
    expect(second).toContain('13.e4');
    expect(second).toContain('review.why.whiteMove');
  });

  it('does not infer actor or mover win chance from a corrupt pre-move FEN', () => {
    const sample = { ...move, fen_before: 'invalid' };
    expect(moverWinPct(sample)).toBeNull();
    const html = render(sample);
    expect(html).toContain('review.why.evaluationUnavailable');
    expect(html).not.toContain('review.why.yourMove');
    expect(html).not.toContain('review.why.opponentMove');
  });
});
