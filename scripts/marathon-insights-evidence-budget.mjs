#!/usr/bin/env node
// Diagnostic, not a performance acceptance gate. Complete legal synthetic
// trajectories and synthetic scores; no engine/provider calls or user data.
// Run from repository root: node --import tsx scripts/marathon-insights-evidence-budget.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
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
  const count=Number(process.argv[4]), corrupt=Number(process.argv[5]), order=process.argv[6];
  const oracle=JSON.parse(readFileSync(join(file,'..','oracle.json'),'utf8'));
  const own=oracle.filter(x=>x.owner===1), valid=own.filter(x=>x.id!==corrupt), measured=valid.filter(x=>x.personal!==null);
  const expectedQuality={brilliant:0,great:0,best:0,excellent:0,good:0,book:0,forced:0,inaccuracy:0,mistake:0,blunder:0,miss:0};
  for(const x of valid)for(const [k,n] of Object.entries(x.quality))expectedQuality[k]+=n;
  const {db}=await import('../server/src/db.ts');
  try {
    const {createSession,SESSION_COOKIE_NAME}=await import('../server/src/auth/sessions.ts');
    const route=(await import('../server/src/routes/insightsV2.ts')).default;
    const headers={Cookie:SESSION_COOKIE_NAME+'='+createSession(1)};
    const gamesRoute=(await import('../server/src/routes/games.ts')).default;
    const times=[],library=[],stall=[],insightStall=[];
    let insightBytes=0,libraryBytes=0;
    async function insights() {
      const start=performance.now();
      const timer=new Promise(resolve=>setImmediate(()=>resolve(Math.round(performance.now()-start))));
      const response=await route.request('/',{headers});
      assert.equal(response.status,200);
      const raw=await response.text();
      insightBytes=Buffer.byteLength(raw);
      const data=JSON.parse(raw);
      times.push(Math.round(performance.now()-start));insightStall.push(await timer);
      assert.equal(data.games_total,count);
      assert.equal(data.games_eligible,count);
      assert.equal(data.games_analyzed,valid.length);
      assert.deepEqual(data.move_quality.counts,expectedQuality);
      assert.deepEqual(data.move_quality.brilliant,[]);
      assert(Object.values(data.mistake_taxonomy).every(x=>x===0));
      assert.deepEqual(data.phase_samples,{opening:0,middlegame:0,endgame:0});
      assert.equal(data.personal_puzzle_positions,false);
      assert.deepEqual(data.time_class_stats.other,{games:count,analyzed_games:valid.length,accuracy_games:measured.length,wins:count,draws:0,losses:0,avg_accuracy:measured.length?100:null});
      assert.deepEqual(data.accuracy_trend,measured.slice(-50).map(x=>({t:x.time,acc:100,result:'win'})));
      assert.equal(data.rating_trajectory_counts.rapid,count*3);
      const ratings=data.rating_trajectory.rapid;
      assert(ratings.length<=320);
      assert.equal(ratings[0].r,500);assert.equal(ratings.at(-1).r,1000+((count*3-1)%200));
      assert.equal(Math.min(...ratings.map(x=>x.r)),500);assert.equal(Math.max(...ratings.map(x=>x.r)),2700);
    }
    async function lib() {
      const begin=performance.now();
      const timer=new Promise(resolve=>setImmediate(()=>resolve(Math.round(performance.now()-begin))));
      const page=await gamesRoute.request('/?limit=40',{headers});
      assert.equal(page.status,200);
      const pageRaw=await page.text();
      libraryBytes=Buffer.byteLength(pageRaw);
      const result=JSON.parse(pageRaw);
      library.push(Math.round(performance.now()-begin));stall.push(await timer);
      assert.equal(result.total,count);
      const expected=own.slice(-40).reverse();
      assert.deepEqual(result.games.map(g=>g.id),expected.map(x=>x.id));
      for(let i=0;i<expected.length;i++){
        const g=result.games[i], x=expected[i], bad=x.id===corrupt;
        assert.equal(g.analyzed,bad?0:1);
        assert.equal(g.accuracy_white,bad?null:x.white);
        assert.equal(g.accuracy_black,bad?null:x.black);
        assert.equal(g.user_color,x.color);
      }
    }
    for(let i=0;i<3;i++) {
      if(order==='library-first'){await lib();await insights();}
      else {await insights();await lib();}
    }
    const otherHeaders={Cookie:SESSION_COOKIE_NAME+'='+createSession(2)};
    const other=await route.request('/',{headers:otherHeaders});
    const otherData=await other.json();
    assert.equal(otherData.games_total,1);assert.equal(otherData.games_analyzed,1);
    assert.equal(otherData.move_quality.counts.excellent,2);
    assert.equal(otherData.rating_trajectory_counts.rapid,0);
    console.log(JSON.stringify({order,insights_ms:times,insights_turn_delay_ms:insightStall,library_ms:library,library_turn_delay_ms:stall,insights_bytes:insightBytes,library_bytes:libraryBytes,max_rss_kib:process.resourceUsage().maxRSS,oracle:'PASS',owner_isolation:'PASS'}));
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
  db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(2,'other-synthetic','unused','user')").run();
  db.prepare("INSERT INTO profiles(user_id,display_name) VALUES(2,'Other synthetic')").run();
  const insert = db.prepare("INSERT INTO games(id,user_id,source,pgn,result,user_color,end_time) VALUES(?,?,'imported',?,'win',?,?)");
  const rating=db.prepare("INSERT INTO rating_history(game_id,user_id,time_class,rating_before,rating_after,rd_before,rd_after,created_at) VALUES(?,1,'rapid',1000,?,100,100,?)");
  let seed = 3789532;
  let plies = 0;
  const oracle=[];
  db.transaction(() => {
    for (let i = 1; i <= count; i++) {
      const board = new Chess();
      // Independent reference: directly count each actor's legal choices
      // before playing. All synthetic scores are neutral, so non-book,
      // non-forced choices have 100 accuracy and excellent quality.
      const color=i%7===0?null:i%2===0?'black':'white';
      const actor=color==='white'?'w':color==='black'?'b':null;
      const quality={excellent:0,book:0,forced:0},eligible={w:0,b:0},book=[];
      for (let j = 0; j < maxPlies && !board.isGameOver(); j++) {
        const moves = board.moves({ verbose: true }), turn=board.turn();
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        board.move(moves[seed % moves.length]);
        if (board.isGameOver()) { board.undo(); break; }
        const kind=moves.length===1?'forced':j===0&&i%3===0?'book':'excellent';
        if(kind==='book')book.push(j+1);
        if(kind==='excellent')eligible[turn]++;
        if(turn===actor)quality[kind]++;
      }
      const time=new Date(1700000000000+i*1000).toISOString();
      insert.run(i,1,board.pgn(),color,time);
      const expected={owner:1,id:i,color,time,quality,white:eligible.w?100:null,black:eligible.b?100:null,personal:actor&&eligible[actor]?100:null};
      oracle.push(expected);
      plies += saveFixtureAnalysis(db, i,{book}).moves.length;
      for(let j=0;j<3;j++){
        const k=(i-1)*3+j;
        rating.run(i,k===0?500:k===1?2700:1000+k%200,new Date(1700000000000+k*1000).toISOString());
      }
    }
    insert.run(count+1,2,'1. e4 e5 2. Nf3 Nc6 *','white','2023-11-14T22:13:20.000Z');
    saveFixtureAnalysis(db,count+1);
  })();
  writeFileSync(join(scratch,'oracle.json'),JSON.stringify(oracle));
  const fresh=(corrupt=0,order='insights-first')=>JSON.parse(execFileSync(process.execPath,
    ['--import','tsx',fileURLToPath(import.meta.url),'--read',join(scratch,'test.db'),String(count),String(corrupt),order],
    {encoding:'utf8',timeout:300_000}).trim().split('\n').at(-1));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM analysis_personal_summaries').get().n,count+1);
  const signed_restart=fresh();
  const signed_library_first_restart=fresh(0,'library-first');
  db.prepare('DELETE FROM analysis_personal_summaries').run();
  const legacy_restart=fresh();
  const legacy_library_first_restart=fresh(0,'library-first');
  const start=performance.now();
  let after=0,written=0;
  for (;;) {
    const batch=materializePersonalSummaryBatch(db,after,100);
    written+=batch.written;after=batch.last_id;
    if(!batch.has_more)break;
  }
  assert.equal(written,count+1);
  const backfill_ms=Math.round(performance.now()-start);
  const backfilled_restart=fresh();
  // Forge the numerical content and signature on the newest row, so the
  // independently cold library page must re-admit the exact source.
  const saved=db.prepare('SELECT * FROM analysis_personal_summaries WHERE game_id=?').get(count);
  const forged=JSON.parse(saved.summary_json);forged.library.accuracy_white=1;forged.quality.excellent=999999;
  db.prepare("UPDATE analysis_personal_summaries SET summary_json=?,signature=? WHERE game_id=?").run(JSON.stringify(forged),'0'.repeat(64),count);
  const tampered_summary_restart=fresh(0,'library-first');
  db.prepare("UPDATE analysis_personal_summaries SET summary_json=?,signature=? WHERE game_id=?").run(saved.summary_json,saved.signature,count);
  // Restore exact bytes across an evidence-write ABA; old HMAC must not
  // authorize the new epoch. The independent totals must remain unchanged.
  const before=db.prepare('SELECT moves_json FROM analyses WHERE game_id=?').get(count).moves_json;
  db.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=?").run(count);
  db.prepare("UPDATE analyses SET moves_json=? WHERE game_id=?").run(before,count);
  const aba_restart=fresh(0,'library-first');
  db.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=?").run(count);
  const corrupt_evidence_restart=fresh(count,'library-first');
  console.log(JSON.stringify({games:count,plies,max_plies:maxPlies,signed_restart,legacy_restart,
    signed_library_first_restart,legacy_library_first_restart,backfill_ms,backfilled_restart,tampered_summary_restart,aba_restart,corrupt_evidence_restart,corruption_control:'PASS'},null,2));
} finally { db?.close(); rmSync(scratch, { recursive: true, force: true }); }
