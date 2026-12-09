import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

// Only a throwaway fixture database. No production users, ratings or sessions.
const scratch=mkdtempSync(join(tmpdir(),'patzer-tactics-reconciliation-'));
process.env.DB_PATH=join(scratch,'tactics.db');
let db:typeof import('../src/db.js')['db'];
let tactics:typeof import('../src/chess/tactics.js');
let route:typeof import('../src/routes/tactics.js')['default'];
let cookie:string,foreignCookie:string,created:string,foreignCreated:string;
const cookieHeader=(session=cookie)=>({Cookie:session});
const path=(owner:number,incarnation:string,extra:Record<string,string>={})=>'/receipts?'+new URLSearchParams({
  owner_id:String(owner),account_created_at:incarnation,...extra,
});
const read=(url:string,session=cookie)=>route.request(url,{headers:cookieHeader(session)});
const post=(body:unknown,session=cookie,incarnation=created)=>route.request('/attempt',{
  method:'POST',headers:{...cookieHeader(session),'Content-Type':'application/json','X-Patzer-Account-Created-At':incarnation},body:JSON.stringify(body),
});
const hash=(body:unknown)=>createHash('sha256').update(JSON.stringify(body)).digest('hex');
const ledger=()=>db.prepare('SELECT user_id,operation_id,request_hash,result_json FROM tactics_practice_receipts ORDER BY rowid').all();
const credit=()=>({
  attempts:db.prepare('SELECT user_id,puzzle_id,solved,rating_before,rating_after,daily_on FROM tactics_attempts ORDER BY user_id,puzzle_id').all(),
  ratings:db.prepare('SELECT user_id,rating,rd,best FROM tactics_ratings ORDER BY user_id').all(),
  daily:db.prepare('SELECT user_id,day,puzzle_id,solved FROM tactics_daily_completions ORDER BY user_id,day').all(),
  recall:db.prepare('SELECT user_id,puzzle_id,solved,recall_stage,due_on FROM tactics_recall ORDER BY user_id,puzzle_id').all(),
  receipts:ledger(),
});

beforeAll(async()=>{
  ({db}=await import('../src/db.js'));
  tactics=await import('../src/chess/tactics.js');
  route=(await import('../src/routes/tactics.js')).default;
  const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
  db.exec("INSERT INTO users(id,username,password_hash,role,created_at) VALUES(1,'receipt-one','x','user','2026-12-01 11:30:00'),(2,'receipt-two','x','user','2026-12-02 12:30:00'); INSERT INTO profiles(user_id,display_name) VALUES(1,'One'),(2,'Two');");
  cookie=SESSION_COOKIE_NAME+'='+createSession(1);
  foreignCookie=SESSION_COOKIE_NAME+'='+createSession(2);
  created=(db.prepare('SELECT created_at FROM users WHERE id=1').get() as {created_at:string}).created_at;
  foreignCreated=(db.prepare('SELECT created_at FROM users WHERE id=2').get() as {created_at:string}).created_at;
});
afterAll(()=>{db?.close();rmSync(scratch,{recursive:true,force:true});});

