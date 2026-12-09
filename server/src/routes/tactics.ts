// Tactic puzzles (Train → Puzzles) — see chess/tactics.ts.
//
//   GET  /api/tactics/next?theme=fork   the next puzzle for you (or null)
//   POST /api/tactics/attempt           { id, solved } — your first try rates
//   GET  /api/tactics/stats             your puzzle rating and counts
//   GET  /api/tactics/daily?today=      the puzzle of the day, done or not, your streak
//
// The page checks your moves itself (it has the solution, like the Learn
// section); the server only keeps what has to outlive the page: which puzzles
// you tried, and your rating.

import { Hono } from 'hono';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import { sessionBelongsTo } from '../auth/sessions.js';
import { db } from '../db.js';
import { THEME_FILTERS, dailyDone, dailyPuzzle, dailyStreak, nextPuzzle, nextRecallPuzzle, recordAttempt, statsOf, studyTimezone, recordTacticsCommand,tacticsRecallSummary,reconcileTacticsReceipt,recentTacticsReceipts } from '../chess/tactics.js';
import { studyCalendar,changeStudyCalendar } from '../chess/studyCalendar.js';
import { dayOf } from '../chess/openingTrainer.js';

const router = new Hono();
router.use('*', requireAuth);

router.get('/next', (c) => {
  const me = c.get('user');
  if(c.req.query('owner_id')!==undefined&&c.req.query('owner_id')!==String(me.id))return c.json({error:'account_changed'},409);
  const theme = c.req.query('theme') || null;
  if (theme && !(theme in THEME_FILTERS)) return c.json({ error: 'invalid_theme' }, 400);
  // Session-only exclusions from an explicitly unsaved attempt. Never record
  // a rating or a permanent attempt just to move to another puzzle.
  const rawSkip = c.req.query('skip') ?? '';
  if (rawSkip.length > 2048) return c.json({ error: 'invalid_input' }, 400);
  const skip = new Set<string>();
  if (rawSkip) {
    for (const id of rawSkip.split(',')) {
      if (!/^[a-zA-Z0-9]{1,10}$/.test(id) || skip.size >= 100)
        return c.json({ error: 'invalid_input' }, 400);
      skip.add(id);
    }
  }
  if(c.req.query('recall')==='1')return db.transaction(()=>c.json(nextRecallPuzzle(me.id,theme,skip)))();
  return c.json({ puzzle: nextPuzzle(me.id, theme, Math.random, skip), themes: Object.keys(THEME_FILTERS) });
});

const attemptSchema = z.object({
  id: z.string().min(1).max(10),
  solved: z.boolean(),
  /** The browser's calendar day, when this is the puzzle of the day. */
  daily: z.string().max(10).optional(),
  owner_id:z.number().int().positive().safe().optional(),
  operation_id:z.string().uuid().optional(),
  recall:z.object({cutoff_utc:z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),day:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),digest:z.string().regex(/^[a-f0-9]{64}$/),offer:z.string().regex(/^[a-f0-9]{64}$/)}).strict().optional(),
  played_line:z.array(z.string().regex(/^[a-h][1-8][a-h][1-8][qrbn]?$/)).min(2).max(64).optional(),
});

router.post('/attempt', async (c) => {
  const me = c.get('user');
  const parsed = attemptSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const {owner_id,operation_id,...input}=parsed.data;
  if(owner_id!==undefined&&owner_id!==me.id)return c.json({error:'account_changed'},409);
  if(input.daily!==undefined&&!/^\d{4}-\d{2}-\d{2}$/.test(input.daily))return c.json({error:'invalid_input'},400);
  return db.transaction(()=>{
  const cookie=c.get('authenticatedCookie');
  if(!cookie||!sessionBelongsTo(cookie,me.id))return c.json({error:'unauthorized'},401);
  if(!db.prepare('SELECT 1 FROM users WHERE id=? AND created_at=?').get(me.id,me.created_at))return c.json({error:'account_changed'},409);
  if(operation_id){
    if(owner_id===undefined)return c.json({error:'invalid_input'},400);
    const result=recordTacticsCommand(me.id,{...input,owner_id,operation_id});
    return c.json(result.body,result.status as 200|400|404|409|422);
  }
  if(input.played_line||input.recall||owner_id!==undefined)return c.json({error:'invalid_input'},400);
  // Old clients retain ordinary rating behavior, but must reload to submit
  // daily credit once the account has adopted a fixed study calendar.
  if(input.daily!==undefined&&studyTimezone(me.id))return c.json({error:'daily_client_update_required'},409);
  const day = input.daily !== undefined ? dayOf(input.daily) : null;
  if(day!==null&&day!==input.daily)return c.json({error:'daily_assignment_stale'},409);
  const result = recordAttempt(me.id, parsed.data.id, parsed.data.solved, day);
  if (!result) return c.json({ error: 'not_found' }, 404);
  return c.json({
    rated: result.rated,
    rating_before: Math.round(result.rating_before),
    rating_after: Math.round(result.rating_after),
    ...(day ? { streak: dailyStreak(me.id, day) } : {}),
  });
  }).immediate();
});

