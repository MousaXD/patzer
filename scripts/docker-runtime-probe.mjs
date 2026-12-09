// Run only inside a disposable local image fixture, with no external network.
// No engine search, production data, provider, or model is needed.
import assert from 'node:assert/strict';
assert(['x64','arm64'].includes(process.env.PATZER_EXPECTED_ARCH));
assert.equal(process.arch,process.env.PATZER_EXPECTED_ARCH);
import { accessSync, constants, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';

const phase=process.argv[2];
assert(phase==='fresh'||phase==='reused','unknown fixture phase');
assert.equal(process.env.DB_PATH,'/app/data/chess.db');
assert.equal(process.env.UPDATE_CHECK,'0');
assert.equal(process.env.CHESSCOM_SYNC_MINUTES,'0');
assert.equal(process.env.ENGINE_BACKEND,'local');
assert(process.getuid()>0,'image must run as a non-root user');
assert.equal(process.versions.node.split('.')[0],'20');
assert.equal(process.versions.modules,'115');
const base='http://127.0.0.1:8800';
const fixtureFile='/app/data/.docker-smoke-fixture.json';
const request=async(path,options={})=>fetch(base+path,{...options,redirect:'manual',signal:AbortSignal.timeout(5000)});
let ready=false;
for(let i=0;i<60;i++){
  try{const res=await request('/api/health');if(res.ok&&(await res.json()).ok){ready=true;break;}}catch{}
  await delay(500);
}
assert(ready,'image did not become ready');
const health=await request('/api/health');
assert.equal(health.status,200);assert.equal((await health.json()).schema_revision,1);
const readiness=await request('/api/ready');assert.equal(readiness.status,200);assert.deepEqual(await readiness.json(),{ok:true,database:true,local_engine_executable:true,schema_revision:1});
const entry=await request('/');assert.equal(entry.status,200);assert(/<html/i.test(await entry.text()));
const meta=await request('/api/meta');assert.equal(meta.status,200);assert.notEqual((await meta.json()).version,'unknown');
const setup=await request('/api/setup/status');assert.equal(setup.status,200);
assert.equal((await setup.json()).setup_required,phase==='fresh');
const headers={'Content-Type':'application/json','X-Requested-With':'patzer'};
let fixture;
if(phase==='fresh'){
  const token=randomUUID().replaceAll('-','');
  const username='fixture-'+token.slice(0,12);
  const password='fixture-password-'+token;
  const init=await request('/api/setup/init',{method:'POST',headers,body:JSON.stringify({username,password,display_name:'Docker synthetic fixture',language:'en'})});
  assert.equal(init.status,200);
  const setCookie=init.headers.getSetCookie().find(x=>x.startsWith('chess_session='));
  assert(setCookie,'session cookie missing');
  assert(/;\s*HttpOnly(?:;|$)/i.test(setCookie),'HttpOnly missing');
  const cookie=setCookie.split(';')[0];
  const me=await request('/api/auth/me',{headers:{Cookie:cookie}});
  assert.equal(me.status,200);
  const user=(await me.json()).user;
  assert(user&&user.username===username&&user.role==='admin');
  fixture={id:user.id,username,cookie};
  // A synthetic session is retained only in this private disposable volume.
  // Do not emit it into CI logs.
  writeFileSync(fixtureFile,JSON.stringify(fixture),{flag:'wx',mode:0o600});
}else{
  fixture=JSON.parse(readFileSync(fixtureFile,'utf8'));
  const me=await request('/api/auth/me',{headers:{Cookie:fixture.cookie}});
  assert.equal(me.status,200);
  const user=(await me.json()).user;
  assert(user&&user.id===fixture.id&&user.username===fixture.username&&user.role==='admin','persisted original session/user lost');
}
const db=new Database(process.env.DB_PATH,{readonly:true});
let sqlite;
try{
  assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
  assert.equal(db.pragma('journal_mode',{simple:true}),'wal');
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n,1);
  assert.equal(db.prepare('SELECT username FROM users WHERE id=?').get(fixture.id).username,fixture.username);
  sqlite=db.prepare('SELECT sqlite_version() AS v').get().v;
}finally{db.close();}
if(phase==='reused'){
  // Exercise the packaged operator command while the fixture server is still
  // serving its WAL database. Never replace the live database with a restore.
  const {databaseSnapshot}=await import('/app/scripts/database-snapshot.mjs');
  const backupPath='/app/data/.docker-fixture-backup.db';
  const restorePath='/app/data/.docker-fixture-restored.db';
  try{
    assert.equal((await databaseSnapshot('backup',process.env.DB_PATH,backupPath)).verified,true);
    const restored=await databaseSnapshot('restore',backupPath,restorePath);
    assert.equal(restored.verified,true);assert.equal(restored.revoked_sessions,1);
    const snapshot=new Database(restorePath,{readonly:true});
    try{
      assert.equal(snapshot.prepare('SELECT username FROM users WHERE id=?').get(fixture.id).username,fixture.username);
      assert.equal(snapshot.prepare('SELECT COUNT(*) n FROM sessions').get().n,0);
      assert.equal(snapshot.prepare('SELECT MAX(revision) revision FROM patzer_schema_migrations').get().revision,1);
      assert.deepEqual(snapshot.pragma('foreign_key_check'),[]);
      assert.equal(snapshot.pragma('integrity_check',{simple:true}),'ok');
    }finally{snapshot.close();}
    const stillSignedIn=await request('/api/auth/me',{headers:{Cookie:fixture.cookie}});
    assert.equal((await stillSignedIn.json()).user.id,fixture.id);
    console.log('PASS packaged online backup and staged restore; source session retained, restored session revoked');
  }finally{
    for(const path of [backupPath,restorePath]){
      try{unlinkSync(path);}catch(e){if(e.code!=='ENOENT')throw e;}
    }
  }
  const logout=await request('/api/auth/logout',{method:'POST',headers:{...headers,Cookie:fixture.cookie}});
  assert.equal(logout.status,200);
  const me=await request('/api/auth/me',{headers:{Cookie:fixture.cookie}});
  assert.equal(me.status,200);assert.deepEqual(await me.json(),{user:null});
  unlinkSync(fixtureFile);
}
const binary='/usr/games/stockfish';
accessSync(binary,constants.X_OK);
const stockfishPackage=execFileSync('dpkg-query',['-W','-f=${Version}','stockfish'],{encoding:'utf8',timeout:5000}).trim();
assert(stockfishPackage);
console.log(JSON.stringify({status:'PASS',phase,node:process.version,abi:process.versions.modules,arch:process.arch,
  sqlite,stockfishPackage,stockfishSha256:createHash('sha256').update(readFileSync(binary)).digest('hex'),
  nonRoot:true,health:true,html:true,walIntegrity:true,originalSessionRetained:phase==='reused',
  scope:'fresh and same-image replacement; no legacy migration, native search, containment, or graceful drain claim'}));
