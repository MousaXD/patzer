// Shared browser fixture is plain ESM; keep this regression under the
// application's Vitest include pattern (web/src/**/*.test.ts).
import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { analysisSourceHash, admitStoredAnalysis } from '../../../../server/src/chess/analysisSource';
import { validateAnalysisPayload } from '../../../../server/src/chess/analysisEvidence';
import { SCORING_VERSION, classifyByWpDrop, cpLossForPly, cpToWinPct, refineClassification,
  winDropForPly, normalizeEval } from '../../../../server/src/chess/classifier';
import { recalculateAnalysisFromMoves } from '../../../../server/src/chess/accuracyBackfill';
import { parseReviewGamePositions } from './reviewGamePositions';
import { practiceCandidates } from './practiceCandidates';
// @ts-expect-error Fixture ESM is imported directly by the browser runner too.
import { syntheticPracticeAnalysis, standardPracticeScores, standardPracticeAlternatives } from '../../../tests/review-practice.fixture.mjs';
import type { AnalysisResult } from '../../../../server/src/types';

const scoring = { classifyByWpDrop, cpLossForPly, cpToWinPct, refineClassification,
  winDropForPly, normalizeEval, recalculateAnalysisFromMoves };
const sourceGame = (pgn: string) => ({
  pgn, start_fen:null, user_color:'white' as const, result:'1-0',
  opponent_rating_before:null, user_rd_before:null, source_revision:0, analysis_epoch:1,
});
function fixture(sans: string[], options: { scores?:number[]; alternatives?:Record<number,string>; book?:number[] }) {
  const game = new Chess();
  for (const san of sans) game.move(san);
  const pgn = game.pgn();
  const result = syntheticPracticeAnalysis(pgn, options, scoring) as AnalysisResult;
  const gameRow = sourceGame(pgn);
  const row = {
    depth:result.depth, moves_json:JSON.stringify(result.moves),
    key_moments_json:JSON.stringify(result.key_moments),phase_split_json:null,
    accuracy_white:result.accuracy_white,accuracy_black:result.accuracy_black,
    estimated_elo_white:result.estimated_elo_white,estimated_elo_black:result.estimated_elo_black,
    performance_white:result.performance_white,performance_black:result.performance_black,
    opening_eco:null,opening_name:null, engine_provenance_json:null,
    scoring_version:SCORING_VERSION,source_hash:analysisSourceHash(gameRow),
    source_revision:0,analysis_generation:1,
  };
  return {pgn,result,gameRow,row,replay:parseReviewGamePositions(pgn),
    admission:admitStoredAnalysis(gameRow,row)};
}

describe('disposable Review practice browser fixture vs production evidence admission', () => {
  it('admits exactly three truly scored and legally replayable mistakes, with no answer in picker labels', () => {
    const f = fixture(['e4','e5','Nf3','Nc6','Bc4','Nf6','d3','Bc5'],
      {scores:standardPracticeScores,alternatives:standardPracticeAlternatives,book:[1,2]});
    expect(f.admission.status).toBe('valid');
    expect(validateAnalysisPayload(f.result,SCORING_VERSION,new Chess().history({verbose:true}))).toBeNull();
    expect(f.result.moves[4].classification).toBe('mistake');
    expect(f.result.moves[6].classification).toBe('inaccuracy');
    // Black squandered a winning evaluation, so the current classifier
    // correctly refines the otherwise-blunder into a Miss.
    expect(f.result.moves[7].classification).toBe('miss');
    expect(f.result.moves[4].best_move_san).toBe('d4');
    if (f.admission.status !== 'valid') throw Error('Fixture was not admitted');
    const picks = practiceCandidates(f.replay ?? [],f.admission.analysis.moves);
    expect(picks.map(x=>x.ply)).toEqual([5,7,8]);
    expect(JSON.stringify(picks)).not.toMatch(/d4|O-O|d6|Bc4|\+|#/);
  });

  it('only permits a black-side mate discovery when the saved black move is a real classified error', () => {
    const f=fixture(['f3','e5','g4','Nc6'],{scores:[0,0,0,0,1000],alternatives:{4:'Qh4#'}});
    expect(f.admission.status).toBe('valid');
    if (f.admission.status !== 'valid') throw Error('Fixture was not admitted');
    expect(practiceCandidates(f.replay ?? [],f.admission.analysis.moves)).toEqual([{ply:4,side:'black',moveNumber:2}]);
    expect(f.result.moves[3].best_move_san).toBe('Qh4#');
    expect(JSON.stringify(practiceCandidates(f.replay ?? [],f.result.moves))).not.toContain('Qh4#');
    const pre=new Chess(f.result.moves[3].fen_before);
    expect(pre.move('Qh4#').san).toBe('Qh4#');
    expect(pre.isCheckmate()).toBe(true);
  });

  it('rejects the original fabricated zero-loss mistake and made-up accuracy rather than weakening admission', () => {
    const f=fixture(['e4','e5','Nf3','Nc6'],{});
    expect(f.admission.status).toBe('valid');
    const fabricated=JSON.parse(JSON.stringify(f.row));
    const invented=JSON.parse(fabricated.moves_json);
    invented[2].classification='mistake';
    fabricated.moves_json=JSON.stringify(invented);
    expect(admitStoredAnalysis(f.gameRow,fabricated)).toMatchObject({status:'invalid',reason:'analysis_malformed'});
    expect(admitStoredAnalysis(f.gameRow,{...f.row,accuracy_white:83})).toMatchObject({status:'invalid',reason:'analysis_malformed'});
    expect(admitStoredAnalysis(f.gameRow,{...f.row,moves_json:JSON.stringify(f.result.moves.slice(0,2))})).toMatchObject({status:'invalid',reason:'analysis_malformed'});
  });
});
