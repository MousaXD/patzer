import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {saveFixtureAnalysis} from './fixtures/admittedAnalysis.js';

const scratch=mkdtempSync(join(tmpdir(),'patzer-practice-events-'));
process.env.DB_PATH=join(scratch,'practice.db');
let db:typeof import('../src/db.js')['db'];
let train:typeof import('../src/routes/train.js')['default'];
let cookie:string,other:string;
const today=new Date().toISOString().slice(0,10);
const yesterday=new Date(Date.now()-86400000).toISOString().slice(0,10);
function stamp(){return db.prepare('SELECT g.source_revision,a.analysis_generation,g.analysis_epoch FROM games g JOIN analyses a ON a.game_id=g.id WHERE g.id=1').get() as {source_revision:number;analysis_generation:number;analysis_epoch:number};}
function command(extra:Record<string,unknown>={}){return {owner_id:1,game_id:1,ply:3,...stamp(),today,operation_id:randomUUID(),solved:true,attempted_uci:'e2e4',played_line:['e2e4'],...extra};}
function post(body:unknown,session=cookie){return train.request('/attempt',{method:'POST',headers:{Cookie:session,'Content-Type':'application/json'},body:JSON.stringify(body)});}
function count(){return (db.prepare('SELECT COUNT(*) AS n FROM personal_practice_events WHERE counted=1').get() as {n:number}).n;}
beforeAll(async()=>{
  ({db}=await import('../src/db.js'));train=(await import('../src/routes/train.js')).default;
  const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
  db.exec("INSERT INTO users(id,username,password_hash,role) VALUES(1,'a','x','user'),(2,'b','x','user'); INSERT INTO profiles(user_id,display_name) VALUES(1,'A'),(2,'B'); INSERT INTO games(id,user_id,source,pgn,result,user_color) VALUES(1,1,'imported','1. f3 e5 2. g4 0-1','loss','white');");
  cookie=SESSION_COOKIE_NAME+'='+createSession(1);other=SESSION_COOKIE_NAME+'='+createSession(2);
  saveFixtureAnalysis(db,1,{scores:[0,0,0,-700],best:{3:'e4'}});
});
afterAll(()=>{db?.close();rmSync(scratch,{recursive:true,force:true});});

describe('retained personal practice observations',()=>{
  it('retains failure, validates a canonical submission, and replays a receipt without new credit',async()=>{
    const failed=command({today:yesterday,solved:false,attempted_uci:'g2g4',played_line:undefined});
    expect(await (await post(failed)).json()).toMatchObject({counted:true,done:false,verification:'self_reported'});
    const success=command();
    const first=await post(success);expect(first.status).toBe(200);
    const ack=await first.json();expect(ack).toMatchObject({counted:true,done:true,verification:'canonical_line',operation_id:success.operation_id});
    expect(await (await post(success)).json()).toEqual(ack);
    expect(count()).toBe(2);
    expect((await post({...success,attempted_uci:'d2d4'})).status).toBe(409);
    expect((await post(command({played_line:['d2d4']}))).status).toBe(400);
    expect((await post(command({today:yesterday}))).status).toBe(409);
    expect((await post(success,other)).status).toBe(409);
    const stats=await train.request('/stats',{headers:{Cookie:cookie}});
    expect(await stats.json()).toMatchObject({practice_events:{total:2,solved:1,canonical:1,self_reported:1}});
    const foreign=await train.request('/stats',{headers:{Cookie:other}});
    expect(await foreign.json()).toMatchObject({practice_events:{total:0,solved:0,canonical:0,self_reported:0}});
  });
  it('keeps fixed-window learning credit through changed solution, rollback and identity restoration',async()=>{
    const {computeProgress}=await import('../src/chess/goals.js');
    const goal={id:1,user_id:1,kind:'puzzles_solve',title:'test',description:'test',target:5,metadata:null,status:'active' as const,created_at:'2000-01-01',completes_at:'2100-01-01',completed_at:null};
    expect(computeProgress(db,1,goal)).toBe(1);
    const stale=command();
    saveFixtureAnalysis(db,1,{scores:[0,0,0,-700],best:{3:'d4'}});
    expect((await post(stale)).status).toBe(409);
    const changed=command({solved:false,played_line:undefined,attempted_uci:'g2g4'});
    db.exec("CREATE TRIGGER fail_practice_event BEFORE INSERT ON personal_practice_events BEGIN SELECT RAISE(ABORT,'injected event failure'); END");
    try {expect((await post(changed)).status).toBe(500);}
    finally{db.exec('DROP TRIGGER fail_practice_event');}
    expect(db.prepare('SELECT solution_uci,solved FROM puzzle_attempts WHERE game_id=1').get()).toEqual({solution_uci:'e2e4',solved:1});
    expect(await (await post(changed)).json()).toMatchObject({counted:true,done:false});
    expect(computeProgress(db,1,goal)).toBe(1);
    saveFixtureAnalysis(db,1,{scores:[0,0,0,-700],best:{3:'e4'}});
    expect(await (await post(command())).json()).toMatchObject({counted:true,done:true});
    expect(count()).toBe(4);expect(computeProgress(db,1,goal)).toBe(1);
    expect(db.prepare('SELECT solution_uci,solved FROM puzzle_attempts WHERE game_id=1').get()).toEqual({solution_uci:'e2e4',solved:1});
  });
  it('archives a displaced legacy row without manufacturing a verified event or losing its historical goal credit',async()=>{
    const {computeProgress}=await import('../src/chess/goals.js');
    db.prepare("UPDATE puzzle_attempts SET solution_uci='d2d4', solved=1, created_at='2026-01-01 12:00:00',last_day='2026-01-01',due_on=NULL WHERE game_id=1").run();
    const old=db.prepare('SELECT * FROM puzzle_attempts WHERE game_id=1').get() as {id:number;created_at:string;fen:string};
    const goal={id:1,user_id:1,kind:'puzzles_solve',title:'test',description:'test',target:5,metadata:null,status:'active' as const,created_at:'2026-01-01',completes_at:'2026-01-02',completed_at:null};
    expect(computeProgress(db,1,goal)).toBe(1);
    expect(await (await post(command())).json()).toMatchObject({counted:true,done:true});
    expect(db.prepare('SELECT original_attempt_id,created_at,fen,solution_uci,solved FROM personal_practice_legacy_snapshots WHERE created_at=?').get(old.created_at)).toEqual({original_attempt_id:old.id,created_at:old.created_at,fen:old.fen,solution_uci:'d2d4',solved:1});
    expect(computeProgress(db,1,goal)).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM personal_practice_events WHERE created_at=?').get(old.created_at)).toEqual({n:0});
  });
});
