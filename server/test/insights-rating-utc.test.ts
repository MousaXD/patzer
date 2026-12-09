import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Deliberately use the real Hono/auth/SQLite stack, not lifetimeInsights() or a
// mocked route. The outer validation runs this same fixture under UTC, Dubai,
// and Los Angeles; it must not depend on the host's local timezone.
const scratch = mkdtempSync(join(tmpdir(), 'patzer-rating-utc-'));
process.env.DB_PATH = join(scratch, 'ratings.db');

interface RatingPoint { t: string; r: number }
interface RatingInsights {
  rating_origin: string;
  rating_trajectory: Record<string, RatingPoint[]>;
  rating_trajectory_counts: Record<string, number>;
}
interface RatingHistoryResponse {
  rating_origin:string;
  excluded_invalid_dates:number;
  history: { game_id: number; time_class: string; rating_before: number;
    rating_after: number; created_at: string }[];
}

let db: typeof import('../src/db.js')['db'];
let route: { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let historyRoute: typeof route;
let ownerCookie: string;
let otherCookie: string;

// Order of insertion is deliberately NOT chronological. The two 08:30 UTC
// points represent one instant written in two formats; 1207 receives the
// smaller database id even though 1206 is the smaller rating.
const events = [
  { stored: '2026-11-01T01:30:00-07:00', rating: 1207 }, // first 01:30, PDT
  { stored: '2026-03-08T03:00:00-07:00', rating: 1204 }, // spring 03:00, PDT
  { stored: '2026-01-01T00:00:00Z', rating: 1202 },
  { stored: '2026-11-01 08:30:00', rating: 1206 },      // legacy UTC, same instant
  { stored: '2026-11-01T01:30:00-08:00', rating: 1209 }, // second 01:30, PST
  { stored: '2025-12-31T23:59:59.999Z', rating: 1201 },
  { stored: '2026-03-08T01:59:59-08:00', rating: 1203 }, // spring 01:59, PST
  { stored: '2026-11-01T01:59:59-07:00', rating: 1208 }, // fall 01:59, PDT
  { stored: '2026-11-01T01:00:00-08:00', rating: 1210 }, // fall 01:00, PST
] as const;

const expectedRapid: RatingPoint[] = [
  { t: '2025-12-31T23:59:59.999Z', r: 1201 },
  { t: '2026-01-01T00:00:00.000Z', r: 1202 },
  { t: '2026-03-08T09:59:59.000Z', r: 1203 },
  { t: '2026-03-08T10:00:00.000Z', r: 1204 },
  { t: '2026-11-01T08:30:00.000Z', r: 1207 }, // lower row id first
  { t: '2026-11-01T08:30:00.000Z', r: 1206 },
  { t: '2026-11-01T08:59:59.000Z', r: 1208 },
  { t: '2026-11-01T09:00:00.000Z', r: 1210 },
  { t: '2026-11-01T09:30:00.000Z', r: 1209 },
];

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  route = (await import('../src/routes/insightsV2.js')).default;
  historyRoute = (await import('../src/routes/ratings.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES (1,'rating-utc-owner','x','user'),(2,'rating-utc-other','x','user')").run();
  db.prepare("INSERT INTO profiles(user_id,display_name) VALUES (1,'Owner'),(2,'Other')").run();
  ownerCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;
  otherCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(2))}`;

  const insertGame = db.prepare(`INSERT INTO games
    (id,user_id,source,pgn,white,black,result,end_time,user_color,time_class,rated,user_rating_after,opponent_rating_before)
    VALUES (?,?,?,'1. e4 e5 *','Owner','Opponent','win',?,'white','rapid',?,?,?)`);
  const insertHistory = db.prepare(`INSERT INTO rating_history
    (game_id,user_id,time_class,rating_before,rating_after,rd_before,rd_after,created_at)
    VALUES (?,?,'rapid',1200,?,100,100,?)`);
  db.transaction(() => {
    events.forEach(({ stored, rating }, index) => {
      const gameId = 100 + index;
      insertGame.run(gameId, 1, 'pvp', stored, 1, rating, 1200);
      insertHistory.run(gameId, 1, rating, stored);
    });
    // A damaged legacy timestamp must not be serialized as an apparent date.
    insertGame.run(109, 1, 'pvp', 'invalid-legacy-date', 1, 7777, 1200);
    insertHistory.run(109, 1, 7777, 'invalid-legacy-date');
    insertGame.run(200, 2, 'pvp', '2026-11-01T08:30:00Z', 1, 9801, 1200);
    insertHistory.run(200, 2, 9801, '2026-11-01T08:30:00Z');

    // Provider data can retain its own rated flag and rating-looking cached
    // values. Neither one is a local Patzer PvP rating-history event.
    insertGame.run(300, 1, 'chesscom', '2026-03-08T10:00:00Z', 1, 9901, 9990);
    insertGame.run(301, 1, 'lichess', '2026-11-01T09:00:00Z', 1, 9902, 9991);
  })();
});

afterAll(() => {
  try { db.close(); } catch { /* best-effort disposable DB cleanup */ }
  rmSync(scratch, { recursive: true, force: true });
});

async function getInsights(cookie: string, path = '/'): Promise<RatingInsights> {
  const response = await route.request(path, { headers: { Cookie: cookie } });
  expect(response.status).toBe(200);
  return await response.json() as RatingInsights;
}

async function getRatingHistory(cookie: string, path = '/history'): Promise<RatingHistoryResponse> {
  const response = await historyRoute.request(path, { headers: { Cookie: cookie } });
  expect(response.status).toBe(200);
  return await response.json() as RatingHistoryResponse;
}

describe('PZ-035: authenticated historical rating UTC acceptance', () => {
  it('emits canonical UTC Z instants across midnight, spring and fall LA DST, sorted by instant then id', async () => {
    const result = await getInsights(ownerCookie);
    expect(result.rating_origin).toBe('local_rating_history');
    expect(result.rating_trajectory_counts).toEqual({ bullet: 0, blitz: 0, rapid: 9, daily: 0 });
    expect(result.rating_trajectory.rapid).toEqual(expectedRapid);
    expect(result.rating_trajectory.rapid.map(({ t }) => t))
      .toEqual(expectedRapid.map(({ t }) => t));
    for (const { t } of result.rating_trajectory.rapid) {
      expect(t).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }
    const tieIds = db.prepare(`SELECT id,rating_after FROM rating_history
      WHERE user_id=1 AND julianday(created_at)=julianday('2026-11-01T08:30:00Z')
      ORDER BY id`).all() as { id: number; rating_after: number }[];
    expect(tieIds).toHaveLength(2);
    expect(tieIds[0]!.id).toBeLessThan(tieIds[1]!.id);
    expect(tieIds.map(({ rating_after }) => rating_after)).toEqual([1207, 1206]);
  });

  it('uses authenticated account identity, not owner query parameters, and rejects unauthenticated reads', async () => {
    expect((await route.request('/')).status).toBe(401);
    expect((await historyRoute.request('/history')).status).toBe(401);
    const owner = await getInsights(ownerCookie, '/?owner_id=2');
    expect(owner.rating_trajectory.rapid).toEqual(expectedRapid);
    const other = await getInsights(otherCookie, '/?owner_id=1');
    expect(other.rating_origin).toBe('local_rating_history');
    expect(other.rating_trajectory_counts).toEqual({ bullet: 0, blitz: 0, rapid: 1, daily: 0 });
    expect(other.rating_trajectory.rapid).toEqual([{ t: '2026-11-01T08:30:00.000Z', r: 9801 }]);

    const otherHistory = await getRatingHistory(otherCookie, '/history?time_class=rapid&owner_id=1');
    expect(otherHistory).toMatchObject({rating_origin:'local_rating_history',excluded_invalid_dates:0});
    expect(otherHistory.history).toMatchObject([{ game_id: 200, rating_after: 9801,
      created_at: '2026-11-01T08:30:00.000Z' }]);
    expect((await getRatingHistory(ownerCookie, '/history?time_class=rapid&owner_id=2')).history)
      .toHaveLength(events.length);
  });

  it('canonicalizes legacy and offset history timestamps and sorts newest-first by instant then id', async () => {
    const result = await getRatingHistory(ownerCookie, '/history?time_class=rapid');
    expect(result).toMatchObject({rating_origin:'local_rating_history',excluded_invalid_dates:1});
    expect(result.history).toHaveLength(events.length);
    expect(result.history.map(({ created_at, rating_after }) => ({ t: created_at, r: rating_after })))
      .toEqual([...expectedRapid].reverse());
    expect(result.history.every(({ created_at }) => created_at.endsWith('Z'))).toBe(true);
    expect(result.history.some(({ rating_after }) => rating_after === 7777)).toBe(false);
    expect(result.history.map(({ time_class }) => time_class)).toEqual(Array(events.length).fill('rapid'));
    expect(result.history.map(({ rating_before }) => rating_before)).toEqual(Array(events.length).fill(1200));
    expect((await getRatingHistory(ownerCookie, '/history?time_class=rapid&limit=5')).history
      .map(({ rating_after }) => rating_after)).toEqual([1209, 1210, 1208, 1206, 1207]);
  });

  it('does not infer local PvP rating history from imported Chess.com/Lichess rated metadata', async () => {
    const provider = db.prepare(`SELECT source,rated,user_rating_after,opponent_rating_before
      FROM games WHERE id IN (300,301) ORDER BY id`).all();
    expect(provider).toEqual([
      { source: 'chesscom', rated: 1, user_rating_after: 9901, opponent_rating_before: 9990 },
      { source: 'lichess', rated: 1, user_rating_after: 9902, opponent_rating_before: 9991 },
    ]);
    expect((db.prepare('SELECT count(*) AS n FROM rating_history WHERE game_id IN (300,301)').get() as { n: number }).n).toBe(0);
    const result = await getInsights(ownerCookie);
    expect(result.rating_origin).toBe('local_rating_history');
    expect(result.rating_trajectory_counts.rapid).toBe(events.length);
    expect(result.rating_trajectory.rapid).toEqual(expectedRapid);
    expect(result.rating_trajectory.rapid.every(({ r }) => r < 9000)).toBe(true);
    const history = await getRatingHistory(ownerCookie);
    expect(history.history).toHaveLength(events.length);
    expect(history.history.every(({ rating_after }) => rating_after < 9000)).toBe(true);
  });
});
