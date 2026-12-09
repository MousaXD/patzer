import { Chess } from 'chess.js';
import { describe, expect, it, vi } from 'vitest';
import { buildNeutralGameReview } from '../src/coach/neutralReview.js';
import type { AnalysisResult, AnalyzedMove } from '../src/types.js';

const blackFirst = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 12';
function sample(): AnalysisResult {
  const replay = new Chess(blackFirst);
  const moves: AnalyzedMove[] = ['e5','e4','Nc6','Nf3'].map((san,i) => {
    const before=replay.fen();
    const played=replay.move(san);
    return {
      ply:i+1, san:played.san, uci:played.lan,
      fen_before:before, fen_after:replay.fen(),
      classification:i===0?'mistake':'best',
      centipawn_loss:i===0?200:0,
      eval_before_cp:0, eval_after_cp:0, mate_before:null, mate_after:null,
      best_move_uci:i===0?'d7d5':played.lan,
      best_move_san:i===0?'d5':played.san,
      best_pv:i===0?['d5']:[played.san],
    };
  });
  return {
    depth:8, moves, accuracy_white:91, accuracy_black:73,
    estimated_elo_white:null, estimated_elo_black:null,
    performance_white:null, performance_black:null,
    opening_eco:null, opening_name:null,
    key_moments:[{
      ply:1, side:'black', san:'e5', fen_before:blackFirst,
      classification:'mistake', cp_loss:200, win_pct_delta:0,
      best_san:'d5', best_pv:['d5'],
    }],
    phase_split:{ opening:{ from_ply:1,to_ply:4,accuracy_white:91,accuracy_black:73,acpl_white:0,acpl_black:0 },
      middlegame:null,endgame:null },
  };
}

describe('neutral saved Review (unknown player color)', () => {
  it('uses actual Black-first FEN actors, preserves verified side scores and never invents personal coaching', async () => {
    const onProgress=vi.fn();
    const result=await buildNeutralGameReview({analysis:sample(),language:'en',audience:'beginner',onProgress});
    expect(result).toMatchObject({generation_mode:'local',perspective:'neutral',language:'en'});
    expect(result.summary).toContain('Player side is not identified');
    expect(result.summary).toContain('White: 91.0%');
    expect(result.summary).toContain('Black: 73.0%');
    expect(result.summary).toContain('Opening (plies 1–4)');
    expect(result.summary).not.toMatch(/\b(your|you|opponent)\b/i);
    expect(result.key_moments[0]).toMatchObject({side:'black',by_user:null,title:'Black: e5'});
    expect(result.key_moments[0]!.prose).toContain('Played: Black e5');
    expect(result.key_moments[0]!.prose).toContain('Player side is not identified');
    expect(result.phases).toEqual({opening:null,middlegame:null,endgame:null});
    expect(onProgress).toHaveBeenCalledTimes(4);
    expect(onProgress.mock.calls.at(-1)?.[0]).toMatchObject({step:'summary',done:4,total:4});
  });

  it('keeps scores absent for sides without eligible choices and honors cancellation', async () => {
    const analysis=sample();
    analysis.moves[1]!.classification='book';
    analysis.moves[3]!.classification='book';
    const result=await buildNeutralGameReview({analysis,language:'en',audience:'intermediate'});
    expect(result.summary).toContain('White: accuracy unavailable across 0 eligible decisions.');
    expect(result.summary).toContain('Black: 73.0% across 2 eligible decisions.');
    const controller=new AbortController();
    controller.abort();
    await expect(buildNeutralGameReview({analysis,language:'en',audience:'beginner',signal:controller.signal}))
      .rejects.toMatchObject({name:'AbortError'});
  });
});
