import { createHash } from 'node:crypto';
import { Chess } from 'chess.js';
import { admitStoredAnalysis, type AnalysisEvidenceIssue } from '../chess/analysisSource.js';

/** Coach cache attestation built on the canonical engine source provenance. */
// v2 binds the report to the engine's monotonic game revision and analysis
// generation. A -> B -> A must not resurrect prose from the first A.
const CACHE_SOURCE_SCHEME = 'coach-evidence-v2';

export interface ReviewEvidenceGame {
  pgn: string;
  user_id: number;
  user_color: 'white' | 'black' | null;
  result?: string | null;
  start_fen?: string | null;
  opponent_rating_before?: number | null;
  user_rd_before?: number | null;
  current_source_revision?: number;
  current_analysis_epoch?: number;
}

export interface ReviewEvidenceAnalysis {
  created_at?: string;
  source_hash?: string | null;
  source_revision?: number | null;
  analysis_generation?: number | null;
  engine_provenance_json?: string | null;
  depth: number;
  scoring_version: number;
  moves_json: string;
  key_moments_json: string | null;
  phase_split_json: string | null;
  accuracy_white: number | null;
  accuracy_black: number | null;
  estimated_elo_white: number | null;
  estimated_elo_black: number | null;
  performance_white: number | null;
  performance_black: number | null;
  opening_eco: string | null;
  opening_name: string | null;
}

export type ReviewSourceIssue = AnalysisEvidenceIssue;

/** Reports and automatic review use the same admission gate as game detail
 * and the analysis cache. The original row remains the report digest input. */
export function checkReviewAnalysisSource(
  game: ReviewEvidenceGame,
  analysis: ReviewEvidenceAnalysis,
): ReviewSourceIssue | null {
  if (!Number.isSafeInteger(game.current_analysis_epoch)
    || (game.current_analysis_epoch ?? -1) < (analysis.analysis_generation ?? 1)
    || typeof game.current_source_revision !== 'number'
    || game.start_fen === undefined || game.opponent_rating_before === undefined
    || game.user_rd_before === undefined) return 'analysis_source_stale';
  const admitted = admitStoredAnalysis({
    pgn: game.pgn, start_fen: game.start_fen, user_color: game.user_color,
    result: game.result ?? null, opponent_rating_before: game.opponent_rating_before,
    user_rd_before: game.user_rd_before, source_revision: game.current_source_revision, analysis_epoch:game.current_analysis_epoch!,
  }, {
    ...analysis, source_hash: analysis.source_hash ?? null,
    source_revision: analysis.source_revision ?? null,
    analysis_generation: analysis.analysis_generation ?? null,
  });
  return admitted.status === 'valid' ? null :
    'reason' in admitted ? admitted.reason : 'analysis_source_stale';
}

/** Compatibility for the existing Agent B route and QA tests while the
 * integrator settles the shared analysis-source contract with Agent A. */
export function analysisMatchesPgn(pgn: string, movesJson: string): boolean {
  // Compatibility helper for *timeline-only* callers and unit fixtures. It
  // MUST NOT be used to decide whether a persisted analysis/report is fresh.
  try {
    const chess = new Chess();
    chess.loadPgn(pgn, { strict: false });
    const history = chess.history({ verbose: true });
    const moves: unknown = JSON.parse(movesJson);
    return Array.isArray(moves) && moves.length === history.length && history.every((actual, i) => {
      const m = moves[i];
      return m && m.ply === i + 1 && m.san === actual.san
        && m.uci === `${actual.from}${actual.to}${actual.promotion ?? ''}`
        && m.fen_before === actual.before && m.fen_after === actual.after;
    });
  } catch { return false; }
}

export function reviewSourceDigest(
  game: ReviewEvidenceGame,
  source: ReviewEvidenceAnalysis & { prose_json?: string | null },
  gameId?: number,
): string {
  const evidence = [
    CACHE_SOURCE_SCHEME, gameId ?? null, game.user_id, game.pgn, game.user_color,
    'result' in game ? game.result : null,
    game.current_source_revision ?? null,
    game.start_fen ?? null, game.opponent_rating_before ?? null, game.user_rd_before ?? null,
    source.source_hash ?? null, source.source_revision ?? null,
    source.analysis_generation ?? null,
    source.created_at ?? null,
    source.depth, source.scoring_version, source.moves_json,
    source.key_moments_json, source.phase_split_json,
    source.accuracy_white, source.accuracy_black,
    source.estimated_elo_white, source.estimated_elo_black,
    source.performance_white, source.performance_black,
    source.opening_eco, source.opening_name,
  ];
  // Preserve existing v2 report digests for SQL NULL legacy provenance.
  // Non-null descriptors bind the original bytes, including their presence,
  // so an edit without a generation increment cannot reuse earlier prose.
  if (source.engine_provenance_json != null) evidence.push('engine-provenance-v1', source.engine_provenance_json);
  // Actual report snapshots always supply this epoch. Pre-epoch prose stays
  // stored, but cannot be attested as current by the live report route.
  if (game.current_analysis_epoch !== undefined) evidence.push('analysis-epoch-v1', game.current_analysis_epoch);
  return createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
}
