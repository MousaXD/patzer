// Isolated actual loopback HTTP/Hono + pinned native Stockfish, with separate
// Node participants. Synthetic accounts, sessions, grants and ledgers only.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync,readlinkSync,realpathSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import Database from 'better-sqlite3';
const self=fileURLToPath(import.meta.url);
const cap={processes:4,threads:5,hashMb:160};
if(process.argv[2]==='--worker'){
  const {db}=await import('../server/src/db.ts');
  const {createSession}=await import('../server/src/auth/sessions.ts');
  const {issueReadGrant}=await import('../server/src/mcp/grants.ts');
  const {Hono}=await import('hono');
  const {serve}=await import('@hono/node-server');
  const {grantRouteBoundary}=await import('../server/src/auth/middleware.ts');
  const {acquireSharedHttpJob}=await import('../server/src/chess/sharedEngineBudget.ts');
  const app=new Hono();
  app.use('*',grantRouteBoundary);
  app.route('/api/analyze',(await import('../server/src/routes/analyze.ts')).default);
  const creds={};
  db.transaction(()=>{
    for(let id=1;id<=8;id++){
      db.prepare("INSERT OR IGNORE INTO users(id,username,password_hash,role) VALUES(?,?,'x','user')").run(id,'synthetic-'+id);
      db.prepare("INSERT OR IGNORE INTO profiles(user_id,display_name) VALUES(?,?)").run(id,'Synthetic '+id);
      const session=createSession(id),grant=issueReadGrant(session,id,3600,'local_analysis');
      assert(grant);creds[id]={session,grant:grant.grant,grantId:grant.id};
    }
  }).immediate();
  const server=serve({fetch:app.fetch,hostname:'127.0.0.1',port:0},info=>process.send({ready:true,port:info.port,creds}));
  process.on('disconnect',()=>server.close(()=>{db.close();process.exit(0);}));
  process.on('message',async msg=>{
    if(msg==='end'){server.close(()=>{db.close();process.exit(0);});}
    if(msg==='abandon'){
      const job=await acquireSharedHttpJob(process.env.STOCKFISH_SHARED_BUDGET_DB,cap,db.name,8,new AbortController().signal);
      assert(job);process.send({abandoned:true});process.exit(0);
    }
  });
}else{
  assert.equal(process.platform,'linux');
  const binary=process.env.PATZER_TEST_STOCKFISH;assert(binary&&isAbsolute(binary));
  const dir=mkdtempSync(join(tmpdir(),'patzer-shared-http-'));
  const ledger=join(dir,'ledger.db'),main=join(dir,'main.db'),separate=join(dir,'other.db');
  const workers=[],stopped=[],requests=[];
  let view,writer,otherWriter;
  const gates=[];
  const pass=name=>{gates.push(name);console.log('PASS '+name);};
  async function until(fn,label,ms=4000){
    const end=performance.now()+ms;
    while(performance.now()<end){const value=fn();if(value)return value;await delay(15);}
    throw Error('deadline: '+label);
  }
  async function worker(name,database){
    const child=fork(self,['--worker'],{execArgv:['--import','tsx'],env:{
      PATH:process.env.PATH,HOME:process.env.HOME,DB_PATH:database,SESSION_SECRET:'synthetic-shared-http-session',
      HOST:'127.0.0.1',TRUST_PROXY:'false',PUBLIC_BASE_URL:'',ENGINE_BACKEND:'local',STOCKFISH_PATH:binary,
      STOCKFISH_SHARED_BUDGET_DB:ledger,STOCKFISH_MAX_PROCESSES:'4',STOCKFISH_MAX_THREADS:'5',STOCKFISH_MAX_HASH_MB:'160',
      STOCKFISH_THREADS:'1',STOCKFISH_HASH:'16',PATZER_LOCAL_MCP_GRANTS:'true',PATZER_LOCAL_MCP_COMPUTE:'true',
      UPDATE_CHECK:'0',CHESSCOM_SYNC_MINUTES:'0'},stdio:['ignore','ignore','inherit','ipc']});
    const w={name,child,database,exit:new Promise(resolve=>child.once('exit',resolve))};workers.push(w);
    const ready=await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('worker startup '+name)),15000);
      child.once('message',msg=>{clearTimeout(timeout);resolve(msg);});
      child.once('exit',()=>{clearTimeout(timeout);reject(Error('worker exited '+name));});
    });
    assert(ready.ready);return Object.assign(w,ready);
  }
  function request(w,creds,kind='browser',depth=22,lines=5){
    const controller=new AbortController();
    const promise=fetch('http://127.0.0.1:'+w.port+'/api/analyze/position',{
      method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json','X-Requested-With':'patzer',
        ...(kind==='mcp'?{Authorization:'Bearer '+creds.grant}:{Cookie:'chess_session='+creds.session})},
      body:JSON.stringify({fen:'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',purpose:'study',depth,lines})
    }).then(async r=>({status:r.status,body:await r.json()}),e=>({error:e.name}));
    requests.push({controller,promise});return promise;
  }
  const jobs=()=>view.prepare('SELECT * FROM http_jobs ORDER BY seq').all();
  const leases=()=>view.prepare('SELECT * FROM engine_leases').all();
  const job=(w,state)=>jobs().find(j=>j.parent_pid===w.child.pid&&j.state===state);
  const stat=pid=>{try{
    const parts=readFileSync('/proc/'+pid+'/stat','utf8').split(') ').at(-1).split(/\s+/);
    return {ppid:Number(parts[1]),start:parts[19],state:parts[0],exe:readlinkSync('/proc/'+pid+'/exe')};
  }catch{return null;}};
  const same=(pid,row)=>{const s=stat(pid);return s&&s.ppid===row.parent_pid&&s.start===row.child_start&&s.exe===realpathSync(binary);};
  async function hold(w){
    const row=await until(()=>leases().find(r=>r.parent_pid===w.child.pid&&r.child_pid&&r.threads===2&&r.hashMb===64),'weighted engine '+w.name);
    assert(same(row.child_pid,row),'exact scratch native identity');
    process.kill(row.child_pid,'SIGSTOP');stopped.push(row);
    await until(()=>stat(row.child_pid)?.state==='T','stopped '+w.name);
    return row;
  }
  const gone=async row=>{await until(()=>!stat(row.child_pid),'native PID disappeared',5000);assert.throws(()=>process.kill(row.child_pid,0),{code:'ESRCH'});};
  function revoke(w,creds,kind){
    const d=w.database===main?writer:otherWriter;
    if(kind==='mcp')d.prepare('DELETE FROM mcp_read_grants WHERE id=?').run(creds.grantId);
    else d.prepare('DELETE FROM sessions WHERE token=?').run(creds.session.split('.')[0]);
  }
  async function revoked(w,creds,kind,promise,row){
    revoke(w,creds,kind);
    assert.deepEqual(await promise,{status:403,body:{error:kind==='mcp'?'mcp_compute_revoked':'analysis_session_revoked'}});
    await gone(row);
  }
  try{
    const a=await worker('a',main),b=await worker('b',main);
    writer=new Database(main);
    const pa=request(a,a.creds[1]); // first real browser request
    await until(()=>{try{view??=new Database(ledger,{fileMustExist:true});return !!view.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='engine_leases'").get();}catch{return false;}},'ledger');
    const ra=await hold(a);
    assert.equal((await request(b,b.creds[1],'mcp',8,1)).status,429);
    pass('cross-process browser/MCP same-owner exclusion');
    const {withEngineOwner,acquireSharedEngineBudget}=await import('../server/src/chess/sharedEngineBudget.ts');
    process.env.STOCKFISH_SHARED_BUDGET_DB=ledger;
    const reserve={processes:1,threads:1,hashMb:32},initial={threads:1,hashMb:16};
    const nativeFor=owner=>withEngineOwner(main,owner,()=>acquireSharedEngineBudget(ledger,cap,reserve,initial));
    assert.equal(nativeFor(1),null,'owner-context native admission cannot overlap its HTTP job');
    const unrelated=nativeFor(6);assert(unrelated);assert.equal(unrelated.release(),true);
    pass('same-owner native reservation excluded while real HTTP runs');

    const pb=request(b,b.creds[2],'mcp'),rb=await hold(b);
    assert.equal(jobs().filter(j=>j.state==='running').length,2);
    assert.deepEqual(leases().reduce((s,r)=>[s[0]+1,s[1]+r.threads,s[2]+r.hashMb],[0,0,0]),[2,4,128]);
    pass('different owners; actual native global weighted use with play headroom');
    const pc=request(a,a.creds[3],'mcp');
    const jc=await until(()=>job(a,'waiting'),'first waiter');
    const pd=request(b,b.creds[4]);
    const jd=await until(()=>job(b,'waiting'),'second waiter');
    assert(jc.seq<jd.seq);
    await revoked(a,a.creds[1],'browser',pa,ra);
    const rc=await hold(a);
    assert.equal(job(a,'running').token,jc.token);assert.equal(job(b,'waiting').token,jd.token);
    await revoked(b,b.creds[2],'mcp',pb,rb);
    const rd=await hold(b);
    assert.equal(job(b,'running').token,jd.token);
    pass('FIFO non-overtaking across actual browser/MCP routes');
    pass('browser session and MCP grant revocation while computing; actual PID disappearance');
    // Two real engines occupy the HTTP slots; revoke an actual queued grant.
    const queued=request(a,a.creds[5],'mcp');
    await until(()=>job(a,'waiting'),'queued grant');
    revoke(a,a.creds[5],'mcp');
    assert.deepEqual(await queued,{status:403,body:{error:'mcp_compute_revoked'}});
    await until(()=>!job(a,'waiting'),'revoked ticket removed');
    pass('MCP revocation while queued');
    const disconnected=request(a,a.creds[6],'browser',8,1);
    const pendingTicket=await until(()=>job(a,'waiting'),'real HTTP cancellable waiter');
    requests.at(-1).controller.abort();
    assert.deepEqual(await disconnected,{error:'AbortError'});
    await until(()=>!jobs().some(j=>j.token===pendingTicket.token),'HTTP disconnect releases ticket',3000);
    pass('actual HTTP disconnect cancels queued ticket before expiry');

    const timeout=request(b,b.creds[5],'browser',8,1);
    await until(()=>job(b,'waiting'),'bounded waiter');
    assert.deepEqual(await timeout,{status:429,body:{error:'engine_busy'}});
    assert(!job(b,'waiting'));
    pass('bounded five-second HTTP waiting');
    await revoked(a,a.creds[3],'mcp',pc,rc);
    await revoked(b,b.creds[4],'browser',pd,rd);
    await until(()=>jobs().length===0&&leases().length===0,'real workload cleanup');
    const success=await request(a,a.creds[6],'browser',8,1);
    assert.equal(success.status,200);assert.equal(typeof success.body.cp,'number');
    const mcp=await request(b,b.creds[7],'mcp',8,1);
    assert.equal(mcp.status,200);assert.equal(typeof mcp.body.cp,'number');
    pass('real successful browser and MCP scores after cleanup');
    const {acquireSharedHttpJob}=await import('../server/src/chess/sharedEngineBudget.ts');
    const take=(owner,signal=new AbortController().signal)=>acquireSharedHttpJob(ledger,cap,main,owner,signal);
    const first=await take(1),second=await take(2);assert(first&&second);
    const cancel=new AbortController(),pending=take(3,cancel.signal);
    await until(()=>jobs().some(j=>j.state==='waiting'),'low-level cancellable waiter');
    cancel.abort();assert.equal(await pending,null);
    first.release();second.release();assert.equal(jobs().length,0);
    pass('abort-aware shared ticket cancellation (direct API)');
    // Hold a real SQLite write lock across release. Reap must retry without
    // admitting duplicate work or forgetting the pending deletion.
    const busy=await take(4);assert(busy);
    view.exec('BEGIN IMMEDIATE');busy.release();view.exec('ROLLBACK');
    const again=await take(4);assert(again);again.release();
    pass('SQLite contention and deferred release recovery');
    // Force rollback *after* the pending deletion inside reap.
    const rollback=await take(5);assert(rollback);
    view.prepare("INSERT INTO http_jobs(token,owner_key,parent_pid,parent_start,state,deadline) VALUES('fixture','fixture',?,'0','waiting',0)").run(process.pid);
    view.exec("CREATE TRIGGER fixture_abort BEFORE DELETE ON http_jobs WHEN OLD.token='fixture' BEGIN SELECT RAISE(ABORT,'fixture rollback'); END");
    rollback.release();assert(jobs().some(j=>j.token===rollback.token));
    view.exec('DROP TRIGGER fixture_abort');
    const recovered=await take(5);assert(recovered);recovered.release();
    pass('pending cleanup survives transaction rollback');
    // Reuse two server slots, never four concurrent participants.
    b.child.send('end');await b.exit;
    const d=await worker('separate',separate);otherWriter=new Database(separate);
    const pMain=request(a,a.creds[7]),rMain=await hold(a);
    const pOther=request(d,d.creds[7],'mcp'),rOther=await hold(d);
    assert.notEqual(job(a,'running').owner_key,job(d,'running').owner_key);
    await revoked(a,a.creds[7],'browser',pMain,rMain);
    await revoked(d,d.creds[7],'mcp',pOther,rOther);
    pass('actual separate databases with identical numeric owner IDs');
    // Real participant exits with a live HTTP ticket, but no native child.
    d.child.send('abandon');await d.exit;
    assert(jobs().some(j=>j.parent_pid===d.child.pid));
    const replacement=await worker('replacement',separate);
    const after=await request(replacement,replacement.creds[8],'mcp',8,1);
    assert.equal(after.status,200);assert(!jobs().some(j=>j.parent_pid===d.child.pid));
    pass('actual abandoned HTTP ticket recovery after process restart');
    assert.equal(jobs().length,0);assert.equal(leases().length,0);
    console.log(JSON.stringify({status:'PASS',gates,real_loopback_http:true,pinned_engine:true}));
  }finally{
    // Only signal recorded, still-matching scratch engine identities.
    for(const row of stopped)if(same(row.child_pid,row))process.kill(row.child_pid,'SIGCONT');
    for(const req of requests)req.controller.abort();
    // Revoke synthetic sessions so all engines are closed before worker exit.
    for(const d of [writer,otherWriter]){try{d?.exec('DELETE FROM sessions');}catch{}}
    await Promise.allSettled(requests.map(r=>r.promise));
    try{if(view&&view.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='engine_leases'").get()){try{await until(()=>leases().length===0,'cleanup native leases',5000);}catch(e){
      for(const row of leases())if(row.child_pid&&same(row.child_pid,row))process.kill(row.child_pid,'SIGKILL');
      await until(()=>leases().length===0,'forced cleanup',5000);
    }}}finally{
    for(const w of workers)if(w.child.connected)w.child.send('end');
    for(const w of workers)await w.exit;
    view?.close();writer?.close();otherWriter?.close();rmSync(dir,{recursive:true,force:true});
    }
  }
}
