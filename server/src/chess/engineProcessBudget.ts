import {ownerAnalysisAdmission} from './analysisAgentWork.js';
import { acquireSharedEngineBudget,acquireSharedHttpJob,withEngineOwner,type AnalysisLane,currentEngineOwners } from './sharedEngineBudget.js';
import { type NativeCgroupBoundary,verifyNativeCgroupWorker } from './nativeCgroupBoundary.js';
import type {ChildProcess} from 'node:child_process';
import {applicationDrain} from '../applicationDrain.js';
// Process-local reservations for every native Stockfish child, including
// hosted fallback, background analysis, coaching, practice and live play.
// These account for configured UCI search Threads and transposition Hash,
// not total OS threads/RSS (NNUE and engine overhead are additional).
export type EnginePriority = 'analysis' | 'play';
type Resources = { processes: number; threads: number; hashMb: number };
type Allocation = Omit<Resources, 'processes'>;

const DEFAULT_ALLOCATION: Allocation = { threads: 1, hashMb: 16 };
const PLAY_RESERVE: Resources = { processes: 1, threads: 1, hashMb: 32 };
const active: Resources = { processes: 0, threads: 0, hashMb: 0 };
let rejected = 0;
const byPriority={analysis:{admitted:0,settled:0,rejected:0},play:{admitted:0,settled:0,rejected:0}};
const nativeOwners=new Set<number>();
let sharedPath:string|undefined;

function limit(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  // Invalid operator configuration must not silently expand the budget.
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max)
    throw new Error('engine_invalid_budget');
  return value;
}

function limits(): Resources {
  return {
    processes: limit('STOCKFISH_MAX_PROCESSES', 6, 2, 32),
    threads: limit('STOCKFISH_MAX_THREADS', 8, 2, 512),
    hashMb: limit('STOCKFISH_MAX_HASH_MB', 768, 48, 131072),
  };
}

function fits(priority: EnginePriority, delta: Resources): boolean {
  const cap = limits();
  // Reserve capacity for a bot even if analysis uses a few very large children.
  // Already-admitted play children count against the total too.
  return (Object.keys(active) as (keyof Resources)[]).every(key =>
    delta[key] === 0 || active[key] + delta[key] <= cap[key] - (priority === 'analysis' ? PLAY_RESERVE[key] : 0));
}

export function engineProcessBudgetSnapshot() {
  return { active: { ...active }, limits: limits(), rejected, byPriority:{analysis:{...byPriority.analysis},play:{...byPriority.play}} };
}

export interface EngineProcessLease {
  assertCurrent():void;
  readonly allocation: Readonly<Allocation>;
  /** Reserve the high-water mark BEFORE writing an option. Decreases become
   * available only after the engine acknowledges the new configuration. */
  reserve(next: Allocation): boolean;
  confirm(next: Allocation): void;
  attach(pid:number|undefined,child?:Pick<ChildProcess,'pid'|'exitCode'|'signalCode'>):void;
  release(): void;
}

