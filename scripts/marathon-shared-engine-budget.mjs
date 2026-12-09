// Isolated real subprocess test. Each worker has its own app database;
// all share a private Linux budget ledger. Never point this at real data.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {mkdtempSync,rmSync,readFileSync,readlinkSync,mkdirSync,chmodSync,writeFileSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
const self=fileURLToPath(import.meta.url);
if(process.argv[2]==='--worker'){
  const {StockfishEngine}=await import('../server/src/chess/stockfish.ts');
  const {db}=await import('../server/src/db.ts');
  const {acquireEngineProcess,engineProcessBudgetSnapshot,acquireSharedHttpAnalysis}=await import('../server/src/chess/engineProcessBudget.ts');
  let engine,lease,holder,holderExit,ticket;
  const rl=createInterface({input:process.stdin});
  const reply=value=>console.log('RESULT '+JSON.stringify(value));
  for await(const line of rl){
    try{
      const [command,arg]=line.split(' ');
      if(command==='start'){engine=new StockfishEngine(process.env.STOCKFISH_PATH,arg);await engine.start();}
      else if(command==='hash')await engine.setOption('Hash',Number(arg));
      else if(command==='threads')await engine.setOption('Threads',Number(arg));
      else if(command==='quit'){await engine.quit();engine=null;}
      else if(command==='ticket'){
        assert(!ticket);
        ticket=await acquireSharedHttpAnalysis(db.name,1,new AbortController().signal,arg);
        if(!ticket)throw Error('engine_busy');
      }
      else if(command==='release-ticket'){ticket?.release();ticket=null;}
      else if(command==='holder'){
        lease=acquireEngineProcess('analysis');assert(lease);
        holder=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
        holderExit=new Promise(resolve=>holder.once('close',resolve));
        lease.attach(holder.pid);assert.throws(()=>lease.attach(holder.pid),/attachment/);
        assert(lease.reserve({threads:2,hashMb:64}));
        lease.release();assert.deepEqual(engineProcessBudgetSnapshot().active,{processes:1,threads:2,hashMb:64});
        reply({ok:true,pid:holder.pid});continue;
      }
      else if(command==='holder-exit'){
        holder.kill('SIGTERM');await holderExit;
        assert.throws(()=>process.kill(holder.pid,0),{code:'ESRCH'});
        lease.release();assert.equal(engineProcessBudgetSnapshot().active.processes,0);holder=null;
      }
      else if(command==='end'){ticket?.release();await engine?.quit();if(holder){holder.kill('SIGTERM');await holderExit;lease.release();}reply({ok:true});break;}
      reply({ok:true});
    }catch(e){reply({error:e.message});}
  }
  ticket?.release();await engine?.quit();
  if(holder){holder.kill('SIGTERM');await holderExit;lease.release();}
  db.close();process.exit(0);
}
assert(process.platform==='linux');
const binary=process.env.PATZER_TEST_STOCKFISH;assert(binary&&isAbsolute(binary));
const dir=mkdtempSync(join(tmpdir(),'patzer-shared-engine-budget-'));
const ledger=join(dir,'ledger.db'),workers=[];
let view;
function worker(name,extra={}){
  const child=spawn(process.execPath,['--import','tsx',self,'--worker'],{env:{PATH:process.env.PATH,HOME:process.env.HOME,
    DB_PATH:join(dir,name+'.db'),SESSION_SECRET:'synthetic-budget-test',ENGINE_BACKEND:'local',STOCKFISH_PATH:binary,
    STOCKFISH_SHARED_BUDGET_DB:ledger,STOCKFISH_MAX_PROCESSES:'3',STOCKFISH_MAX_THREADS:'3',STOCKFISH_MAX_HASH_MB:'96',
    UPDATE_CHECK:'0',CHESSCOM_SYNC_MINUTES:'0',...extra},stdio:['pipe','pipe','pipe']});
  child.stderr.resume();child.stdin.on('error',()=>{});
  const lines=createInterface({input:child.stdout});
  const iterator=lines[Symbol.asyncIterator]();
  const exited=new Promise(resolve=>child.once('close',resolve));
  async function cmd(line){
    child.stdin.write(line+'\n');
    const timer=setTimeout(()=>child.kill('SIGKILL'),15000);
    try{for(;;){const next=await iterator.next();assert(!next.done,'worker exited before reply: '+name);if(next.value.startsWith('RESULT '))return JSON.parse(next.value.slice(7));}}
    finally{clearTimeout(timer);}
  }
  const w={child,cmd,exited,lines};workers.push(w);return w;
}
const ok=async(w,c)=>assert.deepEqual(await w.cmd(c),{ok:true},c);
const denied=async(w,c)=>assert.equal((await w.cmd(c)).error,'engine_busy',c);
try{
  const a=worker('a'),b=worker('b'),c=worker('c'),play=worker('play');
  await ok(a,'start analysis');await ok(a,'threads 2');await ok(a,'hash 64');
  await denied(b,'start analysis');
  await ok(play,'start play');
  view=new Database(ledger,{readonly:true});
  const totals=()=>view.prepare('SELECT COUNT(*) AS n,SUM(threads) AS t,SUM(hashMb) AS h FROM engine_leases').get();
  assert.deepEqual(totals(),{n:2,t:3,h:96});
  // Diagnostic only: measure the actual attached fixture engines while both
  // analysis and protected play are admitted. RSS includes shared pages and
  // is not equivalent to the configured hash budget or an enforced ceiling.
  const rssSamples=view.prepare('SELECT child_pid,threads,hashMb FROM engine_leases').all().map(row=>{
    const status=readFileSync('/proc/'+row.child_pid+'/status','utf8');
    const rss=Number(/^VmRSS:\s+(\d+)\s+kB$/m.exec(status)?.[1]);
    assert(Number.isFinite(rss)&&rss>0);
    return {threads:row.threads,configuredHashMiB:row.hashMb,rssKiB:rss};
  });
  // Observation only: fixture children are still attached at this point.
  // Summed RSS double-counts shared pages and is not a release/admission proof.
  const meminfo=readFileSync('/proc/meminfo','utf8');
  const kb=name=>Number(new RegExp('^'+name+':\\s+(\\d+)\\s+kB$','m').exec(meminfo)?.[1]);
  const host={availableKiB:kb('MemAvailable'),swapTotalKiB:kb('SwapTotal'),swapFreeKiB:kb('SwapFree')};
  assert(Object.values(host).every(Number.isFinite));
  console.log(JSON.stringify({diagnostic:'actual attached fixture engine RSS',rssSamples,host,
    attachedRssSumKiB:rssSamples.reduce((sum,s)=>sum+s.rssKiB,0),rssEnforced:false}));
  await denied(a,'hash 65');
  await ok(play,'quit');await ok(a,'threads 1');await ok(a,'hash 16');
  await ok(b,'start analysis');await denied(c,'start analysis');
  const wrong=worker('mismatch',{STOCKFISH_MAX_THREADS:'4'});
  assert.equal((await wrong.cmd('start analysis')).error,'engine_shared_budget_mismatch');
  await ok(b,'quit');await ok(c,'start analysis');await ok(c,'quit');await ok(a,'quit');
  assert.equal(totals().n,0);
  // Independent workers and distinct app databases: one background claim
  // is global to the cooperating ledger, not a per-account restriction.
  await ok(a,'ticket background');
  await denied(b,'ticket background');
  await ok(c,'ticket interactive');
  assert.deepEqual(view.prepare('SELECT lane,state FROM http_jobs ORDER BY seq').all(),[{lane:'background',state:'running'},{lane:'interactive',state:'running'}]);
  await ok(a,'release-ticket');await ok(b,'ticket background');
  await ok(b,'release-ticket');await ok(c,'release-ticket');
  assert.equal(view.prepare('SELECT COUNT(*) n FROM http_jobs').get().n,0);
  console.log('PASS: global background headroom across three independent workers');
  // Real direct child: premature release and reattachment must not free it.
  const held=await a.cmd('holder');assert.equal(held.ok,true);assert.equal(totals().n,1);
  await denied(b,'start analysis');
  await ok(a,'holder-exit');assert.throws(()=>process.kill(held.pid,0),{code:'ESRCH'});
  await ok(b,'start analysis');await ok(b,'quit');assert.equal(totals().n,0);
  // Controlled stale-parent fixture, not an observed orphan crash. The
  // harness owns/reaps the holder so it never leaves an orphan zombie.
  const holder=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  const holderExit=new Promise(resolve=>holder.once('close',resolve));
  const start=pid=>readFileSync('/proc/'+pid+'/stat','utf8').split(') ').at(-1).split(/\s+/)[19];
  const edit=new Database(ledger);
  try{
    const insert=edit.prepare('INSERT INTO engine_leases(id,parent_pid,parent_start,child_pid,child_start,threads,hashMb) VALUES(?,?,?,?,?,?,?)');
    insert.run('fixture-orphan',process.pid,'0',holder.pid,start(holder.pid),2,64);
    await denied(b,'start analysis');
    holder.kill('SIGTERM');await holderExit;
    await ok(b,'start analysis');await ok(b,'quit');assert.equal(totals().n,0);
    insert.run('fixture-pid-reuse',process.pid,'0',process.pid,'0',2,64);
    await ok(b,'start analysis');await ok(b,'quit');assert.equal(totals().n,0);
    insert.run('fixture-unknown',process.pid,'0',null,null,2,64);
    await denied(b,'start analysis');assert.equal(totals().n,1);
    edit.prepare('DELETE FROM engine_leases WHERE id=?').run('fixture-unknown');
  }finally{edit.close();if(holder.exitCode===null&&holder.signalCode===null)holder.kill('SIGKILL');await holderExit;}
  for(const w of workers){await ok(w,'end');await w.exited;}
  // Compatibility fixtures use the actual v1 schema and metadata, not an
  // invented v2 row. Each isolated participant exits before the next starts.
  const runFresh=async(name,path,error)=>{
    const w=worker(name,{STOCKFISH_SHARED_BUDGET_DB:path});
    try{if(error)assert.equal((await w.cmd('start analysis')).error,error);
      else {await ok(w,'start analysis');await ok(w,'quit');}}
    finally{await ok(w,'end');await w.exited;}
  };
  const insecureDir=join(dir,'public');mkdirSync(insecureDir,{mode:0o755});chmodSync(insecureDir,0o755);
  await runFresh('public-dir',join(insecureDir,'ledger.db'),'engine_shared_budget_insecure_directory');
  const insecureFile=join(dir,'public-file.db');writeFileSync(insecureFile,'',{mode:0o644});chmodSync(insecureFile,0o644);
  await runFresh('public-file',insecureFile,'engine_shared_budget_insecure');
  const legacy=(name,nonempty)=>{
    const path=join(dir,name+'.db');writeFileSync(path,'',{mode:0o600});
    const d=new Database(path);
    d.exec('CREATE TABLE budget_meta(id INTEGER PRIMARY KEY CHECK(id=1),metadata TEXT NOT NULL); CREATE TABLE engine_leases(id TEXT PRIMARY KEY,parent_pid INTEGER NOT NULL,parent_start TEXT NOT NULL,child_pid INTEGER,child_start TEXT,threads INTEGER NOT NULL,hashMb INTEGER NOT NULL,CHECK(threads>=1 AND hashMb>=1))');
    d.prepare('INSERT INTO budget_meta VALUES(1,?)').run(JSON.stringify([1,readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim(),readlinkSync('/proc/self/ns/pid'),{processes:3,threads:3,hashMb:96}]));
    if(nonempty)d.prepare('INSERT INTO engine_leases(id,parent_pid,parent_start,threads,hashMb) VALUES(?,?,?,?,?)').run('unknown',process.pid,'0',1,16);
    d.close();return path;
  };
  const empty=legacy('empty-v1',false),occupied=legacy('occupied-v1',true);
  await runFresh('upgrade-empty',empty);
  const upgraded=new Database(empty,{readonly:true});assert.equal(JSON.parse(upgraded.prepare('SELECT metadata FROM budget_meta').get().metadata)[0],4);assert.equal(upgraded.prepare('SELECT COUNT(*) AS n FROM engine_leases').get().n,0);upgraded.close();
  await runFresh('reject-occupied',occupied,'engine_shared_budget_mismatch');
  const retained=new Database(occupied,{readonly:true});assert.equal(JSON.parse(retained.prepare('SELECT metadata FROM budget_meta').get().metadata)[0],1);assert.equal(retained.prepare('SELECT COUNT(*) AS n FROM engine_leases').get().n,1);retained.close();
  // v2 has one owner column on the job and native lease. Exercise both
  // empty migration and rejection of a live/uncertain v2 ticket.
  const v2=(name,occupied)=>{
    const path=legacy(name,false),d=new Database(path);
    d.exec("ALTER TABLE engine_leases ADD COLUMN owner_key TEXT; CREATE TABLE http_jobs(seq INTEGER PRIMARY KEY AUTOINCREMENT,token TEXT NOT NULL UNIQUE,owner_key TEXT NOT NULL UNIQUE,parent_pid INTEGER NOT NULL,parent_start TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('waiting','running')),deadline INTEGER NOT NULL)");
    const metadata=JSON.parse(d.prepare('SELECT metadata FROM budget_meta').get().metadata);metadata[0]=2;
    d.prepare('UPDATE budget_meta SET metadata=?').run(JSON.stringify(metadata));
    if(occupied)d.prepare("INSERT INTO http_jobs(token,owner_key,parent_pid,parent_start,state,deadline) VALUES('unknown','owner',?,'0','running',0)").run(process.pid);
    d.close();return path;
  };
  const emptyV2=v2('empty-v2',false),occupiedV2=v2('occupied-v2',true);
  await runFresh('upgrade-v2',emptyV2);
  const v3=new Database(emptyV2,{readonly:true});assert.equal(JSON.parse(v3.prepare('SELECT metadata FROM budget_meta').get().metadata)[0],4);
  assert(v3.prepare('PRAGMA table_info(http_jobs)').all().some(c=>c.name==='peer_key'));v3.close();
  await runFresh('reject-v2',occupiedV2,'engine_shared_budget_mismatch');
  const oldV2=new Database(occupiedV2,{readonly:true});assert.equal(JSON.parse(oldV2.prepare('SELECT metadata FROM budget_meta').get().metadata)[0],2);
  assert.equal(oldV2.prepare('SELECT COUNT(*) AS n FROM http_jobs').get().n,1);oldV2.close();
  console.log(JSON.stringify({status:'PASS',real_processes:true,global_background_headroom:true,weighted_cap:true,play_reserve:true,config_mismatch:true,live_release_refused:true,immutable_attachment:true,actual_pid_disappearance:true,synthetic_orphan_retained:true,synthetic_pid_reuse:true,synthetic_unknown_retained:true,insecure_directory_rejected:true,insecure_file_rejected:true,empty_v1_upgraded:true,nonempty_v1_retained:true,empty_v2_upgraded:true,nonempty_v2_retained:true}));
}finally{
  view?.close();
  for(const w of workers){w.lines.close();if(w.child.exitCode===null)w.child.kill('SIGKILL');await w.exited;}
  rmSync(dir,{recursive:true,force:true});
}
