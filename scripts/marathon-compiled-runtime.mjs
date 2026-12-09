// Disposable compiled-server smoke and application log privacy check.
// Never uses an existing database, host config, real identity or provider.
// Run after npm run build (also with production-only server dependencies).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash, randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import WebSocket from 'ws';
import {databaseSnapshot} from './database-snapshot.mjs';

const root=resolve(import.meta.dirname,'..');
const scratch=mkdtempSync(join(tmpdir(),'patzer-compiled-smoke-'));
const dbPath=join(scratch,'fixture.db');
const listener=createServer();
listener.listen(0,'127.0.0.1');
await once(listener,'listening');
const port=listener.address().port;
await new Promise((ok,fail)=>listener.close(e=>e?fail(e):ok()));
const base='http://127.0.0.1:'+port;
const marker=randomUUID().replaceAll('-','');
const username='fixture-'+marker.slice(0,12);
const password='fixture-password-'+marker;
const deniedName='rejected-'+marker.slice(12,24);
const query='query-'+marker;
const fallback='missing-'+marker;
const authHeader='fixture-bearer-'+marker;
const sentCookie='fixture-cookie-'+marker;
const sessionSecret='synthetic-session-secret-'+marker;
const cookieValues=[];
let output='',overflow=false,closed=false,child;
let db;
const drainTimings=[];
const request=(path,options={})=>fetch(base+path,{...options,redirect:'manual',signal:AbortSignal.timeout(5000)});
async function boot(database){
  closed=false;
  child=spawn(process.execPath,['server/dist/index.js'],{
    cwd:root,env:{
      PATH:process.env.PATH,HOME:scratch,NODE_ENV:'production',HOST:'127.0.0.1',PORT:String(port),DB_PATH:database,
      SESSION_SECRET:sessionSecret,COOKIE_SECURE:'true',TRUST_PROXY:'false',UPDATE_CHECK:'0',CHESSCOM_SYNC_MINUTES:'0',
      OIDC_ISSUER:'',OIDC_CLIENT_ID:'',ENGINE_BACKEND:'local',
      ...(process.env.PATZER_TEST_STOCKFISH?{STOCKFISH_PATH:resolve(process.env.PATZER_TEST_STOCKFISH)}:{}),
    },stdio:['ignore','pipe','pipe'],
  });
  child.once('exit',()=>{closed=true;});
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{
    if(output.length+chunk.length>256*1024){overflow=true;return;}
    output+=chunk.toString();
  });
  let ready=false;
  for(let i=0;i<80&&!closed;i++){
    try{const health=await request('/api/health');if(health.ok&&(await health.json()).ok){ready=true;break;}}catch{}
    await delay(100);
  }
  assert(ready,'compiled server did not become ready');
}
async function stopFixture(verify=false){
  if(child&&!closed){
    const started=performance.now(),previous=output.length;
    const exited=once(child,'exit');child.kill('SIGTERM');
    const [code,signal]=await exited;
    if(verify){
      assert.equal(code,0);assert.equal(signal,null);
      assert(output.slice(previous).includes('[shutdown] application_drain_drained'));
      const elapsed=Math.round(performance.now()-started);
      assert(elapsed<12_000,'fixture drain exceeded observation budget');
      drainTimings.push(elapsed);
    }
  }
}
// Owned loopback clients; wait for an actual authenticated protocol reply.
async function openSocket(path,cookie,type){
  const ws=new WebSocket(base.replace('http:','ws:')+path,{headers:{Cookie:cookie}});
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),5000);
  try{
    for(;;){const [raw]=await once(ws,'message',{signal:controller.signal});const msg=JSON.parse(raw.toString());if(msg.type===type)return ws;}
  }catch(error){ws.close();throw error;}finally{clearTimeout(timer);}
}

