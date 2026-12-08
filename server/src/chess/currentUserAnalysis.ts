import { admitStoredAnalysis, type AnalysisGameSource, type StoredAnalysisRow } from './analysisSource.js';
import type { AnalyzedMove, Color } from '../types.js';

/** Select these fields together from games g JOIN analyses a. Aliasing the
 * game's revision is essential: the analysis revision is a separate claim.
 * Omit prose and unrelated game metadata from evidence reads/cache identity. */
export const USER_ANALYSIS_COLUMNS = `
  g.id AS game_id, g.pgn, g.start_fen, g.user_color, g.result,
  g.opponent_rating_before, g.user_rd_before,
  g.source_revision AS current_source_revision,
  a.source_revision, a.source_hash, a.analysis_generation, a.scoring_version,
  a.depth, a.accuracy_white, a.accuracy_black,
  a.estimated_elo_white, a.estimated_elo_black, a.performance_white, a.performance_black,
  a.opening_eco, a.opening_name, a.moves_json, a.key_moments_json, a.phase_split_json,
  a.engine_provenance_json
`;

export interface UserAnalysisRow extends StoredAnalysisRow, Omit<AnalysisGameSource, 'source_revision'> {
  game_id: number;
  current_source_revision: number;
}

export function admitUserAnalysis(row: UserAnalysisRow) {
  return admitStoredAnalysis({ ...row, source_revision: row.current_source_revision }, row);
}

/** Only call for admitted moves, whose FENs have been checked against replay. */
export function scoredChoice(move: AnalyzedMove, color: Color): boolean {
  return move.fen_before.split(' ')[1] === (color === 'white' ? 'w' : 'b')
    && move.classification !== 'book' && move.classification !== 'forced'
    && move.eval_before_cp !== null && move.eval_after_cp !== null;
}

/** Legacy rows with missing evaluations cannot attest an aggregate, even
 * when their legal timeline and other available claims pass admission. */
export function hasMeasuredAccuracy(moves: readonly AnalyzedMove[], color: Color): boolean {
  return moves.every(m => m.eval_before_cp !== null && m.eval_after_cp !== null)
    && moves.some(m => scoredChoice(m, color));
}
