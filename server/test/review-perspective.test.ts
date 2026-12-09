import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import type { AnalysisResult, AnalyzedMove, Classification, KeyMomentSummary } from '../src/types.js';

// The written Game Review must know whose move it is talking about. Before
// v4 every key moment was described to the player as "you played …", so an
// opponent's blunder read as the player's own; and the summary got nothing
// but accuracy numbers, so it could only repeat them. These tests pin what
// the model now gets.

const dir = mkdtempSync(join(tmpdir(), 'patzer-review-'));
process.env.DB_PATH = join(dir, 'review.db');

type Review = typeof import('../src/coach/review.js');
let review: Review;
let restoreEngine: () => void;

// 1.e4 e5 2.Qh5 Nc6 3.Bc4 Nf6?? 4.Qxf7# — the player is White.
const SAN = ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7#'];
const CLS: Classification[] = ['book', 'book', 'inaccuracy', 'book', 'good', 'blunder', 'best'];
const EVAL: [number, number][] = [[20, 30], [30, 30], [30, -20], [-20, -20], [-20, 0], [0, 10000], [10000, 10000]];
const BEST: (string | null)[] = [null, null, 'Nf3', null, null, 'g6', null];

function buildMoves(): AnalyzedMove[] {
  const c = new Chess();
  return SAN.map((san, i) => {
    const fen_before = c.fen();
    const m = c.move(san);
    return {
      ply: i + 1, san, uci: m.from + m.to, fen_before, fen_after: c.fen(),
      eval_before_cp: EVAL[i]![0], eval_after_cp: EVAL[i]![1], mate_before: null, mate_after: null,
      best_move_uci: null, best_move_san: BEST[i] ?? san, best_pv: BEST[i] ? [BEST[i]!] : [],
      centipawn_loss: CLS[i] === 'blunder' ? 1000 : CLS[i] === 'inaccuracy' ? 50 : 0, classification: CLS[i]!,
    };
  });
}

function analysisOf(moves: AnalyzedMove[]): AnalysisResult {
  return {
    depth: 16, moves, accuracy_white: 91.7, accuracy_black: 40.2,
    estimated_elo_white: 1500, estimated_elo_black: 600, performance_white: null, performance_black: null,
    opening_eco: 'C20', opening_name: "King's Pawn Game: Wayward Queen Attack",
    key_moments: [], phase_split: null,
  };
}

const momentOf = (m: AnalyzedMove): KeyMomentSummary => ({
  ply: m.ply, side: m.ply % 2 === 1 ? 'white' : 'black', san: m.san, fen_before: m.fen_before,
  classification: m.classification, cp_loss: m.centipawn_loss, win_pct_delta: 50, best_san: m.best_move_san, best_pv: m.best_pv,
});

beforeAll(async () => {
  review = await import('../src/coach/review.js');
  // No Stockfish in tests: the coach's engine answers nothing and the facts
  // come from chess.js alone.
  const coaching = await import('../src/coach/coaching.js');
  const prev = coaching.setCoachEngine(async () => null);
  restoreEngine = () => coaching.setCoachEngine(prev);
});

afterAll(() => {
  restoreEngine?.();
  rmSync(dir, { recursive: true, force: true });
});

