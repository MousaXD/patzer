// Opt-in cooperating Linux processes on a single host/PID namespace.
// Resource rows never expire by age. Uncertain spawn/identity state stays charged.
import Database from 'better-sqlite3';
import { randomUUID,createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync,readlinkSync,lstatSync,statSync,realpathSync,openSync,closeSync,constants } from 'node:fs';
import { dirname,isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { requiredNativeCgroup,verifyNativeCgroupWorker,type NativeCgroupBoundary } from './nativeCgroupBoundary.js';

export type BudgetResources={processes:number;threads:number;hashMb:number};
type Allocation=Omit<BudgetResources,'processes'>;
type LeaseRow={id:string;parent_pid:number;parent_start:string;child_pid:number|null;child_start:string|null;owner_key:string|null;threads:number;hashMb:number};
type Identity={state:'present';start:string;ppid:number}|{state:'absent'}|{state:'unknown'};
function identity(pid:number):Identity {
  if(!Number.isSafeInteger(pid)||pid<1)return {state:'unknown'};
  try {
    const stat=readFileSync('/proc/'+pid+'/stat','utf8');
    const parts=stat.slice(stat.lastIndexOf(')')+2).trim().split(/\s+/);
    const start=parts[19],ppid=Number(parts[1]);
    return start&&/^\d+$/.test(start)&&Number.isSafeInteger(ppid)?{state:'present',start,ppid}:{state:'unknown'};
  }catch(e){
    if((e as NodeJS.ErrnoException).code==='ENOENT'){
      // /proc can conceal another PID. Only ESRCH in this PID namespace
      // establishes absence; EPERM or a successful signal-0 is uncertainty.
      try{process.kill(pid,0);}catch(err){if((err as NodeJS.ErrnoException).code==='ESRCH')return {state:'absent'};}
    }
    return {state:'unknown'};
  }
}
function gone(pid:number,start:string|null):boolean {
  const current=identity(pid);
  return current.state==='absent'||current.state==='present'&&start!==null&&current.start!==start;
}
export interface SharedLease {
  assertCurrent():void;
  reserve(next:Allocation):boolean;
  confirm(next:Allocation):void;
  attach(pid:number|undefined):void;
  release():boolean;
}
type Ledger={path:string;db:Database.Database;metadata:string;parentStart:string;device:number;inode:number};
let ledger:Ledger|undefined;
const pendingJobReleases=new Set<string>();
const busy=(e:unknown)=>(e as {code?:string}).code?.startsWith('SQLITE_BUSY');
function checkLedger(l:Ledger){
  const st=lstatSync(l.path);
  if(st.dev!==l.device||st.ino!==l.inode||!st.isFile()||st.uid!==process.getuid?.()||(st.mode&0o077)!==0||st.nlink!==1)
    throw Error('engine_shared_budget_mismatch');
}
function openLedger(path:string,cap:BudgetResources):Ledger {
  if(process.platform!=='linux'||!isAbsolute(path))throw Error('engine_shared_budget_unavailable');
  const parent=identity(process.pid);
  if(parent.state!=='present')throw Error('engine_shared_budget_unavailable');
  const boot=readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim(),ns=readlinkSync('/proc/self/ns/pid');
  const boundary=requiredNativeCgroup();
  // Keep the old v3 identity byte-for-byte when no envelope is requested.
  // An opted-in ledger binds all cooperating workers to one actual kernel
  // subtree identity and limit. Use a new empty ledger for that deployment.
  const metadata=JSON.stringify(boundary?[3,boot,ns,cap,boundary]:[3,boot,ns,cap]);
  if(ledger){
    if(ledger.path!==path||ledger.metadata!==metadata)throw Error('engine_shared_budget_mismatch');
    checkLedger(ledger);return ledger;
  }
  const directory=lstatSync(dirname(path));
  if(!directory.isDirectory()||directory.uid!==process.getuid?.()||(directory.mode&0o077)!==0||realpathSync(dirname(path))!==dirname(path))
    throw Error('engine_shared_budget_insecure_directory');
  try {closeSync(openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600));}
  catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
  const st=lstatSync(path);
  if(realpathSync(path)!==path||!st.isFile()||st.uid!==process.getuid?.()||(st.mode&0o077)!==0||st.nlink!==1)
    throw Error('engine_shared_budget_insecure');
  const db=new Database(path,{timeout:50});
  try {
    db.transaction(()=>{
      const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as {name:string}[];
      if(tables.some(t=>!['budget_meta','engine_leases','http_jobs'].includes(t.name)))throw Error('engine_shared_budget_wrong_database');
      db.exec(`CREATE TABLE IF NOT EXISTS budget_meta(id INTEGER PRIMARY KEY CHECK(id=1),metadata TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS engine_leases(id TEXT PRIMARY KEY,parent_pid INTEGER NOT NULL,parent_start TEXT NOT NULL,
          child_pid INTEGER,child_start TEXT,owner_key TEXT,peer_key TEXT,threads INTEGER NOT NULL,hashMb INTEGER NOT NULL,
          CHECK(threads>=1 AND hashMb>=1));`);
      db.prepare('INSERT OR IGNORE INTO budget_meta VALUES(1,?)').run(metadata);
      const row=db.prepare('SELECT metadata FROM budget_meta WHERE id=1').get() as {metadata:string};
      if(row.metadata!==metadata){
        // Stop all old participants first. An occupied or uncertain ledger
        // cannot be upgraded without weakening its original reservations.
        const v1=row.metadata===JSON.stringify([1,boot,ns,cap]);
        const v2=row.metadata===JSON.stringify([2,boot,ns,cap]);
        if(boundary||(!v1&&!v2)||db.prepare('SELECT 1 FROM engine_leases LIMIT 1').get()
          ||(tables.some(t=>t.name==='http_jobs')&&db.prepare('SELECT 1 FROM http_jobs LIMIT 1').get()))
          throw Error('engine_shared_budget_mismatch');
        if(v1)db.exec('ALTER TABLE engine_leases ADD COLUMN owner_key TEXT');
        db.exec('ALTER TABLE engine_leases ADD COLUMN peer_key TEXT');
        if(tables.some(t=>t.name==='http_jobs'))db.exec('ALTER TABLE http_jobs ADD COLUMN peer_key TEXT');
        db.prepare('UPDATE budget_meta SET metadata=? WHERE id=1').run(metadata);
      }
      db.exec(`CREATE TABLE IF NOT EXISTS http_jobs(
        seq INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE,
        owner_key TEXT NOT NULL UNIQUE,peer_key TEXT,parent_pid INTEGER NOT NULL,parent_start TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('waiting','running')),deadline INTEGER NOT NULL
      ); CREATE INDEX IF NOT EXISTS engine_leases_owner ON engine_leases(owner_key);`);
    }).immediate();
    ledger={path,db,metadata,parentStart:parent.start,device:st.dev,inode:st.ino};
    checkLedger(ledger);return ledger;
  }catch(e){db.close();ledger=undefined;throw e;}
}

