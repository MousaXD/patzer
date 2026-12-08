import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AnalyzedMove } from '../types';
import { Chess } from 'chess.js';
import GameReportCard, { countByCls } from './GameReportCard';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, string | number>) => key === 'review.pickCountLabel'
      ? `${vars?.side}/${vars?.classification}/${vars?.count}` : key,
  }),
}));

function samplesFor(blackFirst = false): AnalyzedMove[] {
  const board = new Chess();
  if (blackFirst) board.move('e4');
  return (blackFirst ? ['e5', 'Nf3', 'Nc6'] : ['e4', 'e5', 'Nf3']).map((san, index) => {
    const fen_before = board.fen();
    board.move(san);
    return { ply: index + 1, classification: index === 1 ? 'blunder' : 'mistake', fen_before, eval_before_cp:0,eval_after_cp:0 };
  }) as AnalyzedMove[];
}
const samples = samplesFor();

describe('Game Review classification counts from FEN starts', () => {
  it('gives count buttons a classification- and side-specific accessible name', () => {
    const markup = renderToStaticMarkup(createElement(GameReportCard, {
      whiteName: 'White', blackName: 'Black', accuracyW: 80, accuracyB: 70,
      eloW: null, eloB: null, perfW: null, perfB: null,
      moves: samples, onPick: () => {},
    }));
    expect(markup).toContain('aria-label="review.black/classification.blunder/1"');
    expect(markup).toContain('aria-label="review.white/classification.mistake/2"');
    expect(markup).toContain('h-11 w-11');
    expect(markup).toContain('min-h-11');
    expect(markup).not.toContain('title="Show these moves"');
  });
  it('counts normal White-first game moves by their actual side', () => {
    expect(countByCls(samples, 'white').mistake).toBe(2);
    expect(countByCls(samples, 'white').blunder).toBe(0);
    expect(countByCls(samples, 'black').blunder).toBe(1);
  });

  it('counts Black-first moves without reassigning the player', () => {
    const blackFirst = samplesFor(true);
    expect(countByCls(blackFirst, 'black').mistake).toBe(2);
    expect(countByCls(blackFirst, 'black').blunder).toBe(0);
    expect(countByCls(blackFirst, 'white').blunder).toBe(1);
    const invalid = [{ ...samples[0]!, fen_before: 'invalid' }];
    expect(countByCls(invalid, 'white').mistake).toBe(0);
    expect(countByCls(invalid, 'black').mistake).toBe(0);
  });

  it('shows unavailable accuracy for book-only or absent-side evidence, not a synthetic perfect score',()=>{
    const moves=samples.slice(0,1).map(m=>({...m,classification:'book' as const}));
    const markup=renderToStaticMarkup(createElement(GameReportCard,{whiteName:'White',blackName:'Black',
      accuracyW:100,accuracyB:100,eloW:1500,eloB:1500,perfW:1500,perfB:1500,moves}));
    expect(markup).not.toContain('Accuracy 100%');expect(markup).not.toContain('1500');
    expect(markup.match(/Accuracy —%/g)).toHaveLength(2);
  });
  it('labels both phase scores explicitly without a known player color', () => {
    const markup = renderToStaticMarkup(createElement(GameReportCard, {
      whiteName: 'White', blackName: 'Black', accuracyW: 80, accuracyB: 70,
      eloW: null, eloB: null, perfW: null, perfB: null,
      moves: samples, userColor: null,
      phaseSplit: { opening: { from_ply: 1, to_ply: 4, accuracy_white: 81, accuracy_black: 72, acpl_white: 0, acpl_black: 0 }, middlegame: null, endgame: null },
    }));
    expect(markup).toContain('review.sideShort.white: 81.0%');
    expect(markup).toContain('review.sideShort.black: 72.0%');
    expect(markup).not.toContain('vs 72.0%');
    expect(markup).not.toContain('border-l-4 border-gold-500');
  });
});
