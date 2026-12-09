// Rating endpoints — exposes per-time-class Glicko ratings + history.

import { Hono } from 'hono';
import { db } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { GLICKO_DEFAULTS, PROVISIONAL_RD_THRESHOLD, PROVISIONAL_GAMES } from '../chess/glicko.js';
import type { TimeClass } from '../chess/timeClass.js';

const router = new Hono();
router.use('*', requireAuth);

interface RatingRow { time_class: TimeClass; rating: number; rd: number; games_played: number; last_played_at: string | null }
interface HistoryRow { game_id: number; time_class: TimeClass; rating_before: number; rating_after: number; created_at: string }

router.get('/me', (c) => {
  const me = c.get('user');
  const rows = db.prepare(`SELECT time_class, rating, rd, games_played, last_played_at
                            FROM ratings WHERE user_id = ?`).all(me.id) as RatingRow[];
  const byClass: Record<TimeClass, ReturnType<typeof shape>> = {
    bullet: shape('bullet', null),
    blitz: shape('blitz', null),
    rapid: shape('rapid', null),
    daily: shape('daily', null),
  };
  for (const r of rows) byClass[r.time_class] = shape(r.time_class, r);
  return c.json({ ratings: byClass });
});

router.get('/history', (c) => {
  const me = c.get('user');
  const tc = c.req.query('time_class') as TimeClass | undefined;
  const rawLimit = Number(c.req.query('limit') ?? 30);
  const limit = Math.max(1, Math.min(200, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 30));
  return db.transaction(()=>{
  const rows = tc
    ? db.prepare(`SELECT game_id, time_class, rating_before, rating_after,
                    strftime('%Y-%m-%dT%H:%M:%fZ',created_at) AS created_at
                  FROM rating_history WHERE user_id = ? AND time_class = ?
                    AND julianday(created_at) IS NOT NULL
                  ORDER BY julianday(created_at) DESC,id DESC LIMIT ?`).all(me.id, tc, limit) as HistoryRow[]
    : db.prepare(`SELECT game_id, time_class, rating_before, rating_after,
                    strftime('%Y-%m-%dT%H:%M:%fZ',created_at) AS created_at
                  FROM rating_history WHERE user_id = ?
                    AND julianday(created_at) IS NOT NULL
                  ORDER BY julianday(created_at) DESC,id DESC LIMIT ?`).all(me.id, limit) as HistoryRow[];
  // Unparseable legacy dates remain stored, but cannot be placed on a
  // timeline. Expose the excluded count rather than inventing instants.
  const invalid=(tc?db.prepare('SELECT COUNT(*) n FROM rating_history WHERE user_id=? AND time_class=? AND julianday(created_at) IS NULL').get(me.id,tc):
    db.prepare('SELECT COUNT(*) n FROM rating_history WHERE user_id=? AND julianday(created_at) IS NULL').get(me.id)) as {n:number};
  return c.json({history:rows,rating_origin:'local_rating_history',excluded_invalid_dates:invalid.n});
  })();
});

function shape(time_class: TimeClass, row: RatingRow | null) {
  const rating = row?.rating ?? GLICKO_DEFAULTS.rating;
  const rd = row?.rd ?? GLICKO_DEFAULTS.rd;
  const games = row?.games_played ?? 0;
  const provisional = rd >= PROVISIONAL_RD_THRESHOLD || games < PROVISIONAL_GAMES;
  return {
    time_class,
    rating: Math.round(rating),
    rd: Math.round(rd),
    games_played: games,
    last_played_at: row?.last_played_at ?? null,
    provisional,
  };
}

export default router;