// Keep cleanup requests until the containing transaction has committed.
function ledgerTransaction<T>(l:Ledger,work:()=>T):T {
  const pending=[...pendingJobReleases];
  checkLedger(l);
  const result=l.db.transaction(work).immediate();
  for(const token of pending)pendingJobReleases.delete(token);
  return result;
}

function reap(l:Ledger){
  const {db}=l;
  for(const row of db.prepare('SELECT * FROM engine_leases').all() as LeaseRow[]){
    // Attachment is immutable. Once the recorded child identity is gone,
    // it cannot be used for another spawn, even if the parent still lives.
    if(row.child_pid!==null&&row.child_start!==null&&gone(row.child_pid,row.child_start))
      db.prepare('DELETE FROM engine_leases WHERE id=?').run(row.id);
  }
  for(const token of pendingJobReleases){
    db.prepare('DELETE FROM http_jobs WHERE token=? AND parent_pid=? AND parent_start=?').run(token,process.pid,l.parentStart);

  }
  const jobs=db.prepare('SELECT * FROM http_jobs').all() as {token:string;state:string;deadline:number;parent_pid:number;parent_start:string}[];
  for(const job of jobs){
    if(gone(job.parent_pid,job.parent_start)||(job.state==='waiting'&&job.deadline<=Date.now()))
      db.prepare('DELETE FROM http_jobs WHERE token=?').run(job.token);
  }
}

type OwnerContext={key:string;peer:string|null;jobToken?:string};
const ownerContext=new AsyncLocalStorage<OwnerContext>();
function ownerKey(database:string,owner:number){
  if(!Number.isSafeInteger(owner)||owner<1)throw Error('engine_invalid_owner');
  const st=statSync(database,{bigint:true});
  if(!st.isFile())throw Error('engine_invalid_owner_database');
  // Numeric account IDs are local to a database, not global identities.
  return createHash('sha256').update(JSON.stringify([String(st.dev),String(st.ino),owner])).digest('hex');
}
function ownerKeys(database:string,owners:number|readonly number[]){
  const ids=typeof owners==='number'?[owners]:[...owners];
  if(ids.length<1||ids.length>2||new Set(ids).size!==ids.length)throw Error('engine_invalid_owner');
  const keys=ids.map(id=>ownerKey(database,id)).sort();
  return {key:keys[0]!,peer:keys[1]??null};
}
export function withEngineOwner<T>(database:string,owner:number|readonly number[],work:()=>T,jobToken?:string):T{
  if(process.env.STOCKFISH_SHARED_BUDGET_DB===undefined)return work();
  return ownerContext.run({...ownerKeys(database,owner),jobToken},work);
}
export type SharedHttpJob={token:string;release:()=>void};
/** Bounded FIFO for opted-in authenticated HTTP work only. No per-owner
 * duplicate, at most two running and sixteen waiting across participants.
 * Waiting expiry removes ONLY a ticket, never a native resource row. */
