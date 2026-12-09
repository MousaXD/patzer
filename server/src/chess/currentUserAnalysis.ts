import { admitStoredAnalysis, type AnalysisGameSource, type StoredAnalysisRow } from './analysisSource.js';
import { MAX_ANALYSIS_JSON, MAX_ENGINE_PROVENANCE_JSON } from './analysisEvidence.js';
import { SCORING_VERSION } from './classifier.js';
import type { AnalyzedMove, Color } from '../types.js';

/** Select these fields together from games g JOIN analyses a. Aliasing the
 * game's revision is essential: the analysis revision is a separate claim.
 * Omit prose and unrelated game metadata from evidence reads/cache identity. */
export const EVIDENCE_TEXT_COLUMNS = {
  pgn:'g.pgn',start_fen:'g.start_fen',user_color:'g.user_color',result:'g.result',
  source_hash:'a.source_hash',opening_eco:'a.opening_eco',opening_name:'a.opening_name',
  moves_json:'a.moves_json',key_moments_json:'a.key_moments_json',
  phase_split_json:'a.phase_split_json',engine_provenance_json:'a.engine_provenance_json',
} as const;
export const USER_ANALYSIS_COLUMNS = `
  g.id AS game_id, g.user_id AS evidence_owner_id, g.pgn, g.start_fen, g.user_color, g.result,
  g.opponent_rating_before, g.user_rd_before,
  g.source_revision AS current_source_revision, g.analysis_epoch AS current_analysis_epoch,
  a.source_revision, a.source_hash, a.analysis_generation, a.scoring_version,
  a.depth, a.accuracy_white, a.accuracy_black,
  a.estimated_elo_white, a.estimated_elo_black, a.performance_white, a.performance_black,
  a.opening_eco, a.opening_name, a.moves_json, a.key_moments_json, a.phase_split_json,
  a.engine_provenance_json,
  ${Object.entries(EVIDENCE_TEXT_COLUMNS).map(([key,column])=>
    'CAST('+column+' AS BLOB) AS evidence_bytes_'+key).join(', ')}
`;

export interface UserAnalysisRow extends StoredAnalysisRow, Omit<AnalysisGameSource, 'source_revision'> {
  game_id: number;
  evidence_owner_id: number;
  current_source_revision: number;
  current_analysis_epoch: number;
}

export function admitUserAnalysis(row: UserAnalysisRow) {
  if(!Number.isSafeInteger(row.game_id)||row.game_id<1||!Number.isSafeInteger(row.evidence_owner_id)||row.evidence_owner_id<1)
    return {status:'invalid',reason:'analysis_malformed'} as const;
  return admitStoredAnalysis({ ...row, source_revision: row.current_source_revision, analysis_epoch:row.current_analysis_epoch }, row);
}

/** Only call for admitted moves, whose FENs have been checked against replay. */
export function scoredChoice(move: AnalyzedMove, color: Color): boolean {
  return move.fen_before.split(' ')[1] === (color === 'white' ? 'w' : 'b')
    && move.classification !== 'book' && move.classification !== 'forced'
    && move.eval_before_cp !== null && move.eval_after_cp !== null;
}

/** Counts are over the exact admitted FEN trajectory, not a ply parity or
 * aggregate placeholder. A score is measurable only with complete coverage. */
export function accuracyCoverage(moves: readonly AnalyzedMove[]) {
  const complete=moves.every(m=>Number.isFinite(m.eval_before_cp)&&Number.isFinite(m.eval_after_cp));
  const counts=(color:Color)=>{
    const own=moves.filter(m=>m.fen_before.split(' ')[1]===(color==='white'?'w':'b'));
    // Eligibility describes decisions the player made, even if a legacy
    // engine row omitted their scores. Do not silently reduce the sample to
    // the subset the engine happened to evaluate.
    const eligible=own.filter(m=>m.classification!=='book'&&m.classification!=='forced').length;
    return {plies:own.length,evaluated:own.filter(m=>Number.isFinite(m.eval_before_cp)&&Number.isFinite(m.eval_after_cp)).length,
      eligible,available:complete&&eligible>0};
  };
  return {white:counts('white'),black:counts('black')};
}

/** Legacy rows with missing evaluations cannot attest an aggregate, even
 * when their legal timeline and other available claims pass admission. */
export function hasMeasuredAccuracy(moves: readonly AnalyzedMove[], color: Color): boolean {
  return moves.every(m => m.eval_before_cp !== null && m.eval_after_cp !== null)
    && moves.some(m => scoredChoice(m, color));
}


// SQL is only a cheap candidate filter, never an evidence decision. Keep
// arbitrarily large corrupted text out of the JS heap before replay.
export const CURRENT_USER_EVIDENCE_SQL = `
  a.scoring_version = ${SCORING_VERSION}
  AND length(a.source_hash) = 64 AND a.source_hash NOT GLOB '*[^0-9a-f]*'
  AND a.source_revision = g.source_revision AND a.analysis_generation > 0
  AND typeof(g.analysis_epoch)='integer' AND g.analysis_epoch>=a.analysis_generation
  AND length(CAST(g.pgn AS BLOB)) <= 256000
  AND COALESCE(length(CAST(g.start_fen AS BLOB)), 0) <= 128
  AND length(CAST(a.moves_json AS BLOB)) <= ${MAX_ANALYSIS_JSON}
  AND COALESCE(length(CAST(a.key_moments_json AS BLOB)), 0) <= ${MAX_ANALYSIS_JSON}
  AND COALESCE(length(CAST(a.phase_split_json AS BLOB)), 0) <= ${MAX_ANALYSIS_JSON}
  AND COALESCE(length(CAST(a.engine_provenance_json AS BLOB)), 0) <= ${MAX_ENGINE_PROVENANCE_JSON}
  AND COALESCE(length(CAST(a.opening_eco AS BLOB)), 0) <= 32
  AND COALESCE(length(CAST(a.opening_name AS BLOB)), 0) <= 256
`;

export function measuredUserAccuracy(row: UserAnalysisRow, analysis: import('../types.js').AnalysisResult): number | null {
  if (row.user_color !== 'white' && row.user_color !== 'black') return null;
  if (!hasMeasuredAccuracy(analysis.moves, row.user_color)) return null;
  return row.user_color === 'white' ? analysis.accuracy_white : analysis.accuracy_black;
}
