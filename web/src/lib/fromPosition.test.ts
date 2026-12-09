import { describe, it, expect } from 'vitest';
import { Chess } from 'chess.js';
import { parseFromPosition, playFromPosition, playFromUrl } from './fromPosition';

// Positions of 1. e4 e5 2. Nf3, as Game Review builds them.
function positionsOf(sans: string[]) {
  const c = new Chess();
  const list: { fen: string; uci?: string }[] = [{ fen: c.fen() }];
  for (const san of sans) {
    const m = c.move(san);
    list.push({ fen: c.fen(), uci: m.from + m.to + (m.promotion ?? '') });
  }
  return list;
}

describe('play from here', () => {
  const positions = positionsOf(['e4', 'e5', 'Nf3', 'Nc6']);

  it('starts right before a white move', () => {
    expect(playFromPosition(positions, 3)).toEqual({ fen: positions[2]!.fen, moves: [] });
  });

  it('starts a black move at the exact board without inserting an old move', () => {
    expect(playFromPosition(positions, 4)).toEqual({ fen: positions[3]!.fen, moves: [] });
    expect(playFromPosition(positions, 2)).toEqual({ fen: positions[1]!.fen, moves: [] });
  });

  it('round-trips through the URL and lands where you take over', () => {
    const p = playFromPosition(positions, 4)!;
    const q = new URLSearchParams(playFromUrl(p).split('?')[1]);
    const parsed = parseFromPosition(q.get('fen'), q.get('moves'))!;
    expect(parsed.color).toBe('black');
    expect(parsed.at).toBe(positions[3]!.fen);
  });

  it('keeps your own colour from Game Review, whoever is to move', () => {
    // After 2. Nf3 black is to move; playing on as White, Patzer moves first.
    const p = playFromPosition(positions, 4)!;
    const q = new URLSearchParams(playFromUrl(p, 'white').split('?')[1]);
    const parsed = parseFromPosition(q.get('fen'), q.get('moves'), q.get('color'))!;
    expect(parsed.color).toBe('white');
    expect(parsed.at).toBe(positions[3]!.fen);
    // Anything else than a colour means: the side to move.
    expect(parseFromPosition(q.get('fen'), q.get('moves'), 'purple')!.color).toBe('black');
  });

  it('preserves old explicit prefix URLs and supports the first ply of a Black-first game',()=>{
    expect(parseFromPosition(positions[0]!.fen,'e2e4')).toMatchObject({at:positions[1]!.fen,color:'black'});
    expect(playFromPosition([{fen:positions[1]!.fen}],1)).toEqual({fen:positions[1]!.fen,moves:[]});
    expect(parseFromPosition(positions[0]!.fen,'e2e4,')).toBeNull();
  });
  it('refuses what the server would refuse', () => {
    expect(parseFromPosition(positions[1]!.fen, null)).toMatchObject({at:positions[1]!.fen,color:'black',moves:[]});
    expect(parseFromPosition('not a fen', null)).toBeNull();
    expect(parseFromPosition(positions[0]!.fen, 'e2e5')).toBeNull();         // illegal move
    expect(parseFromPosition(positions[0]!.fen, 'e2e4,e7e5,g1f3')).toBeNull(); // too many
    expect(parseFromPosition(null, null)).toBeNull();
  });
});