export async function acquireSharedHttpJob(path:string,cap:BudgetResources,database:string,owner:number|readonly number[],signal:AbortSignal):Promise<SharedHttpJob|null>{
  const l=openLedger(path,cap),{db}=l,{key,peer}=ownerKeys(database,owner),token=randomUUID();
  const end=performance.now()+5000;
  const deadline=Date.now()+5000;
  let inserted=false,admitted=false;
  const release=()=>{
    pendingJobReleases.add(token);
    try{checkLedger(l);ledgerTransaction(l,()=>reap(l));}catch{/* keep pending cleanup; fail closed */}
  };
  try{
    while(!signal.aborted&&performance.now()<end){
      try{
        checkLedger(l);
        const status=ledgerTransaction(l,()=>{
          reap(l);
          if(!inserted){
            if(db.prepare('SELECT 1 FROM http_jobs WHERE owner_key IN (?,?) OR peer_key IN (?,?)').get(key,peer,key,peer)
              ||db.prepare('SELECT 1 FROM engine_leases WHERE owner_key IN (?,?) OR peer_key IN (?,?)').get(key,peer,key,peer))return 'duplicate';
            if((db.prepare("SELECT COUNT(*) n FROM http_jobs WHERE state='waiting'").get() as {n:number}).n>=16)return 'busy';
            db.prepare("INSERT INTO http_jobs(token,owner_key,peer_key,parent_pid,parent_start,state,deadline) VALUES(?,?,?,?,?,'waiting',?)")
              .run(token,key,peer,process.pid,l.parentStart,deadline);
          }
          const own=db.prepare('SELECT seq FROM http_jobs WHERE token=?').get(token) as {seq:number}|undefined;
          if(!own)return 'expired';
          const head=db.prepare("SELECT seq FROM http_jobs WHERE state='waiting' ORDER BY seq LIMIT 1").get() as {seq:number}|undefined;
          const running=(db.prepare("SELECT COUNT(*) n FROM http_jobs WHERE state='running'").get() as {n:number}).n;
          if(head?.seq===own.seq&&running<2&&!db.prepare('SELECT 1 FROM engine_leases WHERE owner_key IN (?,?) OR peer_key IN (?,?)').get(key,peer,key,peer)){
            db.prepare("UPDATE http_jobs SET state='running' WHERE token=?").run(token);return 'admitted';
          }
          return 'waiting';
        });
        if(status==='duplicate'||status==='busy'||status==='expired')return null;
        inserted=true;
        if(status==='admitted'){admitted=true;return {token,release};}
      }catch(e){if(!busy(e))throw e;}
      await delay(50,undefined,{signal}).catch(()=>undefined);
    }
    return null;
  }finally{if(inserted&&!admitted)release();}
}

