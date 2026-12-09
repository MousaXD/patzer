// Start a fresh study game at the exact selected position, independent of
// its actor. Existing explicit-prefix URLs remain supported.
import { Chess } from 'chess.js';

export function playFromPosition(positions: { fen: string; uci?: string }[], ply: number): { fen: string; moves: string[] } | undefined {
  const before=positions[ply-1];
  if(!before) return undefined;
  try {return {fen:new Chess(before.fen).fen(),moves:[]};}
  catch {return undefined;}
}

/** The Play page link. Without `color` you play the side to move; with it
 *  you keep your colour, and Patzer moves first when it is the other side's
 *  turn (Game Review: you play on as yourself from any move). */
export function playFromUrl(p: { fen: string; moves: string[] }, color?: 'white' | 'black'): string {
  const q = new URLSearchParams({ fen: p.fen });
  if (p.moves.length) q.set('moves', p.moves.join(','));
  if (color) q.set('color', color);
  return `/play?${q.toString()}`;
}

/** Game Review's "play from here" (?fen=&moves=), checked the way the server
 *  checks it: either side to move, then up to two explicit legacy moves,
 *  and a game that isn't over. `at` is the position the game starts at;
 *  `color` is yours — the side to move there unless `color` says otherwise. */
export function parseFromPosition(fen: string | null, moves: string | null, color: string | null = null): { fen: string; moves: string[]; at: string; color: 'white' | 'black' } | null {
  if (!fen || fen.length>100) return null;
  try {
    const chess = new Chess(fen);
    const list = moves ? moves.split(',') : [];
    if (list.length > 2) return null;
    for (const uci of list) {
      if(!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)||chess.move(uci).lan!==uci)return null;
    }
    if (chess.isGameOver()) return null;
    const toMove = chess.turn() === 'w' ? 'white' : 'black';
    return { fen, moves: list, at: chess.fen(), color: color === 'white' || color === 'black' ? color : toMove };
  } catch {
    return null;
  }
}
