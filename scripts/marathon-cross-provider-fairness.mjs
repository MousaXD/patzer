// Disposable database, real independent app workers and authenticated HTTP.
// Both external provider transports are entirely synthetic.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import Database from 'better-sqlite3';

const self=fileURLToPath(import.meta.url);
const pgn='[Result "1-0"]\n\n1. e4 e5 1-0';
const months=Array.from({length:12},(_,i)=>'2025/'+String(i+1).padStart(2,'0'));
const lichessGames=(name,n)=>Array.from({length:n},(_,i)=>{
  const createdAt=Date.UTC(2014,0,1)+i*6*86400000;
  return {id:name+'_'+i,createdAt,lastMoveAt:createdAt+60000,variant:'standard',speed:'rapid',rated:true,
    status:'resign',winner:'white',players:{white:{user:{id:name,name}},black:{user:{id:'opponent',name:'Opponent'}}},
    clock:{initial:600,increment:0},pgn};
}).reverse();
if(process.argv[2]==='--worker'){
  const {db}=await import('../server/src/db.ts');
  const {createSession}=await import('../server/src/auth/sessions.ts');
  const {issueImportGrant}=await import('../server/src/mcp/grants.ts');
  const {grantRouteBoundary}=await import('../server/src/auth/middleware.ts');
  const {kickHistoryImports}=await import('../server/src/chess/historyImportJobs.ts');
  const {Hono}=await import('hono');
  const {serve}=await import('@hono/node-server');
  const app=new Hono();
  app.use('*',grantRouteBoundary);
  app.route('/api/games',(await import('../server/src/routes/games.ts')).default);
  db.exec(`CREATE TABLE IF NOT EXISTS fixture_claims(seq INTEGER PRIMARY KEY,token TEXT UNIQUE,owner INTEGER,provider TEXT,pid INTEGER,alternate_ready INTEGER);
    CREATE TABLE IF NOT EXISTS fixture_months(month TEXT PRIMARY KEY)`);
  let release,paused=false;
  globalThis.fetch=async input=>{
    const url=new URL(String(input));
    const provider=url.origin==='https://api.chess.com'?'chesscom':'lichess';
    const match=provider==='chesscom'?/^\/pub\/player\/(dual[12])(?:\/games\/(archives|2025\/\d\d))?$/.exec(url.pathname):
      /^\/api\/games\/user\/(dual[12])$/.exec(url.pathname);
    assert(match);assert.equal(url.origin,provider==='chesscom'?'https://api.chess.com':'https://lichess.org');
    const [,name,part]=match,owner=Number(name.at(-1));
    const lease=db.prepare('SELECT token,provider FROM provider_import_leases WHERE owner_id=? AND lease_until>?').get(owner,Date.now());
    assert.equal(lease?.provider,provider);
    assert.equal(db.prepare('SELECT last_provider FROM provider_import_owner_turns WHERE owner_id=?').get(owner)?.last_provider,provider);
    const alternate=Number(!!db.prepare("SELECT 1 FROM history_import_jobs WHERE owner_id=? AND provider<>? AND state='running' AND next_attempt_at<=?").get(owner,provider,Date.now()));
    db.prepare('INSERT OR IGNORE INTO fixture_claims(token,owner,provider,pid,alternate_ready) VALUES(?,?,?,?,?)').run(lease.token,owner,provider,process.pid,alternate);
    if(provider==='lichess'){
      const since=Number(url.searchParams.get('since')??0),until=Number(url.searchParams.get('until')??Number.MAX_SAFE_INTEGER),max=Number(url.searchParams.get('max')??700);
      const games=lichessGames(name,owner===1?700:1).filter(g=>g.createdAt>=since&&g.createdAt<=until).slice(0,max);
      return new Response(games.map(g=>JSON.stringify(g)).join('\n')+'\n');
    }
    if(!part)return Response.json({username:name});
    if(part==='archives')return Response.json({archives:months.map(m=>url.origin+'/pub/player/'+name+'/games/'+m)});
    assert(months.includes(part));assert.equal(owner,1);
    db.prepare('INSERT INTO fixture_months VALUES(?)').run(part);
    if(!paused&&process.argv[3]==='pause'){
      paused=true;await new Promise(resolve=>{release=resolve;process.send({event:'paused'});});
    }
    const id=Number(part.slice(-2));
    return Response.json({games:[{url:'https://www.chess.com/game/live/'+id,pgn,rules:'chess',end_time:1700000000+id,
      time_control:'600',time_class:'rapid',rated:true,white:{username:name,result:'win',rating:1200},black:{username:'opponent',result:'resigned',rating:1200}}]});
  };
  const creds={};
  db.transaction(()=>{
    for(const owner of [1,2]){
      const name='dual'+owner;
      db.prepare("INSERT OR IGNORE INTO users(id,username,password_hash,role) VALUES(?,?,'unused','user')").run(owner,name);
      db.prepare('INSERT OR IGNORE INTO profiles(user_id,display_name,chesscom_username,lichess_username) VALUES(?,?,?,?)').run(owner,name,name,name);
      const session=createSession(owner),grant=issueImportGrant(session,owner,3600,'lichess');
      assert(grant);creds[owner]={session,grant:grant.grant};
    }
  }).immediate();
  const server=serve({fetch:app.fetch,hostname:'127.0.0.1',port:0},info=>process.send({ready:true,port:info.port,creds}));
  process.on('message',async msg=>{
    try{
      if(msg==='close'){release?.();await kickHistoryImports();server.close(()=>{db.close();process.exit(0);});return;}
      if(msg==='release'){release?.();process.send({reply:msg});}
      if(msg==='sweep'){await kickHistoryImports();process.send({reply:msg});}
    }catch(e){process.send({reply:msg,error:String(e)});}
  });
}else{
  const scratch=mkdtempSync(join(tmpdir(),'patzer-provider-fairness-')),database=join(scratch,'fixture.db'),workers=[];
  let db;
  function message(child,predicate){
    return new Promise((resolve,reject)=>{
      const done=()=>{clearTimeout(timer);child.off('message',receive);child.off('exit',exited);};
      const receive=m=>{if(predicate(m)){done();resolve(m);}};
      const exited=()=>{done();reject(Error('unexpected worker exit'));};
      const timer=setTimeout(()=>{done();reject(Error('worker deadline'));},30000);
      child.on('message',receive);child.once('exit',exited);
    });
  }
  async function worker(mode){
    const child=fork(self,['--worker',mode],{execArgv:['--import','tsx'],env:{PATH:process.env.PATH,HOME:process.env.HOME,
      DB_PATH:database,SESSION_SECRET:'synthetic-provider-fairness',HOST:'127.0.0.1',TRUST_PROXY:'false',PUBLIC_BASE_URL:'',
      PATZER_LOCAL_MCP_GRANTS:'true',PATZER_LOCAL_MCP_IMPORTS:'true',CHESSCOM_SYNC_MINUTES:'0',UPDATE_CHECK:'0'},stdio:['ignore','ignore','inherit','ipc']});
    const w={child,exit:new Promise(resolve=>child.once('exit',resolve))};workers.push(w);
    return Object.assign(w,await message(child,m=>m.ready));
  }
  async function command(w,cmd){
    const answer=message(w.child,m=>m.reply===cmd);w.child.send(cmd);const result=await answer;assert(!result.error,result.error);
  }
  async function request(w,owner,path,method='GET',mcp=false){
    const credentials=w.creds[owner];
    const res=await fetch('http://127.0.0.1:'+w.port+'/api/games'+path,{method,
      headers:{'X-Requested-With':'patzer','Content-Type':'application/json',...(mcp?
        {Authorization:'Bearer '+credentials.grant}:{Cookie:'chess_session='+credentials.session})},
      ...(method==='POST'?{body:JSON.stringify(mcp?{username:'dual'+owner,limit:20,confirm_import:true}:{})}:{}),
      signal:AbortSignal.timeout(10000)});
    return {status:res.status,body:await res.json()};
  }
  try{
    const a=await worker('pause'),b=await worker('normal');db=new Database(database);
    const entered=message(a.child,m=>m.event==='paused');
    assert.equal((await request(a,1,'/import/history/chesscom','POST')).status,202);await entered;
    assert.equal((await request(b,1,'/import/history/lichess','POST')).status,202);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM fixture_claims WHERE owner=1 AND provider='lichess'").get().n,0);
    assert.equal((await request(b,2,'/import/lichess','POST',true)).status,200);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM games WHERE user_id=2').get().n,1);
    await command(a,'release');await command(a,'sweep');
    assert.equal(db.prepare("SELECT COUNT(*) n FROM fixture_months").get().n,2);
    a.child.send('close');assert.equal(await a.exit,0);
    const c=await worker('normal');
    for(let i=0;i<24;i++){
      await Promise.all([command(b,'sweep'),command(c,'sweep')]);
      if(!db.prepare("SELECT 1 FROM history_import_jobs WHERE state='running'").get())break;
    }
    const chess=(await request(c,1,'/import/history/chesscom')).body,lichess=(await request(c,1,'/import/history/lichess')).body;
    assert.equal(chess.state,'complete');assert.equal(chess.imported,12);assert.equal(chess.duplicates,0);
    assert.equal(lichess.state,'complete');assert.equal(lichess.imported,700);assert.equal(lichess.duplicates,0);assert.equal(lichess.skipped,0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM history_import_months').get().n,12);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM history_import_lichess_receipts').get().n,700);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM provider_import_leases').get().n,0);
    const claims=db.prepare('SELECT provider,pid,alternate_ready FROM fixture_claims WHERE owner=1 ORDER BY seq').all();
    let alternating=0;
    for(let i=1;i<claims.length;i++)if(claims[i].alternate_ready){
      assert.notEqual(claims[i].provider,claims[i-1].provider);alternating++;
    }
    assert(alternating>=4);assert(new Set(claims.map(c=>c.pid)).size>=2);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM games WHERE user_id=1').get().n,712);
    console.log(JSON.stringify({status:'PASS',fixture:'12 monthly archives, 700 overlapping-range Lichess records, unrelated owner MCP recent import',claims,alternating,
      actual_loopback_http:true,worker_restart:true,remote_provider_traffic:false}));
  }finally{
    for(const w of workers)if(w.child.connected)w.child.send('close');
    await Promise.all(workers.map(w=>w.exit));db?.close();rmSync(scratch,{recursive:true,force:true});
  }
}
