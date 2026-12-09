import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
vi.mock('../src/db.js', () => ({ getSetting: () => null }));
vi.mock('../src/config.js', () => ({ config: { stockfishPathHint: process.env.PATZER_TEST_FAKE_ENGINE, projectRoot: '/unused-test-root' } }));
import { StockfishEngine } from '../src/chess/stockfish.js';
import { ChessApiEngine } from '../src/chess/engine.js';
import { config } from '../src/config.js';
import { engineProcessBudgetSnapshot,acquireEngineProcess } from '../src/chess/engineProcessBudget.js';
import { BoundedAnalysisQueue, ensureLiveAnalysisEngine } from '../src/chess/analysisAgentWork.js';

const start = new Chess().fen();
const checkmate = '7k/6Q1/6K1/8/8/8/8/8 b - - 0 1';
const dirs: string[] = [];
const engines: StockfishEngine[] = [];
const active = () => engineProcessBudgetSnapshot().active;
const empty = { processes: 0, threads: 0, hashMb: 0 };
const deadlines = StockfishEngine as unknown as { HANDSHAKE_TIMEOUT_MS: number };
const originalHandshake = deadlines.HANDSHAKE_TIMEOUT_MS;
const originalPath = config.stockfishPathHint;

function fake(opts: { readyDelay?: number; ignoreQuit?: boolean; score?: string; best?: string; crashFirst?: boolean; startupDefault?: number; uciDelay?: number; lateAfterNewGame?: boolean; threadsReport?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'patzer-engine-budget-'));
  dirs.push(dir);
  const path = join(dir, 'engine.cjs');
  const pidFile = join(dir, 'pid');
  const marker = join(dir, 'crashed');
  const log = join(dir, 'commands');
  const program = `#!/usr/bin/env node
const fs = require('fs');
const opts = ${JSON.stringify(opts)};
const pidFile = ${JSON.stringify(pidFile)};
const marker = ${JSON.stringify(marker)};
const log = ${JSON.stringify(log)};
fs.writeFileSync(pidFile, String(process.pid));
let newGame = false;
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', data => {
  buffer += data;
  let idx;
  while ((idx = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, idx); buffer = buffer.slice(idx + 1);
    fs.appendFileSync(log, line + '\\n');
    if (line === 'uci') {
      setTimeout(() => process.stdout.write('id name FakeBudgetFish\\noption name Threads type spin default ' + (opts.startupDefault ?? 1) + ' min 1 max 16\\noption name Hash type spin default 16 min 1 max 4096\\nuciok\\n'), opts.uciDelay ?? 0);
    } else if (line === 'ucinewgame') { newGame = true; }
    else if (line === 'isready') {
      const ms = newGame && opts.lateAfterNewGame ? 250 : opts.readyDelay ?? 0;
      setTimeout(() => process.stdout.write('readyok\\n'), ms);
    } else if (line.startsWith('go ')) {
      if (opts.crashFirst && !fs.existsSync(marker)) { fs.writeFileSync(marker, 'yes'); process.exit(3); }
      if (opts.threadsReport) process.stdout.write('info string Using ' + opts.threadsReport + ' threads\\n');
      process.stdout.write((opts.score ?? 'info depth 8 score cp 10 pv e2e4') + '\\n');
      process.stdout.write('bestmove ' + (opts.best ?? 'e2e4') + '\\n');
    } else if (line === 'quit' && !opts.ignoreQuit) process.exit(0);
  }
});
setInterval(() => {}, 1000);
`;
  writeFileSync(path, program, { mode: 0o700 });
  return { path, pid: () => Number(readFileSync(pidFile, 'utf8')), commands: () => readFileSync(log, 'utf8') };
}
function engine(path: string, priority: 'analysis' | 'play' = 'analysis') {
  const e = new StockfishEngine(path, priority);
  engines.push(e);
  return e;
}
function expectGone(pid: number) {
  expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
}
afterEach(async () => {
  for (const e of engines.splice(0)) await e.quit();
  expect(active()).toEqual(empty);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  deadlines.HANDSHAKE_TIMEOUT_MS = originalHandshake;
  config.stockfishPathHint = originalPath;
  vi.unstubAllEnvs();
});

