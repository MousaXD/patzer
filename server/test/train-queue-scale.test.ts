import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Chess } from 'chess.js';
import { saveFixtureAnalysis } from './fixtures/admittedAnalysis.js';
import { USER_ANALYSIS_COLUMNS, CURRENT_USER_EVIDENCE_SQL } from '../src/chess/currentUserAnalysis.js';

const temp=mkdtempSync(join(tmpdir(),'patzer-train-queue-scale-'));
process.env.DB_PATH=join(temp,'scale.db');
let db:typeof import('../src/db.js')['db'];
let router:typeof import('../src/routes/train.js')['default'];
let createSession:typeof import('../src/auth/sessions.js')['createSession'];
let cookieName:string;
const fen=new Chess().fen(), today='2026-11-12';

// Deterministic legal full-length trajectories, with synthetic (not engine)
// scores. Reuse a small repertoire to measure long-row admission and queue
// traversal without relying on external games or providers.
function longHistoryCorpus():string[]{
  const result:string[]=[];
  for(let seed=1;result.length<12&&seed<=100;seed++){
    const board=new Chess();board.move('e4');board.move('e5');
    let state=seed;
    while(board.history().length<80&&!board.isGameOver()){
      const moves=board.moves({verbose:true});
      state=(Math.imul(state,1664525)+1013904223)>>>0;
      board.move(moves[state%moves.length]!);
    }
    if(board.history().length===80&&!board.isGameOver())result.push(board.pgn());
  }
  if(result.length!==12)throw Error('full-length synthetic corpus incomplete');
  return result;
}

beforeAll(async()=>{
  ({db}=await import('../src/db.js'));
  router=(await import('../src/routes/train.js')).default;
  const sessions=await import('../src/auth/sessions.js');
  createSession=sessions.createSession;cookieName=sessions.SESSION_COOKIE_NAME;
});
afterAll(()=>{db?.close();rmSync(temp,{recursive:true,force:true});});

