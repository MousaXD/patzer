import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveFixtureAnalysis } from './fixtures/admittedAnalysis.js';
const scratch=mkdtempSync(join(tmpdir(),'patzer-aggregate-evidence-'));
process.env.DB_PATH=join(scratch,'test.db');
const {db}=await import('../src/db.js');
const stats=(await import('../src/routes/stats.js')).default;
const players=(await import('../src/routes/players.js')).default;
const achievements=(await import('../src/routes/achievements.js')).default;
const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
let cookie:string;
beforeAll(()=>{
  db.exec("INSERT INTO users(id,username,password_hash,role) VALUES(1,'owner','x','user'),(2,'other','x','user'); INSERT INTO profiles(user_id,display_name) VALUES(1,'Owner'),(2,'Other');");
  cookie=SESSION_COOKIE_NAME+'='+encodeURIComponent(createSession(1));
});
afterAll(()=>{db.close();rmSync(scratch,{recursive:true,force:true});});
const add=(id:number,owner:number,color:string|null,pgn='1. e4 e5 *')=>{
  db.prepare("INSERT INTO games(id,user_id,source,pgn,user_color,result) VALUES(?,?,'imported',?,?,'win')").run(id,owner,pgn,color);
  return saveFixtureAnalysis(db,id);
};
const stat=async()=> {
  const r=await stats.request('/me',{headers:{Cookie:cookie}});
  expect(r.status).toBe(200);return r.json();
};
const profile=async(id:number)=>{const r=await players.request('/'+id,{headers:{Cookie:cookie}});expect(r.status).toBe(200);return (await r.json() as {stats:unknown}).stats;};
const badges=async()=>{
  const r=await achievements.request('/',{headers:{Cookie:cookie}});
  expect(r.status).toBe(200);
  const data=await r.json() as {achievements:{id:string;progress:number;unlocked:boolean}[]};
  return Object.fromEntries(data.achievements.map(a=>[a.id,a]));
};
describe('measured profile and achievement evidence',()=>{
  it('rejects copied stamps, corrupt summaries and unknown actors; retains previously earned unlocks',async()=>{
    add(1,1,'white');add(2,1,null);add(3,2,'black');add(4,1,'black');
    db.prepare('UPDATE analyses SET accuracy_white=92 WHERE game_id=1').run();
    db.prepare('UPDATE analyses SET engine_provenance_json=? WHERE game_id=4').run('null');
    expect(await stat()).toMatchObject({avg_accuracy:null,accuracy_games:0});
    expect(await profile(1)).toMatchObject({avg_accuracy:null});
    let a=await badges();
    expect(a.accurate_player).toMatchObject({progress:0,unlocked:false});
    expect(a.analyst).toMatchObject({progress:1,unlocked:false}); // valid completed analysis, unknown personal side
    saveFixtureAnalysis(db,4);
    expect(await stat()).toMatchObject({avg_accuracy:100,accuracy_games:1});
    expect(await profile(1)).toMatchObject({avg_accuracy:100});
    expect(await profile(2)).toMatchObject({avg_accuracy:100});
    a=await badges();
    expect(a.accurate_player).toMatchObject({progress:1,unlocked:true});
    db.prepare("UPDATE games SET pgn='1. d4 d5 *' WHERE id=4").run();
    db.prepare("UPDATE games SET pgn='1. e4 e5 *' WHERE id=4").run();
    expect(await stat()).toMatchObject({avg_accuracy:null,accuracy_games:0});
    expect(await profile(1)).toMatchObject({avg_accuracy:null});
    expect((await badges()).accurate_player).toMatchObject({unlocked:true});
  });
  it('does not treat all-book or missing-score records as measured accuracy',async()=>{
    add(5,1,'white');
    saveFixtureAnalysis(db,5,{book:[1,2]});
    add(6,1,'black');
    const moves=JSON.parse((db.prepare('SELECT moves_json FROM analyses WHERE game_id=6').get() as {moves_json:string}).moves_json);
    for(const m of moves){m.eval_before_cp=null;m.eval_after_cp=null;}
    db.prepare('UPDATE analyses SET moves_json=? WHERE game_id=6').run(JSON.stringify(moves));
    expect(await stat()).toMatchObject({avg_accuracy:null,accuracy_games:0});
    expect(await profile(1)).toMatchObject({avg_accuracy:null});
  });
  it('reports saved and recognized-result populations separately, preserving the legacy non-null total',async()=>{
    const before=await stat() as {total:number;saved_total:number;results_known:number;other_results:number};
    db.prepare("INSERT INTO games(user_id,source,pgn,result,user_color) VALUES(1,'imported','1. e4 e5 *',NULL,'white'),(1,'imported','1. d4 d5 *','unknown','white'),(2,'imported','1. c4 e5 *',NULL,'white')").run();
    expect(await stat()).toMatchObject({total:before.total+1,saved_total:before.saved_total+2,results_known:before.results_known,other_results:before.other_results+2});
  });
});
