import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';

const scratch = mkdtempSync(join(tmpdir(), 'patzer-ws-envelope-'));
process.env.DB_PATH = join(scratch, 'fixture.db');
process.env.SESSION_SECRET = 'synthetic-envelope-test';
const { db } = await import('../src/db.js');
const { attachPlayWebSocket } = await import('../src/ws/play.js');
const { createPvpGamePair } = await import('../src/chess/pvpGames.js');
const { createSession, destroySession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
const { attachLobbyWebSocket, notifyUser, isOnline } = await import('../src/ws/lobby.js');
const server = createServer();
const sockets: WebSocket[] = [];
let port: number;
let cookie: string;
let gameId: number;
beforeAll(async () => {
  db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(1,'ws-a','x','user'),(2,'ws-b','x','user')").run();
  db.prepare("INSERT INTO profiles(user_id,display_name) VALUES(1,'A'),(2,'B')").run();
  cookie = SESSION_COOKIE_NAME + '=' + encodeURIComponent(createSession(1));
  gameId = createPvpGamePair({ externalId:'ws-test', whiteUserId:1, blackUserId:2, whiteName:'A', blackName:'B', timeControl:'untimed' }).whiteGameId;
  attachPlayWebSocket(server);
  attachLobbyWebSocket(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  for (const ws of sockets) ws.terminate();
  await new Promise<void>(resolve => server.close(() => resolve()));
  db.close();
  rmSync(scratch, {recursive:true,force:true});
});
async function connect(path: string, sessionCookie = cookie) {
  const ws = new WebSocket('ws://127.0.0.1:' + port + path, { headers: {Cookie:sessionCookie} });
  sockets.push(ws);
  const messages: Record<string, unknown>[] = [];
  ws.on('message', raw => messages.push(JSON.parse(raw.toString())));
  await once(ws, 'open');
  return {ws, messages};
}
async function until(fn: () => boolean) {
  for (let i=0;i<100;i++) { if (fn()) return; await new Promise(resolve => setTimeout(resolve,10)); }
  throw new Error('Timed out waiting for WebSocket response');
}
describe('play WebSocket input envelope', () => {
  it.each(['bot','pvp'])('rejects malformed %s envelopes without losing the socket', async mode => {
    const {ws,messages} = await connect(mode === 'bot' ? '/ws/play' : '/ws/play?game=' + gameId);
    for (const payload of ['null','[]','42','"text"','{','{}','{"type":{}}']) ws.send(payload);
    if (mode === 'bot') {
      ws.send(JSON.stringify({type:'resume'}));
      await until(() => messages.some(m => m.type === 'resume_failed'));
    } else {
      ws.send(JSON.stringify({type:'move',uci:'e2e4'}));
      await until(() => messages.some(m => m.type === 'move_made'));
    }
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });
  it('closes an oversized frame without crashing the server', async () => {
    const {ws} = await connect('/ws/play');
    const closed = once(ws,'close');
    ws.send('x'.repeat(16*1024+1));
    expect((await closed)[0]).toBe(1009);
    const next = await connect('/ws/play');
    expect(next.ws.readyState).toBe(WebSocket.OPEN);
    next.ws.close();
  });
});

describe('WebSocket session revocation', () => {
  const signedCookie = (signed: string) => SESSION_COOKIE_NAME + '=' + encodeURIComponent(signed);
  it('rejects revoked play mutations while a separate session stays authorized', async () => {
    const pair = createPvpGamePair({externalId:'ws-revoked',whiteUserId:1,blackUserId:2,whiteName:'A',blackName:'B',timeControl:'untimed'});
    const signed = createSession(1);
    const {ws,messages} = await connect('/ws/play?game='+pair.whiteGameId,signedCookie(signed));
    await until(()=>messages.some(m=>m.type==='pvp_hello'));
    destroySession(signed);
    const closed = once(ws,'close');
    ws.send(JSON.stringify({type:'move',uci:'e2e4'}));
    await until(()=>ws.readyState===WebSocket.CLOSED || messages.some(m=>m.type==='move_made'));
    expect(ws.readyState).toBe(WebSocket.CLOSED);
    expect((await closed)[0]).toBe(4001);
    expect(db.prepare('SELECT pgn FROM games WHERE id=?').get(pair.whiteGameId)).toEqual({pgn:''});
    const fresh=await connect('/ws/play?game='+pair.whiteGameId,signedCookie(createSession(1)));
    fresh.ws.send(JSON.stringify({type:'move',uci:'e2e4'}));
    await until(()=>fresh.messages.some(m=>m.type==='move_made'));
    fresh.ws.close();
  });
  it.each(['expired','idle'])('rejects %s session before a bot action',async kind=>{
    const signed=createSession(1), {ws,messages}=await connect('/ws/play',signedCookie(signed));
    await until(()=>messages.some(m=>m.type==='hello'));
    const token=signed.split('.')[0];
    db.prepare(kind==='expired' ? "UPDATE sessions SET expires_at=datetime('now','-1 minute') WHERE token=?" :
      "UPDATE sessions SET last_active_at=datetime('now','-8 days') WHERE token=?").run(token);
    ws.send(JSON.stringify({type:'resume'}));
    await until(()=>ws.readyState===WebSocket.CLOSED || messages.some(m=>m.type==='resume_failed'));
    expect(ws.readyState).toBe(WebSocket.CLOSED);
    expect(messages.some(m=>m.type==='resume_failed')).toBe(false);
  });
  it('does not deliver private lobby events to revoked sessions',async()=>{
    const signed=createSession(2), old=await connect('/ws/lobby',signedCookie(signed));
    const good=await connect('/ws/lobby',signedCookie(createSession(2)));
    await until(()=>old.messages.some(m=>m.type==='lobby_hello') && good.messages.some(m=>m.type==='lobby_hello'));
    destroySession(signed);
    expect(notifyUser(2,{type:'private_test'})).toBe(true);
    await until(()=>good.messages.some(m=>m.type==='private_test'));
    await until(()=>old.ws.readyState===WebSocket.CLOSED || old.messages.some(m=>m.type==='private_test'));
    expect(old.messages.some(m=>m.type==='private_test')).toBe(false);
    expect(isOnline(2)).toBe(true);
    good.ws.close();
  });
});

describe('MCP authorization cannot upgrade a browser socket', () => {
  it.each(['/ws/play','/ws/lobby'])('rejects a mixed cookie and bearer at %s', async path => {
    const ws = new WebSocket('ws://127.0.0.1:' + port + path, {
      headers: { Cookie:cookie, Authorization:'Bearer synthetic-grant' }
    });
    sockets.push(ws);
    const failure = await once(ws,'error');
    expect(String(failure[0])).toContain('403');
  });
});