export function acquireEngineProcess(priority: EnginePriority,expectedBoundary?:NativeCgroupBoundary|null): EngineProcessLease | null {
  // Application shutdown must not start a replacement child. Existing
  // leases remain charged and retain their normal observed-exit authority.
  const counter=byPriority[priority];
  const deny=()=>{rejected++;counter.rejected++;return null;};
  if(applicationDrain.draining)return deny();
  if(expectedBoundary!==undefined)verifyNativeCgroupWorker(expectedBoundary);
  // The standard native Stockfish defaults are 1 thread and 16 MiB Hash.
  // Reserve before spawn; live play also reserves its expected 32 MiB
  // up-front so two concurrent play starts cannot race for the same Hash.
  const owners=priority==='analysis'?currentEngineOwners():[];
  if(owners.some(id=>nativeOwners.has(id)))return deny();
  const initial = priority === 'play' ? { threads: 1, hashMb: PLAY_RESERVE.hashMb } : DEFAULT_ALLOCATION;
  if (!fits(priority, { processes: 1, ...initial })) {
    return deny();
  }
  const path=process.env.STOCKFISH_SHARED_BUDGET_DB;
  if(sharedPath!==undefined&&path!==sharedPath)throw Error('engine_shared_budget_mismatch');
  if(path!==undefined){
    if(sharedPath===undefined&&active.processes>0)throw Error('engine_shared_budget_mismatch');
    sharedPath=path;
  }
  const shared=path!==undefined?acquireSharedEngineBudget(path,limits(),
    priority==='analysis'?PLAY_RESERVE:{processes:0,threads:0,hashMb:0},initial,expectedBoundary):undefined;
  if(path!==undefined&&!shared)return deny();
  counter.admitted++;
  let allocation = { ...initial };
  active.processes++;
  active.threads += allocation.threads;
  active.hashMb += allocation.hashMb;
  for(const owner of owners)nativeOwners.add(owner);
  let released = false,attached=false;
  let ownedChild:Pick<ChildProcess,'pid'|'exitCode'|'signalCode'>|undefined;
  const valid = (next: Allocation) => Number.isSafeInteger(next.threads) && next.threads >= 1 && next.threads <= 16
    && Number.isSafeInteger(next.hashMb) && next.hashMb >= 1 && next.hashMb <= 4096;
  const update = (next: Allocation) => {
    active.threads += next.threads - allocation.threads;
    active.hashMb += next.hashMb - allocation.hashMb;
    allocation = { ...next };
  };
  return {
    assertCurrent(){if(released)throw Error('engine_shared_budget_lost');shared?.assertCurrent();},
    get allocation() { return { ...allocation }; },
    reserve(next) {
      if (released) return false;
      if (!valid(next)) throw new Error('engine_invalid_option');
      const high = { threads: Math.max(allocation.threads, next.threads), hashMb: Math.max(allocation.hashMb, next.hashMb) };
      const delta = { processes: 0, threads: high.threads - allocation.threads, hashMb: high.hashMb - allocation.hashMb };
      // No growth is always safe, even when live play is using its reserve.
      if ((delta.threads || delta.hashMb) && !fits(priority, delta)) {
        rejected++;counter.rejected++;
        return false;
      }
      if(shared&&!shared.reserve(high)){rejected++;counter.rejected++;return false;}
      update(high);
      return true;
    },
    confirm(next) {
      if (released) return;
      if (!valid(next) || next.threads > allocation.threads || next.hashMb > allocation.hashMb)
        throw new Error('engine_unreserved_resources');
      shared?.confirm(next);
      update(next);
    },
    attach(pid,child){
      if(released||attached||child&&child.pid!==pid)throw Error('engine_budget_attachment');
      if(pid!==undefined&&!child&&!shared)throw Error('engine_budget_attachment');
      attached=true;ownedChild=child;shared?.attach(pid);
    },
    release() {
      if (released) return;
      // A successful cancellation request is not an exit event. A bound
      // ChildProcess handle remains charged until Node observes exit.
      if(ownedChild?.pid!==undefined&&ownedChild.exitCode===null&&ownedChild.signalCode===null)return;
      if(shared&&!shared.release())return;
      released = true;counter.settled++;
      for(const owner of owners)nativeOwners.delete(owner);
      active.processes--;
      active.threads -= allocation.threads;
      active.hashMb -= allocation.hashMb;
    },
  };
}

/** Uses the same cap/configuration identity as native reservations. */
export async function acquireSharedHttpAnalysis(database:string,owner:number|readonly number[],signal:AbortSignal,lane:AnalysisLane='interactive'){
  const path=process.env.STOCKFISH_SHARED_BUDGET_DB;
  if(path===undefined)return undefined;
  if(sharedPath!==undefined&&path!==sharedPath)throw Error('engine_shared_budget_mismatch');
  if(sharedPath===undefined&&active.processes>0)throw Error('engine_shared_budget_mismatch');
  sharedPath=path;
  return acquireSharedHttpJob(path,limits(),database,owner,signal,lane);
}

/** Opt-in shared analysis ticket for non-analyze entrypoints. The caller must
 * await native teardown inside work. Live play itself uses the distinct
 * reserved resource lane; this wrapper is for analysis, not bot moves. */
export async function runOwnerAnalysis<T>(
  database:string,owner:number|readonly number[],work:()=>Promise<T>,signal:AbortSignal=new AbortController().signal, lane:'interactive'|'background'='interactive',
):Promise<T>{
  signal=AbortSignal.any([signal,applicationDrain.signal]);
  signal.throwIfAborted();
  const local=ownerAnalysisAdmission.tryAcquire(owner,lane);
  if(!local)throw Error('engine_busy');
  let job:Awaited<ReturnType<typeof acquireSharedHttpAnalysis>>;
  try{
    job=await acquireSharedHttpAnalysis(database,owner,signal,lane);
    signal.throwIfAborted();
    if(job===null)throw Error('engine_busy');
    const result=await withEngineOwner(database,owner,work,job?.token);
    signal.throwIfAborted();
    return result;
  }finally{try{job?.release();}finally{local();}}
}