describe('exact queue traversal and source-versioned summary reuse',()=>{
  const fullLength=process.env.PATZER_TEST_TRAIN_SCALE_FULL_LENGTH==='1';
  const corpus=fullLength?longHistoryCorpus():['1. e4 e5 *'];
  const sizes=process.env.PATZER_TEST_TRAIN_SCALE_10K==='1'?[100,1000,10000]:[100,1000];
  for(const size of sizes)it(`preserves review priority, exhaustion and fresh-source discovery across ${size} saved games and attempts`,async()=>{
    const owner=size, base=size*10;
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES (?,?,'x','user')").run(owner,'learner-'+size);
    db.prepare('INSERT INTO profiles(user_id,display_name) VALUES (?,?)').run(owner,'Learner');
    const cookie=`${cookieName}=${encodeURIComponent(createSession(owner))}`;
    const game=db.prepare(`INSERT INTO games(id,user_id,source,pgn,white,black,result,end_time,user_color)
      VALUES (?,?,'chesscom',?,'Me','Opponent','loss','2026-11-11','white')`);
    const attempt=db.prepare(`INSERT INTO puzzle_attempts(user_id,game_id,ply,fen,solution_uci,solved,due_on,last_day)
      VALUES (?,?,1,?,'d2d4',?,?,?)`);
    db.transaction(()=>{
      for(let i=1;i<=size;i++){
        const id=base+i;
        game.run(id,owner,corpus[i%corpus.length]);
        saveFixtureAnalysis(db,id,i<=4?{scores:[600,0,0],best:{1:'d4'}}:{});
        // Three real due rows, one deliberately stale due row, and a large
        // historical solved population that must not enter the due queue.
        attempt.run(owner,id,fen,i<=4?0:1,i===1?null:i<=4?'2026-11-10':null,'2026-11-09');
      }
      db.prepare("UPDATE games SET pgn='1. Nf3 d5 *' WHERE id=?").run(base+4);
    })();
    async function next(q=''){
      const res=await router.request(`/next?today=${today}${q}`,{headers:{Cookie:cookie}});
      expect(res.status).toBe(200);return res.json();
    }
    const before=db.prepare('SELECT * FROM puzzle_attempts WHERE user_id=? ORDER BY id').all(owner);
    const start=performance.now();
    expect(await next()).toMatchObject({due:3,puzzle:{game_id:base+1,ply:1,review:true}});
    expect(await next(`&skip=${base+1}:1`)).toMatchObject({due:3,puzzle:{game_id:base+2,review:true}});
    expect(await next(`&skip=${base+1}:1,${base+2}:1`)).toMatchObject({due:3,puzzle:{game_id:base+3,review:true}});
    expect(await next(`&game_id=${base+3}`)).toMatchObject({due:3,puzzle:{game_id:base+3,review:true}});
    const exhausted=`&skip=${base+1}:1,${base+2}:1,${base+3}:1`;
    // The actual production query must not sort full evidence blobs on
    // identical end dates. Test the plan against the seeded database.
    const sql=`SELECT ${USER_ANALYSIS_COLUMNS} FROM analyses a JOIN games g ON g.id=a.game_id
      WHERE g.user_id=? AND g.user_color IN ('white','black') AND (${CURRENT_USER_EVIDENCE_SQL})
      ORDER BY g.end_time DESC,g.id DESC`;
    const plan=()=> (db.prepare('EXPLAIN QUERY PLAN '+sql).all(owner) as {detail:string}[]).map(r=>r.detail);
    expect(plan().some(p=>p.includes('idx_games_owner_end_id'))).toBe(true);
    expect(plan().some(p=>p.includes('TEMP B-TREE'))).toBe(false);
    const cold=performance.now();
    expect(await next(exhausted)).toMatchObject({due:3,puzzle:null,awaiting_analysis:1});
    const firstMs=performance.now()-cold, warm=performance.now();
    expect(await next(exhausted)).toMatchObject({due:3,puzzle:null,awaiting_analysis:1});
    const warmMs=performance.now()-warm;
    if(process.env.PATZER_TEST_TRAIN_SCALE_SUSTAINED==='1'){
      // Opt-in regression envelope for this controlled local fixture, not a
      // service SLA. Exercise both due selection and exhausted traversal.
      const samples:number[]=[];
      const rssStart=process.memoryUsage().rss;
      for(let i=0;i<10;i++){
        expect(await next()).toMatchObject({due:3,puzzle:{game_id:base+1,review:true}});
        const started=performance.now();
        expect(await next(exhausted)).toMatchObject({due:3,puzzle:null,awaiting_analysis:1});
        samples.push(performance.now()-started);
      }
      samples.sort((a,b)=>a-b);
      const p95=samples[Math.ceil(samples.length*.95)-1]!;
      const maxRss=process.resourceUsage().maxRSS;
      const p95Budget=size===10000?6000:1500;
      expect(p95).toBeLessThan(p95Budget);
      expect(maxRss).toBeLessThan(768*1024);
      console.log(JSON.stringify({sustained_games:size,samples:samples.length,p50_ms:Math.round(samples[4]!),p95_ms:Math.round(p95),p95_budget_ms:p95Budget,rss_start_bytes:rssStart,rss_end_bytes:process.memoryUsage().rss,node_peak_rss_kib:maxRss,oracle:'PASS'}));
    }
    if(process.env.PATZER_TEST_TRAIN_SCALE_COMPARE_INDEX==='1'){
      // Disposable fixture only. Compare the same exact committed population,
      // same warm summary cache and same request with/without the new index.
      // Recreate it even if an assertion fails. No bypass of evidence checks.
      let previousMs=0;
      db.exec('DROP INDEX idx_games_owner_end_id');
      try{
        expect(plan().some(p=>p.includes('TEMP B-TREE'))).toBe(true);
        const started=performance.now();
        expect(await next(exhausted)).toMatchObject({due:3,puzzle:null,awaiting_analysis:1});
        previousMs=performance.now()-started;
      }finally{
        db.exec('CREATE INDEX idx_games_owner_end_id ON games(user_id,end_time DESC,id DESC)');
      }
      const started=performance.now();
      expect(await next(exhausted)).toMatchObject({due:3,puzzle:null,awaiting_analysis:1});
      console.log(JSON.stringify({index_comparison:size,legacy_warm_ms:Math.round(previousMs),indexed_warm_ms:Math.round(performance.now()-started),oracle:'PASS'}));
    }
    // Previously negative cached evidence cannot hide a newly admitted
    // mistake. The old attempt's different solution makes it a fresh task.
    saveFixtureAnalysis(db,base+size,{scores:[600,0,0],best:{1:'Nf3'}});
    expect(await next(exhausted)).toMatchObject({due:3,puzzle:{game_id:base+size,review:false,line:['g1f3']}});
    expect(await next('&exclude_solved=0')).toMatchObject({due:3,puzzle:{game_id:base+size,review:false}});
    // Stats also traverse historical attempts. The compact negative summary
    // must not count stale attempts or suppress newly admitted evidence.
    const stats=await router.request(`/stats?today=${today}`,{headers:{Cookie:cookie}});
    expect(stats.status).toBe(200);
    expect(await stats.json()).toMatchObject({total:size,current_total:3,current_solved:0,outdated_attempts:size-3,due:3});
    expect(db.prepare('SELECT * FROM puzzle_attempts WHERE user_id=? ORDER BY id').all(owner)).toEqual(before);
    expect(db.prepare('SELECT COUNT(*) AS n FROM personal_practice_events WHERE user_id=?').get(owner)).toEqual({n:0});
    console.log(JSON.stringify({synthetic_games:size,attempts:size,plies_per_game:fullLength?80:2,corpus_size:corpus.length,first_exhausted_ms:Math.round(firstMs),warm_exhausted_ms:Math.round(warmMs),reads_and_stats_ms:Math.round(performance.now()-start),max_rss_kib:process.resourceUsage().maxRSS,oracle:'PASS'}));
  },fullLength?600_000:120_000);
});
