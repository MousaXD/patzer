// Improvement Plan — a small set of weekly, personalized goals the user can
// chip away at. Each kind has its own progress query (live; no counters to
// drift). On GET, if the user has zero active goals we auto-seed a starter
// set so the page is never empty. POST /regenerate replaces all active goals
// with a fresh week.

import { createHash } from 'node:crypto';
import { sessionBelongsTo } from '../auth/sessions.js';
import { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import type { Color } from '../types.js';
import { computeProgress, reconcileGoals, parseMeta, measuredAnalysisCount, focusObjective, type GoalKind, type GoalRow } from '../chess/goals.js';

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
  const analyzedCount = measuredAnalysisCount(db,userId);

  if (analyzedCount >= 5) {
    interface WeakRow { eco: string; opening_name: string | null; color: Color; played: number; wins: number; score: number }
    const weak = db.prepare(`
      SELECT g.eco AS eco, g.opening_name AS opening_name, g.user_color AS color,
             COUNT(*) AS played,
             SUM(CASE WHEN g.result='win' THEN 1 ELSE 0 END) AS wins,
             ( (SUM(CASE WHEN g.result='win' THEN 1 ELSE 0 END) * 1.0
                + SUM(CASE WHEN g.result='draw' THEN 0.5 ELSE 0 END))
               / NULLIF(COUNT(*), 0) ) AS score
      FROM games g
      WHERE g.user_id = ? AND g.eco IS NOT NULL AND g.user_color IN ('white','black') AND g.start_fen IS NULL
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
        description: `Your score was ${Math.round(weak.score*100)}% across ${weak.played} recorded results in ${name} as ${weak.color}. Practise it in 3 games this week. Results alone do not identify the cause.`,
        target: 3,
        metadata: { eco: weak.eco, opening_name: name, color: weak.color, sample_games:weak.played, sample_score:weak.score },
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

  if (analyzedCount >= 1) {
    seeds.push({
      kind: 'accuracy',
      title: 'Analyze 5 games with 75%+ measured accuracy',
      description: 'Analyze five saved or newly played games this week. Count each only while its current, verified analysis measures at least 75% on your side.',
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

// A preview is read-only. Acceptance recomputes the exact current evidence
// under the same writer transaction as the goal and its immutable receipt.
function focusOffer(owner:{id:number;created_at:string}) {
  const objective=focusObjective(db,owner.id);
  return objective?{objective,offer_hash:createHash('sha256').update(JSON.stringify([owner.id,owner.created_at,objective])).digest('hex')}:null;
}
router.get('/focus',c=>{
  c.header('Cache-Control','private, no-store');
  if(c.get('grantScope'))return c.json({error:'forbidden'},403);
  return c.json({offer:db.transaction(()=>focusOffer(c.get('user')))()});
});
const focusCommand=z.object({owner_id:z.number().int().positive(),operation_id:z.string().uuid(),offer_hash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
router.post('/focus',async c=>{
  c.header('Cache-Control','private, no-store');
  const owner=c.get('user'),cookie=c.get('authenticatedCookie');
  const parsed=focusCommand.safeParse(await c.req.json().catch(()=>null));
  if(c.get('grantScope'))return c.json({error:'forbidden'},403);
  if(!parsed.success)return c.json({error:'invalid_input'},400);
  const command=parsed.data;
  if(command.owner_id!==owner.id||c.req.header('X-Patzer-Account-Created-At')!==owner.created_at)return c.json({error:'account_changed'},409);
  return db.transaction(()=>{
    if(!cookie||!sessionBelongsTo(cookie,owner.id))return c.json({error:'session_revoked'},409);
    const previous=db.prepare('SELECT offer_hash,goal_id FROM plan_focus_receipts WHERE user_id=? AND operation_id=?').get(owner.id,command.operation_id) as {offer_hash:string;goal_id:number}|undefined;
    if(previous)return previous.offer_hash===command.offer_hash?c.json({operation_id:command.operation_id,goal_id:previous.goal_id}):c.json({error:'operation_conflict'},409);
    const offer=focusOffer(owner);
    if(!offer||offer.offer_hash!==command.offer_hash)return c.json({error:'focus_evidence_changed'},409);
    const active=db.prepare("SELECT id,metadata FROM goals WHERE user_id=? AND status IN ('active','completed') AND datetime(completes_at)>datetime('now')").all(owner.id) as {id:number;metadata:string|null}[];
    if(active.some(g=>parseMeta(g.metadata)?.focus_version===1))return c.json({error:'focus_already_selected'},409);
    const floor=db.prepare('SELECT COALESCE(MAX(id),0) n FROM personal_practice_events WHERE user_id=?').get(owner.id) as {n:number};
    const [goalId]=insertSeeds(owner.id,[{kind:'puzzles_solve',title:'Practice selected saved positions',description:'Practice the exact positions from this measured recurring pattern during this week.',target:offer.objective.positions.length,metadata:{...offer.objective,event_floor:floor.n}}]);
    db.prepare('INSERT INTO plan_focus_receipts(user_id,operation_id,offer_hash,goal_id) VALUES(?,?,?,?)').run(owner.id,command.operation_id,command.offer_hash,goalId);
    return c.json({operation_id:command.operation_id,goal_id:goalId});
  }).immediate();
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
