/** Real Patzer API integration test against an isolated disposable DB. Never touches the original DB. */
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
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
try {
  const appPort=await port(),mcpPort=await port();
  // Preload a fetch guard in the server process. Only literal loopback HTTP
  // is allowed; no external imports, hosted engines, or inference endpoints.
  const guard=join(tmp,'network-guard.mjs');
  writeFileSync(guard,`const original=globalThis.fetch; globalThis.fetch=(input,opts)=>{const url=new URL(typeof input==='string'||input instanceof URL?input:input.url); if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.port!==process.env.PORT) throw Error('external network disabled in integration test'); return original(input,{...opts,redirect:'error'});};`);
  const app=launch(join(source,'node_modules/.bin/tsx'),['server/src/index.ts'],{cwd:source,env:{...cleanEnv,NODE_OPTIONS:'--import='+guard,DB_PATH:dbPath,STOCKFISH_PATH:stockfish,PORT:String(appPort),HOST:'127.0.0.1',ENGINE_BACKEND:'local',CHESSCOM_SYNC_MINUTES:'0',PATZER_LOCAL_MCP_LEGACY:'true',PATZER_LOCAL_MCP_GRANTS:'true',PATZER_LOCAL_MCP_COMPUTE:'true',SESSION_SECRET:'AuditOnly_NotProduction_OnlyTest_2026'}});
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
  assert.deepEqual(await identity.json(),{user:{id:1,username},scope:'local_analysis'});
  const fen='rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const positionBody={fen,depth:8,lines:1};
  const post=(path,token,body,cookieHeader)=>apiCall(path,{method:'POST',token,body,cookieHeader});
  assert.equal((await post('/api/analyze/position',read.grant,positionBody,cookie)).status,403);
  assert.equal((await post('/api/analyze/position','invalid',positionBody,cookie)).status,403);
  assert.equal((await post('/api/games/'+id+'/review',compute.grant,{},cookie)).status,403);
  assert.equal((await apiCall('/api/mcp-read/games',{token:compute.grant,cookieHeader:cookie})).status,401);
  assert.equal((await apiCall('/api/mcp-read/games',{token:read.grant})).status,200);
  // Run real local computation with no browser cookie, before legacy calls
  // can populate the analysis cache.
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
  const liveDb=new Database(dbPath);
  const liveId=Number(liveDb.prepare("INSERT INTO games(user_id,source,pgn,result,user_color,rated) VALUES(1,'pvp','1. e4 *',NULL,'white',1)").run().lastInsertRowid);
  assert.equal((await post('/api/analyze/position',compute.grant,positionBody)).status,403);
  assert.equal((await post('/api/analyze',compute.grant,{game_id:id,depth:8})).status,403);
  liveDb.prepare('UPDATE games SET rated=0 WHERE id=?').run(liveId);
  assert.equal((await post('/api/analyze',compute.grant,{game_id:liveId,depth:8})).status,404);
  liveDb.prepare('DELETE FROM games WHERE id=?').run(liveId);
  liveDb.close();
  const revoke=await apiCall('/api/mcp-grants/'+compute.id,{method:'DELETE',cookieHeader:cookie});
  assert.equal(revoke.status,200);
  assert.equal((await post('/api/analyze/position',compute.grant,positionBody,cookie)).status,403);
  assert.equal((await apiCall('/api/mcp-grants/identity',{token:compute.grant,cookieHeader:cookie})).status,401);
  console.log('PASS: active rated-game denial, unfinished game denial, revocation and no cookie fallback');
  const bridge=launch(process.execPath,[resolve(fileURLToPath(new URL('./server.mjs',import.meta.url)))],{env:{...cleanEnv,MCP_API_KEY:key,PATZER_USERNAME:username,PATZER_PASSWORD_FILE:passwordFile,PATZER_PASSWORD:'',PATZER_URL:api,PATZER_OWNER_ID:'1',PATZER_ALLOW_LEGACY_TOOLS:'true',MCP_PORT:String(mcpPort)}});
  const mcp=`http://127.0.0.1:${mcpPort}/mcp`;
  try{await wait(`http://127.0.0.1:${mcpPort}/healthz`);}catch(e){throw Error(e.message+'; MCP stderr '+bridge._err);}
  const list=await rpc(mcp,'tools/call',{name:'list_games',arguments:{limit:10}});
  assert.equal(JSON.parse(list.result.content[0].text).games[0].id,id);
  console.log('PASS: Patzer session login and real games listing');
  const game=await rpc(mcp,'tools/call',{name:'get_game',arguments:{game_id:id}});
  assert.deepEqual(JSON.parse(game.result.content[0].text).game.moves.slice(0,2),['e2e4','e7e5']);
  console.log('PASS: retrieve real stored PGN');
  const position=await rpc(mcp,'tools/call',{name:'analyze_position',arguments:{fen:'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',depth:8}});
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