try{
  await boot(dbPath);
  assert.equal((await (await request('/api/health')).json()).schema_revision,1);
  const html=await request('/');assert.equal(html.status,200);assert.match(await html.text(),/<html/i);
  const meta=await request('/api/meta');assert.equal(meta.status,200);assert.notEqual((await meta.json()).version,'unknown');
  const json={'Content-Type':'application/json','X-Requested-With':'patzer'};
  const init=await request('/api/setup/init',{method:'POST',headers:json,body:JSON.stringify({username,password,display_name:'Synthetic fixture',language:'en'})});
  assert.equal(init.status,200);
  for(const cookie of init.headers.getSetCookie())cookieValues.push(cookie.split(';')[0].split('=').slice(1).join('='));
  const rejected=await request('/api/auth/login',{method:'POST',headers:json,body:JSON.stringify({username:deniedName,password})});
  assert.equal(rejected.status,401);
  const login=await request('/api/auth/login',{method:'POST',headers:json,body:JSON.stringify({username,password})});
  assert.equal(login.status,200);
  const setCookie=login.headers.getSetCookie().find(x=>x.startsWith('chess_session='));
  assert(setCookie,'session cookie absent');
  assert.match(setCookie,/;\s*HttpOnly(?:;|$)/i);
  assert.match(setCookie,/;\s*Secure(?:;|$)/i);
  assert.match(setCookie,/;\s*SameSite=Lax(?:;|$)/i);
  const cookie=setCookie.split(';')[0];
  cookieValues.push(cookie.slice(cookie.indexOf('=')+1));
  // This is a synthetic HTTP client, not evidence that a browser transports
  // a Secure cookie over a real TLS proxy.
  const me=await request('/api/auth/me',{headers:{Cookie:cookie}});
  assert.equal(me.status,200);const identity=(await me.json()).user;assert.equal(identity.username,username);
  const readiness=await request('/api/ready');
  const readinessBody=await readiness.json();
  assert.equal(readinessBody.database,true);assert.equal(readinessBody.schema_revision,1);
  assert.equal(readiness.status,readinessBody.local_engine_executable?200:503);
  if(process.env.PATZER_TEST_STOCKFISH)assert.equal(readinessBody.ok,true);
  assert.equal((await request('/api/admin/operations')).status,401);
  const operations=await request('/api/admin/operations',{headers:{Cookie:cookie}});
  assert.equal(operations.status,200);assert.equal(operations.headers.get('cache-control'),'private, no-store');
  const observed=await operations.json();assert.equal(observed.scope,'process');assert.equal(observed.analysis.limit,2);
  assert.equal(observed.shared.state,'disabled');
  const games=await request('/api/games?q='+encodeURIComponent(query),{headers:{Cookie:cookie}});
  assert.equal(games.status,200);assert.deepEqual((await games.json()).games,[]);
  const csrf=await request('/api/auth/logout',{method:'POST',headers:{Cookie:cookie}});
  assert.equal(csrf.status,403);
  const untrusted=await request('/api/health',{headers:{Origin:'https://fixture-origin.invalid'}});
  assert.equal(untrusted.status,200);assert.equal(untrusted.headers.get('access-control-allow-origin'),null);
  const local=await request('/api/health',{headers:{Origin:'http://localhost:5173'}});
  assert.equal(local.headers.get('access-control-allow-origin'),'http://localhost:5173');
  const unknown=await request('/'+fallback,{headers:{Cookie:'fixture='+sentCookie,Authorization:authHeader}});
  assert.equal(unknown.status,403);await unknown.text();
  const fallbackPage=await request('/'+fallback);
  assert.equal(fallbackPage.status,200);await fallbackPage.text();
  const lessonCommand={owner_id:identity.id,revision:0,operation_id:randomUUID(),stars:2};
  const lessonSave=await request('/api/learn/board',{method:'POST',headers:{...json,Cookie:cookie},body:JSON.stringify(lessonCommand)});
  assert.equal(lessonSave.status,200);const lessonAck=await lessonSave.json();
  const receiptHash=createHash('sha256').update(JSON.stringify(['board',lessonCommand])).digest('hex');
  const receiptQuery=new URLSearchParams({owner_id:String(identity.id),account_created_at:identity.created_at,lesson_id:'board',operation_id:lessonCommand.operation_id,request_hash:receiptHash});
  const receipt=await request('/api/learn/receipts?'+receiptQuery,{headers:{Cookie:cookie}});
  assert.equal(receipt.status,200);assert.deepEqual(await receipt.json(),lessonAck);
  const lessonHistoryQuery=new URLSearchParams({owner_id:String(identity.id),account_created_at:identity.created_at,lesson_id:'board'});
  const openingCommand={operation_id:randomUUID(),owner_id:identity.id,moves:['e4'],color:'white',line_name:'fixture-opening-'+marker,today:new Date().toISOString().slice(0,10)};
  const openingHash=createHash('sha256').update(JSON.stringify(['miss',openingCommand])).digest('hex');
  const openingSave=await request('/api/openings/trainer/miss',{method:'POST',headers:{...json,Cookie:cookie},body:JSON.stringify(openingCommand)});
  assert.equal(openingSave.status,200);assert.deepEqual(await openingSave.json(),{ok:true});
  const openingHistoryQuery=new URLSearchParams({owner_id:String(identity.id),account_created_at:identity.created_at});
  const openingExactQuery=new URLSearchParams({...Object.fromEntries(openingHistoryQuery),operation_id:openingCommand.operation_id,request_hash:openingHash});
  const readHistory=async(path,query,cookie)=>{
    const response=await request(path+'?'+query,{headers:{Cookie:cookie}});
    assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');
    return response.json();
  };
  const lessonHistory=await readHistory('/api/learn/receipt-history',lessonHistoryQuery,cookie);
  assert.equal(lessonHistory.receipts.length,1);
  assert.equal(lessonHistory.receipts[0].operation_id,lessonCommand.operation_id);
  assert.equal(lessonHistory.receipts[0].verification,'self_reported');
  const openingHistory=await readHistory('/api/openings/trainer/receipts',openingHistoryQuery,cookie);
  assert.equal(openingHistory.receipts.length,1);assert.equal(openingHistory.unavailable_count,0);
  assert.equal(openingHistory.receipts[0].operation_id,openingCommand.operation_id);
  assert.equal(openingHistory.receipts[0].counted,false);
  const openingExact=await readHistory('/api/openings/trainer/receipts',openingExactQuery,cookie);
  assert.deepEqual(openingExact,{state:'confirmed',receipt:openingHistory.receipts[0]});
  const backupPath=join(scratch,'backup.db'),restorePath=join(scratch,'restored.db');
  assert.equal((await databaseSnapshot('backup',dbPath,backupPath)).verified,true);
  const snapshot=await databaseSnapshot('restore',backupPath,restorePath);
  assert.equal(snapshot.verified,true);assert(snapshot.revoked_sessions>=1);
  const restored=new Database(restorePath,{readonly:true});
  try{
    assert.equal(restored.prepare('SELECT count(*) AS n FROM users').get().n,1);
    assert.equal(restored.prepare('SELECT username FROM users').get().username,username);
    assert.equal(restored.prepare('SELECT count(*) AS n FROM sessions').get().n,0);
    const savedReceipt=restored.prepare('SELECT request_hash,response_json FROM learn_save_receipts WHERE user_id=? AND operation_id=?').get(identity.id,lessonCommand.operation_id);
    assert.equal(savedReceipt.request_hash,receiptHash);assert.deepEqual(JSON.parse(savedReceipt.response_json),lessonAck);
    assert.deepEqual(restored.prepare('SELECT revision,stars FROM learn_progress WHERE user_id=? AND lesson_id=?').get(identity.id,'board'),{revision:1,stars:2});
    assert.equal(restored.prepare('SELECT MAX(revision) AS revision FROM patzer_schema_migrations').get().revision,1);
    assert.deepEqual(restored.pragma('foreign_key_check'),[]);
    assert.equal(restored.pragma('integrity_check',{simple:true}),'ok');
  }finally{restored.close();}
  const sourceSession=await request('/api/auth/me',{headers:{Cookie:cookie}});
  assert.equal((await sourceSession.json()).user.username,username);
  const logout=await request('/api/auth/logout',{method:'POST',headers:{...json,Cookie:cookie}});
  assert.equal(logout.status,200);
  const loggedOut=await request('/api/auth/me',{headers:{Cookie:cookie}});
  assert.equal(loggedOut.status,200);assert.deepEqual(await loggedOut.json(),{user:null});
  db=new Database(dbPath,{readonly:true});
  assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
  assert.equal(db.pragma('journal_mode',{simple:true}),'wal');
  const sqlite=db.prepare('SELECT sqlite_version() AS v').get().v;
  db.close();db=undefined;
  const backup=new Database(join(scratch,'backup.db'),{readonly:true});
  try{
    assert.equal(backup.pragma('integrity_check',{simple:true}),'ok');
    assert.equal(backup.prepare('SELECT count(*) AS n FROM users').get().n,1);
  }finally{backup.close();}
  // Boot the restored copy through the actual compiled app, with the same
  // synthetic signing configuration. Restore must invalidate old sessions
  // while preserving committed receipts for an explicitly reauthenticated owner.
  await stopFixture(true);
  // Reconstruct the previous additive index layout on the offline disposable
  // restored copy, not an existing application database or release image.
  const legacyLayout=new Database(restorePath);
  try{legacyLayout.exec('DROP INDEX idx_games_owner_end_id; DROP INDEX idx_opening_receipts_recent');}finally{legacyLayout.close();}
  await boot(restorePath);
  const oldSession=await request('/api/auth/me',{headers:{Cookie:cookie}});
  assert.deepEqual(await oldSession.json(),{user:null});
  assert.equal((await request('/api/learn/receipts?'+receiptQuery,{headers:{Cookie:cookie}})).status,401);
  assert.equal((await request('/api/learn/receipt-history?'+lessonHistoryQuery,{headers:{Cookie:cookie}})).status,401);
  assert.equal((await request('/api/openings/trainer/receipts?'+openingHistoryQuery,{headers:{Cookie:cookie}})).status,401);
  const fresh=await request('/api/auth/login',{method:'POST',headers:json,body:JSON.stringify({username,password})});
  assert.equal(fresh.status,200);
  const freshCookie=fresh.headers.getSetCookie().find(x=>x.startsWith('chess_session='))?.split(';')[0];
  assert(freshCookie);cookieValues.push(freshCookie.slice(freshCookie.indexOf('=')+1));
  const confirmed=await request('/api/learn/receipts?'+receiptQuery,{headers:{Cookie:freshCookie}});
  assert.equal(confirmed.status,200);assert.deepEqual(await confirmed.json(),lessonAck);
  assert.deepEqual(await readHistory('/api/learn/receipt-history',lessonHistoryQuery,freshCookie),lessonHistory);
  assert.deepEqual(await readHistory('/api/openings/trainer/receipts',openingHistoryQuery,freshCookie),openingHistory);
  assert.deepEqual(await readHistory('/api/openings/trainer/receipts',openingExactQuery,freshCookie),openingExact);
  const replay=await request('/api/learn/board',{method:'POST',headers:{...json,Cookie:freshCookie},body:JSON.stringify(lessonCommand)});
  assert.equal(replay.status,200);assert.deepEqual(await replay.json(),lessonAck);
  const restoredLive=new Database(restorePath,{readonly:true});
  try{
    assert.deepEqual(restoredLive.prepare('SELECT revision,stars FROM learn_progress WHERE user_id=? AND lesson_id=?').get(identity.id,'board'),{revision:1,stars:2});
    assert.equal(restoredLive.prepare('SELECT count(*) AS n FROM learn_save_receipts WHERE user_id=?').get(identity.id).n,1);
    assert.equal(restoredLive.prepare('SELECT count(*) AS n FROM opening_save_receipts WHERE user_id=?').get(identity.id).n,1);
    assert.equal(restoredLive.prepare('SELECT count(*) AS n FROM opening_practice_events WHERE user_id=?').get(identity.id).n,1);
    assert.deepEqual(restoredLive.pragma('index_xinfo(idx_games_owner_end_id)').filter(c=>c.key).map(c=>[c.name,c.desc]),[['user_id',0],['end_time',1],['id',1]]);
    assert.deepEqual(restoredLive.pragma('index_xinfo(idx_opening_receipts_recent)').filter(c=>c.key).map(c=>[c.name,c.desc]),[['user_id',0],['created_at',0]]);
    assert.deepEqual(restoredLive.pragma('foreign_key_check'),[]);
    assert.equal(restoredLive.pragma('integrity_check',{simple:true}),'ok');
  }finally{restoredLive.close();}
  const lobby=await openSocket('/ws/lobby',freshCookie,'lobby_hello');
  const lobbyClosed=once(lobby,'close');
  // Optional real-engine check, never a claim about other processes or
  // aggregate host RSS. Keep an actual bot game open until orderly shutdown.
  let playClosed;
  if(process.env.PATZER_TEST_STOCKFISH){
    const play=await openSocket('/ws/play',freshCookie,'hello');
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
    try{
      const started=once(play,'message',{signal:controller.signal});
      play.send(JSON.stringify({type:'new_game',difficulty:'easy',color:'white',time_control:'untimed'}));
      const [raw]=await started;
      const message=JSON.parse(raw.toString());
      assert.equal(message.type,'game_started');
      assert.equal(message.turn,'w');
      playClosed=once(play,'close');
    }catch(error){play.close();throw error;}finally{clearTimeout(timer);}
  }
  await stopFixture(true);
  if(playClosed){const [code]=await playClosed;assert.equal(code,1012);}
  const [lobbyCode]=await lobbyClosed;assert.equal(lobbyCode,1012);
  assert(!overflow,'log capture exceeded bound');
  assert(output.includes('[auth] login_failed reason=invalid_credentials'));
  assert(output.includes('[auth] login_ok user_id='));
  assert(/\[http\] GET \/api\/games 200 \d+ms/.test(output),"game search audit absent");
  assert(/\[http\] POST \/api\/\* 403 \d+ms/.test(output),"CSRF rejection log absent");
  for(const value of [username,password,deniedName,query,fallback,authHeader,sentCookie,sessionSecret,lessonCommand.operation_id,receiptHash,openingCommand.operation_id,openingHash,openingCommand.line_name,...cookieValues]){
    assert(value&&!output.includes(value),'private synthetic value appeared in application logs');
  }
  console.log(JSON.stringify({status:'PASS',node:process.version,abi:process.versions.modules,sqlite,compiledBoot:true,
    productionMode:true,login:true,logout:true,csrf:true,cors:true,secureCookieAttributes:true,walBackup:true,stagedRestore:true,restoredSessionsRevoked:true,restoredLessonReceiptPreserved:true,restoredBoot:true,receiptReplayIdempotent:true,
    additiveIndexRecreated:true,applicationDrain:true,lobbyCloseAcknowledged:true,realBotDrain:!!playClosed,drainMs:drainTimings,restoredReceiptHistoriesPreserved:true,restoredOpeningReceiptConfirmed:true,applicationLogPrivacy:true,capturedBytes:Buffer.byteLength(output),syntheticValuesChecked:13+cookieValues.length,
    scope:'disposable compiled processes; staged index-layout migration, authenticated lobby close and natural drain; no prior-release image, hard noncooperative shutdown or host fairness certification'}));
}finally{
  db?.close();
  await stopFixture();
  rmSync(scratch,{recursive:true,force:true});
}
