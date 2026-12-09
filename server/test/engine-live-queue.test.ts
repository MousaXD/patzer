import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';

const scratch = mkdtempSync(join(tmpdir(), 'patzer-engine-live-'));
const fake = join(scratch, 'engine.cjs');
const log = join(scratch, 'events');
const marker = join(scratch, 'crashed');
writeFileSync(fake, `#!/usr/bin/env node
const fs = require('fs');
const log = ${JSON.stringify(log)};
const marker = ${JSON.stringify(marker)};
let buf = '';
function event(s) { fs.appendFileSync(log, s + ' ' + process.pid + '\\n'); }
event('start');
process.stdin.setEncoding('utf8');
process.stdin.on('data', data => {
  buf += data;
  let idx;
  while ((idx = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, idx); buf = buf.slice(idx + 1);
    if (line === 'uci') process.stdout.write('id name FakeFish\\noption name Threads type spin default 1 min 1 max 16\\noption name Hash type spin default 16 min 1 max 4096\\nuciok\\n');
    else if (line === 'isready') process.stdout.write('readyok\\n');
    else if (line.startsWith('go ')) {
      event('go');
      if (!fs.existsSync(marker)) { fs.writeFileSync(marker, '1'); process.exit(3); }
      setTimeout(() => process.stdout.write('info depth 8 score cp 10 pv e2e4\\nbestmove e2e4\\n'), 200);
    } else if (line === 'quit') process.exit(0);
  }
});
setInterval(() => {}, 1000);
`, { mode: 0o700 });

process.env.DB_PATH = join(scratch, 'fixture.db');
process.env.SESSION_SECRET = 'synthetic-engine-live-queue';
process.env.STOCKFISH_PATH = fake;
process.env.ENGINE_BACKEND = 'local';
process.env.STOCKFISH_MAX_PROCESSES = '2';
process.env.STOCKFISH_MAX_THREADS = '2';
process.env.STOCKFISH_MAX_HASH_MB = '64';
delete process.env.STOCKFISH_EVAL_FILE;
delete process.env.STOCKFISH_EVAL_FILE_SMALL;
const { db } = await import('../src/db.js');
const { attachPlayWebSocket } = await import('../src/ws/play.js');
const { createPvpGamePair } = await import('../src/chess/pvpGames.js');
const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
const { engineProcessBudgetSnapshot } = await import('../src/chess/engineProcessBudget.js');

const server = createServer();
const sockets: WebSocket[] = [];
let port: number;
let cookie: string;
let gameId: number;
beforeAll(async () => {
  db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(1,'queue-a','x','user'),(2,'queue-b','x','user')").run();
  db.prepare("INSERT INTO profiles(user_id,display_name) VALUES(1,'A'),(2,'B')").run();
  cookie = SESSION_COOKIE_NAME + '=' + encodeURIComponent(createSession(1));
  gameId = createPvpGamePair({ externalId: 'queue-test', whiteUserId: 1, blackUserId: 2, whiteName: 'A', blackName: 'B', timeControl: 'untimed' }).whiteGameId;
  attachPlayWebSocket(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
const events = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
const starts = () => events().filter(e => e.startsWith('start '));
async function until(fn: () => boolean) {
  for (let i = 0; i < 250; i++) {
    if (fn()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for live analysis');
}
afterAll(async () => {
  for (const ws of sockets) ws.terminate();
  await new Promise<void>(resolve => server.close(() => resolve()));
  await until(() => engineProcessBudgetSnapshot().active.processes === 0);
  db.close();
  rmSync(scratch, { recursive: true, force: true });
});

const unix = process.platform === 'win32' ? describe.skip : describe;
unix('live analysis queue at the WebSocket boundary', () => {
  it('fails excess hints promptly, recovers after a crash and retires each admitted child', async () => {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws/play?game=' + gameId, { headers: { Cookie: cookie } });
    sockets.push(ws);
    const messages: Record<string, unknown>[] = [];
    ws.on('message', raw => messages.push(JSON.parse(raw.toString())));
    await once(ws, 'open');
    await until(() => messages.some(m => m.type === 'pvp_hello'));
    for (let i = 0; i < 4; i++) ws.send(JSON.stringify({ type: 'request_hint' }));
    await until(() => messages.some(m => m.type === 'hint' && m.error === 'engine_busy'));
    expect(messages.filter(m => m.type === 'hint' && m.best_uci === 'e2e4')).toHaveLength(0);
    await until(() => messages.filter(m => m.type === 'hint').length === 4);
    const hints = messages.filter(m => m.type === 'hint');
    expect(hints.filter(m => m.error === 'engine_terminated')).toHaveLength(1);
    expect(hints.filter(m => m.best_uci === 'e2e4')).toHaveLength(2);
    // Each accepted request owns a fresh child through teardown. The first
    // search crashes; neither later success can reuse another work ticket.
    expect(starts()).toHaveLength(3);
    const searches=events().filter(e => e.startsWith('go '));
    expect(searches).toHaveLength(3);
    expect(searches.map(e=>e.split(' ')[1])).toEqual(starts().map(e=>e.split(' ')[1]));
    await until(() => engineProcessBudgetSnapshot().active.processes === 0);
    for (const event of starts()) expect(() => process.kill(Number(event.split(' ')[1]), 0)).toThrow(/ESRCH/);

    // A later burst starts a new child. Closing its only socket while work
    // is running prevents queued requests from re-spawning the engine.
    ws.send(JSON.stringify({ type: 'request_hint' }));
    ws.send(JSON.stringify({ type: 'request_hint' }));
    await until(() => events().filter(e => e.startsWith('go ')).length === 4);
    ws.close();
    await once(ws, 'close');
    await until(() => engineProcessBudgetSnapshot().active.processes === 0);
    expect(starts()).toHaveLength(4);
    expect(events().filter(e => e.startsWith('go '))).toHaveLength(4);
  }, 10_000);
});
