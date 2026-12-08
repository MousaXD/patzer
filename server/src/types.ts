export type Role = 'admin' | 'user';
export type Language = 'en' | 'bg' | 'es' | 'de' | 'ru';
export type Audience = 'kid' | 'beginner' | 'intermediate' | 'advanced';
export type CoachBehavior = 'silent' | 'on_demand' | 'always_on_pedagogical';
export type Difficulty = 'kid' | 'beginner' | 'easy' | 'medium' | 'hard' | 'master' | 'stockfish';
export type Color = 'white' | 'black';
export type Classification = 'brilliant' | 'great' | 'best' | 'excellent' | 'good' | 'book' | 'forced' | 'inaccuracy' | 'mistake' | 'blunder' | 'miss';

export interface User {
  id: number;
  username: string;
  role: Role;
  created_at: string;
}

export interface Profile {
  user_id: number;
  display_name: string;
  avatar_emoji: string;
  language: Language;
  audience: Audience;
  chesscom_username: string | null;
  lichess_username: string | null;
  coach_behavior: CoachBehavior;
  tts_enabled: number;
  tts_voice: string | null;
  tts_rate: number;
  tts_pitch: number;
  board_theme: string;
  piece_set: string;
}

export interface AuthedUser extends User {
  profile: Profile;
}

export interface AnalyzedMove {
  ply: number;
  san: string;
  uci: string;
  fen_before: string;
  fen_after: string;
  eval_before_cp: number | null;
  eval_after_cp: number | null;
  // Mate-in-N from white's perspective at the position before / after this
  // move. Positive = white mates. `null` when the engine has no mate score for
  // that side of the move. Used by the eval bar / graph to render "M3" badges
  // instead of having to decode ±10000-cp spikes heuristically.
  mate_before: number | null;
  mate_after: number | null;
  best_move_uci: string | null;
  best_move_san: string | null;
  best_pv: string[];
  centipawn_loss: number;
  classification: Classification;
}

export type GamePhase = 'opening' | 'middlegame' | 'endgame';

export interface PhaseSplit {
  opening: { from_ply: number; to_ply: number; accuracy_white: number; accuracy_black: number; acpl_white: number; acpl_black: number } | null;
  middlegame: { from_ply: number; to_ply: number; accuracy_white: number; accuracy_black: number; acpl_white: number; acpl_black: number } | null;
  endgame: { from_ply: number; to_ply: number; accuracy_white: number; accuracy_black: number; acpl_white: number; acpl_black: number } | null;
}

export interface KeyMomentSummary {
  ply: number;
  side: 'white' | 'black';
  san: string;
  fen_before: string;
  classification: Classification;
  cp_loss: number;
  win_pct_delta: number;
  best_san: string | null;
  best_pv: string[];
}

/** UCI observations, not an assertion about a hosted build or NNUE network.
 * UCI has no option readback: these are commands sent to this session. */
export interface LocalEngineIdentity {
  uci_name: string | null;
  binary_sha256: string | null;
  options_sent: { threads: number | null; hash_mb: number | null; skill_level: number | null };
  /** Absent in the original v1 descriptor. UCI does not attest to loaded
   * embedded bytes or read back most options. Never infer those facts. */
  uci_observations?: {
    spin_options: { threads: UciSpinOption | null; hash_mb: UciSpinOption | null; skill_level: UciSpinOption | null; multipv: UciSpinOption | null };
    threads_reported: number | null;
    limit_strength_default: boolean | null;
    other_options_sent: boolean;
    eval_file: UciNetworkObservation;
    eval_file_small: UciNetworkObservation;
  };
}

export interface UciSpinOption { default: number; min: number; max: number }
export interface UciNetworkObservation {
  advertised_name: string | null;
  reported_name: string | null;
  /** Explicit absolute option path sent, matching search report, file stable
   * before/after. This hashes the selected file, not engine memory. */
  explicit_file_sha256: string | null;
}

/** Observed side-to-move score and bounded legal evidence actually used by
 * the classifier. Candidate tuples are in contiguous rank order. No
 * historical candidate values are reconstructed from summary counts. */
export interface ArchivedSearchEvidence {
  cp: number | null;
  mate: number | null;
  best: string | null;
  pv: string[];
  candidates: [uci: string, cp: number | null, mate: number | null][];
  /** Null only at the final position (no played move to classify). */
  book_eligible: boolean | null;
}

export interface EngineSearchCoverage {
  depth: number;
  candidate_count: number;
  kind: 'search' | 'terminal' | 'claimed_draw' | 'automatic_draw';
  /** Required for v2; absent in historical v1. */
  evidence?: ArchivedSearchEvidence;
  /** v3: exact observed local prefix for searches; null for rule-derived roots. */
  history_sha256?: string | null;
  /** v4: nodes reported with the selected exact rank-one iteration, not total CPU work. */
  rank_one_nodes?: number|null;
}

export interface EngineProvenance {
  version: 1 | 2 | 3 | 4;
  /** Required on v2: the nested raw scores use STM, not White POV. */
  evidence_score_perspective?: 'side_to_move';
  position_mode?: 'fen_only' | 'uci_history';
  configured_backend: 'local' | 'chessapi';
  actual_backend: 'local' | 'unknown';
  local: LocalEngineIdentity | null;
  score_perspective: 'white';
  requested_depth: number;
  requested_multipv: 3;
  /** Initial position followed by the position after each played ply. */
  positions: EngineSearchCoverage[];
}

export interface AnalysisResult {
  depth: number;
  moves: AnalyzedMove[];
  accuracy_white: number;
  accuracy_black: number;
  estimated_elo_white: number | null;
  estimated_elo_black: number | null;
  // v4.0.0 additions
  performance_white: number | null;
  performance_black: number | null;
  opening_eco: string | null;
  opening_name: string | null;
  key_moments: KeyMomentSummary[];
  phase_split: PhaseSplit | null;
  /** Absent or null for historical analysis with no observed search identity. */
  engine_provenance?: EngineProvenance | null;
}