const unix = process.platform === 'win32' ? describe.skip : describe;
unix('native process resource reservations and exit proof', () => {
  it('retains a local owner reservation until the attached child has observed exit',async()=>{
    const {withEngineOwner}=await import('../src/chess/sharedEngineBudget.js');
    const take=(owner:number)=>withEngineOwner('/unused-test-root',owner,()=>acquireEngineProcess('analysis'));
    const lease=take(41);expect(lease).not.toBeNull();
    const handle:{pid:number;exitCode:number|null;signalCode:NodeJS.Signals|null}={pid:123,exitCode:null,signalCode:null};
    lease!.attach(handle.pid,handle);
    lease!.release();
    expect(active().processes).toBe(1);
    expect(take(41)).toBeNull();
    expect(()=>lease!.attach(handle.pid,handle)).toThrow('engine_budget_attachment');
    const independent=take(42);expect(independent).not.toBeNull();independent!.release();
    handle.exitCode=0;lease!.release();
    expect(active()).toEqual(empty);
    const next=take(41);expect(next).not.toBeNull();next!.release();
  });

  it('reserves thread/hash growth atomically, preserves play headroom and never sends rejected options', async () => {
    vi.stubEnv('STOCKFISH_MAX_PROCESSES', '4');
    vi.stubEnv('STOCKFISH_MAX_THREADS', '3');
    vi.stubEnv('STOCKFISH_MAX_HASH_MB', '96');
    const a = fake({ readyDelay: 50 });
    const first = engine(a.path);
    const another = engine(fake().path);
    const play = engine(fake().path, 'play');
    await first.start();
    const grow = first.setOption('  tHrEaDs ', 2);
    expect(active()).toEqual({ processes: 1, threads: 2, hashMb: 16 });
    await expect(another.start()).rejects.toThrow('engine_busy');
    await grow;
    await first.setOption('HASH', 64);
    expect(active()).toEqual({ processes: 1, threads: 2, hashMb: 64 });
    await expect(first.setOption('Hash', 65)).rejects.toThrow('engine_busy');
    await expect(first.setOption('Threads', '3')).rejects.toThrow('engine_busy');
    await expect(first.setOption('Threads', '1e2')).rejects.toThrow('engine_invalid_option');
    await expect(first.setOption('Hash value 4096', '1')).rejects.toThrow('engine_invalid_option');
    expect(a.commands()).not.toContain('value 65');
    await play.start();
    expect(active().hashMb).toBe(96); // the full bot allocation is reserved at spawn
    await play.setOption('Hash', 32);
    expect(active()).toEqual({ processes: 2, threads: 3, hashMb: 96 });
    const shrink = first.setOption('Hash', 16);
    expect(active().hashMb).toBe(96); // no early release before readyok
    await shrink;
    expect(active().hashMb).toBe(48);
    await play.quit();
    await first.setOption('Threads', 1);
    await another.start();
    expect(active()).toEqual({ processes: 2, threads: 2, hashMb: 32 });
    const result = await first.evaluateMulti(start, 8, 1);
    expect(result.local_identity?.options_sent).toMatchObject({ threads: 1, hash_mb: 16 });
  });

  it('fails closed when the configured budget or advertised startup defaults cannot be honored', async () => {
    const f = fake({ startupDefault: 4 });
    const e = engine(f.path);
    vi.stubEnv('STOCKFISH_MAX_THREADS', '0');
    await expect(e.start()).rejects.toThrow('engine_invalid_budget');
    vi.stubEnv('STOCKFISH_MAX_THREADS', '4');
    await expect(e.start()).rejects.toThrow('engine_unreserved_defaults');
    expectGone(f.pid());
    expect(active()).toEqual(empty);
  });

  it('releases all reservations on failed spawn', async () => {
    const f = fake();
    const e = engine(f.path + '.missing');
    await expect(e.start()).rejects.toThrow();
    expect(active()).toEqual(empty);
  });

  it('cancels and reaps a local hosted fallback even while its initial UCI handshake is pending', async () => {
    const f = fake({ uciDelay: 5000, ignoreQuit: true });
    config.stockfishPathHint = f.path;
    const hosted = new ChessApiEngine(async () => { throw new Error('network is forbidden'); });
    try {
      const search = hosted.evaluateMulti('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', 8, 2);
      const rejected = expect(search).rejects.toThrow();
      await vi.waitFor(() => expect(f.pid()).toBeGreaterThan(0));
      const pid = f.pid();
      const quit = hosted.quit();
      const second = hosted.quit();
      expect(active().processes).toBe(1);
      await Promise.all([quit, second]);
      await rejected;
      expectGone(pid);
      expect(active()).toEqual(empty);
    } finally { await hosted.quit(); }
  });

  it('keeps the cap occupied until an uncooperative child is actually reaped after SIGKILL', async () => {
    vi.stubEnv('STOCKFISH_MAX_PROCESSES', '2');
    const f = fake({ ignoreQuit: true });
    const a = engine(f.path);
    const b = engine(fake().path);
    await a.start();
    const pid = f.pid();
    process.kill(pid, 0);
    const before = Date.now();
    const close = a.quit();
    expect(active().processes).toBe(1);
    await expect(b.start()).rejects.toThrow('engine_busy');
    await expect(a.start()).rejects.toThrow();
    await close;
    expect(Date.now() - before).toBeLessThan(2500);
    expectGone(pid);
    expect(active()).toEqual(empty);
    await b.start();
  });

  it('invalidates a timed-out readiness handshake, reaps even a late readyok, and allows an explicit new session', async () => {
    const f = fake({ lateAfterNewGame: true, ignoreQuit: true });
    const a = engine(f.path);
    await a.start();
    const pid = f.pid();
    deadlines.HANDSHAKE_TIMEOUT_MS = 75;
    await expect(a.newGame()).rejects.toThrow('engine_timeout');
    expect(a.isReady()).toBe(false);
    expectGone(pid);
    expect(active()).toEqual(empty);
    await expect(a.evaluate(start, 8)).rejects.toThrow('engine_not_ready');
    deadlines.HANDSHAKE_TIMEOUT_MS = originalHandshake;
    await a.start();
    expect(f.pid()).not.toBe(pid);
    expect(await a.evaluate(start, 8)).toMatchObject({ cp: 10, bestMoveUci: 'e2e4' });
  });

  it('restarts only the next live request after a crash and executes admitted requests in FIFO order', async () => {
    const f = fake({ crashFirst: true });
    const holder = { analysisEngine: null as StockfishEngine | null };
    const queue = new BoundedAnalysisQueue(2);
    const order: number[] = [];
    const work = (i: number) => queue.tryRun(async () => {
      order.push(i);
      const e = await ensureLiveAnalysisEngine(holder, () => engine(f.path), async e => { await e.setOption('Hash', 32); });
      return e.evaluate(start, 8);
    });
    const first = work(1)!;
    const firstFailure = expect(first).rejects.toThrow('engine_terminated');
    const second = work(2)!;
    expect(work(3)).toBeNull();
    await firstFailure;
    await expect(second).resolves.toMatchObject({ cp: 10 });
    expect(order).toEqual([1, 2]);
    expect(engines).toHaveLength(2);
    expect(active()).toEqual({ processes: 1, threads: 1, hashMb: 32 });
    await queue.seal();
    expect(work(4)).toBeNull();
  });

  it('does not accept a search reporting more threads than were reserved', async () => {
    const f = fake({ threadsReport: 4 });
    const a = engine(f.path);
    await a.start();
    await expect(a.evaluateMulti(start, 8, 1)).rejects.toThrow('engine_unreserved_threads');
    expectGone(f.pid());
    expect(active()).toEqual(empty);
  });
});

