// Optional Linux host-local coordination, not a distributed broker.
// Every cooperating server must use the SAME private ledger, caps and PID
// namespace. Never infer death from lease age; an orphan engine can outlive
// its parent. Uncertain spawn reservations deliberately remain charged.
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { readFileSync, readlinkSync, lstatSync, realpathSync, openSync, closeSync, constants } from 'node:fs';
import { isAbsolute } from 'node:path';

export type BudgetResources={processes:number;threads:number;hashMb:number};
type Allocation=Omit<BudgetResources,'processes'>;
type LeaseRow={id:string;parent_pid:number;parent_start:string;child_pid:number|null;child_start:string|null;threads:number;hashMb:number};
type Identity={state:'present';start:string}|{state:'absent'}|{state:'unknown'};
function identity(pid:number):Identity {
  if(!Number.isSafeInteger(pid)||pid<1)return {state:'unknown'};
  try {
    const stat=readFileSync('/proc/'+pid+'/stat','utf8');
    // comm may contain spaces and ')' characters. Field 22 is starttime.
    const parts=stat.slice(stat.lastIndexOf(')')+2).trim().split(/\s+/);
    const start=parts[19];
    return start&&/^\d+$/.test(start)?{state:'present',start}:{state:'unknown'};
  }catch(e){
    return (e as NodeJS.ErrnoException).code==='ENOENT'?{state:'absent'}:{state:'unknown'};
  }
}
function gone(pid:number,start:string):boolean {
  const current=identity(pid);
  return current.state==='absent'||current.state==='present'&&current.start!==start;
}
export interface SharedLease {
  reserve(next:Allocation):boolean;
  confirm(next:Allocation):void;
  attach(pid:number|undefined):void;
  release():void;
}
let ledger:{path:string;db:Database.Database;metadata:string;parentStart:string;device:number;inode:number}|undefined;

function openLedger(path:string,cap:BudgetResources) {
  if(process.platform!=='linux'||!isAbsolute(path))throw Error('engine_shared_budget_unavailable');
  const parent=identity(process.pid);
  if(parent.state!=='present')throw Error('engine_shared_budget_unavailable');
  const metadata=JSON.stringify([1,readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim(),readlinkSync('/proc/self/ns/pid'),cap]);
  if(ledger){
    const st=lstatSync(path);
    if(ledger.path!==path||ledger.metadata!==metadata||st.dev!==ledger.device||st.ino!==ledger.inode)throw Error('engine_shared_budget_mismatch');
    return ledger;
  }
  try {closeSync(openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600));}
  catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
  const st=lstatSync(path);
  if(realpathSync(path)!==path||!st.isFile()||st.uid!==process.getuid?.()||(st.mode&0o077)!==0||st.nlink!==1)
    throw Error('engine_shared_budget_insecure');
  const db=new Database(path,{timeout:50});
  try {
    db.transaction(()=>{
      const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as {name:string}[];
      if(tables.some(t=>!['budget_meta','engine_leases'].includes(t.name)))throw Error('engine_shared_budget_wrong_database');
      db.exec(`CREATE TABLE IF NOT EXISTS budget_meta(id INTEGER PRIMARY KEY CHECK(id=1),metadata TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS engine_leases(id TEXT PRIMARY KEY,parent_pid INTEGER NOT NULL,parent_start TEXT NOT NULL,
          child_pid INTEGER,child_start TEXT,threads INTEGER NOT NULL,hashMb INTEGER NOT NULL,
          CHECK(threads>=1 AND hashMb>=1));`);
      db.prepare('INSERT OR IGNORE INTO budget_meta VALUES(1,?)').run(metadata);
      const row=db.prepare('SELECT metadata FROM budget_meta WHERE id=1').get() as {metadata:string};
      if(row.metadata!==metadata)throw Error('engine_shared_budget_mismatch');
    }).immediate();
    ledger={path,db,metadata,parentStart:parent.start,device:st.dev,inode:st.ino};
    return ledger;
  }catch(e){db.close();throw e;}
}

export function acquireSharedEngineBudget(path:string,cap:BudgetResources,reserve:BudgetResources,initial:Allocation):SharedLease|null {
  const {db,parentStart}=openLedger(path,cap);
  const id=randomUUID();
  // Only reap known children, after both process identity observations prove
  // that the original parent and child no longer exist. A crash in the tiny
  // reserve-before-spawn/attach window cannot be resolved automatically.
  const reap=()=>{
    for(const row of db.prepare('SELECT * FROM engine_leases').all() as LeaseRow[]){
      if(row.child_pid!==null&&row.child_start!==null&&gone(row.parent_pid,row.parent_start)&&gone(row.child_pid,row.child_start))
        db.prepare('DELETE FROM engine_leases WHERE id=?').run(row.id);
    }
  };
  const fits=(delta:BudgetResources)=>{
    const total=db.prepare('SELECT COUNT(*) AS processes,COALESCE(SUM(threads),0) AS threads,COALESCE(SUM(hashMb),0) AS hashMb FROM engine_leases').get() as BudgetResources;
    return (Object.keys(cap) as (keyof BudgetResources)[]).every(k=>delta[k]===0||total[k]+delta[k]<=cap[k]-reserve[k]);
  };
  let admitted:boolean;
  try {admitted=db.transaction(()=>{
    reap();
    if(!fits({processes:1,...initial}))return false;
    db.prepare('INSERT INTO engine_leases(id,parent_pid,parent_start,threads,hashMb) VALUES(?,?,?,?,?)').run(id,process.pid,parentStart,initial.threads,initial.hashMb);
    return true;
  }).immediate();}
  catch(e){if((e as {code?:string}).code?.startsWith('SQLITE_BUSY'))return null;throw e;}
  if(!admitted)return null;
  let allocation={...initial},released=false;
  const update=(next:Allocation)=>{
    if(db.prepare('UPDATE engine_leases SET threads=?,hashMb=? WHERE id=?').run(next.threads,next.hashMb,id).changes!==1)
      throw Error('engine_shared_budget_lost');
    allocation={...next};
  };
  return {
    reserve(next){
      if(released)return false;
      try{return db.transaction(()=>{
        reap();
        if(!fits({processes:0,threads:next.threads-allocation.threads,hashMb:next.hashMb-allocation.hashMb}))return false;
        update(next);return true;
      }).immediate();}catch(e){if((e as {code?:string}).code?.startsWith('SQLITE_BUSY'))return false;throw e;}
    },
    confirm(next){if(!released)update(next);},
    attach(pid){
      if(released||pid===undefined)return;
      const child=identity(pid);
      if(child.state==='present'&&db.prepare('UPDATE engine_leases SET child_pid=?,child_start=? WHERE id=?').run(pid,child.start,id).changes!==1)
        throw Error('engine_shared_budget_lost');
    },
    release(){
      if(released)return;
      // Exit event must not crash the server on an unavailable ledger. The
      // persistent charge remains, failing closed; manual repair only while
      // all cooperating processes/children are stopped.
      released=true;
      try{db.prepare('DELETE FROM engine_leases WHERE id=?').run(id);}
      catch{console.warn('[engine-budget] shared release could not be recorded; reservation retained');}
    },
  };
}
