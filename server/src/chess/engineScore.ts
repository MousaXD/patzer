import type { Chess } from 'chess.js';

export interface RawScore { cp: number | null; mate: number | null }

/** UCI score is an exclusive choice, not a missing/dual/ambiguous number. */
export function validRawScore(e: RawScore, allowMateZero = false): boolean {
  return e.mate === null
    ? typeof e.cp === 'number' && Number.isSafeInteger(e.cp) && Math.abs(e.cp)<=100_000
    : e.cp === null && Number.isSafeInteger(e.mate) && Math.abs(e.mate)<=999 && (allowMateZero || e.mate !== 0);
}

/** Terminal facts come from the position, not from the engine's assertion.
 * Repetition/50-move claims are separately established by the PGN caller. */
export function validBoardScore(e: RawScore, board: Pick<Chess,'isCheckmate'|'isStalemate'|'isInsufficientMaterial'>, claimedDraw = false): boolean {
  if (board.isCheckmate()) return e.cp === null && e.mate === 0;
  if (claimedDraw || board.isStalemate() || board.isInsufficientMaterial())
    return e.cp === 0 && e.mate === null;
  return validRawScore(e);
}
