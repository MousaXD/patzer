import { Chess } from 'chess.js';

/** The actor of a recorded position, independent of its ply index.
 * Invalid legacy positions have no attributable actor. */
export function moveActor(fen: unknown): 'white' | 'black' | null {
  if (typeof fen !== 'string' || fen.trim().split(/\s+/).length !== 6) return null;
  try {
    return new Chess(fen).turn() === 'w' ? 'white' : 'black';
  } catch {
    return null;
  }
}
