/** Real Patzer API integration test against an isolated disposable DB. Never touches the original DB. */
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root=resolve(fileURLToPath(new URL('.',import.meta.url)),'../..');
const source=resolve(process.env.PATZER_SOURCE || root);
const stockfish=resolve(process.env.STOCKFISH_PATH || join(source,'bin/stockfish'));
const binaryHash=createHash('sha256').update(readFileSync(stockfish)).digest('hex');
// Do not inherit production credentials, provider URLs, proxies or NODE_OPTIONS.
const cleanEnv={PATH:process.env.PATH,HOME:process.env.HOME,LANG:'C.UTF-8'};
if(existsSync(new URL('./.env',import.meta.url))) throw Error('Refusing integration test with bridge .env present');
const require=createRequire(join(source,'package.json'));
const Database=require('better-sqlite3');
const tmp=mkdtempSync(join(tmpdir(),'patzer-audit-'));
const dbPath=join(tmp,'chess.db');
const username='mcp_audit';
const password='Temporary_Audit_Password_2026!';
const key='x'.repeat(64);
const passwordFile=join(tmp,'patzer-password');
writeFileSync(passwordFile,password,{mode:0o600});
const processes=[];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function port(){const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function wait(url){let last;for(let i=0;i<80;i++){try{const r=await fetch(url,{signal:AbortSignal.timeout(1000)});if(r.ok)return;}catch(e){last=e;}await sleep(100);}throw Error(`No response from ${url}: ${last}`);}
function launch(cmd,args,opts){const p=spawn(cmd,args,{...opts,stdio:['ignore','pipe','pipe']});p._err='';p.stderr.on('data',d=>p._err+=(String(d)).slice(0,2500));processes.push(p);return p;}
async function rpc(mcp,method,params={}){const r=await fetch(mcp,{method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json','accept':'application/json,text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(120000)}); assert.equal(r.status,200,`MCP status ${r.status}`);return r.json();}
// Keep a single subprocess alive across requests, including revocation.
// Never print credentials or raw RPC output on failure.
async function withStdio(env, run) {
  const child=spawn(process.execPath,[fileURLToPath(new URL('./stdio.mjs',import.meta.url))],{env,stdio:['pipe','pipe','pipe']});
  processes.push(child);
  child.stderr.resume();
  const closed=once(child,'close');
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  const iterator=lines[Symbol.asyncIterator]();
  let id=0;
  async function call(method,params={}) {
    const requestId=++id;
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:requestId,method,params})+'\n');
    let timeout;
    try {
      const next=await Promise.race([iterator.next(),new Promise((_,reject)=>{
        timeout=setTimeout(()=>reject(Error('stdio RPC timeout')),120000);
      })]);
      assert.equal(next.done,false,'stdio exited before reply');
      const response=JSON.parse(next.value);
      assert.equal(response.jsonrpc,'2.0');
      assert.equal(response.id,requestId);
      assert.ok(response.result,'expected RPC result');
      return response.result;
    } finally {clearTimeout(timeout);}
  }
  try {
    const init=await call('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'scratch-audit',version:'1'}});
    assert.equal(init.serverInfo.name,'patzer-mcp');
    await run(call);
    child.stdin.end();
    const [code]=await closed;
    assert.equal(code,0,'stdio child exit');
  } finally {
    lines.close();
    if(child.exitCode===null && child.signalCode===null) child.kill('SIGTERM');
    await closed;
  }
}
const tool=(call,name,args={})=>call('tools/call',{name,arguments:args});
function resultData(result) {
  assert.equal(result.isError,undefined,'expected successful tool result');
  return JSON.parse(result.content[0].text);
}
function denied(result,pattern) {
  assert.equal(result.isError,true,'expected denied tool');
  assert.match(result.content[0].text,pattern);
}
try {
  const appPort=await port(),mcpPort=await port();
  // Preload a fetch guard in the server process. Only literal loopback HTTP
  // is allowed; no external imports, hosted engines, or inference endpoints.
  const guard=join(tmp,'network-guard.mjs');
  writeFileSync(guard,`const original=globalThis.fetch; globalThis.fetch=(input,opts)=>{const url=new URL(typeof input==='string'||input instanceof URL?input:input.url); if(url.hostname==='api.chess.com'&&url.protocol==='https:'&&opts?.redirect==='error'){
    const h=new Headers(opts.headers);if(h.has('authorization')||h.has('cookie'))throw Error('public provider credentials leaked');
    const root='/pub/player/audit_public';const month='https://api.chess.com'+root+'/games/2026/11';
    const respond=v=>Promise.resolve(new Response(JSON.stringify(v),{headers:{'content-type':'application/json'}}));
    if(url.pathname===root)return respond({username:'audit_public'});
    if(url.pathname===root+'/games/archives')return respond({archives:[month]});
    if(url.href===month)return respond({games:[{url:'https://www.chess.com/game/live/456',rules:'chess',pgn:'1. e4 e5 1-0',end_time:1700000000,white:{username:'audit_public',result:'win',rating:1200},black:{username:'opponent',result:'resigned',rating:1200},time_class:'blitz',time_control:'180'}]});
    throw Error('unexpected public provider route');
  } if(url.origin==='https://lichess.org'&&url.pathname==='/api/games/user/audit_public'&&opts?.redirect==='error'){
    const h=new Headers(opts.headers);if(h.has('authorization')||h.has('cookie'))throw Error('public provider credentials leaked');
    const g={id:'audit123',rated:false,variant:'standard',speed:'blitz',createdAt:1700000000000,lastMoveAt:1700000010000,status:'resign',winner:'white',players:{white:{user:{name:'Audit_public',id:'audit_public'},rating:1200},black:{user:{name:'Opponent',id:'opponent'},rating:1200}},clock:{initial:180,increment:0},pgn:'1. e4 e5 1-0'};
    return Promise.resolve(new Response(JSON.stringify(g)+'\\n',{headers:{'content-type':'application/x-ndjson'}}));
  } if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.port!==process.env.PORT) throw Error('external network disabled in integration test'); return original(input,{...opts,redirect:'error'});};`);
  const app=launch(join(source,'node_modules/.bin/tsx'),['server/src/index.ts'],{cwd:source,env:{...cleanEnv,NODE_OPTIONS:'--import='+guard,DB_PATH:dbPath,STOCKFISH_PATH:stockfish,PORT:String(appPort),HOST:'127.0.0.1',ENGINE_BACKEND:'local',CHESSCOM_SYNC_MINUTES:'0',PATZER_LOCAL_MCP_LEGACY:'true',PATZER_LOCAL_MCP_GRANTS:'true',PATZER_LOCAL_MCP_COMPUTE:'true',PATZER_LOCAL_MCP_IMPORTS:'true',SESSION_SECRET:'AuditOnly_NotProduction_OnlyTest_2026'}});
  const api=`http://127.0.0.1:${appPort}`;
  try{await wait(api+'/api/health');}catch(e){throw Error(e.message+'; Patzer stderr '+app._err);}
  const setup=await fetch(api+'/api/setup/init',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'patzer'},body:JSON.stringify({username,password,display_name:'Audit User',language:'en'})});
  assert.equal(setup.status,200,`Patzer setup failed: ${await setup.text()}`);
  const cookie=setup.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie,'setup must issue a browser session');
  async function apiCall(path,{method='GET',body,token,cookieHeader}={}){
    return fetch(api+path,{method,redirect:'error',headers:{'X-Requested-With':'patzer',
      ...(body===undefined?{}:{'Content-Type':'application/json'}),
      ...(token?{Authorization:'Bearer '+token}:{}),
      ...(cookieHeader?{Cookie:cookieHeader}:{})},
      body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(120000)});
  }
  async function issue(body){
    const r=await apiCall('/api/mcp-grants',{method:'POST',body,cookieHeader:cookie});
    assert.equal(r.status,201,'grant issuance');
    return r.json();
  }
  const db=new Database(dbPath);
  const pgn='[Event "Audit"]\n[Site "Local"]\n[Date "2026.11.07"]\n[Round "1"]\n[White "Test"]\n[Black "Opponent"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0';
  const id=Number(db.prepare('INSERT INTO games (user_id,source,pgn,white,black,result,user_color) VALUES (1,\'imported\',?,?,?,?,?)').run(pgn,'Test','Opponent','win','white').lastInsertRowid);
  db.close();
  const read=await issue({});
  const compute=await issue({scope:'local_analysis'});
  assert.equal(read.scope,'cached_game_reads');
  assert.equal(compute.scope,'local_analysis');
  const identity=await apiCall('/api/mcp-grants/identity',{token:compute.grant});
  assert.equal(identity.status,200);
  const identityBody=await identity.json();
  assert.equal(identityBody.user.id,1);assert.equal(identityBody.user.username,username);
  assert.match(identityBody.user.created_at,/^\d{4}-\d{2}-\d{2} /);
  assert.equal(identityBody.scope,'local_analysis');
  const fen='rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const positionBody={fen,depth:8,lines:1,purpose:'study'};
  const post=(path,token,body,cookieHeader)=>apiCall(path,{method:'POST',token,body,cookieHeader});
  assert.equal((await post('/api/analyze/position',read.grant,positionBody,cookie)).status,403);
  assert.equal((await post('/api/analyze/position','invalid',positionBody,cookie)).status,403);
  assert.equal((await post('/api/games/'+id+'/review',compute.grant,{},cookie)).status,403);
  assert.equal((await apiCall('/api/mcp-read/games',{token:compute.grant,cookieHeader:cookie})).status,401);
  assert.equal((await apiCall('/api/mcp-read/games',{token:read.grant})).status,200);
  // Audit every actual grant bridge fetch (without storing secrets). The
  // preload refuses password login, cookies, redirects and non-local URLs.
  const stdioGuard=join(tmp,'stdio-guard.mjs');
  const requestLog=join(tmp,'stdio-requests.log');
  writeFileSync(requestLog,'',{mode:0o600});
  writeFileSync(stdioGuard,`import {appendFileSync} from 'node:fs'; const original=globalThis.fetch; globalThis.fetch=(input,opts)=>{const url=new URL(typeof input==='string'||input instanceof URL?input:input.url); const headers=new Headers(opts?.headers); const method=opts?.method||'GET'; appendFileSync(process.env.AUDIT_REQUEST_LOG,JSON.stringify({method,path:url.pathname})+'\\n'); if(url.origin!==process.env.PATZER_URL||url.pathname==='/api/auth/login'||headers.has('cookie')||!/^Bearer patzer_(?:mcp|import)_/.test(headers.get('authorization')||'')||opts?.redirect!=='error') throw Error('unexpected grant transport request'); return original(input,opts);};`);
  const requests=()=>readFileSync(requestLog,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
  const grantEnv=(g,scope,overrides={})=>{
    const file=join(tmp,'grant-'+scope+'-'+g.id);
    writeFileSync(file,g.grant,{mode:0o600});
    return {...cleanEnv,NODE_OPTIONS:'--import='+stdioGuard,AUDIT_REQUEST_LOG:requestLog,
      PATZER_URL:api,PATZER_USERNAME:username,PATZER_OWNER_ID:'1',
      PATZER_MCP_GRANT_FILE:file,PATZER_MCP_GRANT_SCOPE:scope,
      PATZER_PASSWORD_FILE:join(tmp,'nonexistent-password'),PATZER_ALLOW_LEGACY_TOOLS:'true',...overrides};
  };
  const readEnv=grantEnv(read,'cached_game_reads');
  const computeEnv=grantEnv(compute,'local_analysis');
  await withStdio(readEnv,async call=>{
    assert.deepEqual((await call('tools/list')).tools.map(t=>t.name),['list_games','get_game','get_game_review']);
    const before=requests().length;
    denied(await tool(call,'analyze_game',{game_id:id}),/unavailable/);
    denied(await tool(call,'import_chesscom_games',{username:'test'}),/unavailable/);
    assert.equal(requests().length,before);
    assert.equal(resultData(await tool(call,'list_games',{limit:10})).games[0].id,id);
    assert.deepEqual(resultData(await tool(call,'get_game',{game_id:id})).game.moves.slice(0,2),['e2e4','e7e5']);
    assert.equal(resultData(await tool(call,'get_game_review',{game_id:id})).evidence_status,'missing');
    const revoked=await apiCall('/api/mcp-grants/'+read.id,{method:'DELETE',cookieHeader:cookie});
    assert.equal(revoked.status,200);
    const mark=requests().length;
    denied(await tool(call,'get_game',{game_id:id}),/session expired/);
    denied(await tool(call,'get_game',{game_id:id}),/connection invalidated/);
    assert.deepEqual(requests().slice(mark),[{method:'GET',path:'/api/mcp-grants/identity'}]);
  });
  console.log('PASS: real read-grant stdio discovery, cached reads, zero-call denials and persistent revocation');
  for(const [overrides,pattern] of [[{PATZER_OWNER_ID:'2'},/identity mismatch/],[{PATZER_MCP_GRANT_SCOPE:'cached_game_reads'},/scope mismatch/]]) {
    await withStdio({...computeEnv,...overrides},async call=>{
      const name=overrides.PATZER_MCP_GRANT_SCOPE?'get_game':'analyze_game';
      const mark=requests().length;
      denied(await tool(call,name,{game_id:id}),pattern);
      denied(await tool(call,name,{game_id:id}),/connection invalidated/);
      assert.deepEqual(requests().slice(mark),[{method:'GET',path:'/api/mcp-grants/identity'}]);
    });
  }
  console.log('PASS: real stdio owner and scope mismatch, no fallback or second upstream request');
  // Run real local computation with no browser cookie, before legacy calls
  // can populate the analysis cache.
  assert.equal((await post('/api/analyze/position',compute.grant,{fen,depth:8})).status,400);
  assert.equal((await post('/api/analyze/position',compute.grant,{...positionBody,purpose:'live'})).status,400);
  const pos=await post('/api/analyze/position',compute.grant,positionBody);
  assert.equal(pos.status,200,'scoped position analysis');
  const posBody=await pos.json();
  assert.equal(posBody.engine_provenance.actual_backend,'local');
  assert.equal(posBody.engine_provenance.local.binary_sha256,binaryHash);
  assert.ok(posBody.lines.length>0);
  const full=await post('/api/analyze',compute.grant,{game_id:id,depth:8});
  assert.equal(full.status,200,'scoped game analysis');
  const fullBody=await full.json();
  assert.equal(fullBody.cached,false);
  assert.equal(fullBody.analysis.engine_provenance.actual_backend,'local');
  assert.equal(fullBody.analysis.engine_provenance.local.binary_sha256,binaryHash);
  console.log('PASS: real scoped position and game computation, pinned binary, exact grant scope');
  // All four learning tools traverse a real stdio bridge and authenticated
  // Hono routes. Scores here are produced by the pinned native engine.
  const learningDb=new Database(dbPath);
  const exercise=Number(learningDb.prepare("INSERT INTO games(user_id,source,pgn,result,user_color) VALUES(1,'imported','1. f3 e5 2. g4 0-1','loss','white')").run().lastInsertRowid);
  const exerciseAnalysis=await post('/api/analyze',compute.grant,{game_id:exercise,depth:8});
  assert.equal(exerciseAnalysis.status,200,'real exercise analysis');
  await exerciseAnalysis.json();
  const stamp=learningDb.prepare('SELECT g.source_revision,a.analysis_generation,g.analysis_epoch FROM games g JOIN analyses a ON a.game_id=g.id WHERE g.id=?').get(exercise);
  assert(stamp);
  const args={game_id:exercise,ply:3,...stamp};
  const count=()=>learningDb.prepare('SELECT COUNT(*) n FROM personal_practice_events').get().n;
  const beforeCredit=count();
  const learningGrant=await issue({include_learning:true});
  try{
    await withStdio(grantEnv(learningGrant,'cached_game_reads',{PATZER_MCP_LEARNING_READS:'true'}),async call=>{
      const names=(await call('tools/list')).tools.map(t=>t.name);
      assert.equal(names.length,7);
      for(const name of ['list_games','get_game','get_game_review','get_learning_summary','get_game_cohort','get_practice_prompt','get_practice_reveal'])assert(names.includes(name));
      const summary=resultData(await tool(call,'get_learning_summary'));
      const rest=await apiCall('/api/insights/v2',{cookieHeader:cookie});
      assert.equal(rest.status,200);
      const insights=await rest.json();
      assert.deepEqual(summary.insights.phase_measurements,insights.phase_measurements);
      for(const phase of Object.values(summary.insights.phase_measurements.phases)){
        assert(Number.isInteger(phase.samples)&&phase.samples>=0);
        if(phase.samples===0)assert.equal(phase.accuracy,null);
        else assert(typeof phase.accuracy==='number'&&phase.accuracy>=0&&phase.accuracy<=100);
      }
      const cohort=resultData(await tool(call,'get_game_cohort',{source:'imported'}));
      const restCohort=await apiCall('/api/insights/v2/cohort?source=imported',{cookieHeader:cookie});
      assert.equal(restCohort.status,200);
      const {as_of_utc:restTime,...restValues}=await restCohort.json();
      const {as_of_utc:mcpTime,...mcpValues}=cohort;
      assert(Number.isFinite(Date.parse(restTime))&&Number.isFinite(Date.parse(mcpTime)));
      assert(Math.abs(Date.parse(restTime)-Date.parse(mcpTime))<5000);
      assert.deepEqual(mcpValues,restValues);
      const prompt=resultData(await tool(call,'get_practice_prompt',args));
      assert.equal(prompt.scope,'blind_saved_position');
      assert.equal(prompt.game_id,exercise);assert.equal(prompt.ply,3);
      assert.deepEqual(Object.keys(prompt).sort(),['analysis_epoch','analysis_generation','exercise_ref','fen','game_id','ply','schema_version','scope','side_to_move','source_revision','study_day','task'].sort());
      const mark=requests().length;
      denied(await tool(call,'get_practice_reveal',{...args,exercise_ref:prompt.exercise_ref,confirm_reveal:false}),/Explicit reveal confirmation/);
      assert.equal(requests().length,mark);
      const reveal=resultData(await tool(call,'get_practice_reveal',{...args,exercise_ref:prompt.exercise_ref,confirm_reveal:true}));
      assert.equal(reveal.scope,'saved_practice_reveal');assert.equal(reveal.practice_credit,'none');
      assert(reveal.saved_line.uci.length>0);
      denied(await tool(call,'get_practice_prompt',{...args,analysis_epoch:args.analysis_epoch+1}),/HTTP 409/);
      assert.equal(count(),beforeCredit);
      assert.equal((await apiCall('/api/mcp-grants/'+learningGrant.id,{method:'DELETE',cookieHeader:cookie})).status,200);
      denied(await tool(call,'get_learning_summary'),/session expired/);
    });
  }finally{learningDb.prepare('DELETE FROM games WHERE id=?').run(exercise);learningDb.close();}
  console.log('PASS: all four learning tools over real stdio, REST phase/cohort parity, blind/reveal consent, stale epoch and no practice credit');
  // Separate game ensures the stdio computation is not a cache hit from
  // the direct HTTP test above.
  const stdioDb=new Database(dbPath);
  const stdioGame=Number(stdioDb.prepare("INSERT INTO games(user_id,source,pgn,result,user_color) VALUES(1,'imported',?,'win','white')").run(pgn).lastInsertRowid);
  stdioDb.close();
  await withStdio(computeEnv,async call=>{
    assert.deepEqual((await call('tools/list')).tools.map(t=>t.name),['analyze_game','analyze_position']);
    const mark=requests().length;
    denied(await tool(call,'get_game',{game_id:stdioGame}),/unavailable/);
    denied(await tool(call,'generate_game_review',{game_id:stdioGame}),/unavailable/);
    denied(await tool(call,'analyze_game',{game_id:stdioGame,force:true,confirm_force:true}),/Forced refresh/);
    denied(await tool(call,'analyze_position',{fen}),/Declare purpose/);
    denied(await tool(call,'analyze_position',{fen,purpose:'live'}),/Declare purpose/);
    assert.equal(requests().length,mark);
    const position=resultData(await tool(call,'analyze_position',{fen:fen.replace(' w ',' b '),depth:8,lines:1,purpose:'post_game'}));
    assert.equal(position.engine_provenance.actual_backend,'local');
    assert.equal(position.engine_provenance.local.binary_sha256,binaryHash);
    const game=resultData(await tool(call,'analyze_game',{game_id:stdioGame,depth:8}));
    assert.equal(game.cached,false);
    assert.equal(game.analysis.engine_provenance.local.binary_sha256,binaryHash);
    const activeDb=new Database(dbPath);
    const activeId=Number(activeDb.prepare("INSERT INTO games(user_id,source,pgn,result,user_color,rated) VALUES(1,'pvp','1. e4 *',NULL,'white',1)").run().lastInsertRowid);
    try {
      denied(await tool(call,'analyze_position',positionBody),/HTTP 403/);
      denied(await tool(call,'analyze_game',{game_id:stdioGame,depth:8}),/HTTP 403/);
    } finally {
      activeDb.prepare('DELETE FROM games WHERE id=?').run(activeId);
      activeDb.prepare('DELETE FROM games WHERE id=?').run(stdioGame);
      activeDb.close();
    }
    // Revoke the grant while the same child is running.
    const revoke=await apiCall('/api/mcp-grants/'+compute.id,{method:'DELETE',cookieHeader:cookie});
    assert.equal(revoke.status,200);
    const after=requests().length;
    denied(await tool(call,'analyze_position',positionBody),/session expired/);
    denied(await tool(call,'analyze_position',positionBody),/connection invalidated/);
    assert.deepEqual(requests().slice(after),[{method:'GET',path:'/api/mcp-grants/identity'}]);
  });
  console.log('PASS: real compute-grant stdio, fresh pinned Stockfish, rated-game denial and persistent revocation');
  const httpCompute=await issue({scope:'local_analysis'});
  const liveDb=new Database(dbPath);
  const liveId=Number(liveDb.prepare("INSERT INTO games(user_id,source,pgn,result,user_color,rated) VALUES(1,'pvp','1. e4 *',NULL,'white',1)").run().lastInsertRowid);
  assert.equal((await post('/api/analyze/position',httpCompute.grant,positionBody)).status,403);
  assert.equal((await post('/api/analyze',httpCompute.grant,{game_id:id,depth:8})).status,403);
  liveDb.prepare('UPDATE games SET rated=0 WHERE id=?').run(liveId);
  assert.equal((await post('/api/analyze',httpCompute.grant,{game_id:liveId,depth:8})).status,404);
  liveDb.prepare('DELETE FROM games WHERE id=?').run(liveId);
  liveDb.close();
  const revoke=await apiCall('/api/mcp-grants/'+httpCompute.id,{method:'DELETE',cookieHeader:cookie});
  assert.equal(revoke.status,200);
  assert.equal((await post('/api/analyze/position',httpCompute.grant,positionBody,cookie)).status,403);
  assert.equal((await apiCall('/api/mcp-grants/identity',{token:httpCompute.grant,cookieHeader:cookie})).status,401);
  console.log('PASS: active rated-game denial, unfinished game denial, revocation and no cookie fallback');
  const importDb=new Database(dbPath);
  importDb.prepare("UPDATE profiles SET chesscom_username='audit_public' WHERE user_id=1").run();
  importDb.close();
  const importing=await issue({scope:'local_public_imports',provider:'chesscom',confirm_imports:true});
  await withStdio(grantEnv(importing,'local_public_imports',{PATZER_MCP_IMPORT_PROVIDER:'chesscom'}),async call=>{
    assert.deepEqual((await call('tools/list')).tools.map(t=>t.name),['import_chesscom_games']);
    const mark=requests().length;
    denied(await tool(call,'get_game',{game_id:id}),/unavailable/);
    denied(await tool(call,'import_lichess_games',{username:'audit_public',confirm_import:true}),/unavailable/);
    denied(await tool(call,'import_chesscom_games',{username:'audit_public'}),/confirm_import/);
    assert.equal(requests().length,mark);
    denied(await tool(call,'import_chesscom_games',{username:'wrong',confirm_import:true}),/HTTP 403/);
    assert.deepEqual(resultData(await tool(call,'import_chesscom_games',{username:'audit_public',confirm_import:true})),
      {imported:1,total:1,skipped:0,duplicates:0,enriched:0});
    const check=new Database(dbPath);
    assert.equal(check.prepare("SELECT COUNT(*) AS n FROM games WHERE user_id=1 AND source='chesscom'").get().n,1);
    check.prepare("DELETE FROM games WHERE user_id=1 AND source='chesscom'").run();
    check.close();
    assert.equal((await apiCall(importing.revoke_path,{method:'DELETE',cookieHeader:cookie})).status,200);
    const after=requests().length;
    denied(await tool(call,'import_chesscom_games',{username:'audit_public',confirm_import:true}),/session expired/);
    denied(await tool(call,'import_chesscom_games',{username:'audit_public',confirm_import:true}),/connection invalidated/);
    assert.deepEqual(requests().slice(after),[{method:'GET',path:'/api/mcp-grants/identity'}]);
  });
  console.log('PASS: real exclusive import-grant stdio with mock public provider, consent, ownership, and revocation');
  const lichessDb=new Database(dbPath);
  lichessDb.prepare("UPDATE profiles SET lichess_username='audit_public' WHERE user_id=1").run();lichessDb.close();
  const lichessGrant=await issue({scope:'local_public_imports',provider:'lichess',confirm_imports:true});
  await withStdio(grantEnv(lichessGrant,'local_public_imports',{PATZER_MCP_IMPORT_PROVIDER:'lichess'}),async call=>{
    assert.deepEqual((await call('tools/list')).tools.map(t=>t.name),['import_lichess_games']);
    denied(await tool(call,'import_chesscom_games',{username:'audit_public',confirm_import:true}),/unavailable/);
    denied(await tool(call,'import_lichess_games',{username:'audit_public'}),/confirm_import/);
    const first=resultData(await tool(call,'import_lichess_games',{username:'audit_public',confirm_import:true}));
    assert.equal(first.imported,1);
    const again=resultData(await tool(call,'import_lichess_games',{username:'audit_public',confirm_import:true}));
    assert.equal(again.imported,0);
    const check=new Database(dbPath);
    assert.equal(check.prepare("SELECT COUNT(*) n FROM games WHERE source='lichess' AND user_id=1").get().n,1);
    check.prepare("DELETE FROM games WHERE source='lichess' AND user_id=1").run();check.close();
    assert.equal((await apiCall(lichessGrant.revoke_path,{method:'DELETE',cookieHeader:cookie})).status,200);
    denied(await tool(call,'import_lichess_games',{username:'audit_public',confirm_import:true}),/session expired/);
  });
  console.log('PASS: real Lichess scoped stdio with mocked public export, consent and duplicate protection');
  const bridge=launch(process.execPath,[resolve(fileURLToPath(new URL('./server.mjs',import.meta.url)))],{env:{...cleanEnv,MCP_API_KEY:key,PATZER_USERNAME:username,PATZER_PASSWORD_FILE:passwordFile,PATZER_PASSWORD:'',PATZER_URL:api,PATZER_OWNER_ID:'1',PATZER_ALLOW_LEGACY_TOOLS:'true',MCP_PORT:String(mcpPort)}});
  const mcp=`http://127.0.0.1:${mcpPort}/mcp`;
  try{await wait(`http://127.0.0.1:${mcpPort}/healthz`);}catch(e){throw Error(e.message+'; MCP stderr '+bridge._err);}
  const list=await rpc(mcp,'tools/call',{name:'list_games',arguments:{limit:10}});
  assert.equal(JSON.parse(list.result.content[0].text).games[0].id,id);
  console.log('PASS: Patzer session login and real games listing');
  const game=await rpc(mcp,'tools/call',{name:'get_game',arguments:{game_id:id}});
  assert.deepEqual(JSON.parse(game.result.content[0].text).game.moves.slice(0,2),['e2e4','e7e5']);
  console.log('PASS: retrieve real stored PGN');
  const position=await rpc(mcp,'tools/call',{name:'analyze_position',arguments:{fen:'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',depth:8,purpose:'study'}});
  assert.equal(position.result.isError,undefined,JSON.stringify(position.result));
  console.log('PASS: real Stockfish FEN evaluation');
  const result=await rpc(mcp,'tools/call',{name:'analyze_game',arguments:{game_id:id,depth:8}});
  assert.equal(result.result.isError,undefined,JSON.stringify(result.result));
  const analysis=JSON.parse(result.result.content[0].text).analysis;
  assert.equal(typeof analysis.accuracy_white,'number');
  console.log('PASS: actual game analysis and move classifications');
  const cached=await rpc(mcp,'tools/call',{name:'get_game_review',arguments:{game_id:id}});
  const cachedBody=JSON.parse(cached.result.content[0].text);
  assert.equal(cachedBody.review,null);
  assert.equal(cachedBody.evidence_status,'current');
  assert.equal(cachedBody.analysis.engine_provenance.actual_backend,'local');
  assert.match(cachedBody.analysis.engine_provenance.local.binary_sha256,/^[a-f0-9]{64}$/);
  assert.equal(cachedBody.analysis.engine_provenance.coverage.positions,7);
  const prose=await rpc(mcp,'tools/call',{name:'generate_game_review',arguments:{game_id:id}});
  assert.equal(prose.result.isError,true);
  assert.match(prose.result.content[0].text,/legacy_mcp_review_generation_unavailable/);
  console.log('PASS: cached review & fail-closed legacy prose guard');
} catch(e) {console.error('FAIL:',e.message);process.exitCode=1;}
finally {for(const p of processes.reverse())p.kill('SIGTERM');await sleep(250);rmSync(tmp,{recursive:true,force:true});}
