import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import { saveFixtureAnalysis } from './fixtures/admittedAnalysis.js';

// This test intentionally uses disposable analysis rows to prove the category
// is governed by detected chess phases, not by a fixed move number.
const scratch = mkdtempSync(join(tmpdir(), 'patzer-insights-opening-phase-'));
process.env.DB_PATH = join(scratch, 'insights.db');
let db: typeof import('../src/db.js')['db'];
let route: typeof import('../src/routes/insightsV2.js')['default'];
let cookie: string;

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  route = (await import('../src/routes/insightsV2.js')).default;
  const { SCORING_VERSION } = await import('../src/chess/classifier.js');
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES (1,'me','x','user'),(2,'other','x','user')").run();
  db.prepare("INSERT INTO profiles(user_id,display_name) VALUES (1,'Me'),(2,'Other')").run();
  cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;

  const board = new Chess();
  for (let i = 0; i < 7; i++) for (const san of ['Nf3', 'Nf6', 'Ng1', 'Ng8']) board.move(san);
  board.move('e4');
  const addGame = db.prepare(`INSERT INTO games
    (id,user_id,source,pgn,white,black,result,end_time,user_color)
    VALUES (?,?,'played',?,'Me','Bot','loss','2026-11-12T12:00:00Z','white')`);
  addGame.run(1, 1, board.pgn());
  addGame.run(2, 1, board.pgn());
  addGame.run(3, 2, board.pgn());

  const scores=Array.from({length:30},(_,i)=>i===29?-150:0);
  const phases={opening:{from_ply:1,to_ply:29,accuracy_white:0,accuracy_black:0,acpl_white:0,acpl_black:0},middlegame:null,endgame:null};
  saveFixtureAnalysis(db,1,{scores,phases});
  saveFixtureAnalysis(db,2,{scores});
  saveFixtureAnalysis(db,3,{scores,phases});

});

afterAll(() => {
  try { db.close(); } catch { /* no-op */ }
  rmSync(scratch, { recursive: true, force: true });
});

describe('Insights opening mistake phase attribution', () => {
  it('counts a later move if the stored opening phase includes it, but not by an invented move-15 cutoff', async () => {
    const response = await route.request('/', { headers: { Cookie: cookie } });
    expect(response.status).toBe(200);
    const payload = await response.json() as {
      games_analyzed: number;
      mistake_taxonomy: { opening_pitfalls: number };
      move_quality: { counts: { mistake: number } };
    };
    // Two mistakes in the account's two analyzed games. Only game 1 has a
    // proven opening phase extending through ply 29 (~move 15 for White).
    expect(payload.games_analyzed).toBe(2);
    expect(payload.move_quality.counts.mistake).toBe(2);
    expect(payload.mistake_taxonomy.opening_pitfalls).toBe(1);
  });
});
