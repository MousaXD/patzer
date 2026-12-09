import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_OWN_MOVES, afterTry, isDue, nextDay, positionAfter, puzzleLine, puzzleEvidence } from '../src/chess/gamePuzzles.js';
import { saveFixtureAnalysis } from './fixtures/admittedAnalysis.js';

// The routes open the real database on import, so point it at a throwaway
// file first.
const dir = mkdtempSync(join(tmpdir(), 'patzer-train-'));
process.env.DB_PATH = join(dir, 'train.db');

// White to move: Qxd8+ Qxd8 Rxd8# — two moves of yours, both forcing.
const BACK_RANK = '3r2k1/5ppp/5q2/8/8/8/3Q1PPP/3R2K1 w - - 0 1';
// White checks for ever: Qe4+ Kg8 Qe8+ Kh7 …
const CHECKS = '8/7k/8/4Q3/8/8/8/6K1 w - - 0 1';
const pgnAt = (fen: string, san: string) => `[SetUp "1"]\n[FEN "${fen}"]\n\n1. ${san} *`;
const backRankPgn = pgnAt(BACK_RANK, 'Qd3');
const checksPgn = pgnAt(CHECKS, 'Qd5');
const backRankAnalysis = { scores: [2000, 0], best: { 1: 'Qxd8+' }, pv: { 1: ['Qxd8+', 'Qxd8', 'Rxd8#'] } };
const checksAnalysis = { scores: [900, 100], best: { 1: 'Qe4+' } };

describe('the solution line', () => {
  it('labels only legally replayed evidence, without inventing unique solutions',()=>{
    expect(puzzleEvidence(BACK_RANK,['d2d8','f6d8','d1d8'])).toEqual({
      kind:'saved_continuation',terminal:'checkmate',player_moves:2,line_plies:3,
      evidence:'current_analysis_legal_replay',uniqueness:'not_established',
    });
    expect(puzzleEvidence('7k/5Q2/6K1/8/8/8/8/8 w - - 0 1',['f7g7'])).toMatchObject({kind:'mate_in_one',terminal:'checkmate'});
    expect(puzzleEvidence(BACK_RANK,['d2d5'])).toMatchObject({kind:'best_move_review',terminal:null});
    expect(puzzleEvidence(BACK_RANK,['d2d8','f6d8'])).toBeNull();
    expect(puzzleEvidence(BACK_RANK,['d2d8','f6d8','a1a8'])).toBeNull();
  });
  it('goes on while the engine line goes on with forcing moves', () => {
    const line = puzzleLine(BACK_RANK, 'd2d8', ['Qxd8+', 'Qxd8', 'Rxd8#', 'h6']);
    expect(line.uci).toEqual(['d2d8', 'f6d8', 'd1d8']);
    expect(line.san).toEqual(['Qxd8+', 'Qxd8', 'Rxd8#']);
  });

  it('stops before a quiet move', () => {
    expect(puzzleLine(BACK_RANK, 'd2d5', ['Qd5', 'h6', 'Qd7']).uci).toEqual(['d2d5']);
  });

  it(`has at most ${MAX_OWN_MOVES} of your moves`, () => {
    const line = puzzleLine(CHECKS, 'e5e4', ['Qe4+', 'Kg8', 'Qe8+', 'Kh7', 'Qe4+', 'Kg8', 'Qe8+', 'Kh7']);
    expect(line.uci.length).toBe(MAX_OWN_MOVES * 2 - 1);
    expect(line.san.at(-1)).toBe('Qe4+');
  });

  it('is just the best move when the engine line belongs to another move', () => {
    expect(puzzleLine(BACK_RANK, 'd2d8', ['Qd3', 'h6', 'Qxd8+']).san).toEqual(['Qxd8+']);
    expect(puzzleLine(BACK_RANK, 'd2d8', []).san).toEqual(['Qxd8+']);
  });

  it('is empty when the best move is not legal there', () => {
    expect(puzzleLine(BACK_RANK, 'e2e4', ['e4']).uci).toEqual([]);
  });

  it('replays to any point', () => {
    expect(positionAfter(BACK_RANK, ['d2d8', 'f6d8'], 2)).toBe('3q2k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 2');
    expect(positionAfter(BACK_RANK, ['a1a8'], 1)).toBeNull();
  });
});

