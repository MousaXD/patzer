// Native OS boundary + existing shared admission, disposable private ledger.
// No manual lease mutation, no unknown-reservation release, no external services.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import Database from 'better-sqlite3';
import {Chess} from 'chess.js';

const self=fileURLToPath(import.meta.url),cap=1024*1024*1024;
if(process.argv[2]==='--worker'){
  const {db}=await import('../server/src/db.ts');
  const {StockfishEngine}=await import('../server/src/chess/stockfish.ts');
  const {stopEngineOnAbort}=await import('../server/src/chess/analysisAgentWork.ts');
  const {verifyNativeAddressSpace}=await import('../server/src/chess/nativeEngineLimits.ts');
  let engine;
  process.on('message',async cmd=>{
    try{
      if(cmd==='close'){await engine?.quit();db.close();process.exit(0);return;}
      if(cmd==='start'){
        assert(!engine);
        const candidate=new StockfishEngine(process.env.STOCKFISH_PATH,process.argv[3]);
        try{await candidate.start();await candidate.setOption('Threads',1);await candidate.setOption('Hash',process.argv[3]==='play'?32:16);}
        catch(error){await candidate.quit();throw error;}
        engine=candidate;
        verifyNativeAddressSpace(engine.proc.pid,cap);
        process.send({reply:cmd,pid:engine.proc.pid});return;
      }
      if(cmd==='cancel'){
        const pid=engine.proc.pid,controller=new AbortController(),cleanup=stopEngineOnAbort(controller.signal,engine);
        try{
          const result=engine.bestMove(new Chess().fen(),{movetimeMs:5000});
          const rejected=assert.rejects(result,/engine_terminated/);
          await new Promise(resolve=>setTimeout(resolve,25));controller.abort();await rejected;
          assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});engine=null;
          process.send({reply:cmd,pid,exited:true});return;
        }finally{cleanup();}
      }
      if(cmd==='evaluate'){
        const result=await engine.evaluateMulti(new Chess().fen(),8,2);
        assert.equal(result.candidates.length,2);assert(result.bestMoveUci);
        process.send({reply:cmd,depth:result.depth});return;
      }
      throw Error('unknown fixture command');
    }catch(error){process.send({reply:cmd,error:error.message});}
  });
  process.send({ready:true});
}else{
  assert.equal(process.platform,'linux');assert(process.env.PATZER_TEST_STOCKFISH);
  const dir=mkdtempSync(join(tmpdir(),'patzer-capped-native-')),ledger=join(dir,'ledger.db'),workers=[];
  let view;
  function message(child,predicate){
    return new Promise((resolve,reject)=>{
      const cleanup=()=>{clearTimeout(timer);child.off('message',receive);child.off('exit',exited);};
      const receive=m=>{if(predicate(m)){cleanup();resolve(m);}};
      const exited=()=>{cleanup();reject(Error('worker exited before reply'));};
      const timer=setTimeout(()=>{cleanup();reject(Error('worker deadline'));},20000);
      child.on('message',receive);child.once('exit',exited);
    });
  }
  const envelope=process.env.STOCKFISH_REQUIRED_CGROUP;
  const envelopeMb=process.env.STOCKFISH_MAX_CGROUP_MEMORY_MB;
  async function worker(name,priority,override={}){
    const child=fork(self,['--worker',priority],{execArgv:['--import','tsx'],
      env:{PATH:process.env.PATH,HOME:process.env.HOME,DB_PATH:join(dir,name+'.db'),
        SESSION_SECRET:'synthetic-capped-native',STOCKFISH_PATH:process.env.PATZER_TEST_STOCKFISH,
        STOCKFISH_MAX_ADDRESS_SPACE_MB:'1024',STOCKFISH_SHARED_BUDGET_DB:ledger,
        STOCKFISH_MAX_PROCESSES:'2',STOCKFISH_MAX_THREADS:'2',STOCKFISH_MAX_HASH_MB:'48',UPDATE_CHECK:'0',CHESSCOM_SYNC_MINUTES:'0',
        ...(envelope?{STOCKFISH_REQUIRED_CGROUP:envelope,STOCKFISH_MAX_CGROUP_MEMORY_MB:envelopeMb}:{}),...override},
      stdio:['ignore','ignore','inherit','ipc']});
    const w={child,exit:new Promise(resolve=>child.once('exit',resolve))};workers.push(w);
    await message(child,m=>m.ready);return w;
  }
  async function command(w,cmd){const answer=message(w.child,m=>m.reply===cmd);w.child.send(cmd);return answer;}
  const ok=async(w,cmd)=>{const result=await command(w,cmd);assert(!result.error,result.error);return result;};
  function observed(pid){
    const limits=readFileSync('/proc/'+pid+'/limits','utf8');
    const match=/^Max address space\s+(\d+)\s+(\d+)\s+bytes\s*$/m.exec(limits);
    assert(match);assert.equal(Number(match[1]),cap);assert.equal(Number(match[2]),cap);
    const status=readFileSync('/proc/'+pid+'/status','utf8');
    const cgroup=readFileSync('/proc/'+pid+'/cgroup','utf8').match(/^0::(.+)$/m)?.[1];
    if(envelope)assert(cgroup===envelope||cgroup?.startsWith(envelope+'/'));
    return {pid,soft_bytes:Number(match[1]),hard_bytes:Number(match[2]),rss_kib:Number(/^VmRSS:\s+(\d+)\s+kB$/m.exec(status)?.[1]),cgroup};
  }
  try{
    const a=await worker('a','analysis'),b=await worker('b','analysis'),play=await worker('play','play');
    const first=await ok(a,'start');assert.equal((await command(b,'start')).error,'engine_busy');
    const bot=await ok(play,'start');
    view=new Database(ledger,{readonly:true});
    const rows=()=>view.prepare('SELECT child_pid,threads,hashMb FROM engine_leases ORDER BY child_pid').all();
    const both=rows();assert.equal(both.length,2);
    let aggregateEnvelope=null;
    if(envelope){
      const root='/sys/fs/cgroup'+envelope;
      const metadata=JSON.parse(view.prepare('SELECT metadata FROM budget_meta').get().metadata);
      const memoryMax=Number(readFileSync(root+'/memory.max','utf8').trim());
      assert(Number.isSafeInteger(memoryMax)&&memoryMax>0&&memoryMax<=Number(envelopeMb)*1024*1024);
      assert.equal(metadata[4].path,envelope);assert.equal(metadata[4].observedBytes,memoryMax);
      for(const w of [a,b,play]){
        const group=readFileSync('/proc/'+w.child.pid+'/cgroup','utf8').match(/^0::(.+)$/m)?.[1];
        assert(group===envelope||group?.startsWith(envelope+'/'));
      }
      const mismatched=await worker('mismatch','analysis',{STOCKFISH_MAX_CGROUP_MEMORY_MB:String(Number(envelopeMb)+1)});
      assert.equal((await command(mismatched,'start')).error,'engine_shared_budget_mismatch');
      mismatched.child.send('close');assert.equal(await mismatched.exit,0);
      assert.equal(rows().length,2);
      aggregateEnvelope={path:envelope,memory_max_bytes:memoryMax,memory_current_bytes:Number(readFileSync(root+'/memory.current','utf8').trim()),
        memory_swap_max:readFileSync(root+'/memory.swap.max','utf8').trim(),shared_identity_mismatch_refused:true};
    }
    assert.deepEqual(both.map(r=>r.child_pid).sort((x,y)=>x-y),[first.pid,bot.pid].sort((x,y)=>x-y));
    assert.equal(both.reduce((n,r)=>n+r.hashMb,0),48);
    assert.equal(both.reduce((n,r)=>n+r.threads,0),2);
    const limits=[observed(first.pid),observed(bot.pid)];
    const cancelled=await ok(a,'cancel');assert.equal(cancelled.pid,first.pid);assert(cancelled.exited);
    assert.throws(()=>process.kill(first.pid,0),{code:'ESRCH'});assert.equal(rows().length,1);
    // With play already occupying its reserved capacity, the existing policy
    // still reserves that headroom for analysis admission. Do not alter it.
    for(const w of [play]){w.child.send('close');assert.equal(await w.exit,0);}
    assert.equal(rows().length,0);
    const next=await ok(b,'start');assert.notEqual(next.pid,first.pid);
    assert.equal((await ok(b,'evaluate')).depth,8);const replacement=observed(next.pid);
    b.child.send('close');assert.equal(await b.exit,0);
    assert.equal(rows().length,0);assert.throws(()=>process.kill(next.pid,0),{code:'ESRCH'});
    console.log(JSON.stringify({status:'PASS',cooperating_worker_pids:[a.child.pid,b.child.pid,play.child.pid],observed_limits:limits,
      replacement,cancelled,shared_weighted_admission:true,actual_process_exit:true,aggregate_envelope:aggregateEnvelope,aggregate_rss_enforced:false}));
  }finally{
    for(const w of workers)if(w.child.connected)w.child.send('close');
    await Promise.all(workers.map(w=>w.exit));view?.close();rmSync(dir,{recursive:true,force:true});
  }
}
