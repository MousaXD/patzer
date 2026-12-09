import { afterAll, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Importing StockfishEngine must never initialize a real SQLite connection.
vi.mock('../src/db.js', () => ({ getSetting: () => null }));
// config.ts otherwise creates a session-secret file at import time.
vi.mock('../src/config.js', () => ({
  config: { stockfishPathHint: undefined, projectRoot: '/unused-test-root' },
}));
import { StockfishEngine } from '../src/chess/stockfish.js';
import { localFingerprint, reusableLocalIdentity, digestFile } from '../src/chess/localEngineIdentity.js';

const dir = mkdtempSync(join(tmpdir(), 'patzer-fake-uci-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function fakeUci(mode: 'normal' | 'mixed-depth' | 'mismatched-bestmove' | 'mismatched-single' | 'illegal-root' | 'invalid-second' | 'missing-second' | 'broken-continuation' | 'equal-candidates' | 'bounded-score' | 'forced-reply' | 'nonfinite-score' | 'crash-on-go' | 'crash-on-start' | 'hang-on-go' | 'slow-on-go'): string {
  const path = join(dir, mode + '.cjs');
  const lines = [
    '#!/usr/bin/env node',
    'const mode = ' + JSON.stringify(mode) + ';',
    "let input = '';",
    'let multipv = 1;',
    "process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', (data) => {",
    '  input += data;',
    '  let n;',
    "  while ((n = input.indexOf('\\n')) >= 0) {",
    '    const line = input.slice(0, n).trim();',
    '    input = input.slice(n + 1);',
    "    if (line === 'uci') {",
    "      if (mode === 'crash-on-start') process.exit(2);",
    "      process.stdout.write('id name FakeFish\\nuciok\\n');",
    "    } else if (line === 'isready') {",
    "      process.stdout.write('readyok\\n');",
    "    } else if (line.startsWith('setoption name MultiPV')) {",
    "      multipv = Number(line.split(' ').at(-1));",
    "    } else if (line.startsWith('go ')) {",
    "      if (mode === 'crash-on-go') process.exit(3);",
    "      if (mode === 'hang-on-go') continue;",
    "      if (mode === 'slow-on-go') {",
    "        setTimeout(() => {",
    "          process.stdout.write('info depth 16 multipv 1 score cp 40 pv e2e4\\n');",
    "          process.stdout.write('bestmove e2e4\\n');",
    "        }, 80);",
    "        continue;",
    "      }",
    "      if (mode === 'mismatched-bestmove') {",
    "        process.stdout.write('info depth 16 multipv 1 score cp 260 pv e2e4\\n');",
    "        process.stdout.write('info depth 16 multipv 2 score cp -80 pv d2d4\\n');",
    "        process.stdout.write('bestmove d2d4\\n');",
    "        continue;",
    "      }",
    "      if (mode === 'mismatched-single') {",
    "        process.stdout.write('info depth 16 multipv 1 score cp 260 pv e2e4\\n');",
    "        process.stdout.write('bestmove d2d4\\n');",
    "        continue;",
    "      }",
    "      if (mode === 'illegal-root') {",
    "        process.stdout.write('info depth 16 multipv 1 score cp 260 pv e2e5\\n');",
    "        process.stdout.write('bestmove e2e5\\n');",
    "        continue;",
    "      }",
    "      if (mode === 'invalid-second') {",
    "        process.stdout.write('info depth 16 multipv 1 score cp 260 pv e2e4\\n');",
    "        process.stdout.write('info depth 16 multipv 2 score cp -80 pv e7e5\\n');",
    "        process.stdout.write('info depth 16 multipv 3 score cp -120 pv b1c3\\n');",
    "        process.stdout.write('bestmove e2e4\\n');",
    "        continue;",
    "      }",
    "      if (mode === 'missing-second') {",
    "        process.stdout.write('info depth 16 multipv 1 score cp 260 pv e2e4\\n');",
    "        process.stdout.write('info depth 16 multipv 3 score cp -120 pv b1c3\\n');",
    "        process.stdout.write('bestmove e2e4\\n');",
    "        continue;",
    "      }",
    "      if (mode === 'broken-continuation') {",
    "        process.stdout.write('info depth 16 multipv 1 score cp 40 pv e2e4 e7e5 e1e3\\n');",
    "        process.stdout.write('bestmove e2e4\\n');",
    "        continue;",
    "      }",
    "      if (mode === 'equal-candidates') {",
    "        process.stdout.write('info depth 16 multipv 1 score cp 40 pv e2e4\\n');",
    "        process.stdout.write('info depth 16 multipv 2 score cp 39 pv d2d4\\n');",
    "        process.stdout.write('bestmove e2e4\\n');",
    "        continue;",
    "      }",
    "      if (mode === 'bounded-score') {",
    "        process.stdout.write('info depth 14 multipv 1 score cp 20 pv e2e4\\n');",
    "        process.stdout.write('info depth 16 multipv 1 score cp 300 lowerbound pv e2e4\\n');",
    "        process.stdout.write('info depth 16 multipv 2 score cp -80 pv d2d4\\n');",
    "        process.stdout.write('bestmove e2e4\\n');",
    "        continue;",
    "      }",
    "      if (mode === 'forced-reply') {",
    "        process.stdout.write('info depth 16 multipv 1 score cp -100 pv a8a7\\n');",
    "        process.stdout.write('info depth 16 multipv 2 score cp -100 pv a8a6\\n');",
    "        process.stdout.write('bestmove a8a7\\n');",
    "        continue;",
    "      }",
    "      if (mode === 'nonfinite-score') {",
    "        process.stdout.write('info depth 16 multipv 1 score cp NaN pv e2e4\\n');",
    "        process.stdout.write('info depth 16 multipv 2 score mate Infinity pv d2d4\\n');",
    "        process.stdout.write('bestmove e2e4\\n');",
    "        continue;",
    "      }",
    "      process.stdout.write('info depth 16 multipv 1 score cp 40 pv e2e4\\n');",
    "      if (multipv >= 2) process.stdout.write('info depth ' + (mode === 'mixed-depth' ? 15 : 16) + ' multipv 2 score cp 15 pv d2d4\\n');",
    "      process.stdout.write('bestmove e2e4\\n');",
    "    } else if (line === 'quit') {",
    "      if (mode === 'hang-on-go') continue;",
    '      process.exit(0);',
    '    }',
    '  }',
    '});',
  ];
  writeFileSync(path, lines.join('\n') + '\n', { mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
}

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// A fake, disposable UCI process exercises the actual subprocess protocol
// without touching the installed Stockfish binary or any game database.
const describeUnix = process.platform === 'win32' ? describe.skip : describe;
describeUnix('analysis-agent Stockfish subprocess lifecycle', () => {
  it('starts, handles UCI ready, parses scores and restores MultiPV', async () => {
    const engine = new StockfishEngine(fakeUci('normal'));
    try {
      await engine.start();
      expect(engine.isReady()).toBe(true);
      await engine.newGame();
      const result = await engine.evaluateMulti(START_FEN, 16, 2);
      expect(result.bestMoveUci).toBe('e2e4');
      expect(result.cp).toBe(40);
      expect(result.depth).toBe(16);
      expect(result.candidates.map((c) => c.multipv)).toEqual([1, 2]);
      const single = await engine.evaluate(START_FEN, 16);
      expect(single.cp).toBe(40);
      expect(await engine.bestMove(START_FEN, { depth: 16 })).toBe('e2e4');
    } finally {
      await engine.quit();
      await engine.quit();
    }
    expect(engine.isReady()).toBe(false);
  });

  it('observes actual handshake identity, executable digest and commands from each new session', async () => {
    const path = fakeUci('normal');
    const first = new StockfishEngine(path);
    await first.start();
    try {
      await first.setOption('Threads', 1);
      await first.setOption('Hash', 16);
      await first.setOption('Skill Level', 20);
      await first.newGame();
      const result = await first.evaluateMulti(START_FEN, 16, 2);
      expect(result.local_identity).toMatchObject({
        uci_name: 'FakeFish', binary_sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
        options_sent: { threads: 1, hash_mb: 16, skill_level: 20 },
      });
      expect(await first.name()).toBe('FakeFish');
      const originalDigest = result.local_identity!.binary_sha256;
      writeFileSync(path, readFileSync(path, 'utf8').replace('FakeFish', 'FakeFish 2'));
      const next = new StockfishEngine(path);
      await next.start();
      try {
        const result = await next.evaluateMulti(START_FEN, 16, 2);
        expect(result.local_identity?.uci_name).toBe('FakeFish 2');
        expect(result.local_identity?.binary_sha256).not.toBe(originalDigest);
        expect(result.local_identity?.options_sent).toEqual({ threads: null, hash_mb: null, skill_level: null });
      } finally { await next.quit(); }
    } finally { await first.quit(); }
  });

  it('only fingerprints explicitly selected, reported and stable NNUE files', async () => {
    const path = fakeUci('normal');
    const big = join(dir, 'big.nnue'), small = join(dir, 'small.nnue');
    writeFileSync(big, 'synthetic big network');
    writeFileSync(small, 'synthetic small network');
    const original = readFileSync(path, 'utf8');
    const advertised = [
      'option name Threads type spin default 1 min 1 max 8',
      'option name Hash type spin default 16 min 1 max 128',
      'option name Skill Level type spin default 20 min 0 max 20',
      'option name MultiPV type spin default 1 min 1 max 8',
      'option name UCI_LimitStrength type check default false',
      'option name EvalFile type string default default-big.nnue',
      'option name EvalFileSmall type string default default-small.nnue',
    ].join('\n') + '\n';
    writeFileSync(path, original
      .replace("let multipv = 1;", "let multipv = 1; let threads = 1; let big = 'default-big.nnue'; let small = 'default-small.nnue';")
      .replace("process.stdout.write('id name FakeFish\\nuciok\\n');",
        "process.stdout.write('id name FakeFish\\n' + " + JSON.stringify(advertised) + " + 'uciok\\n');")
      .replace("} else if (line.startsWith('go ')) {",
        "} else if (line.startsWith('setoption name Threads value ')) { threads = Number(line.split(' ').at(-1));"
        + "} else if (line.startsWith('setoption name EvalFile value ')) { big = line.slice('setoption name EvalFile value '.length);"
        + "} else if (line.startsWith('setoption name EvalFileSmall value ')) { small = line.slice('setoption name EvalFileSmall value '.length);"
        + "} else if (line.startsWith('go ')) { process.stdout.write('info string Using ' + threads + ' threads\\ninfo string NNUE evaluation using ' + big + ' (fake)\\ninfo string NNUE evaluation using ' + small + ' (fake)\\n');"));
    vi.stubEnv('STOCKFISH_EVAL_FILE', big);
    vi.stubEnv('STOCKFISH_EVAL_FILE_SMALL', small);
    const engine = new StockfishEngine(path);
    try {
      await engine.start();
      await engine.setOption('Threads', 2);
      await engine.setOption('Hash', 64);
      const result = await engine.evaluateMulti(START_FEN, 16, 2);
      const identity = result.local_identity!;
      const fingerprint = localFingerprint(path)!;
      expect(identity.uci_observations).toMatchObject({
        threads_reported: 2, limit_strength_default: false,
        eval_file: { advertised_name: 'default-big.nnue', reported_name: 'big.nnue', explicit_file_sha256: fingerprint.eval_file_sha256 },
        eval_file_small: { advertised_name: 'default-small.nnue', reported_name: 'small.nnue', explicit_file_sha256: fingerprint.eval_file_small_sha256 },
      });
      expect(JSON.stringify(identity)).not.toContain(dir);
      const options = { threads: 2, hash_mb: 64, skill_level: null };
      expect(reusableLocalIdentity(identity, fingerprint, options, 2)).toBe(true);
      expect(reusableLocalIdentity(identity, fingerprint, { ...options, threads: 1 }, 2)).toBe(false);
      const { uci_observations: _legacyMissing, ...legacy } = identity;
      expect(reusableLocalIdentity(legacy, fingerprint, options, 2)).toBe(false);
      vi.stubEnv('STOCKFISH_EVAL_FILE_SMALL', big);
      expect(localFingerprint(path)).toBeNull();
      const aliased = new StockfishEngine(path);
      try {
        await aliased.start();
        await aliased.setOption('Threads', 2);
        await aliased.setOption('Hash', 64);
        const observations = (await aliased.evaluateMulti(START_FEN, 16, 2)).local_identity?.uci_observations;
        expect(observations?.eval_file.explicit_file_sha256).toBeNull();
        expect(observations?.eval_file_small.explicit_file_sha256).toBeNull();
      } finally { await aliased.quit(); }
      vi.stubEnv('STOCKFISH_EVAL_FILE_SMALL', small);
      const script = readFileSync(path, 'utf8');
      for (const [mode, extra, field] of [
        ['conflicting-threads', 'info string Using 1 thread\n', 'threads'],
        ['unexpected-network', 'info string NNUE evaluation using unexpected.nnue (fake)\n', 'network'],
      ] as const) {
        const contradictory = join(dir, mode + '.cjs');
        // Emit a contradictory observation BEFORE the expected ones; later
        // valid messages must not restore the trust lost in this search.
        writeFileSync(contradictory, script.replace(
          "process.stdout.write('info string Using '",
          'process.stdout.write(' + JSON.stringify(extra) + "); process.stdout.write('info string Using '",
        ), { mode: 0o700 });
        const session = new StockfishEngine(contradictory);
        try {
          await session.start();
          await session.setOption('Threads', 2);
          await session.setOption('Hash', 64);
          const conflicting = (await session.evaluateMulti(START_FEN, 16, 2)).local_identity!;
          if (field === 'threads') expect(conflicting.uci_observations?.threads_reported).toBeNull();
          else {
            expect(conflicting.uci_observations?.eval_file.explicit_file_sha256).toBeNull();
            expect(conflicting.uci_observations?.eval_file_small.explicit_file_sha256).toBeNull();
          }
          expect(reusableLocalIdentity(conflicting, localFingerprint(contradictory), options, 2)).toBe(false);
        } finally { await session.quit(); }
      }
      writeFileSync(big, 'changed network');
      expect(reusableLocalIdentity(identity, localFingerprint(path), options, 2)).toBe(false);
      const changed = await engine.evaluateMulti(START_FEN, 16, 2);
      expect(changed.local_identity?.uci_observations?.eval_file.explicit_file_sha256).toBeNull();
      expect(reusableLocalIdentity(changed.local_identity!, localFingerprint(path), options, 2)).toBe(false);
      expect(digestFile(dir)).toBeNull();
    } finally { await engine.quit(); vi.unstubAllEnvs(); }
  });

  it('does not compare candidate scores from different completed depths', async () => {
    const engine = new StockfishEngine(fakeUci('mixed-depth'));
    try {
      await engine.start();
      const result = await engine.evaluateMulti(START_FEN, 16, 3);
      expect(result.candidates.map((c) => c.multipv)).toEqual([1]);
    } finally {
      await engine.quit();
    }
  });

  it('rejects a scored root whose final bestmove contradicts rank-one evidence', async () => {
    const engine = new StockfishEngine(fakeUci('mismatched-bestmove'));
    try {
      await engine.start();
      await expect(engine.evaluateMulti(START_FEN, 16, 3)).rejects.toThrow('engine_inconsistent_pv');
    } finally {
      await engine.quit();
    }
  });

  it('rejects inconsistent or illegal roots in single-PV searches too', async () => {
    for (const mode of ['mismatched-single', 'illegal-root'] as const) {
      const engine = new StockfishEngine(fakeUci(mode));
      try {
        await engine.start();
        await expect(engine.evaluate(START_FEN, 16)).rejects.toThrow('engine_inconsistent_pv');
      } finally {
        await engine.quit();
      }
    }
  });

  it('rejects illegal UCI bestmove output before a bot or hint can use it', async () => {
    const engine = new StockfishEngine(fakeUci('illegal-root'));
    try {
      await engine.start();
      await expect(engine.bestMove(START_FEN, { depth: 8 })).rejects.toThrow('engine_illegal_bestmove');
    } finally {
      await engine.quit();
    }
  });

  it('rejects a legal move with no corresponding trustworthy scored principal variation', async () => {
    const engine = new StockfishEngine(fakeUci('nonfinite-score'));
    try {
      await engine.start();
      const result = await engine.evaluateMulti(START_FEN, 16, 3);
      expect(result.cp).toBeNull();
      expect(result.mate).toBeNull();
    } finally {
      await engine.quit();
    }
  });

  it('excludes an illegal second candidate instead of fabricating a unique best move', async () => {
    const engine = new StockfishEngine(fakeUci('invalid-second'));
    try {
      await engine.start();
      const result = await engine.evaluateMulti(START_FEN, 16, 3);
      expect(result.candidates.map((c) => c.multipv)).toEqual([1]);
      expect(result.candidates[0]?.pv).toEqual(['e2e4']);
    } finally {
      await engine.quit();
    }
  });

  it('cannot reinterpret MultiPV rank three as the missing second-best move', async () => {
    const engine = new StockfishEngine(fakeUci('missing-second'));
    try {
      await engine.start();
      const result = await engine.evaluateMulti(START_FEN, 16, 3);
      expect(result.candidates.map((c) => c.multipv)).toEqual([1]);
    } finally {
      await engine.quit();
    }
  });

  it('truncates a corrupt continuation before it can be presented as a legal line', async () => {
    const engine = new StockfishEngine(fakeUci('broken-continuation'));
    try {
      await engine.start();
      const result = await engine.evaluateMulti(START_FEN, 16, 1);
      expect(result.pv).toEqual(['e2e4', 'e7e5']);
      expect(result.candidates[0]?.pv).toEqual(['e2e4', 'e7e5']);
    } finally {
      await engine.quit();
    }
  });

  it('retains distinct equal-strength alternatives without manufacturing a large gap', async () => {
    const engine = new StockfishEngine(fakeUci('equal-candidates'));
    try {
      await engine.start();
      const result = await engine.evaluateMulti(START_FEN, 16, 3);
      expect(result.candidates.map((c) => c.multipv)).toEqual([1, 2]);
      expect(result.candidates.map((c) => c.cp)).toEqual([40, 39]);
      expect(result.candidates[0]!.cp! - result.candidates[1]!.cp!).toBe(1);
    } finally { await engine.quit(); }
  });

  it('never uses an upper/lower bound or a shallower rank to claim a unique best move', async () => {
    const engine = new StockfishEngine(fakeUci('bounded-score'));
    try {
      await engine.start();
      const result = await engine.evaluateMulti(START_FEN, 16, 3);
      expect(result.cp).toBe(20);
      expect(result.depth).toBe(14);
      expect(result.candidates.map((c) => c.multipv)).toEqual([1]);
    } finally { await engine.quit(); }
  });

  it('does not treat an impossible second candidate as an available alternative to a forced reply', async () => {
    const engine = new StockfishEngine(fakeUci('forced-reply'));
    try {
      await engine.start();
      const forcedFen = 'k6R/8/2K5/8/8/8/8/8 b - - 0 1';
      const result = await engine.evaluateMulti(forcedFen, 16, 3);
      expect(result.candidates.map((c) => c.multipv)).toEqual([1]);
      expect(result.candidates[0]?.pv).toEqual(['a8a7']);
    } finally { await engine.quit(); }
  });

  it('never treats nonfinite or incomplete UCI scores as numeric evidence', async () => {
    const engine = new StockfishEngine(fakeUci('nonfinite-score'));
    try {
      await engine.start();
      const result = await engine.evaluateMulti(START_FEN, 16, 3);
      expect(result.cp).toBeNull();
      expect(result.mate).toBeNull();
      expect(result.candidates).toEqual([]);
    } finally { await engine.quit(); }
  });

  it('rejects concurrent searches and option mutations instead of mixing UCI results', async () => {
    const engine = new StockfishEngine(fakeUci('slow-on-go'));
    try {
      await engine.start();
      const first = engine.evaluate(START_FEN, 16);
      await expect(engine.evaluate(START_FEN, 12)).rejects.toThrow('engine_busy');
      await expect(engine.evaluateMulti(START_FEN, 16, 3)).rejects.toThrow('engine_busy');
      await expect(engine.bestMove(START_FEN, { depth: 8 })).rejects.toThrow('engine_busy');
      await expect(engine.setOption('Hash', 32)).rejects.toThrow('engine_busy');
      await expect(engine.newGame()).rejects.toThrow('engine_busy');
      await expect(first).resolves.toMatchObject({ cp: 40, bestMoveUci: 'e2e4' });
      // Search admission must be released on success, without restarting.
      await expect(engine.bestMove(START_FEN, { depth: 8 })).resolves.toBe('e2e4');
    } finally {
      await engine.quit();
    }
  });

  it('keeps new-game and configuration handshakes exclusive before a search starts', async () => {
    const engine = new StockfishEngine(fakeUci('normal'));
    try {
      await engine.start();

      // A search started in the same tick must not interleave its position/go
      // commands with an outstanding ucinewgame/isready handshake.
      const reset = engine.newGame();
      await expect(engine.evaluate(START_FEN, 12)).rejects.toThrow('engine_busy');
      await expect(engine.setOption('Hash', 32)).rejects.toThrow('engine_busy');
      await expect(engine.name()).rejects.toThrow('engine_busy');
      await reset;

      const option = engine.setOption('Hash', 32);
      await expect(engine.bestMove(START_FEN, { depth: 12 })).rejects.toThrow('engine_busy');
      await option;

      // Exclusivity must be released after both control operations.
      await expect(engine.evaluate(START_FEN, 12)).resolves.toMatchObject({ cp: 40 });
      await expect(engine.name()).resolves.toBe('FakeFish');
    } finally {
      await engine.quit();
    }
  });

  it('shares a subprocess cap, reserves a play slot and recovers after failure', async () => {
    const previous=process.env.STOCKFISH_MAX_PROCESSES;
    process.env.STOCKFISH_MAX_PROCESSES='2';
    const analysis=new StockfishEngine(fakeUci('normal'));
    const another=new StockfishEngine(fakeUci('normal'));
    const play=new StockfishEngine(fakeUci('normal'),'play');
    const overflow=new StockfishEngine(fakeUci('normal'),'play');
    try {
      await analysis.start();
      await expect(another.start()).rejects.toThrow('engine_busy');
      await play.start();
      await expect(overflow.start()).rejects.toThrow('engine_busy');
      await analysis.quit();
      await play.quit();
      const broken=new StockfishEngine(fakeUci('crash-on-start'));
      await expect(broken.start()).rejects.toThrow();
      await broken.quit();
      await another.start();
      expect(another.isReady()).toBe(true);
    } finally {
      await Promise.all([analysis,another,play,overflow].map(e=>e.quit()));
      if(previous===undefined)delete process.env.STOCKFISH_MAX_PROCESSES;else process.env.STOCKFISH_MAX_PROCESSES=previous;
    }
  });

  it('does not accept further work on a terminated process', async () => {
    const engine = new StockfishEngine(fakeUci('normal'));
    await engine.start();
    await engine.quit();
    await expect(engine.evaluate(START_FEN, 12)).rejects.toThrow('engine_not_ready');
  });

  it('rejects promptly if the child exits while starting', async () => {
    const engine = new StockfishEngine(fakeUci('crash-on-start'));
    await expect(engine.start()).rejects.toThrow();
    expect(engine.isReady()).toBe(false);
    await engine.quit();
  });

  it('rejects promptly if the child exits mid-search', async () => {
    const engine = new StockfishEngine(fakeUci('crash-on-go'));
    await engine.start();
    await expect(engine.evaluate(START_FEN, 16)).rejects.toThrow();
    await engine.quit();
  });

  it('rejects pending search and force-kills an uncooperative child on quit', async () => {
    const engine = new StockfishEngine(fakeUci('hang-on-go'));
    await engine.start();
    const search = engine.evaluate(START_FEN, 16);
    const assertion = expect(search).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 30));
    await engine.quit();
    await assertion;
    expect(engine.isReady()).toBe(false);
  });

  it('rejects newline injection before issuing any UCI command', async () => {
    const engine = new StockfishEngine(fakeUci('normal'));
    try {
      await engine.start();
      await expect(engine.evaluate(START_FEN + '\nquit', 16)).rejects.toThrow('newline');
      await expect(engine.setOption('Hash\nquit', 64)).rejects.toThrow('newline');
    } finally {
      await engine.quit();
    }
  });
});
