// Real native engine in a disposable pre-provisioned fixture scope. No
// changes to production services, leases, or unknown reservations.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import Database from 'better-sqlite3';
import {Chess} from 'chess.js';
import {StockfishEngine} from '../server/src/chess/stockfish.ts';
import {db} from '../server/src/db.ts';

const mode=process.argv[2],unit=process.env.PATZER_AUTHORITY_FIXTURE_UNIT;
const group=process.env.STOCKFISH_REQUIRED_CGROUP;
assert(/^patzer-marathon-authority-fixture-[0-9]+\.scope$/.test(unit??''));
assert(group?.endsWith('/'+unit));
assert.equal(readFileSync('/proc/self/cgroup','utf8').match(/^0::(.+)$/m)?.[1],group);
const root='/sys/fs/cgroup'+group;
const original=readFileSync(root+'/memory.max','utf8').trim();
assert.equal(original,String(768*1024*1024));
const engine=new StockfishEngine(process.env.PATZER_TEST_STOCKFISH);
let ledger;
try{
  await engine.start();await engine.setOption('Hash',16);
  const pid=engine.proc.pid;
  assert.equal(readFileSync('/proc/'+pid+'/cgroup','utf8').match(/^0::(.+)$/m)?.[1],group);
  ledger=new Database(process.env.STOCKFISH_SHARED_BUDGET_DB);
  const metadata=ledger.prepare('SELECT metadata FROM budget_meta WHERE id=1').get().metadata;
  const rows=()=>ledger.prepare('SELECT child_pid FROM engine_leases').all();
  assert.deepEqual(rows(),[{child_pid:pid}]);
  // Observe the actual UCI write. The search must not already have returned
  // when authority changes. Only this disposable fixture wraps the sender.
  let written;
  const sent=new Promise(resolve=>written=resolve);
  const originalSend=engine.send.bind(engine);
  engine.send=async cmd=>{await originalSend(cmd);if(cmd.startsWith('go '))written();};
  let settled=false;
  const result=engine.bestMove(new Chess().fen(),{movetimeMs:1500}).then(value=>({value}),error=>({error:error.message})).finally(()=>settled=true);
  await Promise.race([sent,result.then(()=>{throw Error('search ended before go observation');})]);
  if(mode==='ledger'){
    // Mutate only the fixture's identity metadata, NEVER reservation rows.
    ledger.prepare('UPDATE budget_meta SET metadata=? WHERE id=1').run('fixture-invalid-identity');
  }else if(mode==='drift'){
    await promisify(execFile)('systemctl',['--user','set-property','--runtime',unit,'MemoryMax=1024M']);
    assert.equal(readFileSync(root+'/memory.max','utf8').trim(),String(1024*1024*1024));
  }else throw Error('invalid mode');
  assert(!settled,'authority change must precede search completion');
  assert.deepEqual(rows(),[{child_pid:pid}]);
  const observed=await result;
  assert.match(observed.error??'',mode==='ledger'?/engine_shared_budget_mismatch/:/engine_cgroup_boundary_unverified/);
  await engine.quit();
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
  assert.deepEqual(rows(),[]);
  // Same worker cannot silently accept a newly observed boundary or ledger.
  const replacement=new StockfishEngine(process.env.PATZER_TEST_STOCKFISH);
  try{await assert.rejects(replacement.start(),/engine_shared_budget_mismatch/);}finally{await replacement.quit();}
  assert.deepEqual(rows(),[]);
  console.log(JSON.stringify({status:'PASS',mode,child_pid:pid,actual_exit:true,retained_until_change:true,
    refused_result:observed.error,replacement_refused:true,original_memory_max:original,
    final_memory_max:readFileSync(root+'/memory.max','utf8').trim(),original_ledger_identity:JSON.parse(metadata),application_tree_teardown:false}));
}finally{await engine.quit();ledger?.close();db.close();}
