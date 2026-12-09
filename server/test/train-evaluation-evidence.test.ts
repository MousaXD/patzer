import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import { randomUUID } from 'node:crypto';
import { saveFixtureAnalysis } from './fixtures/admittedAnalysis.js';

const mocks = vi.hoisted(() => ({ create: vi.fn(), start: vi.fn(), evaluate: vi.fn(), quit: vi.fn() }));
vi.mock('../src/chess/engine.js', () => ({ createAnalysisEngine: mocks.create }));

const scratch = mkdtempSync(join(tmpdir(), 'patzer-train-evidence-'));
process.env.DB_PATH = join(scratch, 'train.db');
let db: typeof import('../src/db.js')['db'];
let router: typeof import('../src/routes/train.js')['default'];
let cookie: string;

const stamp = { source_revision: 0, analysis_generation: 1 };
const unavailable = { ok: null, engine: false, error: 'evaluation_unavailable' };
const score = (cp: unknown, mate: unknown) => ({ cp, mate });

function currentStamp(gameId = 1) {
  return db.prepare('SELECT g.analysis_epoch, g.source_revision, a.analysis_generation FROM games g JOIN analyses a ON a.game_id=g.id WHERE g.id=?').get(gameId) as typeof stamp & { analysis_epoch: number };
}
async function check(uci = 'g1f3', game_id = 1, captured: typeof stamp & { analysis_epoch?: number } = currentStamp(game_id), signal?:AbortSignal) {
  const response = await router.request('/check', {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({ game_id, ply: 1, ...captured, step: 0, uci }),
  });
  return { status: response.status, body: await response.json() };
}

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  router = (await import('../src/routes/train.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  db.prepare("INSERT INTO users (id,username,password_hash,role) VALUES (1,'me','x','user')").run();
  db.prepare("INSERT INTO profiles (user_id,display_name) VALUES (1,'Me')").run();
  cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;

  function addGame(id: number, board: Chess, played: string, best: string, bestSan: string) {
    board.move(played);
    db.prepare(`INSERT INTO games (id,user_id,source,pgn,white,black,result,user_color)
      VALUES (?,1,'played',?,'Me','Opponent','loss','white')`).run(id, board.pgn());
    saveFixtureAnalysis(db, id, { scores: [600, 0], best: { 1: bestSan } });
  }
  addGame(1, new Chess(), 'd4', 'e2e4', 'e4');
  addGame(2, new Chess('7k/5Q2/6K1/8/8/8/8/8 w - - 0 1'), 'Qd5', 'f7e8', 'Qe8#');
  addGame(3, new Chess('7k/5Q2/6K1/8/8/8/8/8 w - - 0 1'), 'Qd5', 'f7e6', 'Qe6');
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.create.mockReturnValue({
    start: mocks.start, setOption: async () => {}, evaluateMulti: mocks.evaluate, quit: mocks.quit,
  });
  mocks.start.mockResolvedValue(undefined);
  mocks.quit.mockResolvedValue(undefined);
});

afterAll(() => {
  db?.close();
  rmSync(scratch, { recursive: true, force: true });
});

