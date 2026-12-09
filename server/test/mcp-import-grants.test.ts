import { afterAll,beforeAll,beforeEach,describe,expect,it,vi } from 'vitest';
import { Hono } from 'hono';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {acquireProviderImport,captureImportLink,releaseProviderImport} from '../src/chess/providerImportJobs.js';
const dir=mkdtempSync(join(tmpdir(),'patzer-import-grants-'));
Object.assign(process.env,{DB_PATH:join(dir,'test.db'),HOST:'127.0.0.1',TRUST_PROXY:'false',PUBLIC_BASE_URL:'',
 PATZER_LOCAL_MCP_GRANTS:'true',PATZER_LOCAL_MCP_IMPORTS:'true',PATZER_LOCAL_MCP_LEGACY:'true'});
let db:typeof import('../src/db.js')['db'],writer:Database.Database,app:Hono,owner:string,other:string;
let fetchMock:ReturnType<typeof vi.fn<typeof fetch>>;
const base='http://127.0.0.1:8800';
const env={incoming:{socket:{remoteAddress:'127.0.0.1',remoteFamily:'IPv4'}}};
const pgn='[Result "1-0"]\n\n1. e4 e5 1-0';
const chessGame={url:'https://www.chess.com/game/live/123',rules:'chess',pgn,end_time:1700000000,
 white:{username:'public_a',result:'win',rating:1200},black:{username:'opponent',result:'resigned',rating:1200},time_class:'blitz',time_control:'180',rated:true};
const lichessGame={id:'abc12345',variant:'standard',status:'resign',winner:'white',createdAt:1700000000000,lastMoveAt:1700000001000,
 pgn,players:{white:{user:{id:'lich_a',name:'Lich_A'}},black:{user:{id:'other',name:'Other'}}},clock:{initial:180,increment:0}};
