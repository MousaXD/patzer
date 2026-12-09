import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

const scratch=mkdtempSync(join(tmpdir(),'patzer-daily-receipts-'));
process.env.DB_PATH=join(scratch,'daily.db');
let db:typeof import('../src/db.js')['db'];
let tactics:typeof import('../src/chess/tactics.js');
let router:typeof import('../src/routes/tactics.js')['default'];
let cookie:string,other:string;
beforeAll(async()=>{
  ({db}=await import('../src/db.js'));tactics=await import('../src/chess/tactics.js');router=(await import('../src/routes/tactics.js')).default;
  const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
  db.exec("INSERT INTO users(id,username,password_hash,role) VALUES(1,'daily-a','x','user'),(2,'daily-b','x','user'); INSERT INTO profiles(user_id,display_name) VALUES(1,'A'),(2,'B');");
  cookie=SESSION_COOKIE_NAME+'='+createSession(1);other=SESSION_COOKIE_NAME+'='+createSession(2);
});
afterAll(()=>{db?.close();rmSync(scratch,{recursive:true,force:true});});
const post=(body:unknown,session=cookie)=>router.request('/attempt',{method:'POST',headers:{Cookie:session,'Content-Type':'application/json'},body:JSON.stringify(body)});

describe('durable daily assignment and independent rated/daily receipts',()=>{
  it('computes UTC cutoffs at both offsets and DST transitions',()=>{
    expect(tactics.studyCutoff('2026-12-09','Asia/Dubai')).toBe('2026-12-08 20:00:00');
    expect(tactics.studyCutoff('2026-12-09','America/Los_Angeles')).toBe('2026-12-09 08:00:00');
    expect(tactics.studyCutoff('2026-03-08','America/Los_Angeles')).toBe('2026-03-08 08:00:00');
    expect(tactics.studyCutoff('2026-03-09','America/Los_Angeles')).toBe('2026-03-09 07:00:00');
    expect(tactics.studyCutoff('2026-11-01','America/Los_Angeles')).toBe('2026-11-01 07:00:00');
    expect(tactics.studyCutoff('2026-11-02','America/Los_Angeles')).toBe('2026-11-02 08:00:00');
  });
  it('pins the first study timezone, persists one daily selection and excludes after-midnight rating changes',async()=>{
    const first=await router.request('/daily?timezone=Asia%2FDubai',{headers:{Cookie:cookie}});
    expect(first.status).toBe(200);const selected=await first.json() as {day:string;timezone:string;puzzle:{id:string;moves:string[]}};
    expect(selected.timezone).toBe('Asia/Dubai');expect(selected.day).toBe(tactics.studyDay('Asia/Dubai'));
    // A regular first-rated try in the same local day does not move the daily assignment.
    const regular={id:selected.puzzle.id,solved:true,owner_id:1,operation_id:randomUUID(),played_line:selected.puzzle.moves};
    const rated=await post(regular);expect(rated.status).toBe(200);const receipt=await rated.json();
    expect(receipt).toMatchObject({rated:true,verification:'canonical_line',operation_id:regular.operation_id});
    expect(await (await post(regular)).json()).toEqual(receipt);
    const travelled=await router.request('/daily?timezone=America%2FLos_Angeles',{headers:{Cookie:cookie}});
    expect(await travelled.json()).toMatchObject(selected);
    expect(db.prepare('SELECT COUNT(*) AS n FROM tactics_daily_assignments WHERE user_id=1').get()).toEqual({n:1});
    const daily={id:selected.puzzle.id,solved:false,owner_id:1,operation_id:randomUUID(),daily:selected.day};
    const response=await post(daily);expect(response.status).toBe(200);const done=await response.json();
    expect(done).toMatchObject({rated:false,daily_counted:true,day:selected.day,verification:'self_reported'});
    expect(await (await post(daily)).json()).toEqual(done);
    expect(tactics.dailyDone(1,selected.day)).toEqual({solved:false});
    expect(db.prepare('SELECT solved,daily_on FROM tactics_attempts WHERE user_id=1 AND puzzle_id=?').get(selected.puzzle.id)).toEqual({solved:1,daily_on:null});
    expect((await post({...daily,solved:true})).status).toBe(409);
    expect((await post(daily,other)).status).toBe(409);
    expect(await (await post({...daily,operation_id:randomUUID(),solved:true})).json()).toMatchObject({rated:false,daily_counted:false});
    expect(tactics.dailyDone(1,selected.day)).toEqual({solved:false});
    expect(tactics.dailyStreak(1,selected.day)).toBe(1);
    expect(tactics.dailyStreak(2,selected.day)).toBe(0);
  });
  it('keeps an assigned day on delayed completion, rejects an unassigned or expired day, and rolls back rating on receipt failure',()=>{
    const now=new Date('2026-12-09T19:59:00Z');const day=tactics.studyDay('Asia/Dubai',now);
    tactics.studyTimezone(2,'Asia/Dubai');const p=tactics.dailyPuzzle(2,day,'Asia/Dubai')!;
    const command={id:p.id,solved:true,owner_id:2,operation_id:randomUUID(),daily:day,played_line:p.moves};
    db.exec("CREATE TRIGGER fail_tactics_receipt BEFORE INSERT ON tactics_practice_receipts BEGIN SELECT RAISE(ABORT,'injected receipt failure'); END");
    try{expect(()=>tactics.recordTacticsCommand(2,command,new Date('2026-12-09T20:01:00Z'))).toThrow();}finally{db.exec('DROP TRIGGER fail_tactics_receipt');}
    expect(db.prepare('SELECT COUNT(*) AS n FROM tactics_attempts WHERE user_id=2').get()).toEqual({n:0});
    expect(tactics.dailyDone(2,day)).toBeNull();
    const result=tactics.recordTacticsCommand(2,command,new Date('2026-12-09T20:01:00Z'));
    expect(result).toMatchObject({status:200,body:{day,daily_counted:true,rated:true}});
    expect(tactics.recordTacticsCommand(2,command,new Date('2026-12-14T00:00:00Z'))).toEqual(result);
    expect(tactics.recordTacticsCommand(2,{...command,operation_id:randomUUID()},new Date('2026-12-14T00:00:00Z')).status).toBe(409);
    expect(tactics.recordTacticsCommand(2,{...command,operation_id:randomUUID(),daily:'2026-12-10'},new Date('2026-12-10T12:00:00Z')).status).toBe(409);
  });
});
