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
  const {grantRouteBoundary,requireAuth}=await import('../server/src/auth/middleware.ts');
  const {saveFixtureAnalysis}=await import('../server/test/fixtures/admittedAnalysis.ts');
  const {explainCoaching}=await import('../server/src/coach/coaching.ts');
  const {enqueueFinishedAnalysis,claimFinishedAnalysis}=await import('../server/src/chess/finishedAnalysisJobs.ts');
  const {kickFinishedAnalysis}=await import('../server/src/finishedAnalysisWorker.ts');
  const {acquireSharedHttpJob}=await import('../server/src/chess/sharedEngineBudget.ts');
  const app=new Hono();
  app.use('*',grantRouteBoundary);
  app.route('/api/analyze',(await import('../server/src/routes/analyze.ts')).default);
  app.route('/api/train',(await import('../server/src/routes/train.ts')).default);
  // Harness-only adapter, not a production HTTP endpoint. Uses the actual
  // deterministic coach engine; no LLM or external provider is configured.
  app.post('/fixture/coach',requireAuth,async c=>{
    const result=await explainCoaching({fen:'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      played_san:'d4',best_san:'e4',classification:'mistake',
      userId:c.get('user').id,ownMove:false,signal:c.req.raw.signal},'en','beginner');
    return c.json({before:result.eval_before_cp,after:result.eval_after_cp});
  });
  const creds={};
  db.transaction(()=>{
    for(let id=1;id<=8;id++){
      db.prepare("INSERT OR IGNORE INTO users(id,username,password_hash,role) VALUES(?,?,'x','user')").run(id,'synthetic-'+id);
      db.prepare("INSERT OR IGNORE INTO profiles(user_id,display_name) VALUES(?,?)").run(id,'Synthetic '+id);
      const session=createSession(id),grant=issueReadGrant(session,id,3600,'local_analysis');
      assert(grant);
      const game=100+id;
      if(db.prepare("INSERT OR IGNORE INTO games(id,user_id,source,pgn,white,black,result,user_color) VALUES(?,?,'played','1. d4 *','Synthetic','Other','loss','white')").run(game,id).changes)
        saveFixtureAnalysis(db,game,{scores:[600,0],best:{1:'e4'}});
      const stamp=db.prepare('SELECT g.analysis_epoch,g.source_revision,a.analysis_generation FROM games g JOIN analyses a ON a.game_id=g.id WHERE g.id=?').get(game);
      assert(stamp);creds[id]={session,grant:grant.grant,grantId:grant.id,game,stamp};
    }
  }).immediate();
  const server=serve({fetch:app.fetch,hostname:'127.0.0.1',port:0},info=>process.send({ready:true,port:info.port,creds}));
  process.on('disconnect',()=>server.close(()=>{db.close();process.exit(0);}));
  process.on('message',async msg=>{
    if(msg==='end'){server.close(()=>{db.close();process.exit(0);});}
    if(msg==='bot-seed'){
      db.transaction(()=>{
        db.prepare("INSERT INTO games(id,user_id,source,external_id,pgn,user_color,result,end_time) VALUES(203,8,'played','fixture-bot','1. e4 1-0','white','win',datetime('now'))").run();
        enqueueFinishedAnalysis(db,[203]);
      }).immediate();
      process.send({seeded:true});
    }
    if(msg==='finished-seed'){
      db.transaction(()=>{
        const insert=db.prepare("INSERT INTO games(id,user_id,source,external_id,pgn,user_color,result,opponent_user_id,end_time) VALUES(?,?,'pvp','fixture-pair',?,?,?, ?,datetime('now'))");
        const pgn='1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 1-0';
        insert.run(201,6,pgn,'white','win',7);insert.run(202,7,pgn,'black','loss',6);
        enqueueFinishedAnalysis(db,[201,202]);
      }).immediate();
      process.send({seeded:true});
    }
    if(msg==='finished-sweep'){
      process.send({saved:[...await kickFinishedAnalysis()]});
    }
    if(msg==='finished-abandon'){
      // Actual worker exits with a durable claim but without spawning a
      // native child. The parent waits for the real lease deadline.
      const claim=claimFinishedAnalysis(db);
      assert(claim);process.send({claimed:claim.id});process.exit(0);
    }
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
  function browserPost(w,creds,path,body){
    const controller=new AbortController();
    const promise=fetch('http://127.0.0.1:'+w.port+path,{method:'POST',signal:controller.signal,
      headers:{'Content-Type':'application/json','X-Requested-With':'patzer',Cookie:'chess_session='+creds.session},
      body:JSON.stringify(body)}).then(async r=>({status:r.status,body:await r.json()}),e=>({error:e.name}));
    requests.push({controller,promise});return promise;
  }
  const training=(w,creds)=>browserPost(w,creds,'/api/train/check',{game_id:creds.game,ply:1,...creds.stamp,step:0,uci:'g1f3'});
  const coaching=(w,creds)=>browserPost(w,creds,'/fixture/coach',{});
  function command(w,msg,ms=30000){
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{w.child.off('message',reply);reject(Error('command deadline '+msg));},ms);
      function reply(value){clearTimeout(timer);resolve(value);}
      w.child.once('message',reply);w.child.send(msg);
    });
  }
  const jobs=()=>view.prepare('SELECT * FROM http_jobs ORDER BY seq').all();
  const leases=()=>view.prepare('SELECT * FROM engine_leases').all();
  const job=(w,state)=>jobs().find(j=>j.parent_pid===w.child.pid&&j.state===state);
  const stat=pid=>{try{
    const parts=readFileSync('/proc/'+pid+'/stat','utf8').split(') ').at(-1).split(/\s+/);
    return {ppid:Number(parts[1]),start:parts[19],state:parts[0],exe:readlinkSync('/proc/'+pid+'/exe')};
  }catch{return null;}};
  const same=(pid,row)=>{const s=stat(pid);return s&&s.ppid===row.parent_pid&&s.start===row.child_start&&s.exe===realpathSync(binary);};
  async function hold(w,threads=2,hashMb=64){
    const row=await until(()=>leases().find(r=>r.parent_pid===w.child.pid&&r.child_pid&&r.threads===threads&&r.hashMb===hashMb),'weighted engine '+w.name);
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
    assert.deepEqual(await training(b,b.creds[1]),{status:200,body:{ok:null,engine:false,error:'evaluation_unavailable'}});
    assert.deepEqual(await coaching(b,b.creds[1]),{status:200,body:{before:null,after:null}});
    assert.equal(leases().length,1);assert.equal(jobs().length,1);
    pass('actual Training and coach adapter abstain under cross-process same-owner contention');
    const independent=await coaching(b,b.creds[2]);
    assert.equal(independent.status,200);
    assert.equal(typeof independent.body.before,'number');assert.equal(typeof independent.body.after,'number');
    assert.equal(leases().length,1);assert.equal(jobs().length,1);
    pass('different-owner real coach pair completes both searches and releases its ticket');
    const independentTrain=await training(b,b.creds[2]);
    assert.equal(independentTrain.status,200);assert.equal(typeof independentTrain.body.ok,'boolean');
    assert.equal(leases().length,1);assert.equal(jobs().length,1);
    assert.equal(writer.prepare('SELECT COUNT(*) AS n FROM puzzle_attempts').get().n,0);
    pass('different-owner actual Training evaluation completes without recording an attempt');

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
    // Atomic pair acquisition, order independence, and abort without a
    // partial reservation. A direct engine lease carries both owner keys.
    const paired=await take([2,1]);assert(paired);
    assert.equal(await take(1),null);assert.equal(await take(2),null);assert.equal(await take([2,3]),null);
    assert.equal(nativeFor(1),null);assert.equal(nativeFor(2),null);
    const pairLease=withEngineOwner(main,[1,2],()=>acquireSharedEngineBudget(ledger,cap,reserve,initial),paired.token);
    assert(pairLease);
    paired.release();
    assert.equal(await take(1),null);assert.equal(await take(2),null);
    assert.equal(pairLease.release(),true);
    const available=await take([1,2]);assert(available);available.release();
    pass('atomic paired admission and both owner keys retained on native lease until release');
    const x=await take(3),y=await take(4);assert(x&&y);
    const pairCancel=new AbortController(),waitingPair=take([2,1],pairCancel.signal);
    await until(()=>jobs().some(j=>j.state==='waiting'&&j.peer_key),'paired waiter');
    assert.equal(await take(1),null);assert.equal(await take(2),null);
    pairCancel.abort();assert.equal(await waitingPair,null);
    x.release();y.release();assert.equal(jobs().length,0);
    pass('queued pair cancellation removes both reservations');
    // Actual worker runs the durable paired analysis on the real engine.
    // Use the unrevoked browser/MCP credentials from the other participant.
    assert.deepEqual(await command(b,'finished-seed'),{seeded:true});
    const sweep=command(b,'finished-sweep');
    const pairNative=await hold(b,1,16);
    assert(pairNative.peer_key);assert(job(b,'running').peer_key);
    assert.equal((await request(a,a.creds[7],'mcp',8,1)).status,429);
    assert.equal((await request(a,a.creds[6],'browser',8,1)).status,429);
    assert.equal((await request(a,a.creds[2],'browser',8,1)).status,200);
    assert(same(pairNative.child_pid,pairNative));
    process.kill(pairNative.child_pid,'SIGCONT');
    assert.deepEqual(await sweep,{saved:[201,202]});
    await gone(pairNative);
    assert.equal(writer.prepare('SELECT COUNT(*) n FROM analyses WHERE game_id IN (201,202)').get().n,2);
    assert.equal(writer.prepare('SELECT state FROM finished_analysis_jobs WHERE game_id=201').get().state,'complete');
    assert.deepEqual(await command(b,'finished-sweep'),{saved:[]});
    pass('real durable PvP worker excludes both browser/MCP owners, shares search, and completes once');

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
    assert.deepEqual(await command(replacement,'bot-seed'),{seeded:true});
    const abandoned=command(replacement,'finished-abandon');
    assert.deepEqual(await abandoned,{claimed:203});await replacement.exit;
    const leaseUntil=otherWriter.prepare('SELECT lease_until FROM finished_analysis_jobs WHERE game_id=203').get().lease_until;
    const restart=await worker('finished-restart',separate);
    assert.deepEqual(await command(restart,'finished-sweep'),{saved:[]});
    await delay(Math.max(0,leaseUntil-Date.now()+100));
    assert.deepEqual(await command(restart,'finished-sweep'),{saved:[203]});
    assert.equal(otherWriter.prepare('SELECT state FROM finished_analysis_jobs WHERE game_id=203').get().state,'complete');
    assert.deepEqual(await command(restart,'finished-sweep'),{saved:[]});
    pass('actual durable bot claim abandoned by exiting process, real lease expiry and restart completion');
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
