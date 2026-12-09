// Disposable, local authenticated HTTP on independent Node workers.
// No real users, engine requests, provider traffic or new MCP permissions.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import Database from 'better-sqlite3';
const self=fileURLToPath(import.meta.url);
if(process.argv[2]==='--worker'){
  const {db}=await import('../server/src/db.ts');
  const {createSession}=await import('../server/src/auth/sessions.ts');
  const {issueReadGrant}=await import('../server/src/mcp/grants.ts');
  const {grantRouteBoundary}=await import('../server/src/auth/middleware.ts');
  const {Hono}=await import('hono'),{serve}=await import('@hono/node-server');
  const app=new Hono();
  app.use('*',grantRouteBoundary);
  app.route('/api/learn',(await import('../server/src/routes/learn.ts')).default);
  app.route('/api/achievements',(await import('../server/src/routes/achievements.ts')).default);
  app.route('/api/mcp-read',(await import('../server/src/routes/mcpReads.ts')).default);
  app.route('/api/insights/v2',(await import('../server/src/routes/insightsV2.ts')).default);
  const server=serve({fetch:app.fetch,hostname:'127.0.0.1',port:0},info=>process.send({ready:true,port:info.port,pid:process.pid}));
  process.on('message',msg=>{
    try{
      if(msg.op==='close'){server.close(()=>{db.close();process.exit(0);});return;}
      if(msg.op==='auth'){
        const session=createSession(msg.owner);
        const grant=issueReadGrant(session,msg.owner,3600,'cached_game_reads',true);
        assert(grant);
        process.send({reply:msg.id,result:{session,grant:grant.grant}});
      }else if(msg.op==='resources')process.send({reply:msg.id,result:{max_rss_kib:process.resourceUsage().maxRSS,rss_bytes:process.memoryUsage().rss}});
      else throw Error('unexpected fixture command');
    }catch(e){process.send({reply:msg.id,error:String(e)});}
  });
}else{
  const dir=mkdtempSync(join(tmpdir(),'patzer-lesson-receipts-')),path=join(dir,'fixture.db');
  const workers=[];let db,seq=0;
  function message(child,predicate){
    return new Promise((resolve,reject)=>{
      const cleanup=()=>{clearTimeout(timer);child.off('message',receive);child.off('exit',exited);};
      const receive=m=>{if(predicate(m)){cleanup();resolve(m);}};
      const exited=()=>{cleanup();reject(Error('worker exited before reply'));};
      const timer=setTimeout(()=>{cleanup();reject(Error('worker response deadline'));},30000);
      child.on('message',receive);child.once('exit',exited);
    });
  }
  async function worker(){
    const child=fork(self,['--worker'],{execArgv:['--import','tsx'],env:{PATH:process.env.PATH,HOME:process.env.HOME,DB_PATH:path,
      SESSION_SECRET:'synthetic-lesson-receipts',HOST:'127.0.0.1',PATZER_LOCAL_MCP_GRANTS:'true',UPDATE_CHECK:'0',CHESSCOM_SYNC_MINUTES:'0'},stdio:['ignore','ignore','inherit','ipc']});
    const w={child,exit:new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})))};
    workers.push(w);return Object.assign(w,await message(child,m=>m.ready));
  }
  async function command(w,op,extra={}){
    const id=++seq,result=message(w.child,m=>m.reply===id);w.child.send({id,op,...extra});const response=await result;
    assert(!response.error,response.error);return response.result;
  }
  async function close(w){
    if(w.child.connected)w.child.send({op:'close'});
    assert.deepEqual(await w.exit,{code:0,signal:null});
  }
  async function request(w,route,credentials,body,grant=false){
    const start=performance.now();
    const response=await fetch('http://127.0.0.1:'+w.port+route,{method:body===undefined?'GET':'POST',headers:{
      'Content-Type':'application/json','X-Requested-With':'patzer',...(grant?{Authorization:'Bearer '+credentials.grant}:{Cookie:'chess_session='+credentials.session})},
      ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)});
    const raw=await response.text();
    return {status:response.status,body:JSON.parse(raw),ms:Math.round(performance.now()-start),bytes:Buffer.byteLength(raw)};
  }
  const lesson='/api/learn/board',cmd=(revision,result)=>({owner_id:1,revision,operation_id:randomUUID(),...result});
  try{
    // Start with an actual legacy lesson table, before the new migration.
    const legacy=new Database(path);
    legacy.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY AUTOINCREMENT,username TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('admin','user')),created_at TEXT NOT NULL DEFAULT(datetime('now')));
      INSERT INTO users(id,username,password_hash,role) VALUES(1,'owner','unused','user'),(2,'other','unused','user');
      CREATE TABLE learn_progress(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,lesson_id TEXT NOT NULL,step INTEGER NOT NULL DEFAULT 0,flawed INTEGER NOT NULL DEFAULT 0,stars INTEGER NOT NULL DEFAULT 0 CHECK(stars BETWEEN 0 AND 3),completed_at TEXT,updated_at TEXT NOT NULL DEFAULT(datetime('now')),PRIMARY KEY(user_id,lesson_id));
      INSERT INTO learn_progress VALUES(1,'board',2,1,2,'2026-10-01 01:02:03','2026-11-01 04:05:06');`);
    legacy.close();
    const a=await worker();
    db=new Database(path);db.pragma('foreign_keys=ON');db.pragma('busy_timeout=5000');
    db.exec("INSERT INTO profiles(user_id,display_name) VALUES(1,'Owner'),(2,'Other')");
    assert.deepEqual(db.prepare("SELECT * FROM learn_progress").get(),{user_id:1,lesson_id:'board',step:2,flawed:1,stars:2,completed_at:'2026-10-01 01:02:03',updated_at:'2026-11-01 04:05:06',revision:0});
    assert.equal(db.prepare('SELECT COUNT(*) n FROM learn_save_receipts').get().n,0);
    const b=await worker(),ca=await command(a,'auth',{owner:1}),cb=await command(b,'auth',{owner:1}),other=await command(b,'auth',{owner:2});
    assert.notEqual(a.pid,b.pid);
    const cold=await request(a,'/api/learn?owner_id=1',ca);
    assert.equal(cold.status,200);assert.equal(cold.body.lessons[0].revision,0);
    const mcpBefore=await request(a,'/api/mcp-read/learning',ca,undefined,true);assert.equal(mcpBefore.status,200);
    const step=cmd(0,{step:3,flawed:1});
    const duplicates=await Promise.all([request(a,lesson,ca,step),request(b,lesson,cb,step)]);
    assert(duplicates.every(r=>r.status===200));assert.deepEqual(duplicates[0].body,duplicates[1].body);
    assert.equal(duplicates[0].body.progress.revision,1);
    const left=cmd(1,{stars:3}),right=cmd(1,{stars:2});
    const competing=await Promise.all([request(a,lesson,ca,left),request(b,lesson,cb,right)]);
    assert.deepEqual(competing.map(r=>r.status).sort(),[200,409]);
    const won=competing[0].status===200?left:right,receipt=competing.find(r=>r.status===200).body;
    assert.equal(receipt.stars_gained,Math.max(0,won.stars-2));
    assert.equal(receipt.progress.completed_at,'2026-10-01 01:02:03');
    assert.deepEqual(competing.find(r=>r.status===409).body,{error:'stale_lesson'});
    const next=cmd(2,{step:4,flawed:0});assert.equal((await request(b,lesson,cb,next)).status,200);
    const before=db.prepare('SELECT * FROM learn_progress ORDER BY user_id,lesson_id').all();
    const saved=db.prepare('SELECT * FROM learn_save_receipts ORDER BY operation_id').all();
    assert.equal(saved.length,3);
    assert.deepEqual((await request(a,lesson,ca,won)).body,receipt);
    assert.equal((await request(a,lesson,ca,{...won,stars:won.stars===3?1:3})).status,409);
    assert.equal((await request(a,lesson,other,won)).status,409);
    assert.equal((await request(a,'/api/learn?owner_id=1',other)).status,409);
    assert.equal((await request(b,lesson,cb,{step:1,flawed:0})).status,409);
    assert.equal((await request(a,lesson,ca,won,true)).status,403);
    assert.equal((await request(a,'/api/learn',ca,undefined,true)).status,403);
    assert.deepEqual(db.prepare('SELECT * FROM learn_progress ORDER BY user_id,lesson_id').all(),before);
    assert.deepEqual(db.prepare('SELECT * FROM learn_save_receipts ORDER BY operation_id').all(),saved);
    // Rollback both new progress and receipt if the durable write fails.
    db.exec("CREATE TRIGGER fixture_receipt_failure BEFORE INSERT ON learn_save_receipts BEGIN SELECT RAISE(ABORT,'fixture receipt failure'); END");
    const failed=cmd(3,{stars:3});
    try{assert.equal((await fetch('http://127.0.0.1:'+b.port+lesson,{method:'POST',headers:{Cookie:'chess_session='+cb.session,'Content-Type':'application/json'},body:JSON.stringify(failed)})).status,500);}
    finally{db.exec('DROP TRIGGER fixture_receipt_failure');}
    assert.deepEqual(db.prepare('SELECT * FROM learn_progress ORDER BY user_id,lesson_id').all(),before);
    assert.deepEqual(db.prepare('SELECT * FROM learn_save_receipts ORDER BY operation_id').all(),saved);
    // Graceful worker exit and a new process with the original shared DB.
    const resourcesA=await command(a,'resources');await close(a);
    const c=await worker();assert.notEqual(c.pid,a.pid);
    const replay=await request(c,lesson,ca,won);assert.equal(replay.status,200);assert.deepEqual(replay.body,receipt);
    assert.deepEqual(db.prepare('SELECT * FROM learn_progress ORDER BY user_id,lesson_id').all(),before);
    const retry=await request(c,lesson,ca,failed);assert.equal(retry.status,200);
    assert.equal(retry.body.progress.revision,4);assert.equal(retry.body.progress.stars,3);
    assert.equal(retry.body.stars_gained,3-receipt.progress.stars);
    assert.equal(retry.body.progress.completed_at,'2026-10-01 01:02:03');
    const achievement=await request(c,'/api/achievements',ca);
    const byId=id=>achievement.body.achievements.find(x=>x.id===id);
    assert.equal(byId('first_lesson').progress,1);assert.equal(byId('eager_student').progress,1);assert.equal(byId('star_collector').progress,3);
    const otherAchievements=await request(b,'/api/achievements',other);
    assert.equal(otherAchievements.body.achievements.find(x=>x.id==='star_collector').progress,0);
    const mcpAfter=await request(c,'/api/mcp-read/learning',ca,undefined,true);assert.equal(mcpAfter.status,200);
    // Existing learning grant intentionally does not acquire lesson commands,
    // raw receipts or new credit. Existing practice projections are unchanged.
    assert.deepEqual(mcpAfter.body,mcpBefore.body);
    db.prepare('DELETE FROM sessions WHERE token=?').run(ca.session.split('.')[0]);
    assert.equal((await request(c,lesson,ca,won)).status,401);
    assert.equal((await request(c,'/api/mcp-read/learning',ca,undefined,true)).status,401);
    assert.deepEqual((await request(c,lesson,cb,won)).body,receipt);
    const warm=await request(c,'/api/learn?owner_id=1',cb);
    const resourcesB=await command(b,'resources'),resourcesC=await command(c,'resources');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM learn_save_receipts').get().n,4);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM learn_progress WHERE user_id=2").get().n,0);
    const bytes=statSync(path).size,wal=statSync(path+'-wal').size;
    await close(b);await close(c);
    console.log(JSON.stringify({status:'PASS',workers:[a.pid,b.pid,c.pid],simultaneous_duplicates:duplicates.map(r=>r.status),competing:competing.map(r=>r.status),receipt_count:4,
      first_completion_preserved:true,legacy_migration:true,rollback:true,restart_replay:true,revocation:true,owner_isolation:true,achievement_stars:3,mcp_scope_unchanged:true,
      cold_list:{ms:cold.ms,bytes:cold.bytes},warm_list:{ms:warm.ms,bytes:warm.bytes},restart_replay_ms:replay.ms,resources:[resourcesA,resourcesB,resourcesC],database_bytes:bytes,wal_bytes:wal}));
  }finally{
    for(const w of workers)if(w.child.connected)w.child.send({op:'close'});
    await Promise.all(workers.map(w=>w.exit));db?.close();rmSync(dir,{recursive:true,force:true});
  }
}
