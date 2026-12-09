import { describe, expect, it, vi } from 'vitest';
import type { AnalysisEngine } from '../src/chess/engine.js';
import type { EngineMultiEval } from '../src/chess/stockfish.js';
import { Chess } from 'chess.js';

// No live authentication, settings, disk, game database, or network access.
const mocks = vi.hoisted(() => ({ createAnalysisEngine: vi.fn(), digest: 'a'.repeat(64), net: 'c'.repeat(64), backend: 'local' as 'local' | 'chessapi' }));
vi.mock('../src/chess/stockfish.js', () => ({ configuredLocalFingerprint: () => ({
  binary_sha256: mocks.digest, eval_file_sha256: mocks.net, eval_file_small_sha256: 'd'.repeat(64),
}) }));
vi.mock('../src/db.js', () => ({
  db: { prepare: vi.fn(() => { throw new Error('unexpected database access'); }) },
  getSetting: () => null,
}));
vi.mock('../src/config.js', () => ({
  config: { stockfishPathHint: undefined, projectRoot: '/unused-test-root' },
}));
vi.mock('../src/auth/middleware.js', () => ({
  requireAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
    c.set('user', { id: 940001 });
    await next();
  },
}));
vi.mock('../src/chess/engine.js', () => ({
  createAnalysisEngine: mocks.createAnalysisEngine,
  engineBackend: () => mocks.backend,
}));

import router from '../src/routes/analyze.js';

const CHECKMATE = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
const failed: EngineMultiEval = {
  cp: null, mate: null, bestMoveUci: null, pv: [], depth: 0, candidates: [],
};
const factualMate: EngineMultiEval = {
  cp: null, mate: 0, bestMoveUci: null, pv: [], depth: 0, candidates: [],
};

