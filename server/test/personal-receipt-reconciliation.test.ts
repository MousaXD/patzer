import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {saveFixtureAnalysis} from './fixtures/admittedAnalysis.js';

const scratch=mkdtempSync(join(tmpdir(),'patzer-personal-receipts-'));
process.env.DB_PATH=join(scratch,'test.db');
let db:typeof import('../src/db.js')['db'];
let route:typeof import('../src/routes/train.js')['default'];
let cookie:string,otherCookie:string,otherDevice:string,created:string;
const path=(extra:Record<string,string>={})=>'/receipts?'+new URLSearchParams({owner_id:'1',account_created_at:created,...extra});
const read=(url:string,session=cookie)=>route.request(url,{headers:{Cookie:session}});
const post=(body:unknown,incarnation=created)=>route.request('/attempt',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json','X-Patzer-Account-Created-At':incarnation},body:JSON.stringify(body)});
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const snapshot=()=>({attempts:db.prepare('SELECT * FROM puzzle_attempts ORDER BY id').all(),events:db.prepare('SELECT * FROM personal_practice_events ORDER BY id').all()});
beforeAll(async()=>{
  ({db}=await import('../src/db.js'));
  route=(await import('../src/routes/train.js')).default;
  const sessions=await import('../src/auth/sessions.js');
  db.exec("INSERT INTO users(id,username,password_hash,role) VALUES(1,'receipt-owner','x','user'),(2,'receipt-other','x','user'); INSERT INTO profiles(user_id,display_name) VALUES(1,'Owner'),(2,'Other'); INSERT INTO games(id,user_id,source,pgn,result,user_color) VALUES(1,1,'imported','1. d4 d5 *','loss','white');");
  saveFixtureAnalysis(db,1,{scores:[600,0,0],best:{1:'e4'}});
  created=(db.prepare('SELECT created_at FROM users WHERE id=1').get() as {created_at:string}).created_at;
  const session=(owner:number)=>sessions.SESSION_COOKIE_NAME+'='+sessions.createSession(owner);
  cookie=session(1);otherDevice=session(1);otherCookie=session(2);
});
afterAll(()=>{db?.close();rmSync(scratch,{recursive:true,force:true});});

describe('personal practice read-only committed receipts',()=>{
  it('confirms the exact already committed operation across sessions and never awards new credit',async()=>{
    const today=new Date().toISOString().slice(0,10);
    const {puzzle}=await (await read('/next?today='+today)).json() as {puzzle:{game_id:number;ply:number;source_revision:number;analysis_generation:number;analysis_epoch:number;evidence_digest?:string;study_day?:string;study_offer?:string}};
    const command={game_id:puzzle.game_id,ply:puzzle.ply,source_revision:puzzle.source_revision,analysis_generation:puzzle.analysis_generation,analysis_epoch:puzzle.analysis_epoch,evidence_digest:puzzle.evidence_digest,
      solved:true,attempted_uci:'e2e4',today,study_day:puzzle.study_day,study_offer:puzzle.study_offer,owner_id:1,operation_id:randomUUID(),played_line:['e2e4']};
    const missing=await read(path({operation_id:command.operation_id,request_hash:hash(command)}));
    expect(missing.status).toBe(404);expect(await missing.json()).toEqual({state:'not_found'});
    const first=await post(command);expect(first.status).toBe(200);expect(await first.json()).toMatchObject({operation_id:command.operation_id,verification:'canonical_line',counted:true});
    const before=snapshot();
    const confirmed=await read(path({operation_id:command.operation_id,request_hash:hash(command)}),otherDevice);
    expect(confirmed.status).toBe(200);expect(confirmed.headers.get('cache-control')).toBe('private, no-store');
    const expected={operation_id:command.operation_id,game_id:1,ply:1,study_day:command.study_day??today,reported_solved:true,verification:'canonical_line',counted:true,done:true};
    expect(await confirmed.json()).toMatchObject({state:'confirmed',receipt:expected});
    const mismatch=await read(path({operation_id:command.operation_id,request_hash:hash({...command,solved:false})}));
    expect(mismatch.status).toBe(409);expect(await mismatch.json()).toEqual({state:'payload_mismatch'});
    const history=await read(path(),otherDevice);expect(history.status).toBe(200);
    const data=await history.json();expect(data).toMatchObject({receipts:[expected],limit:20});
    for(const field of ['request_hash','played_line','fen','solution_uci','first_failure','alternative_receipt'])expect(JSON.stringify(data)).not.toContain(field);
    expect(snapshot()).toEqual(before);
    expect((await read(path(),otherCookie)).status).toBe(409);
    expect((await read(path({account_created_at:'old-incarnation'}))).status).toBe(409);
    expect((await read(path({operation_id:command.operation_id}))).status).toBe(400);
    expect((await read(path(),'' )).status).toBe(401);
    expect((await post(command,'old-incarnation')).status).toBe(409);
    expect((await post(command)).status).toBe(200);
    const exact=path({operation_id:command.operation_id,request_hash:hash(command)});
    for(const damaged of ['{','x'.repeat(2048),JSON.stringify({kind:'move',step:0,prefix:[],private_text:'secret fixture'})]){
      db.prepare('UPDATE personal_practice_events SET first_failure_json=? WHERE operation_id=?').run(damaged,command.operation_id);
      const corrupted=snapshot();
      expect((await read(exact)).status).toBe(422);
      expect((await post(command)).status).toBe(422);
      expect(await (await read(path())).json()).toEqual({receipts:[],limit:20});
      expect(snapshot()).toEqual(corrupted);
    }
    db.prepare('UPDATE personal_practice_events SET first_failure_json=NULL WHERE operation_id=?').run(command.operation_id);
    expect(snapshot()).toEqual(before);
    expect((await post(command)).status).toBe(200);
  });
});