export function acquireSharedEngineBudget(path:string,cap:BudgetResources,reserve:BudgetResources,initial:Allocation,expectedBoundary?:NativeCgroupBoundary|null):SharedLease|null {
  const l=openLedger(path,cap),{db,parentStart}=l;
  const checkAdmission=()=>{
    // Check under the same writer lock as native admission. An existing
    // SQLite connection is not evidence that its metadata is still valid.
    const current=db.prepare('SELECT metadata FROM budget_meta WHERE id=1').get() as {metadata:string}|undefined;
    if(current?.metadata!==l.metadata)throw Error('engine_shared_budget_mismatch');
    const boundary=expectedBoundary===undefined?(JSON.parse(l.metadata)[4]??null):expectedBoundary;
    if(JSON.stringify(JSON.parse(l.metadata)[4]??null)!==JSON.stringify(boundary))throw Error('engine_shared_budget_mismatch');
    verifyNativeCgroupWorker(boundary);
  };
  const id=randomUUID(),owner=ownerContext.getStore();
  const fits=(delta:BudgetResources)=>{
    const total=db.prepare('SELECT COUNT(*) AS processes,COALESCE(SUM(threads),0) AS threads,COALESCE(SUM(hashMb),0) AS hashMb FROM engine_leases').get() as BudgetResources;
    return (Object.keys(cap) as (keyof BudgetResources)[]).every(k=>delta[k]===0||total[k]+delta[k]<=cap[k]-reserve[k]);
  };
  let admitted:boolean;
  try {admitted=ledgerTransaction(l,()=>{
    checkAdmission();
    reap(l);
    if(owner){
      const {key,peer,jobToken}=owner;
      const jobs=db.prepare('SELECT token,state,owner_key,peer_key FROM http_jobs WHERE owner_key IN (?,?) OR peer_key IN (?,?)')
        .all(key,peer,key,peer) as {token:string;state:string;owner_key:string;peer_key:string|null}[];
      if(jobToken ? jobs.length!==1||jobs[0]!.token!==jobToken||jobs[0]!.state!=='running'
        ||jobs[0]!.owner_key!==key||jobs[0]!.peer_key!==peer : jobs.length!==0)return false;
      if(db.prepare('SELECT 1 FROM engine_leases WHERE owner_key IN (?,?) OR peer_key IN (?,?)').get(key,peer,key,peer))return false;
    }
    if(!fits({processes:1,...initial}))return false;
    db.prepare('INSERT INTO engine_leases(id,parent_pid,parent_start,threads,hashMb,owner_key,peer_key) VALUES(?,?,?,?,?,?,?)')
      .run(id,process.pid,parentStart,initial.threads,initial.hashMb,owner?.key??null,owner?.peer??null);
    return true;
  });}
  catch(e){if(busy(e))return null;throw e;}
  if(!admitted)return null;
  let allocation={...initial},released=false,attached=false,childPid:number|undefined,childStart:string|null=null;
  const assertCurrent=()=>{
    if(released||!attached||childPid===undefined||childStart===null)throw Error('engine_shared_budget_lost');
    checkLedger(l);checkAdmission();
    const row=db.prepare('SELECT * FROM engine_leases WHERE id=?').get(id) as LeaseRow|undefined;
    const child=identity(childPid);
    if(!row||row.parent_pid!==process.pid||row.parent_start!==parentStart||row.child_pid!==childPid||row.child_start!==childStart||
      row.threads!==allocation.threads||row.hashMb!==allocation.hashMb||child.state!=='present'||child.start!==childStart||child.ppid!==process.pid)
      throw Error('engine_shared_budget_lost');
  };
  const update=(next:Allocation)=>{
    checkLedger(l);
    if(db.prepare('UPDATE engine_leases SET threads=?,hashMb=? WHERE id=? AND parent_pid=? AND parent_start=?').run(next.threads,next.hashMb,id,process.pid,parentStart).changes!==1)
      throw Error('engine_shared_budget_lost');
  };
  return {
    assertCurrent,
    reserve(next){
      if(released)return false;
      const high={threads:Math.max(next.threads,allocation.threads),hashMb:Math.max(next.hashMb,allocation.hashMb)};
      try{const reserved=ledgerTransaction(l,()=>{
        assertCurrent();
        reap(l);
        if(!fits({processes:0,threads:high.threads-allocation.threads,hashMb:high.hashMb-allocation.hashMb}))return false;
        update(high);return true;
      });if(reserved)allocation={...high};return reserved;}catch(e){if(busy(e))return false;throw e;}
    },
    confirm(next){
      if(released)return;
      if(next.threads>allocation.threads||next.hashMb>allocation.hashMb)throw Error('engine_unreserved_resources');
      db.transaction(()=>{assertCurrent();update(next);}).immediate();allocation={...next};
    },
    attach(pid){
      if(released||attached)throw Error('engine_shared_budget_attachment');
      attached=true;childPid=pid;
      if(pid===undefined)return; // failed spawn; actual error/close releases
      const child=identity(pid);
      if(child.state!=='present'||child.ppid!==process.pid)throw Error('engine_shared_budget_attachment');
      childStart=child.start;
      checkLedger(l);
      if(db.prepare('UPDATE engine_leases SET child_pid=?,child_start=? WHERE id=? AND child_pid IS NULL AND parent_pid=? AND parent_start=?')
        .run(pid,child.start,id,process.pid,parentStart).changes!==1)throw Error('engine_shared_budget_lost');
    },
    release(){
      if(released)return true;
      if(childPid!==undefined&&!gone(childPid,childStart))return false;
      released=true;
      try{checkLedger(l);db.prepare('DELETE FROM engine_leases WHERE id=? AND parent_pid=? AND parent_start=?').run(id,process.pid,parentStart);}
      catch{console.warn('[engine-budget] shared release could not be recorded; reservation retained');}
      return true;
    },
  };
}
