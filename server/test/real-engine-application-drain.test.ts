// Opt-in native fixture: actual owned Stockfish processes, no external
// inference or live data. A bounded sample of full-length generated legal games is
// real-engine-scored, not a representative human-game performance corpus.
import {afterAll,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Chess} from 'chess.js';
const binary=process.env.PATZER_TEST_STOCKFISH;
const enabled=!!binary&&existsSync(binary);
const sampleCount=process.env.PATZER_TEST_REAL_HISTORY_GAMES==='12'?12:2;
const dir=mkdtempSync(join(tmpdir(),'patzer-real-drain-'));
process.env.DB_PATH=join(dir,'fixture.db');
process.env.ENGINE_BACKEND='local';
if(enabled)process.env.STOCKFISH_PATH=binary!;
process.env.STOCKFISH_THREADS='1';process.env.STOCKFISH_HASH='16';
process.env.STOCKFISH_MAX_PROCESSES='3';process.env.STOCKFISH_MAX_THREADS='3';process.env.STOCKFISH_MAX_HASH_MB='96';
const {db}=await import('../src/db.js');
const {applicationDrain,observeApplicationDrain}=await import('../src/applicationDrain.js');
const {ownerAnalysisAdmission}=await import('../src/chess/analysisAgentWork.js');
const {engineProcessBudgetSnapshot}=await import('../src/chess/engineProcessBudget.js');
const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
const {default:route}=await import('../src/routes/analyze.js');
const {admitStoredAnalysis,loadAnalysisSnapshot}=await import('../src/chess/analysisSource.js');
afterAll(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
const boardFor=(seed:number)=>{
  for(let retry=0;retry<20;retry++){
    const board=new Chess();
    const openings=[['e4','e5'],['d4','d5'],['c4','e5'],['Nf3','d5'],['e4','c5'],['d4','Nf6']];
    for(const move of openings[(seed-1)%openings.length]!)board.move(move);
    let state=seed+retry*31;
    while(board.history().length<80&&!board.isGameOver()){
      const moves=board.moves({verbose:true});state=(Math.imul(state,1664525)+1013904223)>>>0;board.move(moves[state%moves.length]!);
    }
    if(board.history().length===80&&!board.isGameOver())return board;
  }
  throw Error('fixture corpus incomplete');
};
it.skipIf(!enabled)('scores bounded pairs of full games concurrently, rejects competing positions, then drains active native analysis without overwriting evidence',async()=>{
  const boards=Array.from({length:sampleCount},(_,i)=>boardFor(i+1));
  const competitor=sampleCount+1;
  const cookies=new Map<number,string>();
  for(let id=1;id<=competitor;id++){
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(?,?,'unused','user')").run(id,'fixture-'+id);
    db.prepare('INSERT INTO profiles(user_id,display_name) VALUES(?,?)').run(id,'Fixture');
    cookies.set(id,SESSION_COOKIE_NAME+'='+createSession(id));
  }
  for(const [i,board] of boards.entries())db.prepare("INSERT INTO games(id,user_id,source,pgn,user_color,result) VALUES(?,?,'imported',?,'white','draw')").run(i+1,i+1,board.pgn());
  const post=(id:number,path:string,body:unknown)=>route.request(path,{method:'POST',headers:{Cookie:cookies.get(id)!,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const start=performance.now();
  for(let first=1;first<=sampleCount;first+=2){
    const full=[first,first+1].map(id=>post(id,'/',{game_id:id,depth:8}));
    await vi.waitFor(()=>expect(engineProcessBudgetSnapshot().active.processes).toBe(2),{timeout:10000});
    const blocked=await post(competitor,'/position',{fen:new Chess().fen(),depth:8,lines:1});
    expect(blocked.status).toBe(429);
    const results=await Promise.all(full);
    for(const response of results)expect(response.status).toBe(200);
    expect(engineProcessBudgetSnapshot().active.processes).toBe(0);
  }
  for(const [i,board] of boards.entries()){
    const snapshot=loadAnalysisSnapshot(db,i+1,i+1)!;
    const admitted=admitStoredAnalysis(snapshot.game,snapshot.analysis!);
    expect(admitted.status).toBe('valid');
    if(admitted.status!=='valid')throw Error('real analysis not admitted');
    expect(admitted.analysis.moves).toHaveLength(80);
    expect(admitted.analysis.engine_provenance?.actual_backend).toBe('local');
    expect(admitted.analysis.moves.map(m=>[m.fen_before,m.fen_after])).toEqual(board.history({verbose:true}).map(m=>[m.before,m.after]));
  }
  expect(ownerAnalysisAdmission.inUse).toBe(0);
  expect(engineProcessBudgetSnapshot().active.processes).toBe(0);
  const scoreMs=Math.round(performance.now()-start);
  const before=db.prepare('SELECT * FROM analyses ORDER BY game_id').all();
  const active=[1,2].map(id=>post(id,'/',{game_id:id,depth:18,force:true}));
  await vi.waitFor(()=>expect(engineProcessBudgetSnapshot().active.processes).toBe(2),{timeout:10000});
  // These are two app-owned real children, never arbitrary host processes.
  // Abort while analysis is in flight, not merely after an idle game closes.
  const drainStart=performance.now();applicationDrain.begin();
  const denied=await post(competitor,'/position',{fen:new Chess().fen(),depth:8,lines:1});
  expect(denied.status).toBe(503);
  for(const response of await Promise.all(active))expect(response.status).toBe(503);
  expect(await observeApplicationDrain(applicationDrain,[Promise.resolve()],()=>ownerAnalysisAdmission.inUse===0&&engineProcessBudgetSnapshot().active.processes===0)).toBe('drained');
  expect(db.prepare('SELECT * FROM analyses ORDER BY game_id').all()).toEqual(before);
  expect(engineProcessBudgetSnapshot().active).toEqual({processes:0,threads:0,hashMb:0});
  console.log(JSON.stringify({real_engine_generated_games:sampleCount,plies_per_game:80,depth:8,competing_position_rejected:true,score_ms:scoreMs,drain_ms:Math.round(performance.now()-drainStart),node_peak_rss_kib:process.resourceUsage().maxRSS,source_unchanged:true}));
},120_000);
