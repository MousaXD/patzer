import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Chess} from 'chess.js';
import Database from 'better-sqlite3';
import {saveFixtureAnalysis} from './fixtures/admittedAnalysis.js';

const dir=mkdtempSync(join(tmpdir(),'patzer-branch-page-'));
process.env.DB_PATH=join(dir,'test.db');
const {db}=await import('../src/db.js');
const router=(await import('../src/routes/openings.js')).default;
const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
let cookies:string[],writer:Database.Database;
const names=new Chess().moves().sort();
const query=(params:Record<string,string>={},owner=1)=>router.request('/tree?'+new URLSearchParams({view:'branch',owner_id:String(owner),...params}),{headers:{Cookie:cookies[owner-1]!}});
beforeAll(()=>{
  db.exec("INSERT INTO users(id,username,password_hash,role) VALUES(1,'owner','x','user'),(2,'other','x','user'); INSERT INTO profiles(user_id,display_name) VALUES(1,'Owner'),(2,'Other')");
  cookies=[1,2].map(id=>SESSION_COOKIE_NAME+'='+createSession(id));
  const insert=db.prepare("INSERT INTO games(id,user_id,source,pgn,result,user_color,eco) VALUES(?,?,'imported',?,?,?,'A00')");
  for(const [i,san] of names.entries()){
    insert.run(i+1,1,'1. '+san+' e5 *',i%3===0?'win':i%3===1?'draw':null,i%2?'black':'white');
  }
  insert.run(100,2,'1. e4 e5 *','loss','white');
  insert.run(101,1,'1. e4 e5 2. e5 *','loss','white');
  saveFixtureAnalysis(db,names.indexOf('e4')+1);
  writer=new Database(db.name);
});
afterAll(()=>{writer?.close();db.close();rmSync(dir,{recursive:true,force:true});});
describe('bounded exact opening branch pages',()=>{
  it('discovers every immediate branch with exact counts and no recursive payload',async()=>{
    const first=await query();expect(first.status).toBe(200);
    const data=await first.json() as any;
    expect(data).toMatchObject({total_games:20,branch:{moves:[],page:0,page_size:8,total_branches:20},root:{played:20,results_known:14,analyzed_games:1}});
    expect(data.root.children).toHaveLength(8);
    const all=[...data.root.children];
    for(const page of [1,2]){
      const response=await query({page:String(page),snapshot:data.branch.snapshot});expect(response.status).toBe(200);
      const next=await response.json() as any;
      expect(next.branch.snapshot).toBe(data.branch.snapshot);all.push(...next.root.children);
    }
    expect(all.map(n=>n.san)).toEqual(names);
    for(const n of all){expect(n).toMatchObject({played:1,branch_count:1,children:[]});}
    const child=await (await query({moves:'e4'})).json();
    expect(child).toMatchObject({total_games:20,branch:{moves:['e4'],total_branches:1},root:{san:'e4',ply:1,played:1,analyzed_games:1,children:[{san:'e5',branch_count:0}]}});
    expect((await query({moves:'e4 e5 Nf3'})).status).toBe(404);
    expect((await query({moves:'e4 e4'})).status).toBe(400);
    expect((await query({page:'1'})).status).toBe(400);
    expect((await query({page:'3',snapshot:data.branch.snapshot})).status).toBe(400);
    expect((await query({owner_id:'2'})).status).toBe(409);
    expect(await (await query({},2)).json()).toMatchObject({total_games:1,root:{played:1,children:[{san:'e4'}]}});
  });
  it('fences an analysis epoch change even when no candidate contributes a measurement',async()=>{
    const id=names.indexOf('a3')+1;
    const original=await (await query()).json() as any;
    try{
      saveFixtureAnalysis(db,id);
      writer.prepare("DELETE FROM analyses WHERE game_id=?").run(id);
      const current=await (await query()).json() as any;
      expect(current.root).toEqual(original.root);
      expect((await query({page:'1',snapshot:original.branch.snapshot})).status).toBe(409);
    }finally{writer.prepare("DELETE FROM analyses WHERE game_id=?").run(id);}
  });
  it('rejects stale or cross-cohort page snapshots and sees independent source/analysis changes',async()=>{
    const original=await (await query()).json() as any;
    const id=names.indexOf('e4')+1;
    try{
      writer.prepare("UPDATE games SET pgn='1. e4 e5 2. e5 *' WHERE id=?").run(id);
      expect((await query({page:'1',snapshot:original.branch.snapshot})).status).toBe(409);
      expect(await (await query()).json()).toMatchObject({total_games:19,root:{analyzed_games:0}});
      writer.prepare("UPDATE games SET pgn='1. e4 e5 *' WHERE id=?").run(id);
      const restored=await (await query()).json() as any;
      expect(restored.total_games).toBe(20);expect(restored.root.analyzed_games).toBe(0);
      expect((await query({page:'1',snapshot:original.branch.snapshot})).status).toBe(409);
      expect((await query({page:'1',snapshot:restored.branch.snapshot,player_color:'white'})).status).toBe(409);
      expect((await query({page:'1',snapshot:restored.branch.snapshot},2)).status).toBe(409);
      saveFixtureAnalysis(db,id);
      expect(await (await query()).json()).toMatchObject({root:{analyzed_games:1}});
    }finally{writer.prepare("UPDATE games SET pgn='1. e4 e5 *' WHERE id=? AND pgn<>'1. e4 e5 *'").run(id);}
  });
});
