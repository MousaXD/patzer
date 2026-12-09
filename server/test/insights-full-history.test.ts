import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveFixtureAnalysis } from './fixtures/admittedAnalysis.js';

const tmp = mkdtempSync(join(tmpdir(), 'patzer-full-stats-'));
process.env.DB_PATH = join(tmp, 'stats.db');
let db: typeof import('../src/db.js')['db'];
let route: { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let oldRoute: typeof route;
let cookie: string;

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  route = (await import('../src/routes/insightsV2.js')).default;
  oldRoute = (await import('../src/routes/insights.js')).default;
  db.prepare("INSERT INTO users (id,username,password_hash,role) VALUES (1,'stats','x','user')").run();
  db.prepare("INSERT INTO profiles (user_id,display_name) VALUES (1,'Stats')").run();
  cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;
  const game = db.prepare(`INSERT INTO games (id,user_id,source,external_id,pgn,white,black,result,end_time,user_color,time_class,eco,opening_name,rated)
    VALUES (?,1,'chesscom',?,'1. e4 *','stats','other','win',?,'white','rapid','C20','Kings Pawn',0)`);
  const writeAll = db.transaction(() => {
    for (let i = 1; i <= 260; i++) {
      game.run(i,`https://www.chess.com/game/live/${i}`, new Date(Date.UTC(2026,0,1,0,i)).toISOString());
      // Oldest legal engine-best move survives the former 200-row limit.
      if (i <= 230) saveFixtureAnalysis(db,i,i===1?{best:{1:'e4'}}:{});

    }
  });
  writeAll();
});
afterAll(() => { try { db.close(); } catch { /* noop */ } rmSync(tmp, { recursive: true, force: true }); });

describe('complete-history Insights aggregates', () => {
  it('counts all saved games for time class and openings, even without Stockfish analysis', async () => {
    const res = await route.request('/', { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    const json = await res.json() as {
      games_total: number;
      games_analyzed: number;
      time_class_stats: Record<string, { games: number; wins: number }>;
      opening_repertoire: { eco: string; played: number; wins: number; avg_accuracy: number | null }[];
      move_quality: { counts: Record<string, number> };
      accuracy_trend: unknown[];
    };
    expect(json.games_total).toBe(260);
    expect(json.time_class_stats.rapid).toMatchObject({ games: 260, wins: 260 });
    expect(json.opening_repertoire[0]).toMatchObject({ eco: 'C20', played: 260, wins: 260, avg_accuracy: 100 });
    expect(json.games_analyzed).toBe(230);
    expect(json.move_quality.counts.best).toBe(1);
    expect(json.move_quality.counts.excellent).toBe(229);
    expect(json.accuracy_trend).toHaveLength(50);
  });
  it('does not truncate even when an old optional limit=1 query parameter is supplied', async () => {
    const res = await route.request('/?limit=1', { headers: { Cookie: cookie } });
    const json = await res.json() as { games_analyzed: number; time_class_stats: Record<string, { games: number }> };
    expect(json.games_analyzed).toBe(230);
    expect(json.time_class_stats.rapid?.games).toBe(260);
  });
  it('Review list caps visible rows but reports the true collection size', async () => {
    const gamesRoute = (await import('../src/routes/games.js')).default;
    const res = await gamesRoute.request('/?limit=100', { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    const list = await res.json() as { total: number; games: unknown[] };
    expect(list.total).toBe(260);
    expect(list.games).toHaveLength(100);
  });
  it('bounds the rating series with exact lifetime counts, endpoints, extrema and owner scope',async()=>{
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(2,'rating-other','x','user')").run();
    const insert=db.prepare("INSERT INTO rating_history(game_id,user_id,time_class,rating_before,rating_after,rd_before,rd_after,created_at) VALUES(1,?,'rapid',1000,?,100,100,?)");
    db.transaction(()=>{
      for(let i=0;i<3001;i++)insert.run(1,i===143?500:i===1973?2700:1000+i%200,new Date(Date.UTC(2025,0,1,0,i)).toISOString());
      insert.run(2,9999,'2026-01-01T00:00:00.000Z');
    })();
    const res=await route.request('/',{headers:{Cookie:cookie}});
    const json=await res.json() as {rating_trajectory:Record<string,{t:string;r:number}[]>;rating_trajectory_counts:Record<string,number>};
    const points=json.rating_trajectory.rapid!;
    expect(json.rating_trajectory_counts.rapid).toBe(3001);
    expect(points.length).toBeLessThanOrEqual(320);
    expect(points[0]).toEqual({t:'2025-01-01T00:00:00.000Z',r:1000});
    expect(points.at(-1)).toEqual({t:new Date(Date.UTC(2025,0,1,0,3000)).toISOString(),r:1000});
    expect(Math.min(...points.map(p=>p.r))).toBe(500);
    expect(Math.max(...points.map(p=>p.r))).toBe(2700);
  });
  it('legacy Insights aggregates all 230 analyzed games too', async () => {
    const res = await oldRoute.request('/?limit=2', { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    const json = await res.json() as { games_analyzed: number };
    expect(json.games_analyzed).toBe(230);
  });
  it('keeps unknown results out of the opening score denominator and reports coverage',async()=>{
    db.prepare("UPDATE games SET result=NULL WHERE id=260").run();
    try {
      const res=await route.request('/',{headers:{Cookie:cookie}});
      const data=await res.json() as {opening_repertoire:unknown[]};
      expect(data.opening_repertoire[0]).toMatchObject({played:260,wins:259,results_known:259,other_results:1,analyzed_games:230,accuracy_games:230});
    } finally {db.prepare("UPDATE games SET result='win' WHERE id=260").run();}
  });
  it('normalizes legacy UTC timestamps, offset timestamps and identical instants in stable ID order',async()=>{
    const insert=db.prepare("INSERT INTO rating_history(game_id,user_id,time_class,rating_before,rating_after,rd_before,rd_after,created_at) VALUES(1,1,'blitz',1000,?,100,100,?)");
    insert.run(1001,'2026-11-01 08:30:00');
    insert.run(1002,'2026-11-01T01:30:00-07:00');
    insert.run(1003,'2026-11-01T01:30:00-08:00');
    const res=await route.request('/',{headers:{Cookie:cookie}});
    const data=await res.json() as {rating_trajectory:Record<string,{t:string;r:number}[]>};
    expect(data.rating_trajectory.blitz).toEqual([{t:'2026-11-01T08:30:00.000Z',r:1001},{t:'2026-11-01T08:30:00.000Z',r:1002},{t:'2026-11-01T09:30:00.000Z',r:1003}]);
  });
});
