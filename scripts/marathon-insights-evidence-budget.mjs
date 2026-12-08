#!/usr/bin/env node
// Diagnostic, not a performance acceptance gate. Complete legal synthetic
// trajectories and synthetic scores; no engine/provider calls or user data.
// Run from repository root: node --import tsx scripts/marathon-insights-evidence-budget.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Chess } from 'chess.js';

const count = Number(process.argv[2] ?? 30);
assert(Number.isSafeInteger(count) && count >= 1 && count <= 12000, 'game count must be 1..12000');
const scratch = mkdtempSync(join(tmpdir(), 'patzer-insights-evidence-budget-'));
Object.assign(process.env, { DB_PATH: join(scratch, 'test.db'), SESSION_SECRET: 'synthetic-evidence-budget', ENGINE_BACKEND: 'local', OIDC_ISSUER: '', OIDC_CLIENT_ID: '' });
let db;
try {
  ({ db } = await import('../server/src/db.ts'));
  const { createSession, SESSION_COOKIE_NAME } = await import('../server/src/auth/sessions.ts');
  const { saveFixtureAnalysis } = await import('../server/test/fixtures/admittedAnalysis.ts');
  const route = (await import('../server/src/routes/insightsV2.ts')).default;
  db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(1,'synthetic','unused','user')").run();
  db.prepare("INSERT INTO profiles(user_id,display_name) VALUES(1,'Synthetic')").run();
  const insert = db.prepare("INSERT INTO games(id,user_id,source,pgn,result,user_color,end_time) VALUES(?,1,'imported',?,'win','white',?)");
  let seed = 3789532;
  let plies = 0;
  db.transaction(() => {
    for (let i = 1; i <= count; i++) {
      const board = new Chess();
      for (let j = 0; j < 40 && !board.isGameOver(); j++) {
        const moves = board.moves({ verbose: true });
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        board.move(moves[seed % moves.length]);
      }
      insert.run(i, board.pgn(), new Date(1700000000000 + i * 1000).toISOString());
      plies += saveFixtureAnalysis(db, i).moves.length;
    }
  })();
  const headers = { Cookie: SESSION_COOKIE_NAME + '=' + createSession(1) };
  const times = [];
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    const response = await route.request('/', { headers });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.games_total, count);
    assert.equal(data.games_analyzed, count);
    times.push(Math.round(performance.now() - start));
  }
  // Keep the same stamps and mutate only the evidence. No cached summary
  // should continue counting the invalid row after the mutation.
  db.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=1").run();
  const changed = await route.request('/', { headers });
  assert.equal(changed.status, 200);
  assert.equal((await changed.json()).games_analyzed, count - 1);
  console.log(JSON.stringify({ games: count, plies, samples_ms: times, corruption_control: 'PASS' }, null, 2));
} finally { db?.close(); rmSync(scratch, { recursive: true, force: true }); }
