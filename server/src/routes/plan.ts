// Improvement Plan — a small set of weekly, personalized goals the user can
// chip away at. Each kind has its own progress query (live; no counters to
// drift). On GET, if the user has zero active goals we auto-seed a starter
// set so the page is never empty. POST /regenerate replaces all active goals
// with a fresh week.

import { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { SCORING_VERSION } from '../chess/classifier.js';
import type { Color } from '../types.js';
import { computeProgress, reconcileGoals, parseMeta, CURRENT_ANALYSIS_SQL, type GoalKind, type GoalRow } from '../chess/goals.js';

const router = new Hono();
router.use('*', requireAuth);

interface GoalOut {
  id: number;
  kind: GoalKind;
  title: string;
  description: string;
  target: number;
  progress: number;
  status: 'active' | 'completed' | 'expired';
  icon: string;
  created_at: string;
  completes_at: string;
  metadata: Record<string, unknown> | null;
}

const ICON_BY_KIND: Record<GoalKind, string> = {
  puzzles_solve: 'Target',
  opening_play: 'BookOpen',
  review_games: 'FileText',
  accuracy: 'TrendingUp',
  win_streak: 'Flame',
};

// Pick which kinds to seed for this user. We always want 3-4 goals; choose
// kinds that match the user's data so the plan feels personalized:
//   - puzzles_solve and review_games are always relevant
//   - opening_play only if we can identify a weakest opening (>=3 plays)
//   - accuracy only if user has any analyzed game (otherwise it's a black box)
//   - win_streak fills the remaining slot
interface SeedSpec {
  kind: GoalKind;
  title: string;
  description: string;
  target: number;
  metadata: Record<string, unknown> | null;
}

function pickSeedGoals(userId: number): SeedSpec[] {
  const seeds: SeedSpec[] = [];

  seeds.push({
    kind: 'puzzles_solve',
    title: 'Solve 10 puzzles this week',
    description: 'Solve tactics from your own games or tackle puzzles from the training set.',
    target: 10,
    metadata: null,
  });

  // Weakest-opening detection: any (eco, color) pair played at least 3 times
  // with the worst win-rate. Skip if user has fewer than 5 analyzed games.
  const analyzedCount = db.prepare(`
    SELECT COUNT(*) AS c FROM analyses a
    JOIN games g ON g.id = a.game_id
    WHERE g.user_id = ? AND g.user_color IN ('white','black')
      AND (${CURRENT_ANALYSIS_SQL})
  `).get(userId, SCORING_VERSION) as { c: number };

  if (analyzedCount.c >= 5) {
    interface WeakRow { eco: string; opening_name: string | null; color: Color; played: number; wins: number; score: number }
    const weak = db.prepare(`
      SELECT g.eco AS eco, g.opening_name AS opening_name, g.user_color AS color,
             COUNT(*) AS played,
             SUM(CASE WHEN g.result='win' THEN 1 ELSE 0 END) AS wins,
             ( (SUM(CASE WHEN g.result='win' THEN 1 ELSE 0 END) * 1.0
                + SUM(CASE WHEN g.result='draw' THEN 0.5 ELSE 0 END))
               / NULLIF(COUNT(*), 0) ) AS score
      FROM games g
      WHERE g.user_id = ? AND g.eco IS NOT NULL AND g.user_color IS NOT NULL
        AND g.result IN ('win','loss','draw')
      GROUP BY g.eco, g.user_color
      HAVING played >= 3
      ORDER BY score ASC, played DESC
      LIMIT 1
    `).get(userId) as WeakRow | undefined;

    if (weak && weak.score < 0.5) {
      const name = weak.opening_name ?? weak.eco;
      seeds.push({
        kind: 'opening_play',
        title: `Play 3 games in ${name}`,
        description: `You've been struggling with ${name} as ${weak.color}. Play it 3 more times this week to break the pattern.`,
        target: 3,
        metadata: { eco: weak.eco, opening_name: name, color: weak.color },
      });
    }
  }

  seeds.push({
    kind: 'review_games',
    title: 'Analyze 3 games this week',
    description: 'Run Stockfish over your latest games to spot recurring mistakes.',
    target: 3,
    metadata: null,
  });

  if (analyzedCount.c >= 1) {
    seeds.push({
      kind: 'accuracy',
      title: 'Score 75%+ accuracy in 5 games',
      description: 'Focus on accuracy: play 5 games where you stay above 75% on your side.',
      target: 5,
      metadata: { min_accuracy: 75 },
    });
  }

  // Fill the last slot with win_streak if we have fewer than 4 goals.
  if (seeds.length < 4) {
    seeds.push({
      kind: 'win_streak',
      title: 'Get a 3-game win streak',
      description: 'Stack three wins in a row to lock in your form.',
      target: 3,
      metadata: null,
    });
  }

  return seeds.slice(0, 4);
}

function insertSeeds(userId: number, seeds: SeedSpec[]): number[] {
  // 7-day window. Use SQLite's datetime so it matches the comparison column.
  const window = db.prepare("SELECT datetime('now') AS start, datetime('now','+7 days') AS deadline").get() as {start:string;deadline:string};
  const stmt = db.prepare(`
    INSERT INTO goals (user_id, kind, title, description, target, metadata, status, created_at, completes_at)
    VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)
  `);
  return seeds.map(s => Number(stmt.run(userId, s.kind, s.title, s.description, s.target, s.metadata ? JSON.stringify(s.metadata) : null, window.start, window.deadline).lastInsertRowid));
}

function listAndScore(userId: number): GoalOut[] {
  // Pull all goals for this user, then compute progress + complete-if-met.
  // We update status inside this same handler so the user sees the unlock
  // moment on the next refresh — no separate cron needed.
  const rows = db.prepare(`
    SELECT id, user_id, kind, title, description, target, metadata, status,
           created_at, completes_at, completed_at
    FROM goals WHERE user_id = ?
  `).all(userId) as GoalRow[];

  const out: GoalOut[] = [];
  for (const r of rows) {
    // Completed goals are latched achievements, not live streaks. A later
    // loss cannot make a verified completion display 0 / target.
    let progress = r.status === 'completed' ? r.target : computeProgress(db, userId, r);
    let status = r.status;
    if (status === 'active' && progress >= r.target) {
      db.prepare(`UPDATE goals SET status='completed', completed_at=datetime('now') WHERE id = ?`).run(r.id);
      status = 'completed';
    }
    // Cap progress at target for the client UI so the bar doesn't overflow.
    if (progress > r.target) progress = r.target;
    out.push({
      id: r.id,
      kind: r.kind as GoalKind,
      title: r.title,
      description: r.description,
      target: r.target,
      progress,
      status,
      icon: ICON_BY_KIND[r.kind as GoalKind] ?? 'Target',
      created_at: r.created_at,
      completes_at: r.completes_at,
      metadata: parseMeta(r.metadata),
    });
  }

  // Active first, then completed (most recent first), then expired.
  const rank = (s: 'active' | 'completed' | 'expired'): number => s === 'active' ? 0 : s === 'completed' ? 1 : 2;
  out.sort((a, b) => {
    const r = rank(a.status) - rank(b.status);
    if (r !== 0) return r;
    return b.created_at.localeCompare(a.created_at);
  });
  return out;
}

router.get('/', (c) => {
  const me = c.get('user');
  const owner = c.req.query('owner_id');
  if (owner !== undefined && owner !== String(me.id)) return c.json({error:'account_changed'},409);
  const goals = db.transaction(() => {
    reconcileGoals(db, me.id);
    // A completed goal still within its week prevents duplicate auto-seeding.
    const current = db.prepare(`SELECT COUNT(*) AS c FROM goals
      WHERE user_id = ? AND (
        status = 'active' OR (status = 'completed' AND datetime(completes_at) > datetime('now'))
      )`).get(me.id) as { c: number };
    if (current.c === 0) insertSeeds(me.id, pickSeedGoals(me.id));
    return listAndScore(me.id);
  }).immediate();
  return c.json({ goals });
});

const regenerationSchema = z.object({owner_id:z.number().int().positive(),operation_id:z.string().uuid()}).strict();

router.post('/regenerate', async (c) => {
  const me = c.get('user');
  const raw=await c.req.text();
  let command: z.infer<typeof regenerationSchema>|null=null;
  if (raw.trim()) {
    if (raw.length>4096) return c.json({error:'invalid_input'},400);
    let value:unknown;
    try { value=JSON.parse(raw); } catch { return c.json({error:'invalid_input'},400); }
    const parsed=regenerationSchema.safeParse(value);
    if (!parsed.success) return c.json({error:'invalid_input'},400);
    command=parsed.data;
    if (command.owner_id!==me.id) return c.json({error:'account_changed'},409);
  }
  // Receipt and replacement plan commit under one write lock. A retry
  // returns the original seeded IDs plus today's goal view, without changing
  // windows or expiring a more recent plan. Legacy clients may omit a body.
  const result=db.transaction(()=>{
    let goalIds:number[]|undefined;
    if (command) {
      const existing=db.prepare('SELECT goal_ids_json FROM plan_regeneration_receipts WHERE user_id=? AND operation_id=?')
        .get(me.id,command.operation_id) as {goal_ids_json:string}|undefined;
      if (existing) goalIds=JSON.parse(existing.goal_ids_json) as number[];
    }
    if (!goalIds) {
      reconcileGoals(db,me.id,true);
      goalIds=insertSeeds(me.id,pickSeedGoals(me.id));
      if (command) db.prepare('INSERT INTO plan_regeneration_receipts(user_id,operation_id,goal_ids_json) VALUES(?,?,?)')
        .run(me.id,command.operation_id,JSON.stringify(goalIds));
    }
    return {goals:listAndScore(me.id),...(command?{regeneration:{operation_id:command.operation_id,goal_ids:goalIds}}:{})};
  }).immediate();
  return c.json(result);
});

export default router;
