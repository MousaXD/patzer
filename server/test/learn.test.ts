import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The module under test opens the real database on import, so point it at a
// throwaway file first.
const dir = mkdtempSync(join(tmpdir(), 'patzer-learn-'));
process.env.DB_PATH = join(dir, 'learn.db');

type LearnModule = typeof import('../src/learnProgress.js');
type DbModule = typeof import('../src/db.js');
let learn: LearnModule;
let db: DbModule['db'];

const ME = 1;
const OTHER = 2;

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  learn = await import('../src/learnProgress.js');
  const add = db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, 'x', 'user')`);
  add.run(ME, 'me');
  add.run(OTHER, 'other');
});

afterAll(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

describe('learn progress', () => {
  it('remembers where an unfinished lesson stands', () => {
    learn.saveStep(ME, 'rook', 2, 0);
    const row = learn.saveStep(ME, 'rook', 3, 1);
    expect(row).toMatchObject({ lesson_id: 'rook', step: 3, flawed: 1, stars: 0, completed_at: null });
  });

  it('keeps the best result and the first completion, and starts the next run from the top', () => {
    const first = learn.saveFinished(ME, 'rook', 2);
    expect(first).toMatchObject({ step: 0, flawed: 0, stars: 2 });
    expect(first.completed_at).not.toBeNull();

    // A second, better run.
    learn.saveStep(ME, 'rook', 4, 0);
    expect(learn.saveFinished(ME, 'rook', 3).stars).toBe(3);
    // A worse run afterwards never takes stars away.
    const worse = learn.saveFinished(ME, 'rook', 1);
    expect(worse.stars).toBe(3);
    expect(worse.completed_at).toBe(first.completed_at);
  });

  it('is kept per profile', () => {
    learn.saveFinished(OTHER, 'knight', 3);
    expect(learn.listProgress(ME).map((r) => r.lesson_id)).toEqual(['rook']);
    expect(learn.listProgress(OTHER).map((r) => r.lesson_id)).toEqual(['knight']);
  });

  it('counts only finished lessons for the achievements', () => {
    learn.saveStep(ME, 'bishop', 1, 0);
    learn.saveFinished(ME, 'queen', 2);
    expect(learn.learnTotals(ME)).toEqual({ lessons: 2, stars: 5 });
  });

  it('preserves retired history but excludes it from current curriculum achievement credit',async()=>{
    const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
    const route=(await import('../src/routes/achievements.js')).default;
    const lessons=(await import('../src/routes/learn.js')).default;
    const owner=3;
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(3,'curriculum-fixture','x','user')").run();
    db.prepare("INSERT INTO profiles(user_id,display_name) VALUES(3,'Curriculum')").run();
    const cookie=SESSION_COOKIE_NAME+'='+createSession(owner);
    const read=()=>route.request('/',{headers:{Cookie:cookie}});
    const list=()=>lessons.request('/?owner_id=3',{headers:{Cookie:cookie}});
    const retired=learn.saveFinished(owner,'retired-lesson',3);
    for(let i=0;i<34;i++)learn.saveFinished(owner,'unknown-'+i,3);
    const first=await read();expect(first.status).toBe(200);
    const awards=(await first.json() as {achievements:{id:string;progress:number;unlocked:boolean}[]}).achievements;
    for(const id of ['first_lesson','eager_student','star_collector']){
      expect(awards.find(a=>a.id===id)).toMatchObject({progress:0,unlocked:false});
    }
    expect(learn.listProgress(owner)).toContainEqual(retired);
    const oldDate='2026-10-01 01:02:03';
    db.prepare('INSERT INTO achievements_unlocked(user_id,achievement_id,unlocked_at) VALUES(?,?,?)').run(owner,'eager_student',oldDate);
    learn.saveFinished(owner,'board',2);
    const latest=await read();
    const now=(await latest.json() as {achievements:{id:string;progress:number;unlocked:boolean;unlocked_at:string}[]}).achievements;
    expect(now.find(a=>a.id==='first_lesson')).toMatchObject({progress:1,unlocked:true});
    expect(now.find(a=>a.id==='eager_student')).toMatchObject({progress:1,unlocked:true,unlocked_at:oldDate});
    expect(now.find(a=>a.id==='star_collector')).toMatchObject({progress:2,unlocked:false});
    expect(await (await list()).json()).toMatchObject({lessons:expect.arrayContaining([retired]),totals:{lessons:1,stars:2}});
  });
  it('accepts only content-style lesson ids', () => {
    expect(learn.LESSON_ID.test('mate-in-one')).toBe(true);
    for (const bad of ['', 'Rook', 'rook_1', '-rook', 'rook-', '../x', 'a b']) {
      expect(learn.LESSON_ID.test(bad), bad).toBe(false);
    }
  });

  it('stops taking new lessons at the limit, but keeps updating known ones', () => {
    const insert = db.prepare(`INSERT INTO learn_progress (user_id, lesson_id, step, flawed) VALUES (?, ?, 0, 0)`);
    const have = (db.prepare('SELECT COUNT(*) AS n FROM learn_progress WHERE user_id = ?').get(OTHER) as { n: number }).n;
    db.transaction(() => { for (let i = have; i < learn.MAX_LESSONS_PER_USER; i++) insert.run(OTHER, `filler-${i}`); })();
    expect(learn.hasRoomFor(OTHER, 'brand-new')).toBe(false);
    expect(learn.hasRoomFor(OTHER, `filler-${learn.MAX_LESSONS_PER_USER - 1}`)).toBe(true);
    expect(learn.hasRoomFor(ME, 'brand-new')).toBe(true);
    db.prepare('DELETE FROM learn_progress WHERE user_id = ?').run(OTHER);
  });
});

describe('revisioned lesson commands through authenticated routes',()=>{
  it('preserves original completion receipts and rejects stale progress across independent sessions',async()=>{
    const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
    const route=(await import('../src/routes/learn.js')).default;
    const owner=ME;
    db.prepare("INSERT OR IGNORE INTO profiles(user_id,display_name) VALUES(?,?)").run(ME,'Me');
    db.prepare("INSERT OR IGNORE INTO profiles(user_id,display_name) VALUES(?,?)").run(OTHER,'Other');
    const cookies=[ME,ME,OTHER].map(id=>SESSION_COOKIE_NAME+'='+createSession(id));
    const send=(body:object,session=0,lesson='lesson-receipt')=>route.request('/'+lesson,{method:'POST',headers:{Cookie:cookies[session],'Content-Type':'application/json'},body:JSON.stringify(body)});
    const command=(revision:number,result:object)=>({owner_id:owner,revision,operation_id:randomUUID(),...result});
    const first=command(0,{step:2,flawed:1});
    const result=await send(first);
    expect(result.status).toBe(200);
    const ack=await result.json();
    expect(ack).toMatchObject({owner_id:owner,operation_id:first.operation_id,progress:{lesson_id:'lesson-receipt',revision:1,step:2,flawed:1,stars:0},verification:'self_reported'});
    const finish=command(1,{stars:2});
    const saved=await send(finish,1);expect(saved.status).toBe(200);
    const receipt=await saved.json() as {progress:{completed_at:string};stars_gained:number};
    expect(receipt).toMatchObject({stars_gained:2,progress:{revision:2,step:0,flawed:0,stars:2}});
    const next=command(2,{step:3,flawed:0});
    expect((await send(next,1)).status).toBe(200);
    expect(await (await send(finish)).json()).toEqual(receipt);
    const incarnation=(db.prepare('SELECT created_at FROM users WHERE id=?').get(owner) as {created_at:string}).created_at;
    const q=new URLSearchParams({owner_id:String(owner),account_created_at:incarnation,lesson_id:'lesson-receipt',operation_id:finish.operation_id,request_hash:createHash('sha256').update(JSON.stringify(['lesson-receipt',finish])).digest('hex')});
    const read=()=>route.request('/receipts?'+q,{headers:{Cookie:cookies[1]}});
    const before=db.prepare('SELECT * FROM learn_save_receipts WHERE user_id=?').all(owner);
    const confirmed=await read();expect(confirmed.status).toBe(200);expect(await confirmed.json()).toEqual(receipt);
    expect(confirmed.headers.get('Cache-Control')).toBe('private, no-store');
    expect((await route.request('/receipts?'+q,{headers:{Cookie:cookies[2]}})).status).toBe(409);
    q.set('request_hash','0'.repeat(64));expect((await read()).status).toBe(409);
    q.set('operation_id',randomUUID());expect((await read()).status).toBe(404);
    expect(db.prepare('SELECT * FROM learn_save_receipts WHERE user_id=?').all(owner)).toEqual(before);

    // A second device has no operation ID or request body; history is an
    // immutable, bounded projection, not a reconstructed lesson attempt.
    const hq=new URLSearchParams({owner_id:String(owner),account_created_at:incarnation,lesson_id:'lesson-receipt'});
    const history=()=>route.request('/receipt-history?'+hq,{headers:{Cookie:cookies[1]}});
    const h=await history();expect(h.status).toBe(200);expect(h.headers.get('Cache-Control')).toBe('private, no-store');
    const expectedReceipt={operation_id:finish.operation_id,revision:2,step:0,flawed:0,best_stars:2,stars_gained:2,verification:'self_reported',recorded_at:expect.any(String)};
    expect(await h.json()).toEqual({receipts:[{...expectedReceipt,operation_id:next.operation_id,revision:3,step:3,stars_gained:0},expectedReceipt,{...expectedReceipt,operation_id:first.operation_id,revision:1,step:2,flawed:1,best_stars:0,stars_gained:0}]});
    expect((await route.request('/receipt-history?'+hq,{headers:{Cookie:cookies[2]}})).status).toBe(409);
    expect((await route.request('/receipt-history?'+hq)).status).toBe(401);
    hq.set('account_created_at','different');expect((await history()).status).toBe(409);
    hq.set('account_created_at',incarnation);hq.set('lesson_id','unrelated');expect(await (await history()).json()).toEqual({receipts:[]});
    expect(db.prepare('SELECT * FROM learn_save_receipts WHERE user_id=?').all(owner)).toEqual(before);

    expect((await send({...finish,stars:3})).status).toBe(409);
    expect((await send(command(1,{step:1,flawed:0}))).status).toBe(409);
    expect((await send(command(3,{stars:3}),2)).status).toBe(409);
    expect((await send({step:1,flawed:0})).status).toBe(409);
    expect((await send({...next},0,'different-lesson')).status).toBe(409);
    const row=learn.listProgress(ME).find(r=>r.lesson_id==='lesson-receipt');
    expect(row).toMatchObject({revision:3,step:3,flawed:0,stars:2,completed_at:receipt.progress.completed_at});
    expect(learn.listProgress(OTHER)).not.toContainEqual(expect.objectContaining({lesson_id:'lesson-receipt'}));
  });
  it('uses the same strict bounded receipt on exact read and replay, with stale incarnation rejection',async()=>{
    const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
    const route=(await import('../src/routes/learn.js')).default;
    const cookie=SESSION_COOKIE_NAME+'='+createSession(ME),lesson='strict-original-receipt';
    const created=(db.prepare('SELECT created_at FROM users WHERE id=?').get(ME) as {created_at:string}).created_at;
    const command={owner_id:ME,revision:0,operation_id:randomUUID(),stars:2};
    const send=(incarnation=created)=>route.request('/'+lesson,{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json','X-Patzer-Account-Created-At':incarnation},body:JSON.stringify(command)});
    expect((await send('obsolete')).status).toBe(409);
    const saved=await send();expect(saved.status).toBe(200);
    const ack=await saved.json() as {progress:{revision:number;updated_at:string};stars_gained:number};
    const q=new URLSearchParams({owner_id:String(ME),account_created_at:created,lesson_id:lesson,operation_id:command.operation_id,request_hash:createHash('sha256').update(JSON.stringify([lesson,command])).digest('hex')});
    const read=()=>route.request('/receipts?'+q,{headers:{Cookie:cookie}});
    const update=db.prepare('UPDATE learn_save_receipts SET response_json=? WHERE user_id=? AND operation_id=?');
    const progress=learn.listProgress(ME).find(r=>r.lesson_id===lesson);
    for(const corrupt of [JSON.stringify({...ack,private_text:'fixture-private'}),JSON.stringify({...ack,progress:{...ack.progress,updated_at:'2026-02-31 00:00:00'}}),'x'.repeat(5000)]){
      update.run(corrupt,ME,command.operation_id);
      expect(await (await read()).json()).toEqual({error:'invalid_receipt'});
      const replay=await send();expect(replay.status).toBe(422);expect(await replay.json()).toEqual({error:'invalid_receipt'});
      expect(learn.listProgress(ME).find(r=>r.lesson_id===lesson)).toEqual(progress);
    }
    // A valid-looking but different revision is not an exact POST ack.
    update.run(JSON.stringify({...ack,progress:{...ack.progress,revision:2}}),ME,command.operation_id);
    expect((await send()).status).toBe(422);
    update.run(JSON.stringify(ack),ME,command.operation_id);
    expect(await (await read()).json()).toEqual(ack);
    expect(await (await send()).json()).toEqual(ack);
    expect(learn.listProgress(ME).find(r=>r.lesson_id===lesson)).toEqual(progress);
  });
  it('bounds lesson history and refuses malformed committed envelopes without changing them',async()=>{
    const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
    const route=(await import('../src/routes/learn.js')).default;
    const cookie=SESSION_COOKIE_NAME+'='+createSession(ME),lesson='receipt-history-bound';
    const incarnation=(db.prepare('SELECT created_at FROM users WHERE id=?').get(ME) as {created_at:string}).created_at;
    const query=new URLSearchParams({owner_id:String(ME),account_created_at:incarnation,lesson_id:lesson});
    const history=()=>route.request('/receipt-history?'+query,{headers:{Cookie:cookie}});
    for(let revision=0;revision<22;revision++){
      const res=await route.request('/'+lesson,{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({owner_id:ME,revision,operation_id:randomUUID(),step:revision,flawed:0})});
      expect(res.status).toBe(200);
    }
    const data=await (await history()).json() as {receipts:{revision:number}[]};
    expect(data.receipts.map(r=>r.revision)).toEqual(Array.from({length:20},(_,i)=>22-i));
    const update=db.prepare('UPDATE learn_save_receipts SET response_json=? WHERE rowid=(SELECT MAX(rowid) FROM learn_save_receipts WHERE user_id=? AND lesson_id=?)');
    const stored=(db.prepare('SELECT response_json FROM learn_save_receipts WHERE user_id=? AND lesson_id=? ORDER BY rowid DESC LIMIT 1').get(ME,lesson) as {response_json:string}).response_json;
    const bad=JSON.parse(stored);bad.progress.updated_at='2026-02-31 00:00:00';
    update.run(JSON.stringify(bad),ME,lesson);expect((await history()).status).toBe(422);
    const duplicate=JSON.parse(stored);duplicate.progress.revision--;
    update.run(JSON.stringify(duplicate),ME,lesson);expect((await history()).status).toBe(422);
    update.run('not json',ME,lesson);
    expect((await history()).status).toBe(422);
    update.run('x'.repeat(2049),ME,lesson);
    expect((await history()).status).toBe(422);
    expect(db.prepare('SELECT COUNT(*) n FROM learn_save_receipts WHERE user_id=? AND lesson_id=?').get(ME,lesson)).toEqual({n:22});
  });
  it('does not commit or acknowledge a lesson command when its originating session was revoked during body parsing',async()=>{
    const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
    const route=(await import('../src/routes/learn.js')).default;
    const owner=ME;
    db.prepare("INSERT OR IGNORE INTO profiles(user_id,display_name) VALUES(?,?)").run(owner,'Me');
    const live=createSession(owner),lesson='revoked-lesson';
    const original={owner_id:owner,revision:0,operation_id:randomUUID(),step:1,flawed:0};
    const committed=await route.request('/'+lesson,{method:'POST',headers:{Cookie:SESSION_COOKIE_NAME+'='+live,'Content-Type':'application/json'},body:JSON.stringify(original)});
    expect(committed.status).toBe(200);
    const receipt=await committed.json();
    const writer=new Database(db.name);
    try{
      const saved=writer.prepare('SELECT * FROM learn_save_receipts WHERE user_id=?').all(owner);
      const progress=learn.listProgress(owner);
      for(const body of [original,{owner_id:owner,revision:1,operation_id:randomUUID(),stars:3},{stars:3}]){
        const session=createSession(owner);
        let entered!:()=>void,controller!:ReadableStreamDefaultController<Uint8Array>;
        const ready=new Promise<void>(resolve=>entered=resolve);
        const stream=new ReadableStream<Uint8Array>({start(c){controller=c;},pull(){entered();}},{highWaterMark:0});
        const pending=route.request('/'+lesson,{method:'POST',headers:{Cookie:SESSION_COOKIE_NAME+'='+session,'Content-Type':'application/json'},body:stream,duplex:'half'} as RequestInit&{duplex:'half'});
        await ready;
        writer.prepare('DELETE FROM sessions WHERE token=?').run(session.split('.')[0]);
        controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));controller.close();
        const denied=await pending;
        expect(denied.status).toBe(409);
        expect(await denied.json()).toEqual({error:'session_revoked'});
      }
      expect(learn.listProgress(owner)).toEqual(progress);
      expect(writer.prepare('SELECT * FROM learn_save_receipts WHERE user_id=?').all(owner)).toEqual(saved);
      expect(await (await route.request('/'+lesson,{method:'POST',headers:{Cookie:SESSION_COOKIE_NAME+'='+live,'Content-Type':'application/json'},body:JSON.stringify(original)})).json()).toEqual(receipt);
    }finally{writer.close();}
  });
});
