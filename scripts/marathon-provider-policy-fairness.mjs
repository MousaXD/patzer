// Independent Node workers, real shared SQLite and authenticated loopback
// browser/MCP routes. Only the public-provider response bodies are synthetic.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import Database from 'better-sqlite3';
import {acquireProviderImport,captureImportLink,recordProviderService,releaseProviderImport,
  readyAutomaticImports,enqueueRecentImport,readyManualOwner,cancelRecentImport} from '../server/src/chess/providerImportJobs.ts';

const self=fileURLToPath(import.meta.url),owner=66,name=id=>'policy'+id;
if(process.argv[2]==='--worker'){
  const {db}=await import('../server/src/db.ts');
  const {createSession}=await import('../server/src/auth/sessions.ts');
  const {issueImportGrant}=await import('../server/src/mcp/grants.ts');
  const {grantRouteBoundary}=await import('../server/src/auth/middleware.ts');
  const {enableAutomaticImports,alternateBackgroundReady,kickHistoryImports}=await import('../server/src/chess/historyImportJobs.ts');
  const {Hono}=await import('hono');
  const {serve}=await import('@hono/node-server');
  db.exec('CREATE TABLE IF NOT EXISTS fixture_requests(seq INTEGER PRIMARY KEY,pid INTEGER,provider TEXT,owner INTEGER,token TEXT)');
  globalThis.fetch=async input=>{
    const url=new URL(String(input));
    const provider=url.origin==='https://api.chess.com'?'chesscom':'lichess';
    assert.equal(url.origin,provider==='chesscom'?'https://api.chess.com':'https://lichess.org');
    assert.equal(url.pathname,provider==='chesscom'?'/pub/player/'+name(owner)+'/games/archives':'/api/games/user/'+name(owner));
    const lease=db.prepare('SELECT token,provider FROM provider_import_leases WHERE owner_id=? AND lease_until>?').get(owner,Date.now());
    assert.equal(lease?.provider,provider);
    db.prepare('INSERT INTO fixture_requests(pid,provider,owner,token) VALUES(?,?,?,?)').run(process.pid,provider,owner,lease.token);
    return provider==='chesscom'?Response.json({archives:[]}):new Response('',{status:200});
  };
  const app=new Hono();
  app.use('*',grantRouteBoundary);
  app.route('/api/games',(await import('../server/src/routes/games.ts')).default);
  const server=serve({fetch:app.fetch,hostname:'127.0.0.1',port:0},info=>process.send({ready:true,port:info.port,pid:process.pid}));
  process.on('message',async msg=>{
    try{
      let result;
      if(msg.op==='close'){server.close(()=>{db.close();process.exit(0);});return;}
      if(msg.op==='auth'){
        const session=createSession(owner),grant=issueImportGrant(session,owner,3600,'lichess');
        assert(grant);result={session,grant:grant.grant,grantId:grant.id};
      }else if(msg.op==='queue-fixture'){
        result=enqueueRecentImport(db,captureImportLink(db,msg.owner??owner,'lichess'),msg.at,msg.binding);
      }else if(msg.op==='ready-fixture'){
        result=db.transaction(()=>readyManualOwner(db,'lichess',msg.at)??null).immediate();
      }else if(msg.op==='configure'){
        enableAutomaticImports(60_000,msg.bootSince??0,!!msg.bootOnly);
      }else if(msg.op==='opposite'){
        result=db.transaction(()=>alternateBackgroundReady({owner,provider:'lichess'},Date.now())).immediate();
      }else if(msg.op==='sweep')await kickHistoryImports();
      else throw Error('unknown fixture command');
      process.send({reply:msg.id,result});
    }catch(e){process.send({reply:msg.id,error:String(e)});}
  });
}else{
  const scratch=mkdtempSync(join(tmpdir(),'patzer-provider-policy-')),database=join(scratch,'fixture.db'),workers=[];
  let db,seq=0;
  function message(child,predicate){
    return new Promise((resolve,reject)=>{
      const done=()=>{clearTimeout(timer);child.off('message',receive);child.off('exit',exited);};
      const receive=m=>{if(predicate(m)){done();resolve(m);}};
      const exited=()=>{done();reject(Error('unexpected worker exit'));};
      const timer=setTimeout(()=>{done();reject(Error('worker deadline'));},30000);
      child.on('message',receive);child.once('exit',exited);
    });
  }
  async function worker(){
    const child=fork(self,['--worker'],{execArgv:['--import','tsx'],env:{PATH:process.env.PATH,HOME:process.env.HOME,
      DB_PATH:database,SESSION_SECRET:'synthetic-provider-policy',HOST:'127.0.0.1',TRUST_PROXY:'false',PUBLIC_BASE_URL:'',
      PATZER_LOCAL_MCP_GRANTS:'true',PATZER_LOCAL_MCP_IMPORTS:'true',CHESSCOM_SYNC_MINUTES:'0',UPDATE_CHECK:'0'},stdio:['ignore','ignore','inherit','ipc']});
    const w={child,exit:new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})))};
    workers.push(w);return Object.assign(w,await message(child,m=>m.ready));
  }
  async function command(w,op,extra={}){
    const id=++seq,answer=message(w.child,m=>m.reply===id);
    w.child.send({id,op,...extra});const result=await answer;
    assert(!result.error,result.error);return result.result;
  }
  async function close(w){
    if(w.child.connected)w.child.send({op:'close'});
    assert.deepEqual(await w.exit,{code:0,signal:null});
  }
  async function recent(w,mcp=false){
    const res=await fetch('http://127.0.0.1:'+w.port+'/api/games/import/lichess',{method:'POST',headers:{
      'X-Requested-With':'patzer','Content-Type':'application/json',...(mcp?{Authorization:'Bearer '+w.creds.grant}:{Cookie:'chess_session='+w.creds.session})},
      body:JSON.stringify(mcp?{username:name(owner),limit:20,confirm_import:true}:{}),signal:AbortSignal.timeout(10000)});
    return {status:res.status,body:await res.json()};
  }
  try{
    const a=await worker();db=new Database(database);db.pragma('foreign_keys=ON');
    db.transaction(()=>{
      for(let i=1;i<=owner;i++){
        db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(?,?,'unused','user')").run(i,name(i));
        db.prepare('INSERT INTO profiles(user_id,display_name,chesscom_username,lichess_username) VALUES(?,?,?,?)').run(i,name(i),name(i),name(i));
      }
      const lease=acquireProviderImport(db,captureImportLink(db,owner,'lichess'));
      assert(lease);recordProviderService(db,lease,'history',Date.now());assert(releaseProviderImport(db,lease));
    }).immediate();
    const b=await worker();b.creds=await command(b,'auth');
    const window=readyAutomaticImports(db,Date.now(),{bootSince:0,bootOnly:false});
    assert.equal(window.length,64);assert(!window.some(row=>row.owner===owner));
    await command(a,'configure');
    assert.equal(await command(b,'opposite'),true,'unconfigured worker must observe another worker’s ready automatic policy');
    assert.deepEqual(await recent(b),{status:429,body:{error:'import_in_progress'}});
    assert.deepEqual(await recent(b,true),{status:429,body:{error:'mcp_import_busy'}});
    assert.equal(db.prepare('SELECT COUNT(*) n FROM fixture_requests').get().n,0);
    // Leave only the exact owner due. All other rows are fixture receipts,
    // not requests or changes to real accounts.
    const now=Date.now();
    db.transaction(()=>{
      for(let i=1;i<owner;i++){
        const link=captureImportLink(db,i,'chesscom');
        db.prepare('INSERT INTO automatic_import_jobs(owner_id,username,link_revision,last_attempt_at,next_attempt_at) VALUES(?,?,?,?,?)')
          .run(i,link.username,link.revision,now,now+60000);
      }
    }).immediate();
    await command(a,'sweep');
    assert.equal(db.prepare('SELECT token FROM automatic_import_jobs WHERE owner_id=?').get(owner).token,null);
    assert.equal(await command(b,'opposite'),false);
    assert.equal((await recent(b)).status,200);
    assert.equal((await recent(b,true)).status,200);
    const observed=db.prepare('SELECT pid,provider,owner FROM fixture_requests ORDER BY seq').all();
    assert.deepEqual(observed,[{pid:a.pid,provider:'chesscom',owner},{pid:b.pid,provider:'lichess',owner},{pid:b.pid,provider:'lichess',owner}]);
    // The advertisement is an expiring scheduling hint, not proof of live
    // execution. Observe actual worker exit and the real passage of its TTL.
    db.prepare('UPDATE automatic_import_jobs SET next_attempt_at=0 WHERE owner_id=?').run(owner);
    await command(a,'configure');
    const until=db.prepare('SELECT MAX(expires_at) expires_at FROM provider_automatic_workers').get().expires_at;
    assert(until>Date.now()&&until-Date.now()<=10000);
    await close(a);
    assert.equal(await command(b,'opposite'),true);
    await new Promise(resolve=>setTimeout(resolve,Math.max(0,until-Date.now()+20)));
    assert.equal(await command(b,'opposite'),false);
    assert.equal((await recent(b)).status,200);
    // A fresh configured worker restores readiness; an exhausted boot-only
    // sweep withdraws its own advertisement rather than inventing new work.
    const c=await worker();
    const bootSince=Date.now();
    db.prepare('UPDATE automatic_import_jobs SET last_attempt_at=?,next_attempt_at=?').run(bootSince-1,bootSince+60000);
    await command(c,'configure',{bootSince,bootOnly:true});
    assert.equal(await command(b,'opposite'),true);
    db.prepare('UPDATE automatic_import_jobs SET last_attempt_at=?').run(bootSince);
    await command(c,'sweep');
    assert.equal(await command(b,'opposite'),false);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM provider_automatic_workers').get().n,0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM provider_import_leases').get().n,0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM provider_import_waiters').get().n,0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM games').get().n,0);
    // Deterministic scheduler ticks, distinct from the actual wall-clock
    // policy expiry above. No provider fetch or native child is started.
    const tick=100000,origin=await command(b,'auth'),replacement=await command(c,'auth');
    const ticket=await command(b,'queue-fixture',{at:tick,binding:{kind:'grant',grant_id:origin.grantId}});
    assert(ticket);assert.equal(await command(c,'ready-fixture',{at:tick+1}),owner);
    // A process exit alone does not prove cancellation of a live credential.
    await close(b);
    assert.equal(await command(c,'ready-fixture',{at:tick+2}),owner);
    const count=db.prepare('SELECT COUNT(*) n FROM fixture_requests').get().n;
    db.prepare('DELETE FROM mcp_import_grants WHERE id=?').run(origin.grantId);
    assert.equal(await command(c,'ready-fixture',{at:tick+3}),null);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM provider_import_waiters').get().n,0);
    const fresh=await command(c,'queue-fixture',{at:tick+4,binding:{kind:'session',session_token:replacement.session.split('.')[0]}});
    assert(fresh);assert.notEqual(fresh.token,ticket.token);
    cancelRecentImport(db,ticket.token);
    assert.equal(await command(c,'ready-fixture',{at:tick+5}),owner);
    db.prepare("UPDATE profiles SET lichess_username='changed' WHERE user_id=?").run(owner);
    db.prepare('UPDATE profiles SET lichess_username=? WHERE user_id=?').run(name(owner),owner);
    assert.equal(await command(c,'ready-fixture',{at:tick+6}),null);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM provider_import_waiter_bindings').get().n,0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM provider_import_leases').get().n,0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM fixture_requests').get().n,count);
    await close(c);
    console.log(JSON.stringify({status:'PASS',owners:owner,dispatch_window:64,configured_pid:a.pid,
      unconfigured_pid:b.pid,replacement_pid:c.pid,observed,policy_expiry_observed_at:Date.now(),
      browser_and_mcp_busy_then_success:true,boot_retirement:true,worker_exit:true,
      exact_waiter_authority_after_worker_exit:true,revoked_grant_retired_before_deadline:true,stale_link_retired:true,replacement_ticket_preserved:true,remote_provider_traffic:false}));
  }finally{
    for(const w of workers)if(w.child.connected)w.child.send({op:'close'});
    await Promise.all(workers.map(w=>w.exit));db?.close();rmSync(scratch,{recursive:true,force:true});
  }
}
