import { describe,it,expect,vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { cgroupContains,unifiedCgroup,requiredCgroupConfig,inspectCgroupBoundary,requiredNativeCgroup,verifyNativeCgroup } from '../src/chess/nativeCgroupBoundary.js';
const mib=1024*1024;
const env={STOCKFISH_REQUIRED_CGROUP:'/patzer.slice',STOCKFISH_MAX_CGROUP_MEMORY_MB:'1024',STOCKFISH_SHARED_BUDGET_DB:'/fixture/ledger.db'};
const config={path:'/patzer.slice',maxBytes:1024*mib};
describe('pre-provisioned aggregate cgroup envelope',()=>{
  it('rejects partial configuration, noncanonical paths and missing shared admission',()=>{
    expect(requiredCgroupConfig({})).toBeNull();
    expect(requiredCgroupConfig(env)).toEqual(config);
    for(const changed of [{STOCKFISH_REQUIRED_CGROUP:''},{STOCKFISH_REQUIRED_CGROUP:'/patzer.slice/../other'},{STOCKFISH_REQUIRED_CGROUP:'/'},{STOCKFISH_REQUIRED_CGROUP:'relative'},{STOCKFISH_MAX_CGROUP_MEMORY_MB:'1e3'},{STOCKFISH_MAX_CGROUP_MEMORY_MB:'127'},{STOCKFISH_SHARED_BUDGET_DB:''}])
      expect(()=>requiredCgroupConfig({...env,...changed})).toThrow('engine_invalid_cgroup_boundary');
  });
  it('uses exact hierarchy membership, not a name prefix or a hybrid line',()=>{
    expect(cgroupContains(config.path,'/patzer.slice/worker.scope')).toBe(true);
    expect(cgroupContains(config.path,'/patzer.slice-other/worker.scope')).toBe(false);
    expect(unifiedCgroup('0::/patzer.slice/worker.scope\n')).toBe('/patzer.slice/worker.scope');
    for(const raw of ['1:memory:/patzer.slice','0::/patzer.slice/../else','0::/patzer.slice\n0::/other'])expect(unifiedCgroup(raw)).toBeNull();
  });
  it('requires a finite common ceiling and stable directory identity (synthetic probe)',()=>{
    const probe={membership:()=>'/patzer.slice/worker.scope',identity:()=>({device:'1',inode:'2'}),memoryMax:()=>String(512*mib)};
    expect(inspectCgroupBoundary(config,123,probe)).toEqual({...config,device:'1',inode:'2',observedBytes:512*mib});
    for(const raw of ['max','0','-1','1.5',String(1025*mib),'9007199254740993'])expect(()=>inspectCgroupBoundary(config,123,{...probe,memoryMax:()=>raw})).toThrow('engine_cgroup_boundary_unverified');
    expect(()=>inspectCgroupBoundary(config,123,{...probe,membership:()=>'/other'})).toThrow('engine_cgroup_boundary_unverified');
    const identity=vi.fn().mockReturnValueOnce({device:'1',inode:'2'}).mockReturnValueOnce({device:'1',inode:'3'});
    expect(()=>inspectCgroupBoundary(config,123,{...probe,identity})).toThrow('engine_cgroup_boundary_unverified');
    const memoryMax=vi.fn().mockReturnValueOnce(String(512*mib)).mockReturnValueOnce('max');
    expect(()=>inspectCgroupBoundary(config,123,{...probe,memoryMax})).toThrow('engine_cgroup_boundary_unverified');
  });
  it.runIf(process.platform==='linux')('reads the actual host hierarchy and refuses an unrelated required ancestor',()=>{
    const member=unifiedCgroup(readFileSync('/proc/self/cgroup','utf8'));
    expect(member).not.toBeNull();
    expect(()=>requiredNativeCgroup({...env,STOCKFISH_REQUIRED_CGROUP:'/patzer-fixture-nonexistent.slice'})).toThrow(/engine_cgroup_boundary_(unavailable|unverified)/);
    if(member&&member!=='/'){
      const max=readFileSync('/sys/fs/cgroup'+member+'/memory.max','utf8').trim();
      if(max==='max'||Number(max)>128*mib)expect(()=>requiredNativeCgroup({...env,STOCKFISH_REQUIRED_CGROUP:member,STOCKFISH_MAX_CGROUP_MEMORY_MB:'128'})).toThrow(/engine_cgroup_boundary_(unavailable|unverified)/);
    }
  });
  it('does not allow turning an already captured boundary off or on at a work boundary',()=>{
    vi.stubEnv('STOCKFISH_REQUIRED_CGROUP','');vi.stubEnv('STOCKFISH_MAX_CGROUP_MEMORY_MB','');
    try{expect(()=>verifyNativeCgroup(null,undefined)).not.toThrow();expect(()=>verifyNativeCgroup({...config,device:'1',inode:'2',observedBytes:512*mib},undefined)).toThrow('engine_cgroup_boundary_unverified');}
    finally{vi.unstubAllEnvs();}
  });
});
