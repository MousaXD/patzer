#!/usr/bin/env node
// Diagnostic, not a performance acceptance gate. Complete legal synthetic
// trajectories and synthetic scores; no engine/provider calls or user data.
// Run from repository root: node --import tsx scripts/marathon-insights-evidence-budget.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { Chess } from 'chess.js';

const secret='synthetic-evidence-budget';
if (process.argv[2] === '--read') {
  const file=process.argv[3];
  assert(file.startsWith(join(tmpdir(),'patzer-insights-evidence-budget-')) && file.endsWith('/test.db'));
  Object.assign(process.env,{DB_PATH:file,SESSION_SECRET:secret,ENGINE_BACKEND:'local',OIDC_ISSUER:'',OIDC_CLIENT_ID:''});
  const count=Number(process.argv[4]), expected=Number(process.argv[5]);
  const {db}=await import('../server/src/db.ts');
  try {
    const {createSession,SESSION_COOKIE_NAME}=await import('../server/src/auth/sessions.ts');
    const route=(await import('../server/src/routes/insightsV2.ts')).default;
    const headers={Cookie:SESSION_COOKIE_NAME+'='+createSession(1)};
    const gamesRoute=(await import('../server/src/routes/games.ts')).default;
    const times=[],library=[],stall=[];
    let insightBytes=0,libraryBytes=0;
    for(let i=0;i<3;i++) {
      const start=performance.now();
      const response=await route.request('/',{headers});
      assert.equal(response.status,200);
      const raw=await response.text();
      insightBytes=Buffer.byteLength(raw);
      const data=JSON.parse(raw);
      assert.equal(data.games_total,count);
      assert.equal(data.games_analyzed,expected);
      times.push(Math.round(performance.now()-start));
      // One scheduled turn spanning synchronous route work. This is a
      // diagnostic delay sample, not a sustained-load event-loop p95.
      const begin=performance.now();
      const timer=new Promise(resolve=>setImmediate(()=>resolve(Math.round(performance.now()-begin))));
      const page=await gamesRoute.request('/?limit=40',{headers});
      assert.equal(page.status,200);
      const pageRaw=await page.text();
      libraryBytes=Buffer.byteLength(pageRaw);
      const result=JSON.parse(pageRaw);
      assert.equal(result.total,count);
      assert.equal(result.games.length,Math.min(40,count));
      assert.deepEqual(result.games.map(g=>g.id),Array.from({length:Math.min(40,count)},(_,j)=>count-j));
      assert.equal(result.games.filter(g=>g.analyzed===1).length,Math.min(count,40)-(expected<count&&count<=40?1:0));
      library.push(Math.round(performance.now()-begin));
      stall.push(await timer);
    }
    console.log(JSON.stringify({insights_ms:times,library_ms:library,library_turn_delay_ms:stall,insights_bytes:insightBytes,library_bytes:libraryBytes,max_rss_kib:process.resourceUsage().maxRSS}));
  } finally {db.close();}
  process.exit(0);
}

const count = Number(process.argv[2] ?? 30);
assert(Number.isSafeInteger(count) && count >= 1 && count <= 12000, 'game count must be 1..12000');
const maxPlies=Number(process.argv[3]??40);
assert(Number.isSafeInteger(maxPlies)&&maxPlies>=1&&maxPlies<=200);
const scratch = mkdtempSync(join(tmpdir(), 'patzer-insights-evidence-budget-'));
Object.assign(process.env, { DB_PATH: join(scratch, 'test.db'), SESSION_SECRET: secret, ENGINE_BACKEND: 'local', OIDC_ISSUER: '', OIDC_CLIENT_ID: '' });
let db;
try {
  ({ db } = await import('../server/src/db.ts'));
  const { saveFixtureAnalysis } = await import('../server/test/fixtures/admittedAnalysis.ts');
  const {materializePersonalSummaryBatch}=await import('../server/src/chess/personalAnalysisSummary.ts');
  db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(1,'synthetic','unused','user')").run();
  db.prepare("INSERT INTO profiles(user_id,display_name) VALUES(1,'Synthetic')").run();
  const insert = db.prepare("INSERT INTO games(id,user_id,source,pgn,result,user_color,end_time) VALUES(?,1,'imported',?,'win','white',?)");
  let seed = 3789532;
  let plies = 0;
  db.transaction(() => {
    for (let i = 1; i <= count; i++) {
      const board = new Chess();
      for (let j = 0; j < maxPlies && !board.isGameOver(); j++) {
        const moves = board.moves({ verbose: true });
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        board.move(moves[seed % moves.length]);
        // Zero synthetic scores cannot attest a checkmate. Keep this corpus
        // nonterminal rather than weakening the admission gate.
        if (board.isGameOver()) { board.undo(); break; }
      }
      insert.run(i, board.pgn(), new Date(1700000000000 + i * 1000).toISOString());
      plies += saveFixtureAnalysis(db, i).moves.length;
    }
  })();
  const fresh=(expected=count)=>JSON.parse(execFileSync(process.execPath,
    ['--import','tsx',fileURLToPath(import.meta.url),'--read',join(scratch,'test.db'),String(count),String(expected)],
    {encoding:'utf8',timeout:300_000}).trim().split('\n').at(-1));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM analysis_personal_summaries').get().n,count);
  const signed_restart=fresh();
  db.prepare('DELETE FROM analysis_personal_summaries').run();
  const legacy_restart=fresh();
  const start=performance.now();
  let after=0,written=0;
  for (;;) {
    const batch=materializePersonalSummaryBatch(db,after,100);
    written+=batch.written;after=batch.last_id;
    if(!batch.has_more)break;
  }
  assert.equal(written,count);
  const backfill_ms=Math.round(performance.now()-start);
  const backfilled_restart=fresh();
  db.prepare("UPDATE analysis_personal_summaries SET signature=? WHERE game_id=1").run('0'.repeat(64));
  const tampered_summary_restart=fresh();
  db.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=1").run();
  const corrupt_evidence_restart=fresh(count-1);
  console.log(JSON.stringify({games:count,plies,max_plies:maxPlies,signed_restart,legacy_restart,
    backfill_ms,backfilled_restart,tampered_summary_restart,corrupt_evidence_restart,corruption_control:'PASS'},null,2));
} finally { db?.close(); rmSync(scratch, { recursive: true, force: true }); }