describe('Game Review: whose move', () => {
  it("describes the opponent's blunder as the opponent's, with how the player answered it", async () => {
    const moves = buildMoves();
    const facts = await review.keyMomentFacts(momentOf(moves[5]!), moves, 'white', 'en', 'intermediate');
    expect(facts.moment.who_moved).toBe('the opponent');
    expect(facts.moment.takeaway).toBeNull();
    // White's reply was the mate — the player took the chance.
    expect(facts.moment.your_answer?.verdict).toMatch(/top choice/);
    // "your pieces" are the player's (White's) even on Black's move.
    expect(facts.moment.your_pieces).toEqual(expect.arrayContaining([expect.stringMatching(/queen/)]));
    // Win chances are the mover's: Black's collapses after the blunder.
    expect(facts.moment.win_pct_after).toBeLessThan(10);
  });

  it("describes the player's own move as theirs", async () => {
    const moves = buildMoves();
    const facts = await review.keyMomentFacts(momentOf(moves[2]!), moves, 'white', 'bg', 'intermediate');
    expect(facts.moment.who_moved).toBe('ти');
    expect(facts.moment).not.toHaveProperty('your_answer');
  });

  it('gives the summary the story of the game, not just numbers', () => {
    const moves = buildMoves();
    const pgn = '[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0';
    const { facts } = review.summaryFacts(analysisOf(moves), pgn, 'white', 'en', 'intermediate');
    expect(facts.result).toBe('you won');
    expect(facts.turning_point).toMatchObject({ move_number: 3, by: 'the opponent' });
    expect(facts.opponent_gifts).toHaveLength(1);
    expect(facts.opponent_gifts[0]!.your_answer).toMatchObject({ by: 'you', move_number: 4 });
    // The player's own costly moves only — the opponent's blunder is not among them.
    expect(facts.your_costliest_moves.every((m) => m.by === 'you')).toBe(true);
  });

  it('reads the result from the player’s side', () => {
    const moves = buildMoves();
    const { facts } = review.summaryFacts(analysisOf(moves), '[Result "1-0"]', 'black', 'bg', 'intermediate');
    expect(facts.result).toBe('ти загуби');
  });

  it('does not fabricate a 50% win chance or turning point from missing evaluations', async () => {
    const moves = buildMoves();
    const blackMistake = { ...moves[5]!, eval_before_cp: null, eval_after_cp: null };
    const incomplete = moves.map((m) => ({ ...m, eval_before_cp: null, eval_after_cp: null }));
    const facts = await review.keyMomentFacts(momentOf(blackMistake), incomplete, 'white', 'en', 'beginner');
    expect(facts.moment.win_pct_before).toBeNull();
    expect(facts.moment.win_pct_after).toBeNull();
    const { facts: summary } = review.summaryFacts(analysisOf(incomplete), '[Result "1-0"]', 'white', 'en', 'beginner');
    expect(summary.turning_point).toBeNull();
    expect(summary.your_costliest_moves).toEqual([]);
    expect(summary.opponent_gifts).toEqual([]);
  });

  it('attributes Black-first custom-FEN moves using board turn, not odd/even ply', async () => {
    const c = new Chess();
    c.move('e4');
    const fen = c.fen(); // Black is to move
    c.move('e5');
    const blackFirst = {
      ...buildMoves()[1]!, ply: 1, san: 'e5', fen_before: fen,
      fen_after: c.fen(), classification: 'mistake' as Classification,
      eval_before_cp: 20, eval_after_cp: 120,
    };
    const { facts } = review.summaryFacts(analysisOf([blackFirst]), '', 'white', 'en', 'beginner');
    expect(facts.turning_point).toMatchObject({ by: 'the opponent' });
    expect(facts.your_costliest_moves).toEqual([]);
    expect(facts.opponent_gifts).toHaveLength(1);
    const player = await review.keyMomentFacts({ ...momentOf(blackFirst), side: 'black' }, [blackFirst], 'white', 'en', 'beginner');
    expect(player.moment.who_moved).toBe('the opponent');
    expect(player.moment.win_pct_after).toBeLessThan(player.moment.win_pct_before!);
  });

  it('uses absolute FEN move numbers and leaves malformed actors unknown', async () => {
    const board = new Chess('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 42');
    const before=board.fen(); board.move('e5');
    const m={...buildMoves()[1]!,ply:1,fen_before:before,fen_after:board.fen(),classification:'blunder' as const,eval_before_cp:0,eval_after_cp:500};
    const summary=review.summaryFacts(analysisOf([m]),'*','black','en','beginner');
    expect(summary.facts.turning_point).toMatchObject({move_number:42,by:'you'});
    const moment={...momentOf(m),side:'black' as const};
    expect((await review.keyMomentFacts(moment,[m],'black','en','beginner')).moment).toMatchObject({move_number:42,who_moved:'you'});
    const invalid={...m,fen_before:'invalid'};
    expect(review.summaryFacts(analysisOf([invalid]),'*','black','en','beginner').facts.turning_point).toBeNull();
  });

  it('generates a usable review with no LLM configured and without model calls', async () => {
    const moves = buildMoves();
    const progress: string[] = [];
    const result = await review.buildGameReview({
      pgn: '[Result "1-0"]', analysis: {
        ...analysisOf(moves), key_moments: [momentOf(moves[5]!)],
        phase_split: { opening: { from_ply: 1, to_ply: 7, accuracy_white: 91, accuracy_black: 40, acpl_white: 10, acpl_black: 100 }, middlegame: null, endgame: null },
      },
      language: 'de', audience: 'beginner', userColor: 'white', llmEnabled: false,
      onProgress: (p) => progress.push(p.step),
    });
    expect(result.summary.length).toBeGreaterThan(10);
    expect(result.phases.opening?.prose).toMatch(/Eröffnung/);
    expect(result.key_moments[0]).toMatchObject({ by_user: false });
    expect(result.key_moments[0]?.prose.length).toBeGreaterThan(10);
    expect(progress).toEqual(['opening', 'phase:opening', 'moment', 'summary']);
  });

  it('does not present all-book or absent-side accuracy as measured',async()=>{
    const moves=buildMoves().slice(0,2).map(m=>({...m,classification:'book' as const}));
    const a={...analysisOf(moves),phase_split:{opening:{from_ply:1,to_ply:2,accuracy_white:100,accuracy_black:100,acpl_white:0,acpl_black:0},middlegame:null,endgame:null}};
    const facts=review.summaryFacts(a,'*','white','en','beginner').facts;
    expect(facts).toMatchObject({your_accuracy:null,opponent_accuracy:null,estimated_elo:null,weakest_phase:null});
    const report=await review.buildGameReview({pgn:'*',analysis:a,userColor:'white',language:'en',audience:'beginner',llmEnabled:false});
    expect(report.summary).toBe('No measured accuracy is available for this game.');
    expect(report.phases.opening).toBeNull();
    expect(review.summaryFacts(analysisOf([buildMoves()[5]!]),'*','white','en','beginner').facts).toMatchObject({your_accuracy:null,opponent_accuracy:40.2});
  });
  it('stops immediately when a streamed review is canceled, before summary/cache data exists', async () => {
    const controller = new AbortController();
    const observed: string[] = [];
    await expect(review.buildGameReview({
      pgn: '[Result "1-0"]',
      analysis: analysisOf(buildMoves()), language: 'en', audience: 'beginner',
      userColor: 'white', llmEnabled: false, signal: controller.signal,
      onProgress: ({ step }) => { observed.push(step); controller.abort(); },
    })).rejects.toThrow();
    expect(observed).toEqual(['opening']);
  });

  it('does not reuse a PR #17-tagged v9 AI report beside re-scored v10 analysis', () => {
    expect(review.reviewCacheKey({ language: 'en', audience: 'beginner' })).not.toBe('6|en|beginner');
    expect(review.reviewCacheKey({ language: 'en', audience: 'beginner' })).not.toBe('7|en|beginner');
    expect(review.reviewCacheKey({ language: 'en', audience: 'beginner' })).not.toBe('8|en|beginner');
    expect(review.isMarkedReviewScoringStale({ version: review.REVIEW_PROSE_VERSION, accuracy_model_version: 9 }, 10)).toBe(true);
    expect(review.isMarkedReviewScoringStale({ version: review.REVIEW_PROSE_VERSION, accuracy_model_version: 10 }, 10)).toBe(false);
    expect(review.isMarkedReviewScoringStale({ version: review.REVIEW_PROSE_VERSION }, 10)).toBe(false);
    expect(review.isMarkedReviewScoringStale({ version: review.REVIEW_PROSE_VERSION, accuracy_model_version: '9' }, 10)).toBe(true);
  });

  it('fails closed on fabricated mate and quantified mate claims', () => {
    const moves = buildMoves();
    const moment = momentOf(moves[2]!); // 2.Qh5: no mate in the next move
    expect(review.unsupportedMateClaim('You forced checkmate by playing Qh5.', moment, moves)).toBe(true);
    expect(review.unsupportedMateClaim('You have mate in 2.', moment, moves)).toBe(true);
    expect(review.unsupportedMateClaim('Look for checks before moving.', moment, moves)).toBe(false);
    const real = momentOf(moves[5]!); // 3...Nf6?? 4.Qxf7# is actually legal
    expect(review.unsupportedMateClaim('White replies with checkmate.', real, moves)).toBe(false);
    expect(review.unsupportedMateClaim('White has a forced mate in 2.', real, moves)).toBe(true);
    expect(review.unsupportedMateClaim('Das ist Schachmatt.', moment, moves)).toBe(true);
    expect(review.unsupportedMateClaim('Это мат.', moment, moves)).toBe(true);
  });
});