const json=(body:unknown)=>new Response(JSON.stringify(body),{headers:{'Content-Type':'application/json'}});
const archive='https://api.chess.com/pub/player/public_a/games/2023/11';
function provider(url:string) {
 if(url===archive) return json({games:[chessGame,{...chessGame,url:'https://www.chess.com/game/live/124',pgn:'1. e4 *'},{...chessGame,url:'https://www.chess.com/game/live/125',white:{...chessGame.white,result:'unknown'}}]});
 if(url.endsWith('/games/archives')) return json({archives:[archive]});
 if(url==='https://api.chess.com/pub/player/public_a') return json({username:'public_a'});
 if(url.startsWith('https://lichess.org/api/games/user/lich_a?')) return new Response(JSON.stringify(lichessGame)+'\n');
 throw Error('unexpected public URL');
}
async function req(path:string,method='GET',headers:Record<string,string>={},body?:unknown) {
 const text=body===undefined?undefined:JSON.stringify(body);
 return app.request(base+path,{method,headers:{Host:'127.0.0.1:8800','X-Requested-With':'patzer',...headers,
 ...(text===undefined?{}:{'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(text))})},body:text},env);
}
const issue=(provider:'chesscom'|'lichess'='chesscom',extra:Record<string,unknown>={})=>req('/api/mcp-grants','POST',{Cookie:owner},
 {scope:'local_public_imports',provider,confirm_imports:true,expires_in:3600,...extra});
async function grant(provider:'chesscom'|'lichess'='chesscom') {
 const response=await issue(provider);expect(response.status).toBe(201);return await response.json() as {grant:string;id:number;revoke_path:string};
}
const auth=(g:{grant:string})=>({Authorization:'Bearer '+g.grant});
const importBody={username:'public_a',limit:20,confirm_import:true};
const count=()=> (db.prepare('SELECT count(*) AS n FROM games').get() as {n:number}).n;
beforeAll(async()=>{
 ({db}=await import('../src/db.js'));
 writer=new Database(process.env.DB_PATH!);
 writer.pragma('foreign_keys=ON');
 const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
 const {grantRouteBoundary}=await import('../src/auth/middleware.js');
 app=new Hono();app.use('*',grantRouteBoundary);app.use('*',(await import('../src/mcp/legacyPolicy.js')).legacyMcpBoundary);
 app.route('/api/mcp-grants',(await import('../src/routes/mcpGrants.js')).default);
 app.route('/api/games',(await import('../src/routes/games.js')).default);
 app.route('/api/mcp-read',(await import('../src/routes/mcpReads.js')).default);
 app.post('/api/analyze',c=>c.json({unexpected:true}));
 db.exec("INSERT INTO users(id,username,password_hash,role) VALUES(1,'owner','x','admin'),(2,'other','x','user'); INSERT INTO profiles(user_id,display_name,chesscom_username,lichess_username) VALUES(1,'Owner','public_a','lich_a'),(2,'Other','public_b','lich_b')");
 owner=SESSION_COOKIE_NAME+'='+createSession(1);other=SESSION_COOKIE_NAME+'='+createSession(2);
});
beforeEach(()=>{
 db.exec('DELETE FROM games; DELETE FROM mcp_import_grants; DELETE FROM provider_import_dispatch; DELETE FROM provider_import_waiters');
 db.prepare("UPDATE profiles SET chesscom_username='public_a',lichess_username='lich_a' WHERE user_id=1").run();
 process.env.PATZER_LOCAL_MCP_IMPORTS='true';
 fetchMock=vi.fn<typeof fetch>(async(input,opts)=>{
   expect(opts?.redirect).toBe('error');
   expect(new Headers(opts?.headers).has('Authorization')).toBe(false);
   expect(new Headers(opts?.headers).has('Cookie')).toBe(false);
   return provider(String(input));
 });
 vi.stubGlobal('fetch',fetchMock);
});
afterAll(()=>{vi.unstubAllGlobals();writer?.close();db?.close();rmSync(dir,{recursive:true,force:true});});
describe('provider-bound public import grant',()=>{
 it('requires opt-in issuance and consent, and permits only its provider and current linked account',async()=>{
   delete process.env.PATZER_LOCAL_MCP_IMPORTS;
   expect((await issue()).status).toBe(403);
   process.env.PATZER_LOCAL_MCP_IMPORTS='true';
   expect((await issue('chesscom',{confirm_imports:false})).status).toBe(400);
   const g=await grant();
   expect(g.grant).toMatch(/^patzer_import_[0-9a-f]{64}$/);
   expect(await (await req('/api/mcp-grants/identity','GET',auth(g))).json()).toEqual({user:{id:1,username:'owner',created_at:(db.prepare('SELECT created_at FROM users WHERE id=1').get() as {created_at:string}).created_at},scope:'local_public_imports',provider:'chesscom'});
   expect((await req('/api/games/import/chesscom','POST',auth(g),{username:'public_a'})).status).toBe(400);
   expect((await req('/api/games/import/chesscom','POST',auth(g),{...importBody,user_id:2})).status).toBe(400);
   expect((await req('/api/games/import/chesscom','POST',auth(g),{...importBody,username:'public_b'})).status).toBe(403);
   expect((await req('/api/games/import/lichess','POST',auth(g),{...importBody,username:'lich_a'})).status).toBe(403);
   expect((await req('/api/games/import/history/chesscom','POST',auth(g),importBody)).status).toBe(403);
   expect((await req('/api/analyze','POST',auth(g),{game_id:1})).status).toBe(403);
   expect((await req('/api/mcp-read/games','GET',auth(g))).status).toBe(401);
   expect((await req('/api/games/import/chesscom','POST',{...auth(g),Origin:base},importBody)).status).toBe(403);
   expect(fetchMock).not.toHaveBeenCalled();
   const imported=await req('/api/games/import/chesscom','POST',{...auth(g),Cookie:other},importBody);
   expect(imported.status).toBe(200);
   expect(await imported.json()).toEqual({imported:1,total:3,skipped:2,duplicates:0,enriched:0});
   expect(db.prepare('SELECT user_id,result FROM games').all()).toEqual([{user_id:1,result:'win'}]);
   expect((await req(g.revoke_path,'DELETE',{Cookie:other})).status).toBe(404);
   expect((await req(g.revoke_path,'DELETE',{Cookie:owner})).status).toBe(200);
   const calls=fetchMock.mock.calls.length;
   expect((await req('/api/games/import/chesscom','POST',{...auth(g),Cookie:owner},importBody)).status).toBe(403);
   expect(fetchMock).toHaveBeenCalledTimes(calls);
 });
 it('bounds actual body bytes and denies false Content-Length before any fetch',async()=>{
   const g=await grant(), body=JSON.stringify(importBody);
   const request=(value:string,length:number)=>app.request(base+'/api/games/import/chesscom',{method:'POST',headers:{Host:'127.0.0.1:8800','X-Requested-With':'patzer',...auth(g),'Content-Type':'application/json','Content-Length':String(length)},body:value},env);
   expect((await request(body+' '.repeat(5000),body.length)).status).toBe(400);
   expect((await request(body,body.length+1)).status).toBe(400);
   expect(fetchMock).not.toHaveBeenCalled();
   expect((await request(body,body.length)).status).toBe(200);
 });
 it('rejects legacy link ABA while bounded consent stream is pending',async()=>{
   const bytes=new TextEncoder().encode(JSON.stringify(importBody));
   let entered!:()=>void, controller!:ReadableStreamDefaultController<Uint8Array>;
   const ready=new Promise<void>(resolve=>{entered=resolve;});
   const stream=new ReadableStream<Uint8Array>({start(c){controller=c;},pull(){entered();}},{highWaterMark:0});
   const pending=app.request(base+'/api/games/import/chesscom',{method:'POST',headers:{Host:'127.0.0.1:8800','X-Requested-With':'patzer','X-Patzer-MCP':'legacy-v1',Cookie:owner,'Content-Type':'application/json','Content-Length':String(bytes.length)},body:stream,duplex:'half'} as RequestInit & {duplex:'half'},env);
   await ready;
   writer.exec("UPDATE profiles SET chesscom_username='public_b' WHERE user_id=1; UPDATE profiles SET chesscom_username='public_a' WHERE user_id=1");
   controller.enqueue(bytes);controller.close();
   expect((await pending).status).toBe(403);
   expect(fetchMock).not.toHaveBeenCalled();expect(count()).toBe(0);
   expect((await req('/api/games/import/chesscom','POST',{'X-Patzer-MCP':'legacy-v1',Cookie:owner},importBody)).status).toBe(200);
 });
 it('rejects a reported win after an automatic draw and illegal continuation beyond fivefold',async()=>{
   const g=await grant();
   const shuffle='1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 5. Nf3 Nf6 6. Ng1 Ng8 7. Nf3 Nf6 8. Ng1 Ng8';
   fetchMock.mockImplementation(async input=>String(input)===archive?json({games:[
     {...chessGame,pgn:'[Result "1-0"]\n\n'+shuffle+' 1-0'},
     {...chessGame,url:'https://www.chess.com/game/live/126',pgn:'[Result "1-0"]\n\n'+shuffle+' 9. e4 1-0'},
     {...chessGame,url:'https://www.chess.com/game/live/127',pgn:'[SetUp "1"]\n[FEN "4k2r/8/8/8/8/8/8/R3K3 w - - 149 80"]\n[Result "1-0"]\n\n80. Ra2 1-0'},
   ]}):provider(String(input)));
   expect(await (await req('/api/games/import/chesscom','POST',auth(g),importBody)).json()).toMatchObject({imported:0,skipped:3});
   expect(count()).toBe(0);
 });
 it('blocks revocation after provider fetch and before the next outbound call or persistence',async()=>{
   const g=await grant();
   fetchMock.mockImplementation(async(input)=>{
     const url=String(input);
     if(url.endsWith('/games/archives')) writer.prepare('DELETE FROM mcp_import_grants WHERE id=?').run(g.id);
     return provider(url);
   });
   expect((await req('/api/games/import/chesscom','POST',auth(g),importBody)).status).toBe(403);
   expect(fetchMock).toHaveBeenCalledTimes(2);expect(count()).toBe(0);
 });
 it('rechecks grant authority while waiting behind another owner without contacting the provider',async()=>{
   const g=await grant();
   const held=acquireProviderImport(writer,captureImportLink(writer,2,'chesscom')!)!;
   expect(held).not.toBeNull();
   const pending=req('/api/games/import/chesscom','POST',auth(g),importBody);
   try{
     await vi.waitFor(()=>expect(writer.prepare('SELECT owner_id FROM provider_import_waiters').get()).toEqual({owner_id:1}),{timeout:1000,interval:10});
     writer.prepare('DELETE FROM mcp_import_grants WHERE id=?').run(g.id);
   }finally{releaseProviderImport(writer,held);}
   expect((await pending).status).toBe(403);
   expect(fetchMock).not.toHaveBeenCalled();
   expect(count()).toBe(0);
   expect(writer.prepare('SELECT COUNT(*) n FROM provider_import_waiters').get()).toEqual({n:0});
 });
 it('invalidates on linked-account ABA across connections and rejects an expired grant',async()=>{
   const g=await grant('lichess');
   fetchMock.mockImplementation(async input=>{
     writer.prepare("UPDATE profiles SET lichess_username='lich_b' WHERE user_id=1").run();
     writer.prepare("UPDATE profiles SET lichess_username='lich_a' WHERE user_id=1").run();
     return provider(String(input));
   });
   expect((await req('/api/games/import/lichess','POST',auth(g),{...importBody,username:'lich_a'})).status).toBe(403);
   expect(count()).toBe(0);
   const expired=await grant();
   writer.prepare("UPDATE mcp_import_grants SET expires_at=datetime('now','-1 second') WHERE id=?").run(expired.id);
   expect((await req('/api/mcp-grants/identity','GET',auth(expired))).status).toBe(401);
 });
 it('rolls back the whole import if a trigger revokes authority inside the commit transaction',async()=>{
   const g=await grant();
   db.exec('CREATE TRIGGER revoke_during_import AFTER INSERT ON games BEGIN DELETE FROM mcp_import_grants; END');
   try {
     expect((await req('/api/games/import/chesscom','POST',auth(g),importBody)).status).toBe(403);
     expect(count()).toBe(0);
     expect((await req('/api/mcp-grants/identity','GET',auth(g))).status).toBe(200); // injected deletion also rolled back
   } finally {db.exec('DROP TRIGGER revoke_during_import');}
 });
 it('cancels a stalled provider body on revocation and releases cross-provider owner admission',async()=>{
   const g=await grant(), l=await grant('lichess');
   let entered!:()=>void, cancelled=false;
   const ready=new Promise<void>(resolve=>{entered=resolve;});
   fetchMock.mockImplementation(async input=>{
     if(String(input).endsWith('/public_a')) return new Response(new ReadableStream({
       start(){entered();},cancel(){cancelled=true;},
     }));
     return provider(String(input));
   });
   const pending=req('/api/games/import/chesscom','POST',auth(g),importBody);
   await ready;
   expect((await req('/api/games/import/lichess','POST',auth(l),{...importBody,username:'lich_a'})).status).toBe(429);
   expect(fetchMock).toHaveBeenCalledTimes(1);
   writer.prepare('DELETE FROM mcp_import_grants WHERE id=?').run(g.id);
   expect((await pending).status).toBe(403);
   expect(cancelled).toBe(true);expect(count()).toBe(0);
   expect((await req('/api/games/import/lichess','POST',auth(l),{...importBody,username:'lich_a'})).status).toBe(200);
 });
 it('rejects ambiguous identity and contradictory terminal results before importing',async()=>{
   const g=await grant();
   const fool='[Result "1-0"]\n\n1. f3 e5 2. g4 Qh4# 1-0';
   fetchMock.mockImplementation(async input=>String(input)===archive?json({games:[
     chessGame,
     {...chessGame,url:'https://www.chess.com/game/live/126',pgn:fool},
     {...chessGame,url:'https://www.chess.com/game/live/127',black:{...chessGame.black,username:'PUBLIC_A'}},
   ]}):provider(String(input)));
   expect(await (await req('/api/games/import/chesscom','POST',auth(g),importBody)).json()).toMatchObject({imported:1,skipped:2});
   expect(count()).toBe(1);
   const l=await grant('lichess');
   fetchMock.mockResolvedValue(new Response(JSON.stringify({...lichessGame,pgn:fool})+'\n'+JSON.stringify({...lichessGame,id:'ambiguous',players:{...lichessGame.players,black:{user:{id:'LICH_A',name:'Lich_A'}}}})+'\n'));
   expect(await (await req('/api/games/import/lichess','POST',auth(l),{...importBody,username:'lich_a'})).json()).toMatchObject({imported:0,skipped:2});
   expect(count()).toBe(1);
 });
 it('imports a finished Lichess game and revokes on originating-session deletion',async()=>{
   const g=await grant('lichess');
   const result=await req('/api/games/import/lichess','POST',auth(g),{...importBody,username:'lich_a'});
   expect(result.status).toBe(200);expect(await result.json()).toEqual({imported:1,total:1,skipped:0,duplicates:0,enriched:0});
   writer.prepare('DELETE FROM sessions WHERE token=(SELECT session_token FROM mcp_import_grants WHERE id=?)').run(g.id);
   expect((await req('/api/mcp-grants/identity','GET',auth(g))).status).toBe(401);
 });
});
