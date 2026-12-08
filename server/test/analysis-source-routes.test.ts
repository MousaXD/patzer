import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { EngineProvenance } from '../src/types.js';

// Real Hono + authenticated disposable SQLite + actual local Stockfish.
// Explicitly opt in to the bounded engine run, rather than invoking any
// hosted engine or touching a real user's database in CI.
const enginePath = process.env.PATZER_TEST_STOCKFISH;
const engineAvailable = !!enginePath && existsSync(enginePath);
const suite = engineAvailable ? describe : describe.skip;
const tmp = mkdtempSync(join(tmpdir(), 'patzer-analysis-source-http-'));
process.env.DB_PATH = join(tmp, 'source-http.sqlite');
process.env.ENGINE_BACKEND = 'local';
if (engineAvailable) process.env.STOCKFISH_PATH = enginePath;
const fools = '1. f3 e5 2. g4 Qh4# 0-1';
const scholars = '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0';
const altFour = '1. e4 e5 2. Nf3 Nc6 *';

suite('actual authenticated Hono engine-source cache, bounded Stockfish depth 8', () => {
  let db: typeof import('../src/db.js')['db'];
  let analyze: (path: string, init?: RequestInit) => Response | Promise<Response>;
  let games: (path: string, init?: RequestInit) => Response | Promise<Response>;
  let cookie: string;
  let otherCookie: string;
  let stockfish: typeof import('../src/chess/stockfish.js')['StockfishEngine'];
  const source = (id: number) => db.prepare('SELECT source_hash, source_revision, moves_json FROM analyses WHERE game_id = ?')
    .get(id) as { source_hash: string | null; source_revision: number | null; moves_json: string } | undefined;

  beforeAll(async () => {
    ({ db } = await import('../src/db.js'));
    const sessions = await import('../src/auth/sessions.js');
    analyze = (await import('../src/routes/analyze.js')).default.request.bind(
      (await import('../src/routes/analyze.js')).default,
    );
    games = (await import('../src/routes/games.js')).default.request.bind(
      (await import('../src/routes/games.js')).default,
    );
    stockfish = (await import('../src/chess/stockfish.js')).StockfishEngine;
    db.prepare("INSERT INTO users (id,username,password_hash,role) VALUES (1,'source_owner','x','user')").run();
    db.prepare("INSERT INTO users (id,username,password_hash,role) VALUES (2,'source_other','x','user')").run();
    db.prepare("INSERT INTO profiles (user_id,display_name) VALUES (1,'Source Owner')").run();
    db.prepare("INSERT INTO profiles (user_id,display_name) VALUES (2,'Source Other')").run();
    cookie = `${sessions.SESSION_COOKIE_NAME}=${encodeURIComponent(sessions.createSession(1))}`;
    otherCookie = `${sessions.SESSION_COOKIE_NAME}=${encodeURIComponent(sessions.createSession(2))}`;
    const insert = db.prepare(
      "INSERT INTO games (id,user_id,source,external_id,pgn,user_color,result) VALUES (?,1,'imported',? ,?,'white',NULL)",
    );
    insert.run(1, 'qa-source-1', fools);
    insert.run(2, 'qa-source-2', altFour);
    insert.run(3, 'qa-source-race', fools);
    insert.run(4, 'qa-source-aba', fools);
    insert.run(5, 'qa-source-corruption', fools);
  });

  afterAll(() => {
    try { db?.close(); } catch { /* nothing to close */ }
    rmSync(tmp, { recursive: true, force: true });
  });

  const post = (id: number, headers?: Record<string, string>, force = false) =>
    analyze('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(headers ?? { Cookie: cookie }) },
      body: JSON.stringify({ game_id: id, depth: 8, force }),
    });

  it('rejects nonowners and unauthenticated engine/game accesses', async () => {
    expect((await post(1, {})).status).toBe(401);
    expect((await post(1, { Cookie: otherCookie })).status).toBe(404);
    expect((await games('/1', { headers: { Cookie: otherCookie } })).status).toBe(404);
  });

  it('preserves default network observations but does not reuse ambiguous origin', async () => {
    const fresh = await post(1);
    expect(fresh.status).toBe(200);
    const freshBody = await fresh.json() as { analysis: Record<string, unknown> };
    expect(freshBody).toMatchObject({ cached: false, analysis: {
      source_revision: 0, analysis_generation: 1, score_perspective: 'white',
      engine_provenance: { version: 1, configured_backend: 'local', actual_backend: 'local',
        score_perspective: 'white', requested_depth: 8, requested_multipv: 3,
        local: { uci_name: expect.stringMatching(/Stockfish/i),
          binary_sha256: createHash('sha256').update(readFileSync(enginePath!)).digest('hex'),
          options_sent: { skill_level: 20 },
          uci_observations: {
            eval_file: { advertised_name: expect.stringMatching(/\.nnue$/), reported_name: expect.stringMatching(/\.nnue$/), explicit_file_sha256: null },
            eval_file_small: { advertised_name: expect.stringMatching(/\.nnue$/), reported_name: expect.stringMatching(/\.nnue$/), explicit_file_sha256: null },
          } },
        positions: expect.arrayContaining([{ kind: 'terminal', depth: 0, candidate_count: 0 }]) },
    } });
    const provenance = freshBody.analysis.engine_provenance as EngineProvenance;
    expect(provenance.positions).toHaveLength(5);
    const raw = db.prepare('SELECT engine_provenance_json FROM analyses WHERE game_id = 1').get() as { engine_provenance_json: string };
    expect(JSON.parse(raw.engine_provenance_json)).toEqual(provenance);
    expect(JSON.parse(source(1)!.moves_json)).toHaveLength(4);
    expect(source(1)!.source_hash).toMatch(/^[a-f0-9]{64}$/);
    const cached = await post(1);
    expect(cached.status).toBe(200);
    const repeated = await cached.json() as { analysis: { engine_provenance: EngineProvenance } };
    expect(repeated).toMatchObject({ cached: false, analysis: { analysis_generation: 2 } });
    const game = await games('/1', { headers: { Cookie: cookie } });
    expect(await game.json()).toMatchObject({ analysis_stale: false, analysis: { engine_provenance: repeated.analysis.engine_provenance } });
  }, 60_000);

  it('keeps legacy provenance visible but does not reuse unknown, wrong-build, shallow or corrupt evidence', async () => {
    const fresh = await post(5);
    expect(fresh.status).toBe(200);
    let body = await fresh.json() as { analysis: { engine_provenance: EngineProvenance; analysis_generation: number } };
    const update = db.prepare('UPDATE analyses SET engine_provenance_json = ? WHERE game_id = 5');
    const rerun = async () => {
      const previous = body.analysis.analysis_generation;
      const response = await post(5);
      expect(response.status).toBe(200);
      const next = await response.json() as typeof body & { cached: boolean };
      expect(next.cached).toBe(false);
      expect(next.analysis.analysis_generation).toBeGreaterThan(previous);
      body = next;
    };
    update.run(null);
    expect(await (await games('/5', { headers: { Cookie: cookie } })).json()).toMatchObject({ analysis_status: 'valid', analysis: { engine_provenance: null } });
    for (const raw of ['null', '[]', '{', ' '.repeat(256001)]) {
      update.run(raw);
      expect(await (await games('/5', { headers: { Cookie: cookie } })).json()).toMatchObject({ analysis_status: 'invalid', analysis: null });
    }
    await rerun();
    const wrongBuild = structuredClone(body.analysis.engine_provenance);
    wrongBuild.local!.binary_sha256 = '0'.repeat(64);
    update.run(JSON.stringify(wrongBuild));
    await rerun();
    const shallow = structuredClone(body.analysis.engine_provenance);
    shallow.positions[0]!.depth = 2; // median remains 8; one critical root did not reach depth
    update.run(JSON.stringify(shallow));
    await rerun();
    const invalid = structuredClone(body.analysis.engine_provenance);
    invalid.positions.pop();
    update.run(JSON.stringify(invalid));
    expect(await (await games('/5', { headers: { Cookie: cookie } })).json()).toMatchObject({ analysis_status: 'invalid', analysis: null });
    await rerun();
    const oldThreads = process.env.STOCKFISH_THREADS;
    process.env.STOCKFISH_THREADS = body.analysis.engine_provenance.local!.options_sent.threads === 1 ? '2' : '1';
    try { await rerun(); } finally {
      if (oldThreads === undefined) delete process.env.STOCKFISH_THREADS;
      else process.env.STOCKFISH_THREADS = oldThreads;
    }
    db.prepare('DELETE FROM analyses WHERE game_id = 5').run();
  }, 60_000);

  it('returns observed local provenance for both ad-hoc score perspectives but bypasses ambiguous network cache', async () => {
    const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const spy = vi.spyOn(stockfish.prototype, 'evaluateMulti');
    const request = async (path: string, body: object) => {
      const response = await analyze(path, {
        method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    try {
      const digest = createHash('sha256').update(readFileSync(enginePath!)).digest('hex');
      const positionBody = { fen, depth: 8, lines: 2 };
      const position = await request('/position', positionBody);
      expect(position).toMatchObject({
        score_perspective: 'side_to_move',
        engine_provenance: {
          actual_backend: 'local', configured_backend: 'local', score_perspective: 'side_to_move',
          local: { binary_sha256: digest, uci_name: expect.stringMatching(/Stockfish/i), options_sent: { threads: 2, hash_mb: 64, skill_level: null } },
          searches: [{ requested_multipv: 2, depth: 8, candidate_count: 2, kind: 'search' }],
        },
      });
      expect(await request('/position', positionBody)).toMatchObject({ engine_provenance: { actual_backend: 'local' } });
      expect(spy).toHaveBeenCalledTimes(2);
      const variationBody = { fen_before: fen, move_uci: 'e2e4', depth: 8 };
      const variation = await request('/variation-move', variationBody);
      expect(variation).toMatchObject({ quality: { score_perspective: 'white', engine_provenance: {
        score_perspective: 'white', actual_backend: 'local',
        local: { binary_sha256: digest },
        searches: [{ requested_multipv: 3, depth: 8, candidate_count: 3, kind: 'search' },
          { requested_multipv: 1, depth: 8, candidate_count: 1, kind: 'search' }],
      } } });
      expect(await request('/variation-move', variationBody)).toMatchObject({ quality: { engine_provenance: { actual_backend: 'local' } } });
      expect(spy).toHaveBeenCalledTimes(6);
    } finally { spy.mockRestore(); }
  }, 60_000);

  it('same game, different PGN rejects the old cache and persists new evidence', async () => {
    const oldRevision = source(1)!.source_revision!;
    db.prepare('UPDATE games SET pgn = ? WHERE id = 1').run(scholars);
    const staleGame = await games('/1', { headers: { Cookie: cookie } });
    expect((await staleGame.json() as { analysis_stale: boolean; analysis: unknown }))
      .toMatchObject({ analysis_stale: true, analysis: null });
    const listing = await games('/?limit=10', { headers: { Cookie: cookie } });
    const listed = (await listing.json()) as { games: {
      id: number; analyzed: number; accuracy_white: number | null;
    }[] };
    expect(listed.games.find((item) => item.id === 1)).toMatchObject({
      analyzed: 0, accuracy_white: null,
    });

    const staleFiltered = await games('/?analyzed=0&limit=10', { headers: { Cookie: cookie } });
    expect(((await staleFiltered.json()) as { games: { id: number }[] }).games.some((item) => item.id === 1))
      .toBe(true);
    const result = await post(1);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ cached: false });
    expect(JSON.parse(source(1)!.moves_json)).toHaveLength(7);
    expect(source(1)!.source_revision).toBe(oldRevision + 1);
    const freshFiltered = await games('/?analyzed=1&limit=10', { headers: { Cookie: cookie } });
    expect(((await freshFiltered.json()) as { games: { id: number }[] }).games.some((item) => item.id === 1))
      .toBe(true);
  }, 60_000);

  it('distinguishes missing and invalid evidence; bypasses a corrupt cache and restores a fresh generation', async () => {
    const readDetail = async () => (await games('/5', { headers: { Cookie: cookie } })).json();
    expect(await readDetail()).toMatchObject({ analysis: null, analysis_status: 'missing', analysis_stale: false });
    expect((await post(5)).status).toBe(200);
    const genuine = await readDetail() as { analysis: { accuracy_white: number; analysis_generation: number } };
    const generation = genuine.analysis.analysis_generation;
    const accuracy = genuine.analysis.accuracy_white === 50 ? 60 : 50;
    db.prepare('UPDATE analyses SET accuracy_white = ? WHERE game_id = 5').run(accuracy);
    expect(await readDetail()).toMatchObject({ analysis: null, analysis_status: 'invalid', analysis_stale: true });
    const list = await (await games('/?limit=10', {headers:{Cookie:cookie}})).json() as {games:{id:number}[]};
    expect(list.games.find(g=>g.id===5)).toMatchObject({analysis_candidate:1,analyzed:0,accuracy_white:null});
    const repaired = await post(5);
    expect(repaired.status).toBe(200);
    const repairedBody = await repaired.json() as { cached: boolean; analysis: { analysis_generation: number } };
    expect(repairedBody.cached).toBe(false);
    expect(repairedBody.analysis.analysis_generation).toBeGreaterThan(generation);
    db.prepare("UPDATE analyses SET phase_split_json = '{' WHERE game_id = 5").run();
    expect(await readDetail()).toMatchObject({ analysis: null, analysis_status: 'invalid' });
    const repairedAgain = await post(5);
    expect(repairedAgain.status).toBe(200);
    const repairedAgainBody = await repairedAgain.json() as typeof repairedBody;
    expect(repairedAgainBody.cached).toBe(false);
    expect(repairedAgainBody.analysis.analysis_generation).toBeGreaterThan(repairedBody.analysis.analysis_generation);
    expect(await readDetail()).toMatchObject({ analysis_status: 'valid' });
  }, 60_000);

  it('same ply count in another game never qualifies as an old cache hit', async () => {
    const first = await post(2);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ cached: false });
    db.prepare('UPDATE games SET pgn = ? WHERE id = 2').run('1. d4 d5 2. c4 e6 *');
    const second = await post(2);
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ cached: false });
    expect(JSON.parse(source(2)!.moves_json)[0].san).toBe('d4');
  }, 60_000);

  it('legacy NULL source identity never counts as a cache hit', async () => {
    db.prepare('UPDATE analyses SET source_hash = NULL, source_revision = NULL WHERE game_id = 2').run();
    const staleGame = await games('/2', { headers: { Cookie: cookie } });
    expect(await staleGame.json()).toMatchObject({ analysis_stale: true, analysis_unverified: true, analysis: null });
    const repaired = await post(2);
    expect(repaired.status).toBe(200);
    expect(await repaired.json()).toMatchObject({ cached: false });
    expect(source(2)!.source_hash).not.toBeNull();
  }, 60_000);

  it.each([
    ['simple mutation', 3, false],
    ['ABA mutation', 4, true],
  ] as const)('rejects real in-flight Stockfish work after %s', async (_name, id, aba) => {
    let signalEntered!: () => void;
    let signalRelease!: () => void;
    const entered = new Promise<void>((resolve) => { signalEntered = resolve; });
    const release = new Promise<void>((resolve) => { signalRelease = resolve; });
    const original = stockfish.prototype.evaluateMulti;
    let first = true;
    const spy = vi.spyOn(stockfish.prototype, 'evaluateMulti').mockImplementation(async function (
      this: InstanceType<typeof stockfish>, fen, depth, lines,
    ) {
      if (first) {
        first = false;
        signalEntered();
        await release;
      }
      return original.call(this, fen, depth, lines);
    });
    try {
      const inflight = post(id);
      await entered; // guaranteed the old PGN was captured before mutation
      db.prepare('UPDATE games SET pgn = ? WHERE id = ?').run(scholars, id);
      if (aba) db.prepare('UPDATE games SET pgn = ? WHERE id = ?').run(fools, id);
      signalRelease();
      const rejected = await inflight;
      expect(rejected.status).toBe(409);
      expect(await rejected.json()).toMatchObject({ error: 'analysis_source_changed', stale: true });
      expect(source(id)).toBeUndefined();
      expect((await games(`/${id}`, { headers: { Cookie: cookie } })).status).toBe(200);
    } finally {
      signalRelease();
      spy.mockRestore();
    }
    if (aba) {
      const repaired = await post(id);
      expect(repaired.status).toBe(200);
      expect(await repaired.json()).toMatchObject({ cached: false });
    }
  }, 60_000);
});
