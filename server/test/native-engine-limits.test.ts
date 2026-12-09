import { describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Chess } from 'chess.js';
vi.mock('../src/db.js', () => ({ getSetting: () => null }));
vi.mock('../src/config.js', () => ({ config: { projectRoot: '/unused-test-root' } }));
import { StockfishEngine } from '../src/chess/stockfish.js';
import { engineProcessBudgetSnapshot } from '../src/chess/engineProcessBudget.js';
import { nativeEngineLaunch, verifyNativeAddressSpace } from '../src/chess/nativeEngineLimits.js';
import { stopEngineOnAbort } from '../src/chess/analysisAgentWork.js';

const mib=1024*1024;
const empty={processes:0,threads:0,hashMb:0};
const linux=process.platform==='linux'&&existsSync('/usr/bin/prlimit');
const binary=process.env.PATZER_TEST_STOCKFISH;
describe('native address-space boundary',()=>{
  it('keeps the legacy launch when unset and rejects malformed caps before admission',async()=>{
    vi.stubEnv('STOCKFISH_MAX_ADDRESS_SPACE_MB','');
    try{
      expect(nativeEngineLaunch('/fixture')).toEqual({command:'/fixture',args:[],addressSpaceBytes:null});
      for(const raw of ['0','127','32769','1.5','1e3',' 512','512 ','-512','99999999999999999999'])
        expect(()=>nativeEngineLaunch('/fixture',raw)).toThrow('engine_invalid_address_space_limit');
      vi.stubEnv('STOCKFISH_MAX_ADDRESS_SPACE_MB','0');
      const engine=new StockfishEngine('/never-spawned');
      await expect(engine.start()).rejects.toThrow('engine_invalid_address_space_limit');
      expect(engineProcessBudgetSnapshot().active).toEqual(empty);
    }finally{vi.unstubAllEnvs();}
  });
  it('never reports an absent or mismatched kernel limit as verified',()=>{
    expect(()=>verifyNativeAddressSpace(undefined,128*mib)).toThrow('engine_address_space_limit_unverified');
    expect(()=>verifyNativeAddressSpace(process.pid,1)).toThrow('engine_address_space_limit_unverified');
    expect(()=>verifyNativeAddressSpace(undefined,null)).not.toThrow();
  });
  it.runIf(linux&&existsSync('/usr/bin/python3'))('observes exact soft/hard limits and kernel refusal of a virtual mapping beyond the cap',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'patzer-native-limit-')),path=join(dir,'engine.py'),proof=join(dir,'proof.json');
    writeFileSync(path,`#!/usr/bin/python3
import json, mmap, os, resource, sys
soft, hard = resource.getrlimit(resource.RLIMIT_AS)
refused = False
try:
    allocation = mmap.mmap(-1, 129 * 1024 * 1024)
    allocation.close()
except OSError:
    refused = True
with open(${JSON.stringify(proof)}, 'w') as f:
    json.dump({'pid': os.getpid(), 'soft': soft, 'hard': hard, 'mapping_refused': refused}, f)
for command in sys.stdin:
    command = command.strip()
    if command == 'uci':
        print('id name LimitFixture\\nuciok', flush=True)
    elif command == 'isready':
        print('readyok', flush=True)
    elif command.startswith('go '):
        print('info depth 8 score cp 10 pv e2e4\\nbestmove e2e4', flush=True)
    elif command == 'quit':
        break
`,{mode:0o700});
    const engine=new StockfishEngine(path);
    vi.stubEnv('STOCKFISH_MAX_ADDRESS_SPACE_MB','128');
    try{
      await engine.start();
      const observed=JSON.parse(readFileSync(proof,'utf8'));
      expect(observed).toMatchObject({soft:128*mib,hard:128*mib,mapping_refused:true});
      expect(observed.pid).toBe((engine as unknown as {proc:{pid:number}}).proc.pid);
      verifyNativeAddressSpace(observed.pid,128*mib);
      expect(()=>verifyNativeAddressSpace(observed.pid,129*mib)).toThrow('engine_address_space_limit_unverified');
      expect(await engine.evaluate(new Chess().fen(),8)).toMatchObject({cp:10,bestMoveUci:'e2e4'});
      await engine.quit();
      expect(()=>process.kill(observed.pid,0)).toThrow(/ESRCH/);
      expect(engineProcessBudgetSnapshot().active).toEqual(empty);
      console.log('kernel RLIMIT_AS fixture',JSON.stringify(observed));
    }finally{await engine.quit();vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true});}
  });
  it.runIf(linux&&!!binary&&existsSync(binary!))('runs a bounded real Stockfish search with kernel-verified address space',async()=>{
    const engine=new StockfishEngine(binary!);
    vi.stubEnv('STOCKFISH_MAX_ADDRESS_SPACE_MB','1024');
    try{
      await engine.start();await engine.setOption('Threads',1);await engine.setOption('Hash',16);
      const fen=new Chess().fen(),result=await engine.evaluateMulti(fen,8,2);
      const pid=(engine as unknown as {proc:{pid:number}}).proc.pid;
      verifyNativeAddressSpace(pid,1024*mib);
      expect(result.candidates).toHaveLength(2);
      expect(result.cp).not.toBeNull();
      expect(new Chess(fen).moves({verbose:true}).map(m=>m.lan)).toContain(result.bestMoveUci);
      const status=readFileSync('/proc/'+pid+'/status','utf8');
      console.log('real bounded Stockfish',JSON.stringify({pid,address_space_bytes:1024*mib,vm_size:status.match(/^VmSize:\s*(.+)$/m)?.[1],rss:status.match(/^VmRSS:\s*(.+)$/m)?.[1],depth:result.depth,binary_sha256:result.local_identity?.binary_sha256}));
      await engine.quit();expect(()=>process.kill(pid,0)).toThrow(/ESRCH/);
      expect(engineProcessBudgetSnapshot().active).toEqual(empty);
    }finally{await engine.quit();vi.unstubAllEnvs();}
  },20000);
  it.runIf(linux&&!!binary&&existsSync(binary!))('cancels an in-flight capped real search and observes the direct child exit',async()=>{
    const engine=new StockfishEngine(binary!);
    vi.stubEnv('STOCKFISH_MAX_ADDRESS_SPACE_MB','1024');
    const controller=new AbortController();
    const cleanup=stopEngineOnAbort(controller.signal,engine);
    try{
      await engine.start();await engine.setOption('Threads',1);await engine.setOption('Hash',16);
      const pid=(engine as unknown as {proc:{pid:number}}).proc.pid;
      verifyNativeAddressSpace(pid,1024*mib);
      const pending=engine.bestMove(new Chess().fen(),{movetimeMs:5000});
      const rejected=expect(pending).rejects.toThrow('engine_terminated');
      await new Promise(resolve=>setTimeout(resolve,25));
      expect(engineProcessBudgetSnapshot().active.processes).toBe(1);
      const start=Date.now();controller.abort();await rejected;
      expect(()=>process.kill(pid,0)).toThrow(/ESRCH/);
      expect(engineProcessBudgetSnapshot().active).toEqual(empty);
      console.log('capped native cancellation',JSON.stringify({pid,exit_observed:true,elapsed_ms:Date.now()-start}));
    }finally{cleanup();await engine.quit();vi.unstubAllEnvs();}
  },15000);
});
