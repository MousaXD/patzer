import { saveFixtureAnalysis } from './fixtures/admittedAnalysis.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scratch = mkdtempSync(join(tmpdir(), 'patzer-insights-practice-'));
process.env.DB_PATH = join(scratch, 'insights.db');
let db: typeof import('../src/db.js')['db'];
let route: typeof import('../src/routes/insightsV2.js')['default'];
let cookie: string;

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  route = (await import('../src/routes/insightsV2.js')).default;
  const { SCORING_VERSION } = await import('../src/chess/classifier.js');
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES (1,'mine','x','user'),(2,'other','x','user')").run();
  db.prepare("INSERT INTO profiles(user_id,display_name) VALUES (1,'Mine'),(2,'Other')").run();
  cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;
  const addGame = db.prepare(`INSERT INTO games(id,user_id,source,pgn,white,black,result,end_time,user_color)
    VALUES (?,?,'played','1. d4 d5','Mine','Bot','loss','2026-11-12T12:00:00Z','white')`);
  addGame.run(101,1);
  addGame.run(102,2);
  saveFixtureAnalysis(db,101,{scores:[0,-300,-300]});
  saveFixtureAnalysis(db,102,{scores:[0,-300,-300],best:{1:'e4'}});

});
afterAll(() => { try { db.close(); } catch { /* no-op */ } rmSync(scratch, {recursive:true, force:true}); });

async function coverage(): Promise<{ games_analyzed: number; personal_puzzle_positions: boolean }> {
  const response = await route.request('/', { headers: { Cookie: cookie } });
  expect(response.status).toBe(200);
  return response.json() as Promise<{ games_analyzed: number; personal_puzzle_positions: boolean }>;
}

describe('Insights personalized training recommendation eligibility', () => {
  it('only recommends a playable personal position from the user’s current authoritative analysis', async () => {
    expect(await coverage()).toMatchObject({ games_analyzed: 1, personal_puzzle_positions: false });

    const valid=saveFixtureAnalysis(db,101,{scores:[0,-300,-300],best:{1:'e4'}});
    expect(await coverage()).toMatchObject({ games_analyzed: 1, personal_puzzle_positions: true });

    const broken=structuredClone(valid.moves);
    broken[0]!.fen_before='invalid-fen';
    db.prepare('UPDATE analyses SET moves_json=? WHERE game_id=101').run(JSON.stringify(broken));
    expect(await coverage()).toMatchObject({ games_analyzed: 0, personal_puzzle_positions: false });
    saveFixtureAnalysis(db,101,{scores:[0,-300,-300],best:{1:'e4'}});

    db.prepare("UPDATE games SET pgn='1. Nf3 d5' WHERE id=101").run();
    expect(await coverage()).toMatchObject({ games_analyzed: 0, personal_puzzle_positions: false });
    db.prepare(`UPDATE analyses SET source_revision=(SELECT source_revision FROM games WHERE id=101),
      analysis_generation=analysis_generation+1 WHERE game_id=101`).run();
    expect(await coverage()).toMatchObject({ games_analyzed: 0, personal_puzzle_positions: false });
    saveFixtureAnalysis(db,101,{scores:[0,-300,-300],best:{1:'e4'}});
    expect(await coverage()).toMatchObject({ games_analyzed: 1, personal_puzzle_positions: true });
    db.prepare('UPDATE games SET user_color=NULL WHERE id=101').run();
    saveFixtureAnalysis(db,101,{scores:[0,-300,-300],best:{1:'e4'}});
    expect(await coverage()).toMatchObject({ games_analyzed: 1, personal_puzzle_positions: false });

  });
});
