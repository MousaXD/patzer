// Isolated real subprocess test. Each worker has its own app database;
// all share a private Linux budget ledger. Never point this at real data.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
const self=fileURLToPath(import.meta.url);
if(process.argv[2]==='--worker'){
  const {StockfishEngine}=await import('../server/src/chess/stockfish.ts');
  const {db}=await import('../server/src/db.ts');
  let engine;
  const rl=createInterface({input:process.stdin});
  const reply=value=>console.log('RESULT '+JSON.stringify(value));
  for await(const line of rl){
    try{
      const [command,arg]=line.split(' ');
      if(command==='start'){engine=new StockfishEngine(process.env.STOCKFISH_PATH,arg);await engine.start();}
      else if(command==='hash')await engine.setOption('Hash',Number(arg));
      else if(command==='threads')await engine.setOption('Threads',Number(arg));
      else if(command==='quit'){await engine.quit();engine=null;}
      else if(command==='end'){await engine?.quit();reply({ok:true});break;}
      reply({ok:true});
    }catch(e){reply({error:e.message});}
  }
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
  await denied(a,'hash 65');
  await ok(play,'quit');await ok(a,'threads 1');await ok(a,'hash 16');
  await ok(b,'start analysis');await denied(c,'start analysis');
  const wrong=worker('mismatch',{STOCKFISH_MAX_THREADS:'4'});
  assert.equal((await wrong.cmd('start analysis')).error,'engine_shared_budget_mismatch');
  await ok(b,'quit');await ok(c,'start analysis');await ok(c,'quit');await ok(a,'quit');
  assert.equal(totals().n,0);
  // A real child attached to a reservation and a killed parent: absence of
  // an exit acknowledgement does not permit immediate age-based reuse.
  // Test orphan identity fencing separately with an independently reaped
  // child, to avoid creating an un-reapable zombie under a container PID 1.
  const holder=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  const holderExit=new Promise(resolve=>holder.once('close',resolve));
  try{
    const proc=spawn(process.execPath,['--import','tsx','--input-type=module','-e',
      "import {acquireEngineProcess} from './server/src/chess/engineProcessBudget.ts'; const l=acquireEngineProcess('analysis'); l.attach(Number(process.argv[1])); l.reserve({threads:2,hashMb:64}); console.log('READY'); setInterval(()=>{},1000);",String(holder.pid)],
      {env:{PATH:process.env.PATH,HOME:process.env.HOME,STOCKFISH_SHARED_BUDGET_DB:ledger,STOCKFISH_MAX_PROCESSES:'3',STOCKFISH_MAX_THREADS:'3',STOCKFISH_MAX_HASH_MB:'96'},stdio:['ignore','pipe','pipe']});
    proc.stderr.resume();const exited=new Promise(resolve=>proc.once('close',resolve));const rl=createInterface({input:proc.stdout});
    const timer=setTimeout(()=>proc.kill('SIGKILL'),10000);
    try{for await(const line of rl){if(line==='READY')break;}assert.equal(totals().n,1);}
    finally{clearTimeout(timer);proc.kill('SIGKILL');await exited;rl.close();}
    await denied(b,'start analysis'); // parent gone, attached child still alive
    holder.kill('SIGTERM');await holderExit;
    await ok(b,'start analysis');await ok(b,'quit');assert.equal(totals().n,0);
  }finally{if(holder.exitCode===null)holder.kill('SIGKILL');await holderExit;}
  for(const w of workers)await ok(w,'end');
  console.log(JSON.stringify({status:'PASS',real_processes:true,weighted_cap:true,play_reserve:true,config_mismatch:true,orphan_retained_until_identity_absent:true}));
}finally{
  view?.close();
  for(const w of workers){w.lines.close();if(w.child.exitCode===null)w.child.kill('SIGKILL');await w.exited;}
  rmSync(dir,{recursive:true,force:true});
}
