// Actual independent Node processes and authenticated loopback Hono HTTP.
// The upstream public-provider transport is a deterministic fixture: no
// real accounts, provider traffic, production database, or secrets.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import Database from 'better-sqlite3';

const self=fileURLToPath(import.meta.url);
const pgn='[Result "1-0"]\n\n1. e4 e5 1-0';
if(process.argv[2]==='--worker'){
  const {db}=await import('../server/src/db.ts');
  const {createSession}=await import('../server/src/auth/sessions.ts');
  const {issueImportGrant}=await import('../server/src/mcp/grants.ts');
  const {grantRouteBoundary}=await import('../server/src/auth/middleware.ts');
  const {kickHistoryImports,enableAutomaticImports}=await import('../server/src/chess/historyImportJobs.ts');
  const {claimAutomaticImport}=await import('../server/src/chess/providerImportJobs.ts');
  const {claimDurableAnalysis}=await import('../server/src/chess/durableAnalysisJobs.ts');
  const {enqueueFinishedAnalysis}=await import('../server/src/chess/finishedAnalysisJobs.ts');
  const {Hono}=await import('hono');
  const {serve}=await import('@hono/node-server');
  const app=new Hono();
  app.use('*',grantRouteBoundary);
  app.route('/api/games',(await import('../server/src/routes/games.ts')).default);
  let calls=0,releaseMonth;
  db.exec('CREATE TABLE IF NOT EXISTS fixture_fetches(seq INTEGER PRIMARY KEY AUTOINCREMENT,owner TEXT NOT NULL,part TEXT NOT NULL,pid INTEGER NOT NULL)');
  globalThis.fetch=async(input)=>{
    calls++;
    const url=new URL(String(input));
    assert.equal(url.origin,'https://api.chess.com');
    const match=/^\/pub\/player\/(fixture[1-4])(?:\/games\/(archives|2025\/0[1-5]))?$/.exec(url.pathname);
    assert(match);
    const [,name,part]=match;
    db.prepare('INSERT INTO fixture_fetches(owner,part,pid) VALUES(?,?,?)').run(name,part??'player',process.pid);
    if(!part)return Response.json({username:name});
    if(part==='archives')return Response.json({archives:(name==='fixture3'?['01','02','03','04','05']:['01','02']).map(month=>url.origin+'/pub/player/'+name+'/games/2025/'+month)});
    if(part==='2025/02'&&process.argv[3]==='abandon'){
      process.send({event:'second-month-entered'});
      return new Promise(()=>{});
    }
    if(part==='2025/02'&&name==='fixture3'&&process.argv[3]==='fair-history'&&!releaseMonth){
      await new Promise(resolve=>{releaseMonth=resolve;process.send({event:'fair-month-entered'});});
    }
    const id=Number(name.slice(-1))*100+Number(part.slice(-2));
    return Response.json({games:[{url:'https://www.chess.com/game/live/'+id,pgn,
      rules:'chess',end_time:1700000000+id,time_control:'600',time_class:'rapid',rated:true,
      white:{username:name,result:'win',rating:1200},black:{username:'opponent',result:'resigned',rating:1200}}]});
  };
  const creds={};
  db.transaction(()=>{
    for(let owner=1;owner<=4;owner++){
      db.prepare("INSERT OR IGNORE INTO users(id,username,password_hash,role) VALUES(?,?,'unused','user')").run(owner,'fixture'+owner);
      db.prepare('INSERT OR IGNORE INTO profiles(user_id,display_name,chesscom_username) VALUES(?,?,?)').run(owner,'Fixture','fixture'+owner);
      const session=createSession(owner),grant=issueImportGrant(session,owner,3600,'chesscom');
      assert(grant);creds[owner]={session,grant:grant.grant};
    }
  }).immediate();
  const server=serve({fetch:app.fetch,hostname:'127.0.0.1',port:0},info=>process.send({ready:true,port:info.port,creds}));
  process.on('disconnect',()=>server.close(()=>{db.close();process.exit(0);}));
  process.on('message',async msg=>{
    try{
      if(msg==='exit-with-claim')process.exit(0);
      if(msg==='close'){server.close(()=>{db.close();process.exit(0);});return;}
      if(msg==='calls')process.send({reply:msg,calls});
      if(msg==='release-month'){releaseMonth?.();process.send({reply:msg});}
      if(msg==='sweep'){await kickHistoryImports();process.send({reply:msg});}
      if(msg==='enable-auto'){
        enableAutomaticImports(15*60_000,Date.now(),false);
        process.send({reply:msg});
      }
      if(msg==='auto-claim'){
        const job=claimAutomaticImport(db);
        process.send({reply:msg,owner:job?.owner??null});
      }
      if(msg==='analysis-seed'){
        db.transaction(()=>{
          const insert=db.prepare("INSERT INTO games(id,user_id,source,external_id,pgn,user_color,result,opponent_user_id,end_time) VALUES(?,?,?,?,?,?,?,?,datetime('now'))");
          insert.run(301,1,'chesscom','analysis-import',pgn,'white','win',null);
          insert.run(302,1,'pvp','analysis-pair',pgn,'white','win',2);
          insert.run(303,2,'pvp','analysis-pair',pgn,'black','loss',1);
          enqueueFinishedAnalysis(db,[302,303]);
          insert.run(304,2,'chesscom','analysis-later',pgn,'white','win',null);
          insert.run(305,3,'chesscom','analysis-unrelated',pgn,'white','win',null);
        }).immediate();
        process.send({reply:msg});
      }
      if(msg==='analysis-claim'){
        const claim=claimDurableAnalysis(db);
        process.send({reply:msg,id:claim?.job.id??null,kind:claim?.kind??null});
      }
    }catch(e){process.send({reply:msg,error:e instanceof Error?e.message:String(e)});}
  });
}else{
  const scratch=mkdtempSync(join(tmpdir(),'patzer-import-recovery-'));
  const database=join(scratch,'fixture.db'),workers=[];
  let db;
  const gates=[];
  const pass=name=>{gates.push(name);console.log('PASS '+name);};
  function message(child,predicate,ms=15000){
    return new Promise((resolve,reject)=>{
      const done=()=>{clearTimeout(timer);child.off('message',receive);child.off('exit',exited);};
      const receive=m=>{if(predicate(m)){done();resolve(m);}};
      const exited=()=>{done();reject(Error('unexpected worker exit'));};
      const timer=setTimeout(()=>{done();reject(Error('worker message deadline'));},ms);
      child.on('message',receive);child.once('exit',exited);
    });
  }
  async function worker(mode){
    const child=fork(self,['--worker',mode],{execArgv:['--import','tsx'],env:{
      PATH:process.env.PATH,HOME:process.env.HOME,DB_PATH:database,SESSION_SECRET:'synthetic-import-recovery',
      HOST:'127.0.0.1',TRUST_PROXY:'false',PUBLIC_BASE_URL:'',PATZER_LOCAL_MCP_GRANTS:'true',
      PATZER_LOCAL_MCP_IMPORTS:'true',CHESSCOM_SYNC_MINUTES:'0',UPDATE_CHECK:'0',
    },stdio:['ignore','ignore','inherit','ipc']});
    const w={child,exit:new Promise(resolve=>child.once('exit',resolve))};workers.push(w);
    return Object.assign(w,await message(child,m=>m.ready));
  }
  async function command(w,cmd){
    const answer=message(w.child,m=>m.reply===cmd);w.child.send(cmd);
    const result=await answer;assert(!result.error,result.error);return result;
  }
  async function request(w,owner,path,method='GET',mcp=false){
    const credentials=w.creds[owner];
    const response=await fetch('http://127.0.0.1:'+w.port+'/api/games'+path,{method,
      headers:{'X-Requested-With':'patzer','Content-Type':'application/json',...(mcp?
        {Authorization:'Bearer '+credentials.grant}:{Cookie:'chess_session='+credentials.session})},
      ...(method==='POST'?{body:JSON.stringify(mcp?{username:'fixture'+owner,limit:20,confirm_import:true}:{})}:{}),
      signal:AbortSignal.timeout(10000)});
    return {status:response.status,body:await response.json()};
  }
  try{
    const a=await worker('abandon'),b=await worker('resume');
    db=new Database(database);db.pragma('foreign_keys=ON');
    const entered=message(a.child,m=>m.event==='second-month-entered');
    assert.equal((await request(a,1,'/import/history/chesscom','POST')).status,202);
    await entered;
    const status=await request(b,1,'/import/history/chesscom');
    assert.equal(status.body.completed,1);assert.equal(status.body.imported,1);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM games WHERE user_id=1').get().n,1);
    const before=(await command(b,'calls')).calls;
    assert.equal((await request(b,2,'/import/chesscom','POST',true)).status,429);
    assert.equal((await request(b,3,'/import/chesscom','POST')).status,429);
    assert.equal((await command(b,'auto-claim')).owner,null);
    assert.equal((await command(b,'calls')).calls,before);
    pass('actual cross-process browser/MCP and automatic import exclusion while a history batch is active');
    assert.equal((await request(b,2,'/import/history/chesscom','POST')).status,202);
    db.prepare('DELETE FROM sessions WHERE token=?').run(b.creds[2].session.split('.')[0]);
    a.child.send('exit-with-claim');assert.equal(await a.exit,0);
    const lease=db.prepare('SELECT lease_until FROM provider_import_leases WHERE owner_id=1').get();
    assert(lease.lease_until>Date.now());
    await command(b,'sweep');
    assert.equal((await command(b,'calls')).calls,before);
    pass('actual participant exit retains unfinished provider claim before its original expiry');
    await delay(Math.max(0,lease.lease_until-Date.now()+100));
    await command(b,'sweep');
    const resumed=await request(b,1,'/import/history/chesscom');
    assert.equal(resumed.body.state,'complete');
    assert.equal(resumed.body.completed,2);assert.equal(resumed.body.imported,2);assert.equal(resumed.body.duplicates,0);
    assert.equal((await command(b,'calls')).calls,before+3); // player, archive list, only missing month
    assert.equal(db.prepare('SELECT COUNT(*) n FROM games WHERE user_id=1').get().n,2);
    assert.equal(db.prepare("SELECT state FROM history_import_jobs WHERE owner_id=2").get().state,'error');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM games WHERE user_id=2').get().n,0);
    const after=(await command(b,'calls')).calls;
    await command(b,'sweep');assert.equal((await command(b,'calls')).calls,after);
    pass('actual restart takeover after real lease expiry; committed month not refetched; revoked queued session never fetched; no repeat completion');
    // Separate synthetic chess analysis claims, without starting native
    // children here (the native shared HTTP gate exercises actual Stockfish).
    db.prepare('DELETE FROM games').run();
    const c=await worker('contender');
    db.exec('DELETE FROM fixture_fetches; DELETE FROM provider_import_turns; DELETE FROM provider_import_owner_service; DELETE FROM automatic_import_jobs');
    // Keep the other three automatic receipts not due; owner four has
    // pending recent work while owner three begins a five-month history.
    db.prepare(`INSERT INTO automatic_import_jobs(owner_id,username,link_revision,last_attempt_at,next_attempt_at)
      SELECT user_id,chesscom_username,mcp_import_link_revision,?,? FROM profiles WHERE user_id<=3`)
      .run(Date.now(),Date.now()+900000);
    await command(b,'enable-auto');await command(c,'enable-auto');
    assert.equal((await request(b,3,'/import/history/chesscom','POST')).status,202);
    // Independent processes compete for the same provider; all ordering
    // decisions and month receipts are observed in the shared database.
    await Promise.all([command(b,'sweep'),command(c,'sweep')]);
    await command(c,'sweep');
    const history=await request(c,3,'/import/history/chesscom');
    assert.equal(history.body.state,'complete');assert.equal(history.body.imported,5);
    const sequence=db.prepare("SELECT owner,part FROM fixture_fetches WHERE part LIKE '2025/%' ORDER BY seq").all();
    assert.deepEqual(sequence.filter(x=>x.owner==='fixture3').map(x=>x.part),['2025/01','2025/02','2025/03','2025/04','2025/05']);
    const autoIndex=sequence.findIndex(x=>x.owner==='fixture4');
    assert(autoIndex>=2&&autoIndex<sequence.findIndex(x=>x.owner==='fixture3'&&x.part==='2025/03'));
    assert.equal(db.prepare('SELECT COUNT(*) n FROM games WHERE user_id=4').get().n,2);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM provider_import_leases').get().n,0);
    pass('actual two-process scheduler serves another automatic owner between bounded history slices without duplicate month fetches');
    db.exec('DELETE FROM fixture_fetches; DELETE FROM provider_import_dispatch; DELETE FROM history_import_jobs; DELETE FROM games');
    db.prepare('UPDATE automatic_import_jobs SET next_attempt_at=?').run(Date.now()+900000);
    const d=await worker('fair-history');
    const paused=message(d.child,m=>m.event==='fair-month-entered');
    assert.equal((await request(d,3,'/import/history/chesscom','POST')).status,202);
    await paused;
    const manual=request(b,4,'/import/chesscom','POST',true);
    try{
      const end=performance.now()+1000;
      while(performance.now()<end&&!db.prepare('SELECT 1 FROM provider_import_waiters WHERE owner_id=4').get())await delay(10);
      assert(db.prepare('SELECT 1 FROM provider_import_waiters WHERE owner_id=4').get());
    }finally{await command(d,'release-month');}
    assert.equal((await manual).status,200);
    await command(d,'sweep');await command(b,'sweep');
    const resumedManual=await request(d,3,'/import/history/chesscom');
    assert.equal(resumedManual.body.state,'complete');
    const interleaved=db.prepare("SELECT owner,part FROM fixture_fetches WHERE part LIKE '2025/%' ORDER BY seq").all();
    assert.deepEqual(interleaved.filter(x=>x.owner==='fixture3').map(x=>x.part),['2025/01','2025/02','2025/03','2025/04','2025/05']);
    assert(interleaved.findIndex(x=>x.owner==='fixture4')>interleaved.findIndex(x=>x.owner==='fixture3'&&x.part==='2025/02'));
    assert(interleaved.findIndex(x=>x.owner==='fixture4')<interleaved.findIndex(x=>x.owner==='fixture3'&&x.part==='2025/03'));
    pass('actual authenticated MCP recent import receives provider service between another process history slices');
    db.prepare('DELETE FROM games').run();
    await command(b,'analysis-seed');
    assert.equal((await command(b,'analysis-claim')).id,301);
    assert.equal((await command(c,'analysis-claim')).id,305);
    assert.equal((await command(b,'analysis-claim')).id,null);
    pass('actual independent Node claim transactions exclude overlapping durable queues and respect global capacity');
    console.log(JSON.stringify({status:'PASS',gates,actual_loopback_http:true,upstream:'fixture',real_lease_expiry:true}));
  }finally{
    for(const w of workers)if(w.child.connected)w.child.send('close');
    await Promise.all(workers.map(w=>w.exit));
    db?.close();rmSync(scratch,{recursive:true,force:true});
  }
}