describe('isolated ad-hoc position engine score contract', () => {
  it('returns a rule-derived 75-move draw for either backend without inventing search evidence',async()=>{
    mocks.createAnalysisEngine.mockReset();
    const fen='4k2r/8/8/8/8/8/8/R3K3 w - - 150 80';
    try{
      for(const backend of ['local','chessapi'] as const){
        mocks.backend=backend;
        const response=await router.request('/position',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fen,depth:8,lines:3})});
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({fen,cp:0,mate:null,depth:0,lines:[],engine_provenance:{actual_backend:'unknown',searches:[{kind:'terminal',depth:null,candidate_count:0,rank_one_nodes:null,search_limit:null}]}});
      }
      expect(mocks.createAnalysisEngine).not.toHaveBeenCalled();
      mocks.backend='local';
      const request=(f:string)=>router.request('/position',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fen:f,depth:8,lines:3})});
      mocks.createAnalysisEngine.mockReturnValue({kind:'local',start:async()=>{},setOption:async()=>{},quit:async()=>{},evaluateMulti:async()=>factualMate});
      expect(await (await request(CHECKMATE.replace(' - 1 3',' - 150 80'))).json()).toMatchObject({cp:null,mate:0});
      expect(mocks.createAnalysisEngine).toHaveBeenCalledTimes(1);
      mocks.createAnalysisEngine.mockReturnValue({kind:'local',start:async()=>{},setOption:async()=>{},quit:async()=>{},evaluateMulti:async()=>({cp:30,mate:null,depth:8,bestMoveUci:'a1a2',pv:['a1a2'],candidates:[{cp:30,mate:null,pv:['a1a2'],multipv:1}]})});
      expect(await (await request(fen.replace('150','149'))).json()).toMatchObject({cp:30,depth:8,lines:[{uci:'a1a2'}]});
      expect(mocks.createAnalysisEngine).toHaveBeenCalledTimes(2);
    }finally{mocks.backend='local';}
  });

  it('rejects missing score on checkmate and does not cache it as a valid terminal result', async () => {
    mocks.createAnalysisEngine.mockReset();
    let score = failed;
    const quit = vi.fn(async () => undefined);
    const evaluateMulti = vi.fn(async (): Promise<EngineMultiEval> => score);
    const engine: AnalysisEngine = {
      kind: 'local',
      start: async () => undefined,
      setOption: async () => undefined,
      newGame: async () => undefined,
      evaluateMulti,
      quit,
    };
    mocks.createAnalysisEngine.mockReturnValue(engine);

    const request = () => router.request('/position', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fen: CHECKMATE, depth: 16, lines: 3 }),
    });

    const invalidResponse = await request();
    expect(invalidResponse.status).toBe(503);
    expect(await invalidResponse.json()).toEqual({ error: 'engine_error' });
    score = factualMate;
    const validResponse = await request();
    expect(validResponse.status).toBe(200);
    expect(await validResponse.json()).toMatchObject({ fen: CHECKMATE, depth: 0, lines: [] });

    const cachedResponse = await request();
    expect(cachedResponse.status).toBe(200);
    // Unknown provenance is never cacheable, even for a valid terminal result.
    expect(mocks.createAnalysisEngine).toHaveBeenCalledTimes(3);
    expect(evaluateMulti).toHaveBeenCalledTimes(3);
    expect(quit).toHaveBeenCalledTimes(3);
  });

  it('rejects contradictory terminal scores and filters invalid rank gaps on a nonterminal position',async()=>{
    mocks.createAnalysisEngine.mockReset();
    let score:EngineMultiEval={...factualMate,cp:0,mate:null};
    mocks.createAnalysisEngine.mockImplementation(()=>({
      kind:'local',start:async()=>{},setOption:async()=>{},newGame:async()=>{},quit:async()=>{},
      evaluateMulti:async()=>score,
    }));
    const request=(fen:string)=>router.request('/position',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({fen,depth:8,lines:3})});
    expect((await request(CHECKMATE)).status).toBe(503);
    score={...factualMate};
    expect(await (await request(CHECKMATE)).json()).toMatchObject({
      cp:null,mate:0,engine_provenance:{searches:[{kind:'terminal',candidate_count:0}]},
    });
    const fen=new Chess().fen();
    expect((await request(fen)).status).toBe(503); // mate zero is not a nonterminal score
    score={cp:20,mate:null,depth:8,bestMoveUci:'e2e4',pv:['e2e4'],candidates:[
      {cp:20,mate:null,pv:['e2e4'],multipv:1},
      {cp:null,mate:null,pv:['d2d4'],multipv:2},
      {cp:10,mate:null,pv:['g1f3'],multipv:3},
    ]};
    const ok=await request(fen);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({cp:20,mate:null,lines:[{uci:'e2e4'}],
      engine_provenance:{searches:[{kind:'search',candidate_count:1}]}});
  });

  it.each(['/position', '/variation-move'])('binds %s to observed local binary and options; unknown or hosted results cannot poison the cache', async path => {
    mocks.createAnalysisEngine.mockReset();
    mocks.digest = 'a'.repeat(64);
    mocks.net = 'c'.repeat(64);
    mocks.backend = 'local';
    let actualDigest = mocks.digest;
    let actualNet = mocks.net;
    let threads = 2;
    let known = true;
    let shallow = false;
    let partial = false;
    let observedLimit=true;
    let searches = 0;
    mocks.createAnalysisEngine.mockImplementation((): AnalysisEngine => ({
      kind: mocks.backend, start: async () => {}, quit: async () => {},
      setOption: async () => {}, newGame: async () => {},
      evaluateMulti: async (fen, _depth, n): Promise<EngineMultiEval> => {
        searches++;
        const board = new Chess(fen);
        const uci = board.turn() === 'w' ? 'e2e4' : 'e7e5';
        const alternatives = board.moves({ verbose: true })
          .map(m => m.from + m.to + (m.promotion ?? '')).filter(m => m !== uci);
        return { cp: 20, mate: null, bestMoveUci: uci, pv: [uci], depth: shallow ? 7 : 8,
          ...(observedLimit?{rank_one_nodes:1234,search_limit:{kind:'depth' as const,value:_depth}}:{}),
          candidates: [uci, ...alternatives].slice(0, partial ? 1 : n)
            .map((move, i) => ({ cp: 20 - i, mate: null, pv: [move], multipv: i + 1 })),
          ...(known ? { local_identity: { uci_name: 'Fake Stockfish', binary_sha256: actualDigest,
            options_sent: { threads, hash_mb: 64, skill_level: null },
            uci_observations: {
              spin_options: {
                threads: { default: 1, min: 1, max: 8 }, hash_mb: { default: 16, min: 1, max: 128 },
                skill_level: { default: 20, min: 0, max: 20 }, multipv: { default: 1, min: 1, max: 8 },
              },
              threads_reported: threads, limit_strength_default: false, other_options_sent: false,
              eval_file: { advertised_name: 'default.nnue', reported_name: 'big.nnue', explicit_file_sha256: actualNet },
              eval_file_small: { advertised_name: 'small.nnue', reported_name: 'small.nnue', explicit_file_sha256: 'd'.repeat(64) },
            } } } : {}) };
      },
    }));
    const fen = new Chess().fen();
    const request = async () => {
      const response = await router.request(path, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(path === '/position' ? { fen, depth: 8, lines: 2 } : { fen_before: fen, move_uci: 'e2e4', depth: 8 }),
      });
      expect(response.status).toBe(200);
      const body = await response.json() as any;
      return body.quality?.engine_provenance ?? body.engine_provenance;
    };
    const count = path === '/position' ? 1 : 2;
    expect(await request()).toMatchObject({ actual_backend: 'local', local: { binary_sha256: actualDigest } });
    await request();
    expect(searches).toBe(count);
    mocks.digest = 'b'.repeat(64); // replacement after cache population
    await request(); // actual mismatches current configured file
    await request();
    expect(searches).toBe(3 * count);
    actualDigest = mocks.digest;
    threads = 1;
    await request(); await request();
    expect(searches).toBe(5 * count);
    threads = 2; shallow = true;
    await request(); await request();
    expect(searches).toBe(7 * count);
    shallow = false; known = false;
    expect(await request()).toMatchObject({ actual_backend: 'unknown', local: null });
    await request();
    expect(searches).toBe(9 * count);
    known = true;
    await request(); await request();
    expect(searches).toBe(10 * count);
    mocks.backend = 'chessapi';
    expect(await request()).toMatchObject({ configured_backend: 'chessapi', actual_backend: 'local' });
    await request();
    expect(searches).toBe(12 * count);
    known = false;
    expect(await request()).toMatchObject({ configured_backend: 'chessapi', actual_backend: 'unknown', local: null });
    await request();
    expect(searches).toBe(14 * count);
    mocks.backend = 'local';
    known = true;
    mocks.net = 'e'.repeat(64);
    await request(); await request();
    expect(searches).toBe(16 * count);
    actualNet = mocks.net;
    await request(); await request();
    expect(searches).toBe(17 * count);
    mocks.digest = 'f'.repeat(64);
    actualDigest = mocks.digest;
    partial = true;
    await request(); await request();
    expect(searches).toBe(19 * count); // incomplete MultiPV must not populate the cache
    partial = false;
    await request(); await request();
    expect(searches).toBe(20 * count);
    mocks.digest='1'.repeat(64);actualDigest=mocks.digest;
    observedLimit=false;
    await request();await request();
    expect(searches).toBe(22*count); // missing search telemetry remains displayable but not reusable
    observedLimit=true;
    await request();await request();
    expect(searches).toBe(23*count);
  });
});
