// Train → "From your games": a puzzle is a position from one of your games
// where you played a weaker move than the engine's (server/src/routes/train.ts).

export interface GamePuzzle {
  game_id: number;
  ply: number;
  /** The authoritative source and analysis version used to build this puzzle. */
  source_revision: number;
  analysis_generation: number;
  analysis_epoch?: number;
  evidence_digest?:string;
  study_day?:string;
  study_offer?:string;
  fen: string;
  side_to_move: 'white' | 'black';
  played_san: string;
  played_uci: string;
  best_san: string;
  best_uci: string;
  best_pv: string[];
  /** The solution: your move, their reply, your move … (UCI / SAN). */
  line: string[];
  line_san: string[];
  /** Current evidence establishes a legal saved line, never a unique best move. */
  exercise?: {kind:'mate_in_one'|'saved_continuation'|'best_move_review';terminal:'checkmate'|'draw'|null;
    player_moves:number;line_plies:number;evidence:'current_analysis_legal_replay';uniqueness:'not_established'};
  classification: string;
  centipawn_loss: number;
  eval_before_cp: number | null;
  eval_after_cp: number | null;
  end_time: string | null;
  white: string;
  black: string;
  /** Tried before and not solved: back for review. */
  review: boolean;
}

/** The move you played in the game, as a red arrow — only while the board
 *  shows the puzzle position itself, where that move was made. */
export function playedMoveArrow(p: GamePuzzle, atStart: boolean): { orig: string; dest: string; brush: 'red' } | null {
  if (!atStart || p.played_uci.length < 4) return null;
  return { orig: p.played_uci.slice(0, 2), dest: p.played_uci.slice(2, 4), brush: 'red' };
}

/** The coach's "why the engine's move beats yours" — the same request Game
 *  Review makes for your own move, so the answer is in your language and
 *  pitched at your audience (Settings), checked against the engine. */
export function coachRequest(p: GamePuzzle, ownerId: number): { url: string; body: Record<string, unknown> } {
  return {url: '/api/coach/saved-explain',body:{game_id:p.game_id,ply:p.ply,owner_id:ownerId,
    source_revision:p.source_revision,analysis_generation:p.analysis_generation,analysis_epoch:p.analysis_epoch}};
}
