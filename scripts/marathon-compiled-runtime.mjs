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
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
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
try{
  child=spawn(process.execPath,['server/dist/index.js'],{
    cwd:root,env:{
      PATH:process.env.PATH,HOME:scratch,NODE_ENV:'production',HOST:'127.0.0.1',PORT:String(port),DB_PATH:dbPath,
      SESSION_SECRET:sessionSecret,COOKIE_SECURE:'true',TRUST_PROXY:'false',UPDATE_CHECK:'0',CHESSCOM_SYNC_MINUTES:'0',
      OIDC_ISSUER:'',OIDC_CLIENT_ID:'',ENGINE_BACKEND:'local',
    },stdio:['ignore','pipe','pipe'],
  });
  child.once('exit',()=>{closed=true;});
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{
    if(output.length+chunk.length>256*1024){overflow=true;return;}
    output+=chunk.toString();
  });
  const request=(path,options={})=>fetch(base+path,{...options,redirect:'manual',signal:AbortSignal.timeout(5000)});
  let ready=false;
  for(let i=0;i<80&&!closed;i++){
    try{const health=await request('/api/health');if(health.ok&&(await health.json()).ok){ready=true;break;}}catch{}
    await delay(100);
  }
  assert(ready,'compiled server did not become ready');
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
  assert.equal(me.status,200);assert.equal((await me.json()).user.username,username);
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
  const backupPath=join(scratch,'backup.db'),restorePath=join(scratch,'restored.db');
  assert.equal((await databaseSnapshot('backup',dbPath,backupPath)).verified,true);
  const snapshot=await databaseSnapshot('restore',backupPath,restorePath);
  assert.equal(snapshot.verified,true);assert(snapshot.revoked_sessions>=1);
  const restored=new Database(restorePath,{readonly:true});
  try{
    assert.equal(restored.prepare('SELECT count(*) AS n FROM users').get().n,1);
    assert.equal(restored.prepare('SELECT username FROM users').get().username,username);
    assert.equal(restored.prepare('SELECT count(*) AS n FROM sessions').get().n,0);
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
  await delay(100);
  assert(!overflow,'log capture exceeded bound');
  assert(output.includes('[auth] login_failed reason=invalid_credentials'));
  assert(output.includes('[auth] login_ok user_id='));
  assert(/\[http\] GET \/api\/games 200 \d+ms/.test(output),"game search audit absent");
  assert(/\[http\] POST \/api\/\* 403 \d+ms/.test(output),"CSRF rejection log absent");
  for(const value of [username,password,deniedName,query,fallback,authHeader,sentCookie,sessionSecret,...cookieValues]){
    assert(value&&!output.includes(value),'private synthetic value appeared in application logs');
  }
  console.log(JSON.stringify({status:'PASS',node:process.version,abi:process.versions.modules,sqlite,compiledBoot:true,
    productionMode:true,login:true,logout:true,csrf:true,cors:true,secureCookieAttributes:true,walBackup:true,stagedRestore:true,restoredSessionsRevoked:true,
    applicationLogPrivacy:true,capturedBytes:Buffer.byteLength(output),syntheticValuesChecked:8+cookieValues.length,
    scope:'single loopback compiled process; no real TLS proxy, external provider, Docker or drain certification'}));
}finally{
  db?.close();
  if(child&&!closed){
    const exited=once(child,'exit');child.kill('SIGTERM');
    await exited;
  }
  rmSync(scratch,{recursive:true,force:true});
}
