import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = mkdtempSync(join(tmpdir(),'patzer-opening-receipts-'));
process.env.DB_PATH = join(dir,'test.db');
const { db } = await import('../src/db.js');
const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
const openings = (await import('../src/routes/openings.js')).default;
const { dayOf } = await import('../src/chess/openingTrainer.js');
const cookies: Record<number,string> = {};
beforeAll(() => {
  for (const id of [1,2]) {
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(?,?,'x','user')").run(id,'receipt-'+id);
    db.prepare('INSERT INTO profiles(user_id,display_name) VALUES(?,?)').run(id,'Tester');
    cookies[id]=SESSION_COOKIE_NAME+'='+encodeURIComponent(createSession(id));
  }
});
beforeEach(()=>db.exec('DELETE FROM opening_save_receipts; DELETE FROM opening_misses;'));
afterAll(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
const makeMiss = (owner_id=1)=>({operation_id:randomUUID(),owner_id,moves:['e4'],color:'white',today:dayOf()});
const post=(path:string,body:unknown,owner=1)=>openings.request(path,{method:'POST',headers:{Cookie:cookies[owner],'Content-Type':'application/json','X-Requested-With':'patzer'},body:JSON.stringify(body)});
const miss=(body:unknown,owner=1)=>post('/trainer/miss',body,owner);
function row(owner=1) {
  return db.prepare('SELECT id,misses,streak,revision,due_on FROM opening_misses WHERE user_id=?').get(owner) as {id:number;misses:number;streak:number;revision:number;due_on:string|null}|undefined;
}
function reviewBody() { return {operation_id:randomUUID(),owner_id:1,revision:row()!.revision,uci:'e2e4',first:true,today:dayOf()}; }

describe('opening mutation receipts',()=>{
  it('replays a lost acknowledgement exactly, rejects altered payload and scopes ID to owner',async()=>{
    const d=makeMiss();
    expect((await miss(d)).status).toBe(200);
    expect(await (await miss(d)).json()).toEqual({ok:true});
    expect(row()).toMatchObject({misses:1,revision:0});
    expect((await miss({...d,moves:['d4']})).status).toBe(409);
    expect((await miss(d,2)).status).toBe(409);
    expect(row(2)).toBeUndefined();
    expect((await miss({...d,owner_id:2},2)).status).toBe(200);
    expect(row(2)).toMatchObject({misses:1});
    db.prepare('DELETE FROM opening_misses WHERE user_id=1').run();
    expect((await miss(d)).status).toBe(200);
    expect(row()).toBeUndefined();
  });
  it('rolls back the queue update when receipt insert fails and retries once',async()=>{
    const d=makeMiss();
    db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON opening_save_receipts BEGIN SELECT RAISE(ABORT,'injected'); END");
    try {
      expect((await miss(d)).status).toBe(500);
      expect(row()).toBeUndefined();
    } finally {db.exec('DROP TRIGGER fail_receipt');}
    expect((await miss(d)).status).toBe(200);
    expect(row()).toMatchObject({misses:1});
  });
  it('returns the same answer after a later queue mutation, rejects stale new answers',async()=>{
    await miss(makeMiss());
    const id=row()!.id, d=reviewBody(), path='/trainer/review/'+id;
    const first=await post(path,d);
    expect(first.status).toBe(200);
    const answer=await first.json();
    expect(answer).toMatchObject({correct:true,streak:1});
    expect(row()).toMatchObject({streak:1,revision:1});
    expect((await post(path,{...d,operation_id:randomUUID()})).status).toBe(409);
    await miss(makeMiss());
    expect(row()).toMatchObject({streak:0,revision:2,misses:2});
    expect(await (await post(path,d)).json()).toEqual(answer);
    expect(row()).toMatchObject({streak:0,revision:2,misses:2});
    expect((await post(path,{...d,operation_id:randomUUID(),revision:2},2)).status).toBe(409);
  });
  it('records a first wrong try without advancing schedule and atomically records the final answer',async()=>{
    await miss(makeMiss());
    const id=row()!.id, path='/trainer/review/'+id, d={...reviewBody(),uci:'d2d4'};
    expect(await (await post(path,d)).json()).toEqual({correct:false,retry:true});
    expect(await (await post(path,d)).json()).toEqual({correct:false,retry:true});
    expect(row()).toMatchObject({revision:0,misses:1,streak:0});
    const final={...reviewBody(),first:false};
    db.exec("CREATE TRIGGER fail_review_receipt BEFORE INSERT ON opening_save_receipts BEGIN SELECT RAISE(ABORT,'injected'); END");
    try {
      expect((await post(path,final)).status).toBe(500);
      expect(row()).toMatchObject({revision:0,streak:0});
    } finally {db.exec('DROP TRIGGER fail_review_receipt');}
    expect((await post(path,final)).status).toBe(200);
    expect(row()).toMatchObject({revision:1,streak:1});
  });
  it('leaves a full queue operation retryable rather than falsely acknowledging it',async()=>{
    const insert=db.prepare("INSERT INTO opening_misses(user_id,user_color,moves,position,expected_san,expected_uci,due_on) VALUES(1,'white','',?,'e4','e2e4',?)");
    db.transaction(()=>{for(let i=0;i<5000;i++)insert.run('fixture-'+i,dayOf());})();
    const d=makeMiss();
    expect((await miss(d)).status).toBe(409);
    expect(db.prepare('SELECT COUNT(*) n FROM opening_save_receipts').get()).toEqual({n:0});
    db.prepare("DELETE FROM opening_misses WHERE position='fixture-0'").run();
    expect((await miss(d)).status).toBe(200);
    expect(db.prepare('SELECT COUNT(*) n FROM opening_save_receipts').get()).toEqual({n:1});
  });
});