describe('the review queue', () => {
  const today = '2026-09-30';

  it('counts days across the end of a month', () => {
    expect(nextDay(today)).toBe('2026-10-01');
  });

  it('a first try solved is done; missed comes back tomorrow', () => {
    expect(afterTry(null, true, today)).toEqual({ solved: 1, due_on: null, last_day: today, counts: true });
    expect(afterTry(null, false, today)).toEqual({ solved: 0, due_on: '2026-10-01', last_day: today, counts: true });
  });

  it('a second go the same day is practice and changes nothing', () => {
    const missed = afterTry(null, false, today);
    expect(afterTry(missed, true, today)).toMatchObject({ solved: 0, due_on: '2026-10-01', counts: false });
  });

  it('does not credit a backdated attempt after travel to an earlier calendar day', () => {
    const missed=afterTry(null,false,today);
    expect(afterTry(missed,true,'2026-09-29')).toEqual({...missed,counts:false});
  });

  it('solved at the first try on a later day is done; missed again, tomorrow again', () => {
    const missed = afterTry(null, false, today);
    expect(isDue(missed, today)).toBe(false);
    expect(isDue(missed, '2026-10-01')).toBe(true);
    expect(afterTry(missed, true, '2026-10-01')).toMatchObject({ solved: 1, due_on: null, counts: true });
    expect(afterTry(missed, false, '2026-10-01')).toMatchObject({ solved: 0, due_on: '2026-10-02', counts: true });
  });

  it('an old failed attempt (before the queue existed) is due', () => {
    expect(isDue({ solved: 0, due_on: null, last_day: null }, today)).toBe(true);
    expect(isDue({ solved: 1, due_on: null, last_day: null }, today)).toBe(false);
  });
});