unix('malformed UCI scores', () => {
  it('rejects oversized complete output before accepting a later valid bestmove', async () => {
    const f = fake({ score: 'info string ' + 'x'.repeat(70_000) + '\ninfo depth 8 score cp 10 pv e2e4' });
    const a = engine(f.path);
    await a.start();
    await expect(a.evaluateMulti(start, 8, 1)).rejects.toThrow('oversized output line');
    expectGone(f.pid());
    expect(active()).toEqual(empty);
  });
  it('accepts batches of short lines whose combined size exceeds the per-line bound', async () => {
    const f = fake({ score: ('info string ' + 'x'.repeat(100) + '\n').repeat(700) + 'info depth 8 score cp 10 pv e2e4' });
    const a = engine(f.path);
    await a.start();
    await expect(a.evaluateMulti(start, 8, 1)).resolves.toMatchObject({cp:10,bestMoveUci:'e2e4'});
  });
  it.each([
    'info depth 8 score mate 0 pv e2e4',
    'info depth 8 score mate 1.5 pv e2e4',
    'info depth 8 score mate 1000 pv e2e4',
    'info depth 8 score mate 2 score cp 10 pv e2e4',
    'info depth 8 score mate 2 cp 10 pv e2e4',
    'info depth 8.5 score cp 10 pv e2e4',
    'info depth 1e1 score cp 10 pv e2e4',
    'info depth 8 seldepth -1 score cp 10 pv e2e4',
    'info depth 8 score cp 10.5 pv e2e4',
    'info depth 8 score cp 999999999 pv e2e4',
    'info score cp 10 pv e2e4',
  ])('abstains for %s', async score => {
    const a = engine(fake({ score }).path);
    await a.start();
    const one = await a.evaluate(start, 8);
    const multi = await a.evaluateMulti(start, 8, 2);
    expect(one).toMatchObject({ cp: null, mate: null });
    expect(multi).toMatchObject({ cp: null, mate: null, candidates: [] });
  });

  it('does not accept a contradictory score in a terminal position', async () => {
    const a = engine(fake({ score: 'info depth 0 score cp 120', best: '(none)' }).path);
    await a.start();
    expect(await a.evaluateMulti(checkmate, 8, 2)).toMatchObject({ cp: null, mate: null, candidates: [] });
  });

  it('does not return an unscored illegal bestmove as a hint', async () => {
    const a = engine(fake({ score: 'info string unscored', best: 'e2e5' }).path);
    await a.start();
    await expect(a.evaluate(start, 8)).rejects.toThrow('engine_illegal_bestmove');
    await expect(a.evaluateMulti(start, 8, 1)).rejects.toThrow('engine_illegal_bestmove');
  });

  it('keeps terminal mate zero as distinct from unknown evidence', async () => {
    const a = engine(fake({ score: 'info depth 0 score mate 0', best: '(none)' }).path);
    await a.start();
    expect(await a.evaluate(checkmate, 8)).toMatchObject({ cp: null, mate: 0, bestMoveUci: null });
    expect(await a.evaluateMulti(checkmate, 8, 2)).toMatchObject({ cp: null, mate: 0, bestMoveUci: null, candidates: [] });
  });
});
