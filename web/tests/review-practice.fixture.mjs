/** Synthetic, *admissible* saved chess analysis for the browser exercise.
 *
 * No Stockfish process runs here. The deterministic samples are test inputs,
 * never claimed engine observations. The caller must validate the complete
 * output against the production evidence gate before exposing it via HTTP.
 * Intentional source-mismatch/partial negative controls are made separately.
 */
import { Chess } from 'chess.js';

export function syntheticPracticeAnalysis(pgn, {
  scores = [], alternatives = {}, book = [], depth = 12,
} = {}, { classifyByWpDrop, cpLossForPly, cpToWinPct, refineClassification,
  winDropForPly, normalizeEval, recalculateAnalysisFromMoves }) {
  const board = new Chess();
  board.loadPgn(pgn, { strict: false });
  const history = board.history({ verbose: true });
  const moves = history.map((played, index) => {
    const ply = index + 1;
    const sign = played.color === 'w' ? 1 : -1;
    const beforeCp = scores[index] ?? 0;
    const finalPosition = new Chess(played.after);
    // A played terminal checkmate is not a 0cp position. Follow exactly the
    // same white-POV checkmate convention as the admitted analysis contract.
    const afterCp = finalPosition.isCheckmate()
      ? normalizeEval(null, 0, finalPosition.turn())
      : scores[index + 1] ?? 0;
    const bestBoard = new Chess(played.before);
    const best = bestBoard.move(alternatives[ply] ?? played.san);
    if (!best) throw new Error(`Bad synthetic alternative at ply ${ply}`);
    const isBest = best.lan === played.lan;
    const loss = cpLossForPly(sign * beforeCp, sign * afterCp);
    const drop = winDropForPly(sign * beforeCp, sign * afterCp,
      cpToWinPct(sign * beforeCp), cpToWinPct(sign * afterCp));
    const classification = refineClassification({
      base: classifyByWpDrop(drop, loss, isBest), isBest, cpLoss: loss,
      fenBefore: played.before, fenAfter: played.after,
      sideToMove: played.color === 'w' ? 'white' : 'black',
      playerEvalBeforeCp: sign * beforeCp, playerEvalAfterCp: sign * afterCp,
      ply, legalMoveCount: new Chess(played.before).moves().length,
      candidatePlayerCps: [], inBook: book.includes(ply),
    });
    return {
      ply, san: played.san, uci: played.lan,
      fen_before: played.before, fen_after: played.after,
      eval_before_cp: beforeCp, eval_after_cp: afterCp,
      mate_before: null, mate_after: finalPosition.isCheckmate() ? 0 : null,
      classification, centipawn_loss: loss,
      best_move_uci: best.lan, best_move_san: best.san, best_pv: [best.san],
    };
  });
  const summary = recalculateAnalysisFromMoves(moves,
    { userColor: null, result: null, opponentRating: null }, null);
  return {
    depth, moves,
    accuracy_white: summary.accuracyWhite, accuracy_black: summary.accuracyBlack,
    estimated_elo_white: summary.estimatedEloWhite,
    estimated_elo_black: summary.estimatedEloBlack,
    performance_white: summary.performanceWhite,
    performance_black: summary.performanceBlack,
    opening_eco: null, opening_name: null,
    key_moments: [], phase_split: null,
  };
}

export const standardPracticeScores = [0, 0, 0, 0, 0, -180, -180, -250, 300];
export const standardPracticeAlternatives = { 5: 'd4', 7: 'O-O', 8: 'd6' };

