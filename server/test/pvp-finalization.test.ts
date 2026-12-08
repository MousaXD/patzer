import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';

const scratch=mkdtempSync(join(tmpdir(),'patzer-pvp-final-'));
process.env.DB_PATH=join(scratch,'fixture.db');
vi.mock('../src/routes/analyze.js',()=>({
  analyzePgn: vi.fn().mockRejectedValue(new Error('synthetic no engine')),
  analyzePgnFull: vi.fn().mockRejectedValue(new Error('synthetic no engine')),
  saveAnalysis:vi.fn(),
}));
const {db}=await import('../src/db.js');
const {attachPlayWebSocket}=await import('../src/ws/play.js');
const {createPvpGamePair}=await import('../src/chess/pvpGames.js');
const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
const games=(await import('../src/routes/games.js')).default;
const server=createServer();
const sockets:WebSocket[]=[];
let port:number;
let cookies:string[];
beforeAll(async()=>{
  db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(1,'a','x','user'),(2,'b','x','user'),(3,'c','x','user'),(4,'d','x','user')").run();
  db.prepare("INSERT INTO profiles(user_id,display_name) VALUES(1,'A'),(2,'B'),(3,'C'),(4,'D')").run();
  cookies=[1,2,3,4].map(id=>SESSION_COOKIE_NAME+'='+encodeURIComponent(createSession(id)));
  attachPlayWebSocket(server);
  await new Promise<void>(res=>server.listen(0,'127.0.0.1',res));
  port=(server.address() as AddressInfo).port;
});
afterAll(async()=>{
  for(const ws of sockets) ws.terminate();
  await new Promise<void>(res=>server.close(()=>res()));
  db.close();rmSync(scratch,{recursive:true,force:true});
});
async function wait(fn:()=>boolean) {
  for(let i=0;i<200;i++){if(fn())return;await new Promise(r=>setTimeout(r,5));}
  throw new Error('timed out');
}
async function connect(id:number,owner:number) {
  const ws=new WebSocket('ws://127.0.0.1:'+port+'/ws/play?game='+id,{headers:{Cookie:cookies[owner-1]}});
  sockets.push(ws);
  const messages:Record<string,unknown>[]=[];
  ws.on('message',r=>messages.push(JSON.parse(r.toString())));
  await once(ws,'open');
  return {ws,messages};
}
const pair=(externalId:string,whiteUserId=1,blackUserId=2)=>createPvpGamePair({externalId,whiteUserId,blackUserId,whiteName:'White',blackName:'Black',timeControl:'rapid'});
const results=(ids:number[])=>db.prepare('SELECT id,result,end_time,user_rating_after FROM games WHERE id IN (?,?) ORDER BY id').all(...ids);
function history(ids:number[]) { return db.prepare('SELECT COUNT(*) n FROM rating_history WHERE game_id IN (?,?)').get(...ids); }