describe('/api/train', () => {
  type Router = typeof import('../src/routes/train.js')['default'];
  let router: Router;
  let db: typeof import('../src/db.js')['db'];
  let cookie: string;
  const today = new Date().toISOString().slice(0, 10);

  /** Pretend a day went by. */
  function aDayLater() {
    db.prepare(`UPDATE puzzle_attempts SET last_day = date(last_day, '-1 day'), due_on = date(due_on, '-1 day')`).run();
  }

  function stamp(gameId = 1): { source_revision: number; analysis_generation: number } {
    return db.prepare(`SELECT source_revision, analysis_generation FROM analyses WHERE game_id = ?`).get(gameId) as {
      source_revision: number; analysis_generation: number;
    };
  }

  async function call<T>(path: string, body?: unknown): Promise<T> {
    // All first-party clients send the authoritative analysis snapshot that
    // was attached to the served puzzle; a stale-tab test uses raw requests
    // below to send a deliberately obsolete snapshot instead.
    const payload = body && (path === '/attempt' || path === '/check')
      ? { ...stamp(), ...body as object }
      : body;
    const res = await router.request(path, body === undefined
      ? { headers: { Cookie: cookie } }
      : { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    return res.json() as Promise<T>;
  }

  interface Next { puzzle: { game_id: number; ply: number; line: string[]; line_san: string[]; review: boolean } | null; due: number }

  beforeAll(async () => {
    ({ db } = await import('../src/db.js'));
    const { SCORING_VERSION } = await import('../src/chess/classifier.js');
    router = (await import('../src/routes/train.js')).default;
    const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
    db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'me', 'x', 'user')`).run();
    db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (1, 'Me')`).run();
    cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;

    db.prepare(`INSERT INTO games (id, user_id, source, pgn, white, black, result, end_time, user_color) VALUES (1, 1, 'played', ?, 'me', 'Bot', 'loss', '2026-09-01 10:00:00', 'white')`).run(backRankPgn);
    // Ply 1 is yours: you played Qd3 and missed the back-rank mate.
    const admitted = saveFixtureAnalysis(db, 1, backRankAnalysis);

    // Even a current and complete analysis is not a *personal* puzzle if the
    // import lacks a trustworthy side attribution. Never assume White.
    db.prepare(`INSERT INTO games (id, user_id, source, pgn, white, black, result, end_time, user_color)
      VALUES (2, 1, 'chesscom', ?, 'Unknown', 'Opponent', 'loss', '2026-09-02 10:00:00', NULL)`).run(backRankPgn);
    saveFixtureAnalysis(db, 2, backRankAnalysis);

    // Legacy analysis with no provenance is never allowed to create new
    // tactical positions even if it reports a recent classifier version.
    db.prepare(`INSERT INTO games (id, user_id, source, pgn, white, black, result, end_time, user_color)
      VALUES (3, 1, 'chesscom', ?, 'Me', 'Opponent', 'loss', '2026-09-03 10:00:00', 'white')`).run(backRankPgn);
    db.prepare(`INSERT INTO analyses (game_id, depth, moves_json, scoring_version)
      VALUES (3, 14, ?, ?)`).run(JSON.stringify(admitted.moves), SCORING_VERSION);
  });

  afterAll(() => {
    try { db.close(); } catch { /* ignore */ }
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves the whole line', async () => {
    const next = await call<Next>(`/next?today=${today}`);
    expect(next.puzzle).toMatchObject({ game_id: 1, ply: 1, line: ['d2d8', 'f6d8', 'd1d8'], line_san: ['Qxd8+', 'Qxd8', 'Rxd8#'], review: false });
    expect(next.puzzle).toMatchObject({exercise:{kind:'saved_continuation',terminal:'checkmate',player_moves:2,uniqueness:'not_established'}});
    expect(next.puzzle).toMatchObject(stamp());
    expect(next.due).toBe(0);
  });

  it('selects exactly the stamped Review position without falling back or writing practice', async () => {
    const epoch = (db.prepare('SELECT analysis_epoch FROM games WHERE id=1').get() as {analysis_epoch:number}).analysis_epoch;
    const params = new URLSearchParams({game_id:'1',ply:'1',owner_id:'1',source_revision:String(stamp().source_revision),analysis_generation:String(stamp().analysis_generation),analysis_epoch:String(epoch)});
    const request = (q:URLSearchParams) => router.request('/next?'+q, {headers:{Cookie:cookie}});
    const exact = await request(params);
    expect(await exact.json()).toMatchObject({target_status:'ready',puzzle:{game_id:1,ply:1,analysis_epoch:epoch}});
    const changed = (key:string,value:string) => {const q=new URLSearchParams(params);q.set(key,value);return q;};
    expect(await (await request(changed('ply','2'))).json()).toMatchObject({target_status:'unavailable',puzzle:null});
    expect(await (await request(changed('analysis_epoch',String(epoch+1)))).json()).toMatchObject({target_status:'stale',puzzle:null});
    expect(await (await request(changed('game_id','2'))).json()).toMatchObject({target_status:'unavailable',puzzle:null});
    expect((await request(changed('owner_id','2'))).status).toBe(409);
    const incomplete=new URLSearchParams(params);incomplete.delete('analysis_generation');
    expect((await request(incomplete)).status).toBe(400);
    expect(db.prepare('SELECT COUNT(*) AS n FROM puzzle_attempts').get()).toEqual({n:0});
  });

  it('serves what the coach needs to compare your game move with the better one', async () => {
    // The page shows your move on the board and asks the coach why the
    // engine's move beats it — with the eval after your move, like Game Review.
    const next = await call<Next>(`/next?today=${today}`);
    expect(next.puzzle).toMatchObject({ played_san: 'Qd3', played_uci: 'd2d3', eval_before_cp: 2000, eval_after_cp: 0, best_pv: ['Qxd8+', 'Qxd8', 'Rxd8#'] });
  });

  it('accepts the line, never your own game move', async () => {
    expect(await call('/check', { game_id: 1, ply: 1, step: 0, uci: 'd2d8' })).toEqual({ ok: true });
    expect(await call('/check', { game_id: 1, ply: 1, step: 2, uci: 'd1d8' })).toEqual({ ok: true });
    expect(await call('/check', { game_id: 1, ply: 1, step: 0, uci: 'd2d3' })).toEqual({ ok: false });
    expect(await call('/check', { game_id: 1, ply: 1, step: 0, uci: 'a1a8' })).toEqual({ ok: false });
    expect((await call<{ error: string }>('/check', { game_id: 1, ply: 1, step: 1, uci: 'f6d8' })).error).toBe('invalid_input');
  });

  it.runIf(Boolean(process.env.PATZER_TEST_STOCKFISH && existsSync(process.env.PATZER_TEST_STOCKFISH))
    && process.env.ENGINE_BACKEND === 'local'
    && process.env.STOCKFISH_PATH === process.env.PATZER_TEST_STOCKFISH)('evaluates a legal alternative with the pinned local engine without recording an attempt', async () => {
    const before = db.prepare('SELECT COUNT(*) AS n FROM puzzle_attempts').get();
    const result = await call<{ ok: boolean | null }>('/check', { game_id: 1, ply: 1, step: 0, uci: 'd2d5' });
    expect(typeof result.ok).toBe('boolean');
    expect(db.prepare('SELECT COUNT(*) AS n FROM puzzle_attempts').get()).toEqual(before);
  }, 30_000);

  it('brings a missed puzzle back the next day, and lets it go once solved', async () => {
    expect(await call('/attempt', { game_id: 1, ply: 1, solved: false, attempted_uci: 'd2d3', today })).toMatchObject({ counted: true, done: false });
    // Not again today — and "try again" the same day doesn't count.
    expect((await call<Next>(`/next?today=${today}`)).puzzle).toBeNull();
    expect(await call('/attempt', { game_id: 1, ply: 1, solved: true, today })).toMatchObject({ counted: false, done: false });

    aDayLater();
    const back = await call<Next>(`/next?today=${today}`);
    expect(back.puzzle).toMatchObject({ game_id: 1, ply: 1, review: true });
    expect(back.due).toBe(1);
    expect(await call('/attempt', { game_id: 1, ply: 1, solved: true, today })).toMatchObject({ counted: true, done: true });

    aDayLater();
    expect((await call<Next>(`/next?today=${today}`)).puzzle).toBeNull();
    expect(await call<{ solved: number; due: number }>(`/stats?today=${today}`)).toMatchObject({ solved: 1, due: 0 });
  });

  it('says not_found for a move that is no puzzle', async () => {
    const res = await router.request('/attempt', {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ game_id: 1, ply: 2, solved: true, ...stamp() }),
    });
    expect(res.status).toBe(404);
  });

  it('never invents a player color or uses a legacy unproven analysis', async () => {
    for (const id of [2, 3]) {
      const next = await call<Next>(`/next?game_id=${id}&today=${today}`);
      expect(next.puzzle).toBeNull();
      const res = await router.request('/attempt', {
        method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ game_id: id, ply: 1, solved: true, today, ...stamp() }),
      });
      expect(res.status).toBe(404);
    }
  });

  it('rejects stale training puzzles and excludes them from the review-due count after a source edit', async () => {
    // Mark the existing practice attempt as due to check the Review counter.
    db.prepare(`UPDATE puzzle_attempts SET solved = 0, due_on = '2000-01-01', last_day = '2000-01-01'
      WHERE user_id = 1 AND game_id = 1 AND ply = 1`).run();
    expect((await call<Next>(`/next?today=${today}`)).puzzle).toMatchObject({ game_id: 1, ply: 1, review: true });

    // Same scoring version, but a new authoritative PGN revision. Old engine
    // moves must be invisible on every Training read/check/write path.
    db.prepare(`UPDATE games SET pgn = '1. e4 e5 2. Nf3 Nc6 1-0' WHERE id = 1`).run();
    const next = await call<Next>(`/next?today=${today}`);
    expect(next).toMatchObject({ puzzle: null, due: 0 });
    const attempt = await router.request('/attempt', {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ game_id: 1, ply: 1, solved: true, today, ...stamp() }),
    });
    expect(attempt.status).toBe(404);
    const check = await router.request('/check', {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ game_id: 1, ply: 1, step: 0, uci: 'd2d8', ...stamp() }),
    });
    expect(check.status).toBe(404);
    expect(await call<{ due: number }>(`/stats?today=${today}`)).toMatchObject({ due: 0 });
  });

  it('does not revive a different old puzzle at the same ply after fresh reanalysis', async () => {
    db.prepare('UPDATE games SET pgn = ? WHERE id = 1').run(checksPgn);
    saveFixtureAnalysis(db, 1, checksAnalysis);

    // This is the *first* try of the new puzzle, not an overdue review of
    // Qxd8+ in the previous game. Its due count must also be zero.
    expect(await call<Next>(`/next?today=${today}`)).toMatchObject({
      puzzle: { game_id: 1, ply: 1, review: false, line: ['e5e4'] }, due: 0,
    });
    expect(await call('/attempt', { game_id: 1, ply: 1, solved: true, attempted_uci: 'e5e4', today }))
      .toMatchObject({ counted: true, done: true });
    expect(db.prepare(`SELECT fen, solution_uci, solved FROM puzzle_attempts WHERE user_id = 1 AND game_id = 1 AND ply = 1`).get())
      .toEqual({ fen: CHECKS, solution_uci: 'e5e4', solved: 1 });

    // A further game edit and fresh analysis brings back a different FEN at
    // ply 1; even a *solved* attempt at the previous position cannot hide it.
    db.prepare('UPDATE games SET pgn = ? WHERE id = 1').run(backRankPgn);
    saveFixtureAnalysis(db, 1, backRankAnalysis);
    expect(await call<Next>(`/next?today=${today}`)).toMatchObject({
      puzzle: { game_id: 1, ply: 1, review: false, line: ['d2d8', 'f6d8', 'd1d8'] }, due: 0,
    });
    expect(await call('/attempt', { game_id: 1, ply: 1, solved: false, attempted_uci: 'd2d3', today }))
      .toMatchObject({ counted: true, done: false });
    expect(db.prepare(`SELECT fen, solution_uci, solved FROM puzzle_attempts WHERE user_id = 1 AND game_id = 1 AND ply = 1`).get())
      .toEqual({ fen: BACK_RANK, solution_uci: 'd2d8', solved: 0 });
  });

  it('rejects a stale browser attempt and alternative-move check after fresh reanalysis', async () => {
    const snapshot = db.prepare(`SELECT source_revision, analysis_generation FROM analyses WHERE game_id = 1`).get() as {
      source_revision: number; analysis_generation: number;
    };
    const old = db.prepare(`SELECT fen, solution_uci, solved, due_on, last_day FROM puzzle_attempts
      WHERE user_id = 1 AND game_id = 1 AND ply = 1`).get();
    db.prepare('UPDATE games SET pgn = ? WHERE id = 1').run(checksPgn);
    saveFixtureAnalysis(db, 1, checksAnalysis);

    const staleAttempt = await router.request('/attempt', {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ game_id: 1, ply: 1, solved: true, attempted_uci: 'd2d8', today, ...snapshot }),
    });
    expect(staleAttempt.status).toBe(409);
    expect(await staleAttempt.json()).toEqual({ error: 'stale_puzzle' });
    expect(db.prepare(`SELECT fen, solution_uci, solved, due_on, last_day FROM puzzle_attempts
      WHERE user_id = 1 AND game_id = 1 AND ply = 1`).get()).toEqual(old);

    const staleCheck = await router.request('/check', {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ game_id: 1, ply: 1, step: 0, uci: 'd2d8', ...snapshot }),
    });
    expect(staleCheck.status).toBe(409);
    expect(await staleCheck.json()).toEqual({ error: 'stale_puzzle' });

    // Reanalysis of the *same* PGN also changes the authoritative engine
    // generation. Matching the source revision alone must not be sufficient.
    const afterEdit = stamp();
    db.prepare(`UPDATE analyses SET analysis_generation = analysis_generation + 1 WHERE game_id = 1`).run();
    const priorGeneration = await router.request('/attempt', {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ game_id: 1, ply: 1, solved: true, attempted_uci: 'e5e4', today, ...afterEdit }),
    });
    expect(priorGeneration.status).toBe(409);
    expect(await priorGeneration.json()).toEqual({ error: 'stale_puzzle' });
    expect(db.prepare(`SELECT fen, solution_uci, solved, due_on, last_day FROM puzzle_attempts
      WHERE user_id = 1 AND game_id = 1 AND ply = 1`).get()).toEqual(old);
    expect(await call<Next>(`/next?today=${today}`)).toMatchObject({
      puzzle: { game_id: 1, ply: 1, review: false, line: ['e5e4'] }, due: 0,
    });
  });

  it('does not declare training complete when the first 60 newer analyzed games have no fresh puzzles', async () => {
    const addGame = db.prepare(`INSERT INTO games
      (id, user_id, source, pgn, white, black, result, end_time, user_color)
      VALUES (?, 1, 'chesscom', '1. e4 e5 *', 'Me', 'Opponent', 'win', '2026-11-11 10:00:00', 'white')`);
    for (let i = 0; i < 60; i++) {
      const id = 100 + i;
      addGame.run(id);
      saveFixtureAnalysis(db, id);
    }
    // A legitimate eligible blunder is in game 1, ranked 61st. A scan that
    // imposes a global LIMIT 60 reports an empty queue incorrectly.
    const next = await call<Next>(`/next?today=${today}`);
    expect(next).toMatchObject({
      puzzle: { game_id: 1, ply: 1, review: false, line: ['e5e4'] }, due: 0,
    });
  });

  it('skips an unsaved puzzle for this request without recording or deleting its learning state', async () => {
    const original = await call<Next>(`/next?today=${today}`);
    expect(original.puzzle).toMatchObject({ game_id: 1, ply: 1 });
    const previous = db.prepare(`SELECT fen, solution_uci, solved, due_on, last_day FROM puzzle_attempts
      WHERE user_id = 1 AND game_id = 1 AND ply = 1`).get();
    const skipped = await call<Next>(`/next?today=${today}&skip=1:1`);
    expect(skipped).toMatchObject({ puzzle: null, due: 0 });
    expect(await call<Next>(`/next?today=${today}`)).toMatchObject({ puzzle: { game_id: 1, ply: 1 } });
    expect(db.prepare(`SELECT fen, solution_uci, solved, due_on, last_day FROM puzzle_attempts
      WHERE user_id = 1 AND game_id = 1 AND ply = 1`).get()).toEqual(previous);
  });
});
