// Isolated Linux ledger; no OS containment changes or arbitrary process
// operations. Native lease fixture is reserved but never starts a child.
import {afterAll,expect,it} from 'vitest';
import {mkdtempSync,rmSync,readFileSync,readlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import Database from 'better-sqlite3';
import {acquireSharedHttpJob,acquireSharedEngineBudget,withEngineOwner,sharedBudgetIdleForDrain} from '../src/chess/sharedEngineBudget.js';
const dir=mkdtempSync(join(tmpdir(),'patzer-shared-admission-v4-'));
const path=join(dir,'budget.db'),accountDb=join(dir,'account.db');
const account=new Database(accountDb);account.close();
const cap={processes:4,threads:5,hashMb:160},reserve={processes:1,threads:1,hashMb:32},initial={threads:1,hashMb:16};
const signal=new AbortController().signal;
afterAll(()=>{delete process.env.STOCKFISH_SHARED_BUDGET_DB;rmSync(dir,{recursive:true,force:true});});

it.skipIf(process.platform!=='linux')('upgrades empty v3 and reserves interactive headroom; retains a closing ticket until its native claim is gone',async()=>{
  // Real old schema, no existing participant or outstanding claim.
  const old=new Database(path);old.exec(`CREATE TABLE budget_meta(id INTEGER PRIMARY KEY CHECK(id=1),metadata TEXT NOT NULL);
    CREATE TABLE engine_leases(id TEXT PRIMARY KEY,parent_pid INTEGER NOT NULL,parent_start TEXT NOT NULL,child_pid INTEGER,child_start TEXT,owner_key TEXT,peer_key TEXT,threads INTEGER NOT NULL,hashMb INTEGER NOT NULL,CHECK(threads>=1 AND hashMb>=1));
    CREATE TABLE http_jobs(seq INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE, owner_key TEXT NOT NULL UNIQUE, peer_key TEXT,parent_pid INTEGER NOT NULL,parent_start TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('waiting','running')),deadline INTEGER NOT NULL)`);
  old.prepare('INSERT INTO budget_meta VALUES(1,?)').run(JSON.stringify([3,readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim(),readlinkSync('/proc/self/ns/pid'),cap]));
  old.close();
  const {chmodSync}=await import('node:fs');chmodSync(path,0o600);
  process.env.STOCKFISH_SHARED_BUDGET_DB=path;
  const take=(owner:number,lane:'interactive'|'background'='interactive')=>acquireSharedHttpJob(path,cap,accountDb,owner,signal,lane);
  const background=await take(1,'background');expect(background).not.toBeNull();
  const view=new Database(path);
  try{
    expect(JSON.parse((view.prepare('SELECT metadata FROM budget_meta').get() as {metadata:string}).metadata)[0]).toBe(4);
    expect(await take(2,'background')).toBeNull();
    const interactive=await take(2);expect(interactive).not.toBeNull();
    expect(view.prepare('SELECT lane,state FROM http_jobs ORDER BY seq').all()).toEqual([{lane:'background',state:'running'},{lane:'interactive',state:'running'}]);
    const native=withEngineOwner(accountDb,1,()=>acquireSharedEngineBudget(path,cap,reserve,initial),background!.token);
    expect(native).not.toBeNull();
    background!.release();
    expect(view.prepare('SELECT COUNT(*) n FROM http_jobs').get()).toEqual({n:2});
    expect(sharedBudgetIdleForDrain()).toBe(false);
    expect(await take(3,'background')).toBeNull();
    expect(withEngineOwner(accountDb,1,()=>acquireSharedEngineBudget(path,cap,reserve,initial),background!.token)).toBeNull();
    expect(native!.release()).toBe(true); // no child was spawned
    expect(view.prepare('SELECT lane FROM http_jobs').all()).toEqual([{lane:'interactive'}]);
    interactive!.release();
    const next=await take(3,'background');expect(next).not.toBeNull();
    expect(view.prepare('SELECT token FROM http_jobs').all()).toEqual([{token:next!.token}]);
    // An injected failed release transaction must retain the claim.
    view.exec("CREATE TRIGGER fail_job_release BEFORE DELETE ON http_jobs BEGIN SELECT RAISE(ABORT,'fixture release failure'); END");
    next!.release();expect(sharedBudgetIdleForDrain()).toBe(false);
    expect(view.prepare('SELECT COUNT(*) n FROM http_jobs').get()).toEqual({n:1});
    view.exec('DROP TRIGGER fail_job_release');
    expect(sharedBudgetIdleForDrain()).toBe(true);
    expect(view.prepare('SELECT COUNT(*) n FROM http_jobs').get()).toEqual({n:0});
    // A previously opened SQLite connection is not proof of current policy.
    const original=(view.prepare('SELECT metadata FROM budget_meta').get() as {metadata:string}).metadata;
    view.prepare('UPDATE budget_meta SET metadata=?').run('fixture-policy-mismatch');
    await expect(take(4)).rejects.toThrow('engine_shared_budget_mismatch');
    expect(sharedBudgetIdleForDrain()).toBe(false);
    view.prepare('UPDATE budget_meta SET metadata=?').run(original);
    const recovered=await take(4);expect(recovered).not.toBeNull();recovered!.release();
    expect(sharedBudgetIdleForDrain()).toBe(true);
  }finally{view.close();}
});
