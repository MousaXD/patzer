import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync, appendFileSync, truncateSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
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
      engine_provenance: { version: 4, evidence_score_perspective: 'side_to_move', position_mode: 'uci_history', configured_backend: 'local', actual_backend: 'local',
        score_perspective: 'white', requested_depth: 8, requested_multipv: 3,
        local: { uci_name: expect.stringMatching(/Stockfish/i),
          binary_sha256: createHash('sha256').update(readFileSync(enginePath!)).digest('hex'),
          options_sent: { skill_level: 20 },
          uci_observations: {
            eval_file: { advertised_name: expect.stringMatching(/\.nnue$/), reported_name: expect.stringMatching(/\.nnue$/), explicit_file_sha256: null },
            eval_file_small: { advertised_name: expect.stringMatching(/\.nnue$/), reported_name: expect.stringMatching(/\.nnue$/), explicit_file_sha256: null },
          } },
        positions: expect.arrayContaining([expect.objectContaining({ kind: 'terminal', depth: 0, candidate_count: 0, evidence: {cp:null,mate:0,best:null,pv:[],candidates:[],book_eligible:null} })]) },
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

  it('archives real root evidence, rejects corrupt ranks/scores, and reuses explicit networks across a fresh process', async () => {
    const dir = mkdtempSync(join(tmp, 'nnue-'));
    const big = join(dir, 'big.nnue'), small = join(dir, 'small.nnue');
    db.prepare("INSERT INTO games(id,user_id,source,pgn,user_color,result) VALUES(6,1,'imported',?,'white',NULL)").run(altFour);
    const oldThreads = process.env.STOCKFISH_THREADS;
    const oldHash = process.env.STOCKFISH_HASH;
    const oldBig = process.env.STOCKFISH_EVAL_FILE, oldSmall = process.env.STOCKFISH_EVAL_FILE_SMALL;
    const restore = (key: string, old: string | undefined) => {
      if (old === undefined) delete process.env[key]; else process.env[key] = old;
    };
    try {
      execFileSync(enginePath!, [], {cwd:dir,input:'export_net big.nnue small.nnue\nquit\n',timeout:20_000,stdio:['pipe','pipe','pipe']});
      Object.assign(process.env,{STOCKFISH_THREADS:'1',STOCKFISH_HASH:'16',STOCKFISH_EVAL_FILE:big,STOCKFISH_EVAL_FILE_SMALL:small});
      const first = await post(6);
      expect(first.status).toBe(200);
      const saved = await first.json() as {cached:boolean;analysis:{analysis_generation:number;engine_provenance:EngineProvenance}};
      expect(saved.cached).toBe(false);
      const descriptor = saved.analysis.engine_provenance;
      expect(descriptor).toMatchObject({version:4,position_mode:'uci_history'});
      expect(descriptor.positions).toHaveLength(5);
      expect(descriptor.positions.every(p=>p.candidate_count===3 && p.evidence?.candidates.length===3)).toBe(true);
      const initial = descriptor.positions[0]!.evidence!;
      expect(initial.candidates[0]).toEqual([initial.best,initial.cp,initial.mate]);
      const spy = vi.spyOn(stockfish.prototype,'evaluateMulti');
      try {
        const second = await post(6);
        expect(second.status).toBe(200);
        expect(await second.json()).toMatchObject({cached:true,analysis:{analysis_generation:saved.analysis.analysis_generation}});
        expect(spy).not.toHaveBeenCalled();
      } finally {spy.mockRestore();}
      // Fresh Node process, same disposable SQLite and exact network bytes.
      const sessionSecret = (await import('../src/config.js')).config.sessionSecret;
      const child = execFileSync(process.execPath,['--import','tsx','--input-type=module','-e',
        `const {default:route}=await import('./server/src/routes/analyze.ts');
          const response=await route.request('/',{method:'POST',headers:{Cookie:process.env.PATZER_QA_COOKIE,'Content-Type':'application/json'},body:JSON.stringify({game_id:6,depth:8})});
          const data=await response.json();console.log(JSON.stringify({status:response.status,cached:data.cached,generation:data.analysis?.analysis_generation}));`],
        {encoding:'utf8',timeout:30_000,env:{PATH:process.env.PATH,HOME:process.env.HOME,DB_PATH:process.env.DB_PATH,
          SESSION_SECRET:sessionSecret,ENGINE_BACKEND:'local',STOCKFISH_PATH:enginePath,STOCKFISH_THREADS:'1',STOCKFISH_HASH:'16',
          STOCKFISH_EVAL_FILE:big,STOCKFISH_EVAL_FILE_SMALL:small,PATZER_QA_COOKIE:cookie}});
      expect(JSON.parse(child.trim().split('\n').at(-1)!)).toEqual({status:200,cached:true,generation:saved.analysis.analysis_generation});
      const update = db.prepare('UPDATE analyses SET engine_provenance_json=? WHERE game_id=6');
      const original = JSON.stringify(descriptor);
      for (const corrupt of [
        (p:EngineProvenance)=>{p.positions[1]!.history_sha256='0'.repeat(64);},
        (p:EngineProvenance)=>{p.positions[1]!.rank_one_nodes=0;},
        (p:EngineProvenance)=>{p.positions[0]!.evidence!.cp=123456;},
        (p:EngineProvenance)=>{p.positions[0]!.evidence!.candidates[1]![1]=999999;p.positions[0]!.evidence!.candidates[1]![2]=null;},
        (p:EngineProvenance)=>{p.positions[0]!.candidate_count=0;p.positions[0]!.evidence!.candidates=[];},
        (p:EngineProvenance)=>{p.positions[0]!.evidence!.candidates[1]=p.positions[0]!.evidence!.candidates[0]!;},
        (p:EngineProvenance)=>{p.positions[0]!.evidence!.candidates[0]![0]='a1a8';},
        (p:EngineProvenance)=>{p.positions[1]!.evidence!.pv=['a1a8'];},
        (p:EngineProvenance)=>{p.positions[4]!.evidence!.book_eligible=true;},
      ]) {
        const bad=structuredClone(descriptor); corrupt(bad); update.run(JSON.stringify(bad));
        expect(await (await games('/6',{headers:{Cookie:cookie}})).json()).toMatchObject({analysis_status:'invalid',analysis:null});
      }
      update.run(original);
      // A legacy v1 descriptor remains readable but cannot prove candidate
      // evidence and cannot satisfy the current computation cache.
      const historical=structuredClone(descriptor);
      historical.version=1;delete historical.evidence_score_perspective;delete historical.position_mode;
      historical.positions.forEach(p=>{delete p.evidence;delete p.history_sha256;delete p.rank_one_nodes;});
      update.run(JSON.stringify(historical));
      expect(await (await games('/6',{headers:{Cookie:cookie}})).json()).toMatchObject({analysis_status:'valid'});
      update.run(original);
      // Mutate real selected network bytes; force startup to fail so the
      // assertion is specifically a cache miss, not a new invalid NNUE run.
      const size=statSync(big).size;
      const start=vi.spyOn(stockfish.prototype,'start').mockRejectedValueOnce(new Error('injected cache-miss probe'));
      try {
        appendFileSync(big,Buffer.from([0]));
        expect((await post(6)).status).toBe(503);
        expect(start).toHaveBeenCalledTimes(1);
      } finally {truncateSync(big,size);start.mockRestore();}
      expect(await (await post(6)).json()).toMatchObject({cached:true,analysis:{analysis_generation:saved.analysis.analysis_generation}});
      process.env.STOCKFISH_HASH='32';
      const changed=await post(6);
      expect(changed.status).toBe(200);
      expect(await changed.json()).toMatchObject({cached:false,analysis:{engine_provenance:{local:{options_sent:{hash_mb:32}}}}});
    } finally {
      restore('STOCKFISH_THREADS',oldThreads);restore('STOCKFISH_HASH',oldHash);
      restore('STOCKFISH_EVAL_FILE',oldBig);restore('STOCKFISH_EVAL_FILE_SMALL',oldSmall);
      db.prepare('DELETE FROM games WHERE id=6').run();rmSync(dir,{recursive:true,force:true});
    }
  }, 60_000);

  it('rejects a newly archived Black-first actor mismatch without rewriting historical rows',async()=>{
    const pgn='[SetUp "1"]\n[FEN "rnbqkbnr/pppppppp/8/8/8/5P2/PPPPP1PP/RNBQKBNR b KQkq - 0 1"]\n\n1... e5 2. g4 Qh4# 0-1';
    db.prepare("INSERT INTO games(id,user_id,source,pgn,user_color,result) VALUES(7,1,'imported',?,'black','win')").run(pgn);
    try {
      const fresh=await post(7);
      expect(fresh.status).toBe(200);
      const json=await fresh.json() as {analysis:{key_moments:{side:string;ply:number}[];engine_provenance:EngineProvenance}};
      const moments=json.analysis.key_moments;
      expect(moments.length).toBeGreaterThan(0);
      const bad=moments.map(m=>({...m,side:m.ply%2===1?'white':'black'}));
      db.prepare('UPDATE analyses SET key_moments_json=? WHERE game_id=7').run(JSON.stringify(bad));
      expect(await (await games('/7',{headers:{Cookie:cookie}})).json()).toMatchObject({analysis_status:'invalid',analysis:null});
      // A v2 historical descriptor explicitly preserves the old projection
      // behavior, but can no longer qualify as a fresh local cache hit.
      const legacy=structuredClone(json.analysis.engine_provenance);
      legacy.version=2;legacy.position_mode='fen_only';legacy.positions.forEach(p=>{delete p.history_sha256;delete p.rank_one_nodes;});
      db.prepare('UPDATE analyses SET engine_provenance_json=? WHERE game_id=7').run(JSON.stringify(legacy));
      expect(await (await games('/7',{headers:{Cookie:cookie}})).json()).toMatchObject({analysis_status:'valid',analysis:{legacy_key_moment_actor_corrected:true}});
      expect(db.prepare('SELECT key_moments_json AS raw FROM analyses WHERE game_id=7').get()).toEqual({raw:JSON.stringify(bad)});
    }finally{db.prepare('DELETE FROM games WHERE id=7').run();}
  },60000);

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
          { requested_multipv: 3, depth: 8, candidate_count: 3, kind: 'search' }],
      } } });
      expect(await request('/variation-move', variationBody)).toMatchObject({ quality: { engine_provenance: { actual_backend: 'local' } } });
      expect(spy).toHaveBeenCalledTimes(6);
    } finally { spy.mockRestore(); }
  }, 60_000);

  it('classifies a real missed mate for the black actor without using white-relative loss',async()=>{
    // Fool's mate threat: Black has Qh4#, but plays d6 instead.
    const fen='rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq g3 0 2';
    const response=await analyze('/variation-move',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},
      body:JSON.stringify({fen_before:fen,move_uci:'d7d6',depth:8})});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({quality:{
      classification:'miss',is_best:false,best_move_uci:'d8h4',mate_before:-1,mate_after:null,
      centipawn_loss:1000,engine_provenance:{version:2,position_mode:'fen_only'},
    }});
  },60000);

  it('archives rule-derived automatic draws without fabricating search observations',async()=>{
    const pgn='[SetUp "1"]\n[FEN "4k2r/8/8/8/8/8/8/R3K3 w - - 149 80"]\n\n80. Ra2 1/2-1/2';
    const id=Number(db.prepare("INSERT INTO games(user_id,source,external_id,pgn,user_color,result) VALUES(1,'imported','qa-auto-draw',?,'white','draw')").run(pgn).lastInsertRowid);
    try{
      const response=await post(id);
      expect(response.status).toBe(200);
      const body=await response.json() as {analysis:{engine_provenance:EngineProvenance}};
      const archive=body.analysis.engine_provenance;
      expect(archive.version).toBe(4);
      expect(archive.positions[0]!.rank_one_nodes).toBeGreaterThan(0);
      expect(archive.positions.at(-1)).toMatchObject({kind:'automatic_draw',rank_one_nodes:null,history_sha256:null,depth:0,candidate_count:0,evidence:{cp:0,mate:null}});
      archive.positions.at(-1)!.kind='claimed_draw';
      db.prepare('UPDATE analyses SET engine_provenance_json=? WHERE game_id=?').run(JSON.stringify(archive),id);
      expect(await (await games('/'+id,{headers:{Cookie:cookie}})).json()).toMatchObject({analysis_stale:true,analysis:null});
    }finally{db.prepare('DELETE FROM games WHERE id=?').run(id);}
  },60000);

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
      this: InstanceType<typeof stockfish>, fen, depth, lines, history,
    ) {
      if (first) {
        first = false;
        signalEntered();
        await release;
      }
      return original.call(this, fen, depth, lines, history);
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
