// Learn section (roadmap #7) — see learnProgress.ts.

import { Hono } from 'hono';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import { sessionBelongsTo } from '../auth/sessions.js';
import { db } from '../db.js';
import { LESSON_ID, MAX_STEPS, listProgress, learnTotals, recordLessonCommand } from '../learnProgress.js';

const router = new Hono();
router.use('*', requireAuth);

router.get('/', (c) => {
  const me = c.get('user');
  c.header('Cache-Control','private, no-store');
  const owner=c.req.query('owner_id');
  if(owner!==undefined&&owner!==String(me.id))return c.json({error:'account_changed'},409);
  return db.transaction(()=>{
    const cookie=c.get('authenticatedCookie');
    if(!cookie||!sessionBelongsTo(cookie,me.id))return c.json({error:'session_revoked'},409);
    return c.json({ lessons: listProgress(me.id), totals: learnTotals(me.id) });
  })();
});

// Either where you are ({ step, flawed }) or that you finished ({ stars }).
const stars={stars:z.number().int().min(1).max(3)};
const step={step:z.number().int().min(0).max(MAX_STEPS),flawed:z.number().int().min(0).max(MAX_STEPS)};
const identity={owner_id:z.number().int().positive().safe(),revision:z.number().int().nonnegative().safe(),operation_id:z.string().uuid()};
const saveSchema=z.union([
  z.object({...identity,...stars}).strict(),
  z.object({...identity,...step}).strict().refine(d=>d.flawed<=d.step),
  z.object(stars).strict(),
  z.object(step).strict(),
]);

router.post('/:lesson', async (c) => {
  const me = c.get('user');
  const lesson = c.req.param('lesson');
  if (lesson.length > 40 || !LESSON_ID.test(lesson)) return c.json({ error: 'invalid_lesson' }, 400);
  const parsed = saveSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  c.header('Cache-Control','private, no-store');
  const result=recordLessonCommand(me.id,c.get('authenticatedCookie'),lesson,parsed.data);
  return c.json(result.body,result.status);
});

export default router;
