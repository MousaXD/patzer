// This code is piped into newly created, network-isolated fixture containers.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync,readFileSync,unlinkSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
const phase=process.argv[2],path='/app/data/.marathon-upgrade-fixture.json';
assert(['old','upgraded','restarted'].includes(phase));
assert.equal(process.env.DB_PATH,'/app/data/chess.db');
assert.equal(process.env.UPDATE_CHECK,'0');
assert(process.getuid()>0);
const request=(url,options={})=>fetch('http://127.0.0.1:8800'+url,{...options,redirect:'manual',signal:AbortSignal.timeout(5000)});
let health;
for(let i=0;i<60;i++){
  try{const r=await request('/api/health');if(r.ok){health=await r.json();break;}}catch{}
  await delay(500);
}
assert(health?.ok,'fixture not ready');
const headers={'Content-Type':'application/json','X-Requested-With':'patzer'};
const meta=await request('/api/meta');assert.equal(meta.status,200);
const version=(await meta.json()).version;
let fixture;
if(phase==='old'){
  assert.equal(version,'7.19.0');
  assert.equal((await (await request('/api/setup/status')).json()).setup_required,true);
  const id=randomUUID(),username='upgrade-'+id.slice(0,8),password='fixture-'+id;
  const setup=await request('/api/setup/init',{method:'POST',headers,body:JSON.stringify({username,password,display_name:'Upgrade fixture',language:'en'})});
  assert.equal(setup.status,200);
  const cookie=setup.headers.getSetCookie().find(c=>c.startsWith('chess_session=')).split(';')[0];
  const me=(await (await request('/api/auth/me',{headers:{Cookie:cookie}})).json()).user;
  assert.equal(me.username,username);
  const db=new Database(process.env.DB_PATH);
  try{
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='patzer_schema_migrations'").get().n,0);
    const pgn='1. e4 e5 2. Nf3 Nc6 1-0',note='synthetic preserved private note';
    const game=Number(db.prepare("INSERT INTO games(user_id,source,pgn,result,user_color,notes) VALUES(?,'imported',?,'win','white',?)").run(me.id,pgn,note).lastInsertRowid);
    db.prepare("INSERT INTO learn_progress(user_id,lesson_id,step,flawed,stars,completed_at) VALUES(?,'fixture-legacy',3,1,2,datetime('now'))").run(me.id);
    db.prepare("INSERT INTO tactics_attempts(user_id,puzzle_id,solved,rating_before,rating_after,daily_on) VALUES(?,'l2IPm',1,1200,1210,'2026-11-01')").run(me.id);
    fixture={username,password,cookie,userId:me.id,incarnation:me.created_at,game,pgn,note,lesson:db.prepare('SELECT * FROM learn_progress WHERE user_id=?').get(me.id),tactic:db.prepare('SELECT * FROM tactics_attempts WHERE user_id=?').get(me.id)};
    writeFileSync(path,JSON.stringify(fixture),{flag:'wx',mode:0o600});
  }finally{db.close();}
  console.log(JSON.stringify({phase,status:'PASS',version,legacy_schema:true,real_setup:true,seeded_game_lesson_tactic:true}));
}else{
  fixture=JSON.parse(readFileSync(path,'utf8'));
  assert.equal(health.schema_revision,1);
  const me=(await (await request('/api/auth/me',{headers:{Cookie:fixture.cookie}})).json()).user;
  assert.equal(me.id,fixture.userId);assert.equal(me.created_at,fixture.incarnation);
  const game=await request('/api/games/'+fixture.game,{headers:{Cookie:fixture.cookie}});
  assert.equal(game.status,200);
  const body=await game.json();assert.equal(body.game.pgn,fixture.pgn);assert.equal(body.game.notes,fixture.note);
  assert.equal(body.analysis,null);
  const db=new Database(process.env.DB_PATH,{readonly:true});
  try{
    assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
    assert.deepEqual(db.pragma('foreign_key_check'),[]);
    assert.equal(db.prepare('SELECT MAX(revision) revision FROM patzer_schema_migrations').get().revision,1);
    const {revision,...lesson}=db.prepare('SELECT * FROM learn_progress WHERE user_id=? AND lesson_id=?').get(fixture.userId,'fixture-legacy');
    assert.equal(revision,0);assert.deepEqual(lesson,fixture.lesson);
    assert.deepEqual(db.prepare('SELECT * FROM tactics_attempts WHERE user_id=?').get(fixture.userId),fixture.tactic);
    for(const table of ['personal_practice_events','tactics_practice_receipts','learn_save_receipts','opening_save_receipts'])
      assert.equal(db.prepare('SELECT COUNT(*) n FROM '+table).get().n,0,'migration invented receipt '+table);
  }finally{db.close();}
  const login=await request('/api/auth/login',{method:'POST',headers,body:JSON.stringify({username:fixture.username,password:fixture.password})});
  assert.equal(login.status,200);
  const {databaseSnapshot}=await import('/app/scripts/database-snapshot.mjs');
  const backup='/app/data/.marathon-upgrade-backup.db',restore='/app/data/.marathon-upgrade-restored.db';
  try{
    assert((await databaseSnapshot('backup',process.env.DB_PATH,backup)).verified);
    assert((await databaseSnapshot('restore',backup,restore)).verified);
    const d=new Database(restore,{readonly:true});
    try{
      assert.equal(d.prepare('SELECT COUNT(*) n FROM sessions').get().n,0);
      assert.equal(d.prepare('SELECT notes FROM games WHERE id=?').get(fixture.game).notes,fixture.note);
      assert.deepEqual(d.pragma('foreign_key_check'),[]);
    }finally{d.close();}
    assert.equal((await request('/api/auth/me',{headers:{Cookie:fixture.cookie}})).status,200);
  }finally{for(const p of [backup,restore])try{unlinkSync(p);}catch(e){if(e.code!=='ENOENT')throw e;}}
  console.log(JSON.stringify({phase,status:'PASS',version,legacy_rows_preserved:true,original_session:true,fresh_login:true,no_fabricated_receipts:true,snapshot_restore_revokes_sessions:true,integrity:true}));
  if(phase==='restarted')unlinkSync(path);
}