describe('personal puzzle alternative evidence', () => {
  it.each([
    score(null, null), score(undefined, undefined), score(NaN, null),
    score(Infinity, null), score('0', null), score(null, 0), score(null, 1.5),
    score(null, Infinity), score(0, 1), score(0, undefined),
    score(1.5,null), score(100001,null), score(null,1000),
  ])('abstains on malformed score %j in either search', async (invalid) => {
    mocks.evaluate.mockResolvedValueOnce(invalid);
    expect(await check()).toEqual({ status: 200, body: unavailable });
    mocks.evaluate.mockResolvedValueOnce(score(0, null)).mockResolvedValueOnce(invalid);
    expect(await check()).toEqual({ status: 200, body: unavailable });
    expect(db.prepare('SELECT COUNT(*) AS n FROM puzzle_attempts').get()).toEqual({ n: 0 });
    expect(mocks.quit).toHaveBeenCalledTimes(2);
  });

  it('accepts genuine zero scores and compares mate from the mover perspective', async () => {
    mocks.evaluate.mockResolvedValue(score(0, null));
    expect(await check()).toEqual({ status: 200, body: { ok: true } });
    mocks.evaluate.mockResolvedValueOnce(score(null, -2)).mockResolvedValueOnce(score(null, 2));
    expect(await check()).toEqual({ status: 200, body: { ok: false } });
    mocks.evaluate.mockResolvedValueOnce(score(null, -2)).mockResolvedValueOnce(score(null, -3));
    expect(await check()).toEqual({ status: 200, body: { ok: true } });
  });

  it('does not substitute a saturated centipawn estimate for a winning mate search', async()=>{
    mocks.evaluate.mockResolvedValueOnce(score(null,-3)).mockResolvedValueOnce(score(-10000,null));
    expect(await check()).toEqual({status:200,body:unavailable});
  });

  it('uses board-proven mate and stalemate without requesting an engine score', async () => {
    expect(await check('f7g7', 2)).toEqual({ status: 200, body: { ok: true } });
    expect(await check('f7e6', 2)).toEqual({ status: 200, body: { ok: false } });
    expect(await check('f7c4', 3)).toEqual({ status: 200, body: { ok: true } });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('does not penalize engine startup, transport, or busy failures', async () => {
    mocks.create.mockImplementationOnce(() => { throw new Error('engine missing'); });
    expect(await check()).toEqual({ status: 200, body: unavailable });
    mocks.start.mockRejectedValueOnce(new Error('startup failed'));
    expect(await check()).toEqual({ status: 200, body: unavailable });
    mocks.evaluate.mockRejectedValueOnce(new Error('network timeout'));
    expect(await check()).toEqual({ status: 200, body: unavailable });

    let release!: (value: unknown) => void;
    let started!: () => void;
    const searching = new Promise<void>((resolve) => { started = resolve; });
    mocks.evaluate.mockImplementationOnce(() => { started(); return new Promise((resolve) => { release = resolve; }); });
    const pending = check();
    await searching;
    expect(await check()).toEqual({ status: 429, body: { error: 'already_analyzing' } });
    release(score(null, null));
    expect(await pending).toEqual({ status: 200, body: unavailable });
    expect(db.prepare('SELECT COUNT(*) AS n FROM puzzle_attempts').get()).toEqual({ n: 0 });
  });

  it('abstains when shutdown fails after otherwise valid evidence',async()=>{
    mocks.evaluate.mockResolvedValue(score(0,null));
    mocks.quit.mockRejectedValueOnce(new Error('engine_exit_timeout'));
    expect(await check()).toEqual({status:200,body:unavailable});
    expect(db.prepare('SELECT COUNT(*) AS n FROM puzzle_attempts').get()).toEqual({n:0});
  });

  it('cancels native work on request abort and does not deliver its late score',async()=>{
    const controller=new AbortController();
    let finish!:(value:unknown)=>void;
    let entered!:()=>void;
    const started=new Promise<void>(resolve=>{entered=resolve;});
    mocks.evaluate.mockImplementationOnce(()=>{entered();return new Promise(resolve=>{finish=resolve;});});
    const pending=check('g1f3',1,currentStamp(),controller.signal);
    await started;
    controller.abort();
    expect(mocks.quit).toHaveBeenCalled();
    finish(score(0,null));
    expect(await pending).toEqual({status:200,body:unavailable});
    expect(mocks.evaluate).toHaveBeenCalledTimes(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM puzzle_attempts').get()).toEqual({n:0});
  });

  it('rejects a revoked original browser session after teardown even with a valid score',async()=>{
    const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
    const original=cookie;
    const signed=createSession(1);
    cookie=SESSION_COOKIE_NAME+'='+encodeURIComponent(signed);
    mocks.evaluate.mockResolvedValue(score(0,null));
    mocks.quit.mockImplementationOnce(async()=>{
      db.prepare('DELETE FROM sessions WHERE token=?').run(signed.split('.')[0]);
    });
    try{
      expect(await check()).toEqual({status:403,body:{error:'analysis_session_revoked'}});
      expect(db.prepare('SELECT COUNT(*) AS n FROM puzzle_attempts').get()).toEqual({n:0});
    }finally{cookie=original;}
  });

  it('reports stale when source changes during unavailable evidence', async () => {
    mocks.evaluate.mockImplementationOnce(async () => {
      db.prepare('UPDATE analyses SET analysis_generation = 2 WHERE game_id = 1').run();
      throw new Error('network timeout');
    });
    expect(await check()).toEqual({ status: 409, body: { error: 'stale_puzzle' } });
    expect(db.prepare('SELECT COUNT(*) AS n FROM puzzle_attempts').get()).toEqual({ n: 0 });
    db.prepare('UPDATE analyses SET analysis_generation = 1 WHERE game_id = 1').run();
  });

  it('rejects an otherwise valid alternative when the exact payload changes during engine shutdown', async () => {
    const original = db.prepare('SELECT moves_json FROM analyses WHERE game_id = 1').get() as { moves_json: string };
    mocks.evaluate.mockResolvedValue(score(0, null));
    mocks.quit.mockImplementationOnce(async () => {
      // Semantically identical, still admitted, same stamp, different raw evidence.
      db.prepare('UPDATE analyses SET moves_json = ? WHERE game_id = 1').run(' ' + original.moves_json);
    });
    try {
      expect(await check()).toEqual({ status: 409, body: { error: 'stale_puzzle' } });
    } finally {
      db.prepare('UPDATE analyses SET moves_json = ? WHERE game_id = 1').run(original.moves_json);
    }
  });

  it('compares actual SQLite text bytes during async puzzle checks even with identical decoded text',async()=>{
    const old=db.prepare('SELECT opening_name FROM analyses WHERE game_id=1').get() as {opening_name:string|null};
    db.exec("UPDATE analyses SET opening_name=CAST(X'80' AS TEXT) WHERE game_id=1");
    const captured=currentStamp();
    const decode=()=>db.prepare('SELECT opening_name FROM analyses WHERE game_id=1').get();
    const before=decode();
    mocks.evaluate.mockResolvedValue(score(0,null));
    try{
      expect(await check()).toEqual({status:200,body:{ok:true}});
      mocks.quit.mockImplementationOnce(async()=>{
        db.exec("UPDATE analyses SET opening_name=CAST(X'81' AS TEXT) WHERE game_id=1");
        expect(decode()).toEqual(before);
        // Controlled fixture holds the epoch fixed solely to isolate byte comparison.
        db.prepare('UPDATE games SET analysis_epoch=? WHERE id=1').run(captured.analysis_epoch);
      });
      expect(await check()).toEqual({status:409,body:{error:'stale_puzzle'}});
    }finally{db.prepare('UPDATE analyses SET opening_name=? WHERE game_id=1').run(old.opening_name);}
  });

  it('rejects byte-identical evidence ABA during engine shutdown and stale submission', async () => {
    const captured = currentStamp();
    const original = db.prepare('SELECT moves_json FROM analyses WHERE game_id=1').get() as { moves_json: string };
    mocks.evaluate.mockResolvedValue(score(0, null));
    mocks.quit.mockImplementationOnce(async () => {
      db.prepare('UPDATE analyses SET moves_json=? WHERE game_id=1').run('[]');
      db.prepare('UPDATE analyses SET moves_json=? WHERE game_id=1').run(original.moves_json);
    });
    expect(await check('g1f3', 1, captured)).toEqual({ status: 409, body: { error: 'stale_puzzle' } });
    expect(await check('g1f3', 1, stamp)).toEqual({ status: 409, body: { error: 'stale_puzzle' } });
    expect(await check()).toEqual({ status: 200, body: { ok: true } });
    const attempt = (snapshot: typeof captured) => router.request('/attempt', {
      method:'POST', headers:{Cookie:cookie,'Content-Type':'application/json'},
      body:JSON.stringify({game_id:1,ply:1,...snapshot,solved:true,attempted_uci:'e2e4'}),
    });
    expect((await attempt(captured)).status).toBe(409);
    expect(db.prepare('SELECT COUNT(*) AS n FROM puzzle_attempts').get()).toEqual({ n: 0 });
    expect((await attempt(currentStamp())).status).toBe(200);
    db.prepare('DELETE FROM puzzle_attempts WHERE game_id=1').run();
  });

  it('rejects PGN ABA during a successful search', async () => {
    const original = db.prepare('SELECT pgn FROM games WHERE id = 1').get() as { pgn: string };
    mocks.evaluate.mockImplementationOnce(async () => {
      db.prepare('UPDATE games SET pgn = ? WHERE id = 1').run('1. e4 *');
      db.prepare('UPDATE games SET pgn = ? WHERE id = 1').run(original.pgn);
      return score(0, null);
    }).mockResolvedValueOnce(score(0, null));
    expect(await check()).toEqual({ status: 409, body: { error: 'stale_puzzle' } });
    expect(db.prepare('SELECT COUNT(*) AS n FROM puzzle_attempts').get()).toEqual({ n: 0 });
  });
  it('records an actual alternative mating line, with an owner and operation bound receipt',async()=>{
    const operation_id=randomUUID();
    const today=new Date().toISOString().slice(0,10);
    const snapshot={game_id:2,ply:1,owner_id:1,...currentStamp(2),operation_id,today};
    const post=async(path:string,body:object)=>{
      const r=await router.request(path,{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(body)});
      return {status:r.status,body:await r.json()};
    };
    const proof=await post('/check',{...snapshot,step:0,uci:'f7g7'});
    expect(proof.status).toBe(200);
    const mateBoard=new Chess('7k/5Q2/6K1/8/8/8/8/8 w - - 0 1');mateBoard.move('Qg7#');
    expect(proof.body).toMatchObject({ok:true,operation_id,alternative_kind:'terminal_mate',completion_scope:'position_solved',result_fen:mateBoard.fen()});
    expect(mocks.create).not.toHaveBeenCalled();
    const attempt={...snapshot,solved:true,attempted_uci:'f7g7',played_line:['f7g7'],alternative_receipt:(proof.body as {alternative_receipt:string}).alternative_receipt};
    expect((await post('/attempt',{...attempt,operation_id:randomUUID()})).status).toBe(409);
    expect((await post('/attempt',{...attempt,played_line:['f7e8']})).status).toBe(409);
    const yesterday=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
    expect(await post('/attempt',{...attempt,today:yesterday})).toMatchObject({status:409,body:{error:'invalid_alternative_receipt'}});
    const saved=await post('/attempt',attempt);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({counted:true,done:true,verification:'verified_alternative',completion_scope:'position_solved',alternative_kind:'terminal_mate',operation_id});
    expect(await post('/attempt',attempt)).toEqual(saved);
    const event=db.prepare('SELECT played_line_json,alternative_kind,event_version FROM personal_practice_events WHERE operation_id=?').get(operation_id);
    expect(event).toEqual({played_line_json:'["f7g7"]',alternative_kind:'terminal_mate',event_version:2});
    db.prepare('DELETE FROM puzzle_attempts WHERE game_id=2').run();
    db.prepare('UPDATE games SET analysis_epoch=analysis_epoch+1 WHERE id=2').run();
    expect((await post('/attempt',{...attempt,...currentStamp(2),operation_id:randomUUID()})).status).toBe(409);
  });

  it('binds alternative evidence to the exact offered day and calendar revision, while preserving committed replay',async()=>{
    const {changeStudyCalendar,studyCalendar}=await import('../src/chess/studyCalendar.js');
    const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
    const second=SESSION_COOKIE_NAME+'='+createSession(1);
    const board=new Chess('7k/5Q2/6K1/8/8/8/8/8 w - - 0 1');board.move('Qd5');
    db.prepare("INSERT INTO games(id,user_id,source,pgn,result,user_color) VALUES(70,1,'imported',?,'loss','white')").run(board.pgn());
    saveFixtureAnalysis(db,70,{scores:[600,0],best:{1:'Qe8#'}});
    const post=async(path:string,body:object,session=cookie)=>{const r=await router.request(path,{method:'POST',headers:{Cookie:session,'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:r.status,body:await r.json()};};
    const offer=async()=>{
      const r=await router.request('/next?owner_id=1&game_id=70&ply=1',{headers:{Cookie:cookie}});
      const {puzzle}=await r.json() as {puzzle:Record<string,unknown>};
      const {source_revision,analysis_generation,analysis_epoch,evidence_digest,study_day,study_offer}=puzzle;
      return {owner_id:1,game_id:70,ply:1,source_revision,analysis_generation,analysis_epoch,evidence_digest,study_day,study_offer};
    };
    const command=(revision:number,recall_enabled:boolean)=>({owner_id:1,revision,recall_enabled,timezone:'UTC',operation_id:randomUUID()});
    expect(changeStudyCalendar(1,command(0,true)).status).toBe(200);
    const initial=await offer(),operation_id=randomUUID();
    const input={...initial,operation_id,step:0,uci:'f7g7'};
    const proof=await post('/check',input);
    expect(proof).toMatchObject({status:200,body:{ok:true,alternative_kind:'terminal_mate'}});
    const attempt={...initial,operation_id,solved:true,attempted_uci:'f7g7',played_line:['f7g7'],alternative_receipt:(proof.body as {alternative_receipt:string}).alternative_receipt};
    expect(changeStudyCalendar(1,command(1,false)).status).toBe(200);
    const refreshed=await offer();expect(refreshed.study_day).toBe(initial.study_day);expect(refreshed.study_offer).not.toBe(initial.study_offer);
    expect(await post('/attempt',attempt,second)).toMatchObject({status:409,body:{error:'study_day_stale'}});
    expect(await post('/attempt',{...attempt,...refreshed},second)).toMatchObject({status:409,body:{error:'invalid_alternative_receipt'}});
    expect(await post('/check',{...input,study_day:undefined,study_offer:undefined},second)).toMatchObject({status:409,body:{error:'study_day_stale'}});
    expect(db.prepare('SELECT COUNT(*) n FROM personal_practice_events WHERE game_id=70').get()).toEqual({n:0});
    const freshProof=await post('/check',{...input,...refreshed},second);
    const freshAttempt={...attempt,...refreshed,alternative_receipt:(freshProof.body as {alternative_receipt:string}).alternative_receipt};
    const saved=await post('/attempt',freshAttempt,second);expect(saved).toMatchObject({status:200,body:{counted:true,verification:'verified_alternative'}});
    const event=db.prepare('SELECT study_day,study_calendar_revision,alternative_evidence_json FROM personal_practice_events WHERE game_id=70').get() as {study_day:string;study_calendar_revision:number;alternative_evidence_json:string};
    expect(event.study_calendar_revision).toBe(2);expect(JSON.parse(event.alternative_evidence_json)).toMatchObject({study_day:event.study_day,study_calendar_revision:2});
    expect(changeStudyCalendar(1,command(2,true)).status).toBe(200);expect(studyCalendar(1)?.revision).toBe(3);
    expect(await post('/attempt',freshAttempt)).toEqual(saved);
    expect(db.prepare('SELECT COUNT(*) n FROM personal_practice_events WHERE game_id=70').get()).toEqual({n:1});
  });

  it('does not mint late engine-estimate evidence after a concurrent calendar edit',async()=>{
    const {changeStudyCalendar,studyCalendar}=await import('../src/chess/studyCalendar.js');
    const current=studyCalendar(1);
    if(!current)expect(changeStudyCalendar(1,{owner_id:1,revision:0,timezone:'UTC',recall_enabled:true,operation_id:randomUUID()}).status).toBe(200);
    const board=new Chess();board.move('d4');
    db.prepare("INSERT INTO games(id,user_id,source,pgn,result,user_color) VALUES(71,1,'imported',?,'loss','white')").run(board.pgn());
    saveFixtureAnalysis(db,71,{scores:[600,0],best:{1:'e4'}});
    const response=await router.request('/next?owner_id=1&game_id=71&ply=1',{headers:{Cookie:cookie}});
    const {puzzle}=await response.json() as {puzzle:Record<string,unknown>};
    const {source_revision,analysis_generation,analysis_epoch,evidence_digest,study_day,study_offer}=puzzle;
    const captured=studyCalendar(1)!;
    mocks.evaluate.mockImplementationOnce(async()=>{
      expect(changeStudyCalendar(1,{owner_id:1,revision:captured.revision,timezone:captured.timezone,recall_enabled:!captured.recall_enabled,operation_id:randomUUID()}).status).toBe(200);
      return score(0,null);
    }).mockResolvedValueOnce(score(0,null));
    const check=await router.request('/check',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({owner_id:1,game_id:71,ply:1,source_revision,analysis_generation,analysis_epoch,evidence_digest,study_day,study_offer,operation_id:randomUUID(),step:0,uci:'g1f3'})});
    expect(check.status).toBe(409);expect(await check.json()).toEqual({error:'study_day_stale'});
    expect(mocks.quit).toHaveBeenCalledTimes(1);
    expect(db.prepare('SELECT COUNT(*) n FROM personal_practice_events WHERE game_id=71').get()).toEqual({n:0});
  });

});
