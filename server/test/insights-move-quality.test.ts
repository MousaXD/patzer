import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import { saveFixtureAnalysis } from './fixtures/admittedAnalysis.js';

// The route opens the real database on import, so point it at a throwaway file first.
const dir = mkdtempSync(join(tmpdir(), 'patzer-insights-'));
process.env.DB_PATH = join(dir, 'insights.db');

type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let router: Router;
let cookie: string;
let db: typeof import('../src/db.js')['db'];

function legalPgn(moves:string[],start?:string) {
  const board=new Chess(start);
  for(const san of moves) board.move(san);
  return board.pgn();
}

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  const { SCORING_VERSION } = await import('../src/chess/classifier.js');
  router = (await import('../src/routes/insightsV2.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'me', 'x', 'user'), (2, 'other', 'x', 'user')`).run();
  db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (1, 'Me'), (2, 'Other')`).run();
  cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;

  const game = db.prepare(`INSERT INTO games (id, user_id, source, pgn, white, black, result, end_time, user_color) VALUES (?, ?, 'played', ?, ?, ?, ?, ?, ?)`);
  const add=(id:number,owner:number,color:string|null,white:string,black:string,pgn:string,opts:Parameters<typeof saveFixtureAnalysis>[2]={})=>{
    game.run(id,owner,pgn,white,black,'win',`2026-09-0${id} 10:00:00`,color);
    return saveFixtureAnalysis(db,id,opts);
  };
  const whitePrep=['Nc3','Nc6','Nb1','Nb8','Nc3','Nc6','Nb1','Nb8'];
  const whiteSac=legalPgn([...whitePrep,'e4','e5','Nf3','d6','Nxe5']);
  add(1,1,'white','me','Bot',whiteSac,{book:[1],best:{11:'Nf3',13:'Nxe5'}});
  const blackGame=legalPgn([...whitePrep,'d4','Nf6','c4','e6','Nc3','Bb4']);
  add(2,1,'black','Anna','me',blackGame,{best:{10:'Nf6',14:'Bb4'},scores:Array.from({length:15},(_,i)=>i===13?150:0)});
  add(3,2,'white','other','x',whiteSac,{best:{13:'Nxe5'}});
  // Black-first PGN whose database start_fen metadata is absent.
  const blackStart=new Chess().fen().replace(' w ',' b ').replace(/ 1$/, ' 42');
  const blackPrep=['Nc6','Nc3','Nb8','Nb1','Nc6','Nc3','Nb8','Nb1'];
  const blackSac=legalPgn([...blackPrep,'e5','e4','Nf6','d3','Nxe4'],blackStart);
  add(4,1,'black','Fen opponent','me',blackSac,{best:{13:'Nxe4'},scores:Array.from({length:14},(_,i)=>i===1?300:0)});
  add(5,1,null,'Unknown','Unknown',whiteSac,{best:{13:'Nxe5'}});
  const corrupt=add(6,1,'white','me','Broken','1. e4 e5 2. Nf3 *');
  corrupt.moves[0]!.fen_before='invalid-fen';
  db.prepare('UPDATE analyses SET moves_json=? WHERE game_id=6').run(JSON.stringify(corrupt.moves));

});

afterAll(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

describe('Insights: move quality', () => {
  it('counts only your own moves, per classification', async () => {
    const res = await router.request('/', { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    const { move_quality, mistake_taxonomy } = await res.json() as { move_quality: { counts: Record<string, number>; brilliant: { game_id: number; ply: number; san: string; move_number:number; side:string; opponent: string }[] }; mistake_taxonomy: Record<string, number> };
    expect(move_quality.counts).toMatchObject({brilliant:2,great:1,best:2,excellent:14,book:1,blunder:1,mistake:0,miss:0});
    expect(mistake_taxonomy).toMatchObject({hung_pieces:1,opening_pitfalls:1,one_move_blunders:1,missed_mate:0});
    expect(move_quality.brilliant).toEqual([
      {game_id:4,ply:13,san:'Nxe4',move_number:48,side:'black',opponent:'Fen opponent',end_time:'2026-09-04 10:00:00'},
      {game_id:1,ply:13,san:'Nxe5',move_number:7,side:'white',opponent:'Bot',end_time:'2026-09-01 10:00:00'},
    ]);

  });
});