// READ-ONLY reconciliation for committed, owner-scoped tactic command
// receipts. A new device can inspect the last 20 proven commits without
// knowing their original commands. Only a known UUID + exact request hash can
// confirm an old local command; a missing/mismatched ID is never replayed.
const receiptQuery=z.object({
  owner_id:z.coerce.number().int().positive().safe(),
  account_created_at:z.string().min(1).max(128),
  operation_id:z.string().uuid().optional(),
  request_hash:z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
router.get('/receipts',c=>{
  c.header('Cache-Control','private, no-store');
  const parsed=receiptQuery.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
  if(!parsed.success)return c.json({error:'invalid_input'},400);
  const me=c.get('user');
  const {owner_id,account_created_at,operation_id,request_hash}=parsed.data;
  if(owner_id!==me.id||account_created_at!==me.created_at)return c.json({error:'account_changed'},409);
  return db.transaction(()=>{
  const cookie=c.get('authenticatedCookie');
  if(!cookie||!sessionBelongsTo(cookie,me.id))return c.json({error:'unauthorized'},401);
  if(!db.prepare('SELECT 1 FROM users WHERE id=? AND created_at=?').get(me.id,me.created_at))return c.json({error:'account_changed'},409);
  if((operation_id===undefined)!==(request_hash===undefined))return c.json({error:'invalid_input'},400);
  if(operation_id&&request_hash){
    const outcome=reconcileTacticsReceipt(me.id,operation_id,request_hash);
    return c.json(outcome,outcome.state==='confirmed'?200:outcome.state==='not_found'?404:outcome.state==='payload_mismatch'?409:422);
  }
  return c.json({receipts:recentTacticsReceipts(me.id),limit:20});
  })();
});

router.get('/calendar',c=>{
  c.header('Cache-Control','private, no-store');
  const me=c.get('user');
  if(c.req.query('owner_id')!==String(me.id))return c.json({error:'account_changed'},409);
  return c.json({calendar:studyCalendar(me.id)});
});
const calendarSchema=z.object({owner_id:z.number().int().positive().safe(),operation_id:z.string().uuid(),revision:z.number().int().nonnegative().safe(),timezone:z.string().min(1).max(128),recall_enabled:z.boolean()}).strict();
router.post('/calendar',async c=>{
  c.header('Cache-Control','private, no-store');
  const me=c.get('user');
  const parsed=calendarSchema.safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json({error:'invalid_input'},400);
  return db.transaction(()=>{
    const cookie=c.get('authenticatedCookie');
    if(!cookie||!sessionBelongsTo(cookie,me.id))return c.json({error:'unauthorized'},401);
    const result=changeStudyCalendar(me.id,parsed.data);
    return c.json(result.body,result.status as 200|400|409);
  }).immediate();
});

router.get('/daily', (c) => {
  const me = c.get('user');
  if(c.req.query('owner_id')!==undefined&&c.req.query('owner_id')!==String(me.id))return c.json({error:'account_changed'},409);
  const requested=c.req.query('timezone');
  if(requested!==undefined&&(!requested||requested.length>128))return c.json({error:'invalid_timezone'},400);
  return db.transaction(()=>{
    const cookie=c.get('authenticatedCookie');
    if(!cookie||!sessionBelongsTo(cookie,me.id))return c.json({error:'unauthorized'},401);
    let timezone:string|null;
    try{timezone=studyTimezone(me.id,requested);}catch{return c.json({error:'invalid_timezone'},400);}
    const calendar=studyCalendar(me.id);
    const day = calendar?.day??dayOf(c.req.query('today') ?? null);
    return c.json({ day, timezone:timezone??'UTC', calendar_revision:calendar?.revision??0, pending_timezone:calendar?.pending?.timezone??null, puzzle: dailyPuzzle(me.id, day,timezone??'UTC'), done: dailyDone(me.id, day), streak: dailyStreak(me.id, day) });
  }).immediate();
});

router.get('/stats', (c) => {
  const me = c.get('user');
  if(c.req.query('owner_id')!==undefined&&c.req.query('owner_id')!==String(me.id))return c.json({error:'account_changed'},409);
  return c.json({...statsOf(me.id),recall:tacticsRecallSummary(me.id)});
});

export default router;