describe('read-only owner-scoped tactic receipt reconciliation',()=>{
  it('does not invent historical receipts for unsent operations, old tactics rows or another account',async()=>{
    // Legacy attempts have no idempotent operation IDs and cannot be
    // recovered as if they had a signed v2 receipt.
    const legacy=tactics.recordAttempt(1,tactics.allPuzzles()[2]!.id,false);
    expect(legacy?.rated).toBe(true);
    const unknown=randomUUID(),before=credit();
    const missing=await read(path(1,created,{operation_id:unknown,request_hash:'a'.repeat(64)}));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({state:'not_found'});
    expect(missing.headers.get('Cache-Control')).toBe('private, no-store');
    const empty=await read(path(1,created));expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({receipts:[],limit:20});
    expect(credit()).toEqual(before);
    expect((await read(path(1,created),foreignCookie)).status).toBe(409);
    expect((await read(path(2,foreignCreated),cookie)).status).toBe(409);
    expect((await read(path(1,foreignCreated))).status).toBe(409); // recycled owner ID
    expect((await read(path(1,created),'' )).status).toBe(401);
    expect((await read(path(1,created,{operation_id:unknown}))).status).toBe(400);
    expect((await read(path(1,created,{request_hash:'a'.repeat(64)}))).status).toBe(400);
    expect((await read(path(1,created,{operation_id:'invalid',request_hash:'a'.repeat(64)}))).status).toBe(400);
    expect((await read(path(1,created,{operation_id:unknown,request_hash:'not-a-hash'}))).status).toBe(400);
    expect(credit()).toEqual(before);
  });

  it('reconciles an exact committed first-rated attempt without re-rating or leaking its move line',async()=>{
    const puzzle=tactics.allPuzzles()[0]!;
    const body={id:puzzle.id,solved:true,owner_id:1,operation_id:randomUUID(),played_line:puzzle.moves};
    const saved=await post(body);expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({rated:true,verification:'canonical_line',operation_id:body.operation_id});
    const commandAsServerHashes={id:body.id,solved:body.solved,played_line:body.played_line,owner_id:1,operation_id:body.operation_id};
    const originalHash=hash(commandAsServerHashes);
    const before=credit();
    const matched=await read(path(1,created,{operation_id:body.operation_id,request_hash:originalHash}));
    expect(matched.status).toBe(200);
    expect(await matched.json()).toMatchObject({state:'confirmed',receipt:{operation_id:body.operation_id,
      puzzle_id:puzzle.id,mode:'regular',study_day:null,reported_solved:true,verification:'canonical_line',rated:true,daily_counted:null,recall_counted:null}});
    const mismatch=await read(path(1,created,{operation_id:body.operation_id,request_hash:'b'.repeat(64)}));
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toEqual({state:'payload_mismatch'});
    const list=await (await read(path(1,created))).json() as {receipts:unknown[];limit:number};
    expect(list.receipts).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain('request_hash');
    expect(JSON.stringify(list)).not.toContain('played_line');
    expect(JSON.stringify(list)).not.toContain(puzzle.fen);
    expect(credit()).toEqual(before);
    expect(((await (await read(path(2,foreignCreated),foreignCookie)).json()) as {receipts:unknown[]}).receipts).toEqual([]);
    expect((await post(body,cookie,'old-incarnation')).status).toBe(409);
    const original=(db.prepare('SELECT result_json FROM tactics_practice_receipts WHERE operation_id=?').get(body.operation_id) as {result_json:string}).result_json;
    for(const damaged of ['{','x'.repeat(4096),JSON.stringify({...JSON.parse(original),private_text:'secret fixture'}),JSON.stringify({...JSON.parse(original),verification:'self_reported'})]){
      db.prepare('UPDATE tactics_practice_receipts SET result_json=? WHERE operation_id=?').run(damaged,body.operation_id);
      const corrupted=credit();
      expect((await read(path(1,created,{operation_id:body.operation_id,request_hash:originalHash}))).status).toBe(422);
      expect((await post(body)).status).toBe(422);
      expect(await (await read(path(1,created))).json()).toEqual({receipts:[],limit:20});
      expect(credit()).toEqual(corrupted);
    }
    db.prepare('UPDATE tactics_practice_receipts SET result_json=? WHERE operation_id=?').run(original,body.operation_id);
    expect((await post(body)).status).toBe(200);
    expect(credit()).toEqual(before);
    // Same numeric ID with another incarnation must not read prior receipts.
    expect((await read(path(1,'2026-12-08 00:00:00',{operation_id:body.operation_id,request_hash:originalHash}))).status).toBe(409);
  });

  it('reports a committed daily result on its original day without new daily/streak credit',async()=>{
    const offer=await (await route.request('/daily?timezone=Asia%2FDubai',{headers:cookieHeader()})).json() as {day:string;puzzle:{id:string;moves:string[]}};
    const body={id:offer.puzzle.id,solved:false,daily:offer.day,owner_id:1,operation_id:randomUUID()};
    const first=await post(body);expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({operation_id:body.operation_id,day:offer.day,daily_counted:true});
    const before=credit();
    const digest=hash({id:body.id,solved:body.solved,daily:body.daily,owner_id:1,operation_id:body.operation_id});
    expect(await (await read(path(1,created,{operation_id:body.operation_id,request_hash:digest}))).json())
      .toMatchObject({state:'confirmed',receipt:{mode:'daily',study_day:offer.day,reported_solved:false,daily_counted:true}});
    const listed=await (await read(path(1,created))).json() as {receipts:{mode:string;study_day:string}[]};
    expect(listed.receipts[0]).toMatchObject({mode:'daily',study_day:offer.day});
    expect(credit()).toEqual(before);
  });

  it('shows committed recall as an un-rated historical result without returning signed offers',async()=>{
    const now=new Date('2026-12-09T19:59:00Z');
    const {changeStudyCalendar}=await import('../src/chess/studyCalendar.js');
    const calendar=changeStudyCalendar(2,{owner_id:2,timezone:'Asia/Dubai',revision:0,recall_enabled:true,operation_id:randomUUID()},now);
    expect(calendar.status).toBe(200);
    const p=tactics.allPuzzles()[0]!;
    expect(tactics.recordAttempt(2,p.id,false)).toMatchObject({rated:true});
    db.prepare("UPDATE tactics_attempts SET created_at='2026-12-08 10:00:00' WHERE user_id=2 AND puzzle_id=?").run(p.id);
    const offered=tactics.nextRecallPuzzle(2,null,new Set(),now);
    expect(offered.puzzle?.id).toBe(p.id);
    const command={id:p.id,solved:true,owner_id:2,operation_id:randomUUID(),played_line:p.moves,recall:offered.recall!};
    expect(tactics.recordTacticsCommand(2,command,new Date('2026-12-09T20:01:00Z'))).toMatchObject({status:200,body:{rated:false,recall_counted:true}});
    const before=credit();
    const recent=await (await read(path(2,foreignCreated),foreignCookie)).json() as {receipts:{operation_id:string;mode:string;study_day:string;reported_solved:boolean;recall_counted:boolean;rated:boolean}[]};
    expect(recent.receipts).toMatchObject([{operation_id:command.operation_id,mode:'recall',study_day:command.recall.day,reported_solved:true,recall_counted:true,rated:false}]);
    expect(JSON.stringify(recent)).not.toContain(command.recall.offer);
    expect(JSON.stringify(recent)).not.toContain(command.recall.digest);
    expect(JSON.stringify(recent)).not.toContain(p.fen);
    expect(credit()).toEqual(before);
    expect(((await (await read(path(1,created))).json()) as {receipts:{operation_id:string}[]}).receipts.some(r=>r.operation_id===command.operation_id)).toBe(false);
  });
});
