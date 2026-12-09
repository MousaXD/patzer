import { readFileSync, realpathSync, statSync, statfsSync } from 'node:fs';
import { posix } from 'node:path';

const ROOT='/sys/fs/cgroup';
const MIB=1024*1024;
type Env=Partial<Pick<NodeJS.ProcessEnv,'STOCKFISH_REQUIRED_CGROUP'|'STOCKFISH_MAX_CGROUP_MEMORY_MB'|'STOCKFISH_SHARED_BUDGET_DB'>>;
export type NativeCgroupBoundary={path:string;device:string;inode:string;maxBytes:number;observedBytes:number};

/** No cgroup creation, process migration, or signaling. An operator must
 * provision an ancestor with a finite kernel memory.max before launch.
 * This bounds aggregate charged memory in that subtree, not aggregate RSS,
 * swap, CPU, or termination of arbitrary escaped descendants. */
export function cgroupContains(ancestor:string,membership:string):boolean{
  return membership===ancestor||membership.startsWith(ancestor+'/');
}
export function unifiedCgroup(raw:string):string|null{
  const matches=raw.split('\n').filter(line=>line.startsWith('0::'));
  if(matches.length!==1)return null;
  const path=matches[0]!.slice(3);
  return path.startsWith('/')&&!path.includes('\0')&&posix.normalize(path)===path?path:null;
}
export function requiredCgroupConfig(env:Env){
  const path=env.STOCKFISH_REQUIRED_CGROUP||'',raw=env.STOCKFISH_MAX_CGROUP_MEMORY_MB||'';
  if(!path&&!raw)return null;
  const mb=Number(raw);
  if(!/^\/(?:[A-Za-z0-9_.@\\:-]+\/)*[A-Za-z0-9_.@\\:-]+$/.test(path)||posix.normalize(path)!==path||
    !/^[1-9]\d*$/.test(raw)||!Number.isSafeInteger(mb)||mb<128||mb>131072||!env.STOCKFISH_SHARED_BUDGET_DB)
    throw Error('engine_invalid_cgroup_boundary');
  return {path,maxBytes:mb*MIB};
}
type Probe={membership:(pid:number)=>string|null;identity:(path:string)=>{device:string;inode:string};memoryMax:(path:string)=>string};
export function inspectCgroupBoundary(config:{path:string;maxBytes:number},pid:number,probe:Probe):NativeCgroupBoundary{
  try{
    const member=probe.membership(pid);
    if(!member||!cgroupContains(config.path,member))throw Error('membership');
    const identity=probe.identity(config.path),raw=probe.memoryMax(config.path).trim();
    if(!/^[1-9]\d*$/.test(raw))throw Error('unbounded');
    const observedBytes=Number(raw);
    if(!Number.isSafeInteger(observedBytes)||observedBytes>config.maxBytes)throw Error('over_limit');
    // Detect a replacement directory during inspection.
    const after=probe.identity(config.path);
    if(after.device!==identity.device||after.inode!==identity.inode||probe.memoryMax(config.path).trim()!==raw||!cgroupContains(config.path,probe.membership(pid)??''))throw Error('changed');
    return {...config,...identity,observedBytes};
  }catch{throw Error('engine_cgroup_boundary_unverified');}
}
function linuxProbe():Probe{
  if(process.platform!=='linux')throw Error('engine_cgroup_boundary_unavailable');
  try{
    // Require the unified hierarchy rooted at this mount, rather than
    // guessing how a partially mounted hierarchy maps /proc membership.
    const mounted=readFileSync('/proc/self/mountinfo','utf8').split('\n').some(line=>{
      const [left,right]=line.split(' - '),fields=left?.split(' ');
      return fields?.[3]==='/'&&fields?.[4]===ROOT&&right?.startsWith('cgroup2 ');
    });
    if(!mounted||statfsSync(ROOT).type!==0x63677270||realpathSync(ROOT)!==ROOT)throw Error('mount');
  }catch{throw Error('engine_cgroup_boundary_unavailable');}
  return {
    membership:pid=>unifiedCgroup(readFileSync(`/proc/${pid}/cgroup`,'utf8')),
    identity:path=>{
      const full=ROOT+path,st=statSync(full,{bigint:true});
      if(realpathSync(full)!==full||!st.isDirectory())throw Error('identity');
      return {device:String(st.dev),inode:String(st.ino)};
    },
    memoryMax:path=>readFileSync(ROOT+path+'/memory.max','utf8'),
  };
}
export function requiredNativeCgroup(env:Env=process.env):NativeCgroupBoundary|null{
  const config=requiredCgroupConfig(env);
  return config?inspectCgroupBoundary(config,process.pid,linuxProbe()):null;
}
export function verifyNativeCgroupWorker(expected:NativeCgroupBoundary|null):void{
  if(JSON.stringify(requiredNativeCgroup())!==JSON.stringify(expected))throw Error('engine_cgroup_boundary_unverified');
}
export function verifyNativeCgroup(expected:NativeCgroupBoundary|null,pid:number|undefined):void{
  verifyNativeCgroupWorker(expected);
  if(expected===null)return;
  if(!Number.isSafeInteger(pid)||pid!<1)throw Error('engine_cgroup_boundary_unverified');
  const child=inspectCgroupBoundary(expected,pid!,linuxProbe());
  if(JSON.stringify(child)!==JSON.stringify(expected))throw Error('engine_cgroup_boundary_unverified');
}
