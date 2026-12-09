import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { Chess } from 'chess.js';
import type { AnalysisEngine } from '../src/chess/engine.js';
import type { EngineMultiEval } from '../src/chess/stockfish.js';

const create = vi.hoisted(() => vi.fn());
vi.mock('../src/chess/engine.js', () => ({ createAnalysisEngine: create, engineBackend: () => 'local' }));

const scratch = mkdtempSync(join(tmpdir(), 'patzer-mcp-lifecycle-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.HOST = '127.0.0.1';
process.env.TRUST_PROXY = 'false';
process.env.PUBLIC_BASE_URL = '';
process.env.PATZER_LOCAL_MCP_GRANTS = 'true';
process.env.PATZER_LOCAL_MCP_COMPUTE = 'true';
process.env.ENGINE_BACKEND = 'local';
const base = 'http://127.0.0.1:8800';
const local = { incoming: { socket: { remoteAddress: '127.0.0.1', remoteFamily: 'IPv4' } } };
let db: typeof import('../src/db.js')['db'];
let grants: typeof import('../src/mcp/grants.js');
let signed: string;
let app: Hono;

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  grants = await import('../src/mcp/grants.js');
  const { createSession } = await import('../src/auth/sessions.js');
  const { grantRouteBoundary } = await import('../src/auth/middleware.js');
  app = new Hono();
  app.use('*', grantRouteBoundary);
  app.route('/api/analyze', (await import('../src/routes/analyze.js')).default);
  db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(1,'owner','x','user')").run();
  db.prepare("INSERT INTO profiles(user_id,display_name) VALUES(1,'Owner')").run();
  db.prepare("INSERT INTO games(id,user_id,source,pgn,result,user_color) VALUES(11,1,'imported','1. e4 e5 1-0','win','white')").run();
  signed = createSession(1);
});
beforeEach(() => {
  db.prepare('DELETE FROM games WHERE id=51').run();
  db.prepare('DELETE FROM analyses WHERE game_id=11').run();
  create.mockReset();
});
afterAll(() => { db?.close(); rmSync(scratch, { recursive: true, force: true }); });
function issue() {
  const grant = grants.issueReadGrant(signed, 1, 3600, 'local_analysis');
  if (!grant) throw new Error('grant issue failed');
  return grant;
}
function request(path: string, body: unknown, token?: string, cookie?:string) {
  const json = JSON.stringify(body);
  return app.request(base + path, {
    method: 'POST',
    headers: {
      Host: '127.0.0.1:8800', 'X-Requested-With': 'patzer',
      'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(json)),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(cookie?{Cookie:cookie}:{}),
    },
    body: json,
  }, local);
}
const score: EngineMultiEval = {
  cp: 20, mate: null, depth: 8, bestMoveUci: 'e2e4', pv: ['e2e4'],
  candidates: [{ cp: 20, mate: null, pv: ['e2e4'], multipv: 1 }],
};
function deferredEngine() {
  let entered!: () => void;
  let finish!: (value: EngineMultiEval) => void;
  let reject!: (error: Error) => void;
  const searching = new Promise<void>(resolve => { entered = resolve; });
  const pending = new Promise<EngineMultiEval>((resolve, fail) => { finish = resolve; reject = fail; });
  const quit = vi.fn(async () => { reject(new Error('engine stopped')); });
  const engine: AnalysisEngine = {
    kind: 'local', start: async () => {}, setOption: async () => {}, newGame: async () => {},
    evaluateMulti: async () => { entered(); return pending; }, quit,
  };
  create.mockReturnValue(engine);
  return { searching, finish, quit };
}
const position = { fen: new Chess().fen(), purpose: 'study', depth: 8, lines: 1 };
describe('MCP engine request lifecycle', () => {
  it('shares owner admission with other application analysis surfaces, including cancellation',async()=>{
    const {runOwnerAnalysis}=await import('../src/chess/engineProcessBudget.js');
    const {ownerAnalysisAdmission}=await import('../src/chess/analysisAgentWork.js');
    const g=issue();const controller=new AbortController();
    let finish!:()=>void;let entered!:()=>void;
    const started=new Promise<void>(resolve=>{entered=resolve;});
    const work=runOwnerAnalysis(db.name,1,async()=>{entered();await new Promise<void>(resolve=>{finish=resolve;});},controller.signal);
    const completion=expect(work).rejects.toThrow();
    try{
      await started;expect(ownerAnalysisAdmission.inUse).toBe(1);
      const busy=await request('/api/analyze/position',position,g.grant);expect(busy.status).toBe(429);expect(create).not.toHaveBeenCalled();
      controller.abort();
      expect(ownerAnalysisAdmission.hasOwner(1)).toBe(true);
      const stillBusy=await request('/api/analyze/position',position,g.grant);expect(stillBusy.status).toBe(429);
      expect(await runOwnerAnalysis(db.name,2,async()=>42)).toBe(42);
    }finally{finish?.();await completion;}
    expect(ownerAnalysisAdmission.inUse).toBe(0);
    const job=deferredEngine();const response=request('/api/analyze/position',position,g.grant);await job.searching;
    job.finish(score);expect((await response).status).toBe(200);
  });
  it('cancels an in-flight position search when the grant is revoked', async () => {
    const g = issue();
    const job = deferredEngine();
    const response = request('/api/analyze/position', position, g.grant);
    await job.searching;
    grants.revokeReadGrant(1, g.id);
    const r = await response;
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'mcp_compute_revoked' });
    expect(job.quit).toHaveBeenCalled();
  });
  it('cancels an in-flight game search when an unfinished rated game starts; no analysis committed', async () => {
    const g = issue();
    const job = deferredEngine();
    const response = request('/api/analyze', { game_id: 11, depth: 8 }, g.grant);
    await job.searching;
    db.prepare("INSERT INTO games(id,user_id,source,pgn,result,user_color,rated) VALUES(51,1,'pvp','1. e4 *',NULL,'white',1)").run();
    const r = await response;
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'mcp_active_rated_game' });
    expect(job.quit).toHaveBeenCalled();
    expect(db.prepare('SELECT * FROM analyses WHERE game_id=11').get()).toBeUndefined();
  });
  it('rechecks before returning a result even if completion precedes the next poll', async () => {
    const g = issue();
    const job = deferredEngine();
    const response = request('/api/analyze/position', position, g.grant);
    await job.searching;
    grants.revokeReadGrant(1, g.id);
    job.finish(score);
    const r = await response;
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'mcp_compute_revoked' });
  });
  it('rejects concurrent game and position computation by one grant owner', async () => {
    const g = issue();
    const job = deferredEngine();
    const response = request('/api/analyze/position', position, g.grant);
    await job.searching;
    const other = await request('/api/analyze', {game_id:11,depth:8},g.grant);
    expect(other.status).toBe(429);
    expect(await other.json()).toEqual({error:'mcp_compute_busy'});
    expect(create).toHaveBeenCalledTimes(1);
    job.finish(score);
    expect((await response).status).toBe(200);
    const next=deferredEngine();
    const again=request('/api/analyze/position',position,g.grant);
    await next.searching;
    next.finish(score);
    expect((await again).status).toBe(200);
  });
  it('shares owner admission across browser and MCP without blocking a different owner',async()=>{
    const sessions=await import('../src/auth/sessions.js');
    db.exec("INSERT INTO users(id,username,password_hash,role) VALUES(2,'other','x','user'); INSERT INTO profiles(user_id,display_name) VALUES(2,'Other')");
    const cookie=sessions.SESSION_COOKIE_NAME+'='+sessions.createSession(2);
    const browser=sessions.SESSION_COOKIE_NAME+'='+signed;
    const g=issue(), first=deferredEngine();
    const pending=request('/api/analyze/position',position,undefined,browser);
    await first.searching;
    expect(await (await request('/api/analyze',{game_id:11,depth:8},g.grant)).json()).toEqual({error:'mcp_compute_busy'});
    const second=deferredEngine();
    const other=request('/api/analyze/position',position,undefined,cookie);
    await second.searching;
    expect(create).toHaveBeenCalledTimes(2);
    first.finish(score);expect((await pending).status).toBe(200);
    second.finish(score);expect((await other).status).toBe(200);
  });
  it('cancels stalled browser game work on exact-payload epoch ABA',async()=>{
    const {saveFixtureAnalysis}=await import('./fixtures/admittedAnalysis.js');
    saveFixtureAnalysis(db,11);
    const before=db.prepare('SELECT moves_json FROM analyses WHERE game_id=11').get() as {moves_json:string};
    const {SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
    const job=deferredEngine();
    const pending=request('/api/analyze',{game_id:11,depth:8,force:true},undefined,SESSION_COOKIE_NAME+'='+signed);
    await job.searching;
    db.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=11").run();
    db.prepare('UPDATE analyses SET moves_json=? WHERE game_id=11').run(before.moves_json);
    const response=await pending;
    expect(response.status).toBe(409);expect(await response.json()).toMatchObject({error:'analysis_source_changed',stale:true});
    expect(job.quit).toHaveBeenCalled();
    expect(db.prepare('SELECT moves_json FROM analyses WHERE game_id=11').get()).toEqual(before);
  });
  it('cancels a browser search when its original session is destroyed',async()=>{
    const sessions=await import('../src/auth/sessions.js');
    const token=sessions.createSession(1),job=deferredEngine();
    const pending=request('/api/analyze/position',position,undefined,sessions.SESSION_COOKIE_NAME+'='+token);
    await job.searching;sessions.destroySession(token);
    const response=await pending;
    expect(response.status).toBe(403);expect(await response.json()).toEqual({error:'analysis_session_revoked'});
    expect(job.quit).toHaveBeenCalled();
  });
  it('rolls back new analysis if browser authority is revoked inside its write transaction',async()=>{
    const sessions=await import('../src/auth/sessions.js'),token=sessions.createSession(1);
    const raw=token.split('.')[0]!;
    const quit=vi.fn(async()=>{});
    create.mockReturnValue({kind:'local',start:async()=>{},setOption:async()=>{},newGame:async()=>{},quit,
      evaluateMulti:async(fen:string)=>{
        const uci=new Chess(fen).moves({verbose:true})[0]!.lan;
        return {...score,bestMoveUci:uci,pv:[uci],candidates:[{cp:20,mate:null,pv:[uci],multipv:1}]};
      }});
    db.exec(`CREATE TRIGGER revoke_browser_during_analysis AFTER INSERT ON analyses WHEN NEW.game_id=11
      BEGIN DELETE FROM sessions WHERE token='${raw}'; END`);
    try {
      const response=await request('/api/analyze',{game_id:11,depth:8},undefined,sessions.SESSION_COOKIE_NAME+'='+token);
      expect(response.status).toBe(403);expect(await response.json()).toEqual({error:'analysis_session_revoked'});
      expect(db.prepare('SELECT * FROM analyses WHERE game_id=11').get()).toBeUndefined();
      expect(sessions.sessionBelongsTo(token,1)).toBe(true); // transaction rollback, not an actual logout
    } finally {db.exec('DROP TRIGGER revoke_browser_during_analysis');sessions.destroySession(token);}
  });
  it('cancels the whole MCP position job at its bounded deadline',async()=>{
    const g=issue();
    const {MCP_POSITION_BUDGET_MS}=await import('../src/mcp/computeGuard.js');
    vi.useFakeTimers({toFake:['performance','setInterval','clearInterval']});
    try {
      const job=deferredEngine();
      const response=request('/api/analyze/position',position,g.grant);
      await job.searching;
      await vi.advanceTimersByTimeAsync(MCP_POSITION_BUDGET_MS+200);
      const r=await response;
      expect(r.status).toBe(504);
      expect(await r.json()).toEqual({error:'mcp_compute_timeout'});
      expect(job.quit).toHaveBeenCalled();
    } finally {vi.useRealTimers();}
  });
  it('allows an authorized job and releases its slot on completion', async () => {
    const g = issue();
    const job = deferredEngine();
    const response = request('/api/analyze/position', position, g.grant);
    await job.searching;
    job.finish(score);
    const r = await response;
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ lines: [{ uci: 'e2e4', cp: 20 }] });
  });
});