describe('durable PvP finalization',()=>{
  it.each(['second_result','rating_history'])('rolls both results and ratings back on %s failure, retries once',async fault=>{
    const p=pair('final-'+fault), ids=[p.whiteGameId,p.blackGameId];
    const a=await connect(ids[0],1), b=await connect(ids[1],2);
    await wait(()=>a.messages.some(m=>m.type==='pvp_hello')&&b.messages.some(m=>m.type==='pvp_hello'));
    if(fault==='second_result') db.exec(`CREATE TRIGGER fail_final BEFORE UPDATE OF result ON games WHEN OLD.id=${ids[1]} BEGIN SELECT RAISE(ABORT,'injected result'); END`);
    else db.exec(`CREATE TRIGGER fail_final BEFORE INSERT ON rating_history WHEN NEW.game_id=${ids[1]} BEGIN SELECT RAISE(ABORT,'injected rating'); END`);
    try {
      a.ws.send(JSON.stringify({type:'resign'}));
      await wait(()=>a.messages.some(m=>m.type==='error'));
      expect(a.messages.some(m=>m.type==='game_over')).toBe(false);
      expect(b.messages.some(m=>m.type==='game_over')).toBe(false);
      expect(results(ids)).toEqual(ids.map(id=>({id,result:null,end_time:null,user_rating_after:null})));
      expect(history(ids)).toEqual({n:0});
    } finally {db.exec('DROP TRIGGER fail_final');}
    a.ws.send(JSON.stringify({type:'resign'}));
    await wait(()=>a.messages.some(m=>m.type==='game_saved')&&b.messages.some(m=>m.type==='game_saved'));
    expect(results(ids)).toEqual([
      {id:ids[0],result:'loss',end_time:expect.any(String),user_rating_after:expect.any(Number)},
      {id:ids[1],result:'win',end_time:expect.any(String),user_rating_after:expect.any(Number)},
    ]);
    expect(history(ids)).toEqual({n:2});
    a.ws.send(JSON.stringify({type:'resign'}));
    const re=await connect(ids[0],1);
    await wait(()=>re.messages.some(m=>m.type==='pvp_hello'));
    re.ws.send(JSON.stringify({type:'resign'}));
    await new Promise(r=>setTimeout(r,30));
    expect(history(ids)).toEqual({n:2});
    a.ws.close();b.ws.close();re.ws.close();
  });
  it('does not mutate an unrelated same-external-ID pair or another source',async()=>{
    const p=pair('collision'), other=pair('collision',3,4);
    const unrelated=Number(db.prepare("INSERT INTO games(user_id,source,external_id,pgn,user_color) VALUES(1,'imported','collision','','white')").run().lastInsertRowid);
    const a=await connect(p.whiteGameId,1), c=await connect(other.whiteGameId,3);
    await wait(()=>a.messages.some(m=>m.type==='pvp_hello')&&c.messages.some(m=>m.type==='pvp_hello'));
    expect(c.messages.find(m=>m.type==='pvp_hello')?.you).toMatchObject({user_id:3});
    a.ws.send(JSON.stringify({type:'resign'}));
    await wait(()=>a.messages.some(m=>m.type==='game_saved'));
    expect(results([other.whiteGameId,other.blackGameId])).toEqual([other.whiteGameId,other.blackGameId].map(id=>({id,result:null,end_time:null,user_rating_after:null})));
    expect(db.prepare('SELECT result,pgn FROM games WHERE id=?').get(unrelated)).toEqual({result:null,pgn:''});
    expect(c.messages.some(m=>m.type==='game_over')).toBe(false);
    a.ws.close();c.ws.close();
  });

  it('does not acknowledge an uncommitted move and can retry it',async()=>{
    const p=pair('move-fault'), ids=[p.whiteGameId,p.blackGameId];
    const a=await connect(ids[0],1), b=await connect(ids[1],2);
    await wait(()=>a.messages.some(m=>m.type==='pvp_hello')&&b.messages.some(m=>m.type==='pvp_hello'));
    db.exec(`CREATE TRIGGER fail_ply BEFORE UPDATE OF pgn ON games WHEN OLD.id=${ids[1]} BEGIN SELECT RAISE(ABORT,'injected ply'); END`);
    try {
      a.ws.send(JSON.stringify({type:'move',uci:'e2e4'}));
      await wait(()=>a.messages.some(m=>m.type==='error'));
      expect(a.messages.some(m=>m.type==='move_made')).toBe(false);
      expect(b.messages.some(m=>m.type==='move_made')).toBe(false);
      expect(db.prepare('SELECT pgn FROM games WHERE id IN (?,?)').all(...ids)).toEqual([{pgn:''},{pgn:''}]);
    } finally {db.exec('DROP TRIGGER fail_ply');}
    a.ws.send(JSON.stringify({type:'move',uci:'e2e4'}));
    await wait(()=>a.messages.some(m=>m.type==='move_made')&&b.messages.some(m=>m.type==='move_made'));
    expect(db.prepare('SELECT pgn FROM games WHERE id IN (?,?)').all(...ids)).toEqual([{pgn:expect.stringContaining('e4')},{pgn:expect.stringContaining('e4')}]);
    a.ws.close();b.ws.close();
  });
  it('recovers a terminal PGN whose result was not finalized',async()=>{
    const p=pair('terminal'), ids=[p.whiteGameId,p.blackGameId];
    db.prepare('UPDATE games SET pgn=? WHERE id IN (?,?)').run('1. f3 e5 2. g4 Qh4# *',...ids);
    const a=await connect(ids[0],1);
    await wait(()=>a.messages.some(m=>m.type==='game_saved'));
    expect(results(ids)).toEqual([
      {id:ids[0],result:'loss',end_time:expect.any(String),user_rating_after:expect.any(Number)},
      {id:ids[1],result:'win',end_time:expect.any(String),user_rating_after:expect.any(Number)},
    ]);
    expect(history(ids)).toEqual({n:2});
    a.ws.close();
  });
  it('rejects a stale controller after an external PGN ABA write',async()=>{
    const p=pair('aba'), ids=[p.whiteGameId,p.blackGameId];
    const a=await connect(ids[0],1);
    await wait(()=>a.messages.some(m=>m.type==='pvp_hello'));
    db.prepare('UPDATE games SET pgn=? WHERE id IN (?,?)').run('1. d4 *',...ids);
    db.prepare('UPDATE games SET pgn=? WHERE id IN (?,?)').run('',...ids);
    a.ws.send(JSON.stringify({type:'move',uci:'e2e4'}));
    await wait(()=>a.messages.some(m=>m.type==='error'));
    expect(a.messages.find(m=>m.type==='error')?.message).toBe('stale_pvp_state');
    expect(a.messages.some(m=>m.type==='move_made')).toBe(false);
    a.ws.close();
  });
  it('refuses deletion of an unfinished PvP perspective',async()=>{
    const p=pair('protected');
    const response=await games.request('/'+p.whiteGameId,{method:'DELETE',headers:{Cookie:cookies[0],'X-Requested-With':'patzer'}});
    expect(response.status).toBe(409);
    expect(results([p.whiteGameId,p.blackGameId])).toHaveLength(2);
  });
});
