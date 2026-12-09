// A disposable supervisor fixture. No production DB or process; the
// supervisor owns teardown of the dedicated service's complete subtree.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import Database from 'better-sqlite3';

const self=fileURLToPath(import.meta.url),mode=process.argv[2];
const identity=pid=>{
  const raw=readFileSync('/proc/'+pid+'/stat','utf8');
  return {pid,start:raw.slice(raw.lastIndexOf(')')+2).trim().split(/\s+/)[19]};
};
const membership=pid=>readFileSync('/proc/'+pid+'/cgroup','utf8').match(/^0::(.+)$/m)?.[1];
function receive(child){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('fixture child readiness deadline')),5000);
    child.once('message',message=>{clearTimeout(timer);resolve(message);});
    child.once('exit',()=>{clearTimeout(timer);reject(Error('fixture child exited before readiness'));});
  });
}
if(mode==='--leaf'){
  process.on('SIGTERM',()=>{});
  process.send({leaf:identity(process.pid)});
  setInterval(()=>{},1000);
}else if(mode==='--branch'){
  process.on('SIGTERM',()=>{});
  const leaf=fork(self,['--leaf'],{stdio:['ignore','ignore','inherit','ipc']});
  const ready=await receive(leaf);
  process.send({branch:identity(process.pid),leaf:ready.leaf});
  setInterval(()=>{},1000);
}else if(mode==='--crash'){
  const group=process.env.STOCKFISH_REQUIRED_CGROUP;
  assert(group?.endsWith('.service')&&group.includes('/patzer-marathon-crash-fixture-'));
  assert.equal(membership(process.pid),group);
  const {StockfishEngine}=await import('../server/src/chess/stockfish.ts');
  const engine=new StockfishEngine(process.env.PATZER_TEST_STOCKFISH);
  await engine.start();await engine.setOption('Hash',16);
  const branch=fork(self,['--branch'],{stdio:['ignore','ignore','inherit','ipc']});
  const ready=await receive(branch);
  const members=[identity(process.pid),identity(engine.proc.pid),ready.branch,ready.leaf];
  for(const member of members)assert.equal(membership(member.pid),group);
  const proof={group,members,engine:engine.proc.pid,memory_max:readFileSync('/sys/fs/cgroup'+group+'/memory.max','utf8').trim(),
    supervisor_exit_expected:17,scope:'dedicated supervised service, not per-search tree cancellation'};
  writeFileSync(process.env.PATZER_CRASH_PROOF,JSON.stringify(proof),{mode:0o600});
  // Intentional failure of ONLY this isolated main process. No lease edit
  // and no signals to unrelated processes. The service supervisor owns all
  // remaining descendants, including two non-cooperative synthetic children.
  process.exit(17);
}else if(mode==='--verify'){
  const proof=JSON.parse(readFileSync(process.argv[3],'utf8'));
  assert.equal(proof.memory_max,String(768*1024*1024));
  const start=Date.now(),deadline=start+10000;
  let observed;
  do{
    observed=proof.members.map(member=>{
      try{return {...member,exited:identity(member.pid).start!==member.start};}
      catch(e){
        if(e.code!=='ENOENT')return {...member,exited:false};
        try{process.kill(member.pid,0);return {...member,exited:false};}
        catch(error){return {...member,exited:error.code==='ESRCH'};}
      }
    });
    if(observed.every(row=>row.exited))break;
    await new Promise(resolve=>setTimeout(resolve,50));
  }while(Date.now()<deadline);
  assert(observed.every(row=>row.exited),JSON.stringify(observed));
  let empty;
  try{empty=/^populated 0$/m.test(readFileSync('/sys/fs/cgroup'+proof.group+'/cgroup.events','utf8'));}
  catch(e){if(e.code!=='ENOENT')throw e;empty=true;}
  assert(empty);
  // A crash is not a successful application quit. Preserve the attached
  // reservation observation without removing it or inferring a release.
  const db=new Database(process.argv[4],{readonly:true});
  const reservations=db.prepare('SELECT child_pid FROM engine_leases').all();db.close();
  assert.deepEqual(reservations,[{child_pid:proof.engine}]);
  console.log(JSON.stringify({...proof,status:'PASS',observed_exit:observed,subtree_empty:empty,verification_ms:Date.now()-start,
    attached_reservation_retained:reservations,application_process_tree_teardown:false}));
}else throw Error('invalid fixture mode');
