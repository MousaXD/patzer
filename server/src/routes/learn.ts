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
  const incarnation=c.req.query('account_created_at');
  if((owner!==undefined&&owner!==String(me.id))||(incarnation!==undefined&&incarnation!==me.created_at))return c.json({error:'account_changed'},409);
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

// Exact acknowledgement lookup, not a write or lesson-credit claim. Use the
// same immutable receipt as POST replay and validate the stored envelope.
const receiptQuery=z.object({owner_id:z.coerce.number().int().positive().safe(),account_created_at:z.string().min(1).max(128),
  lesson_id:z.string().max(40).regex(LESSON_ID),operation_id:z.string().uuid(),request_hash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
function validReceiptTime(value:string){
  if(!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value))return false;
  const date=new Date(value.replace(' ','T')+'Z');
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,19).replace('T',' ')===value;
}
const storedAck=z.object({owner_id:z.number().int().positive(),operation_id:z.string().uuid(),verification:z.literal('self_reported'),stars_gained:z.number().int().min(0).max(3),
  progress:z.object({lesson_id:z.string().regex(LESSON_ID),revision:z.number().int().positive().safe(),step:z.number().int().min(0).max(MAX_STEPS),flawed:z.number().int().min(0).max(MAX_STEPS),stars:z.number().int().min(0).max(3),completed_at:z.string().nullable(),updated_at:z.string()}).strict()}).strict();
// A fresh device can inspect committed history without possessing the original
// command. Restrict this to the selected lesson and return no request hashes,
// commands, or inferred attempts from the mutable progress projection.
const historyQuery=receiptQuery.pick({owner_id:true,account_created_at:true,lesson_id:true});
router.get('/receipt-history',c=>{
  c.header('Cache-Control','private, no-store');
  const params=new URL(c.req.url).searchParams;
  if([...new Set(params.keys())].some(k=>params.getAll(k).length!==1))return c.json({error:'invalid_input'},400);
  const parsed=historyQuery.safeParse(Object.fromEntries(params));
  if(!parsed.success)return c.json({error:'invalid_input'},400);
  const me=c.get('user'),q=parsed.data;
  if(q.owner_id!==me.id||q.account_created_at!==me.created_at)return c.json({error:'account_changed'},409);
  return db.transaction(()=>{
    const cookie=c.get('authenticatedCookie');
    if(!cookie||!sessionBelongsTo(cookie,me.id))return c.json({error:'session_revoked'},409);
    const rows=db.prepare(`SELECT operation_id,CASE WHEN length(CAST(response_json AS BLOB))<=2048
      THEN response_json ELSE NULL END AS response_json FROM learn_save_receipts
      WHERE user_id=? AND lesson_id=? ORDER BY rowid DESC LIMIT 20`).all(me.id,q.lesson_id) as {operation_id:string;response_json:string|null}[];
    const receipts=[];
    let previousRevision=Infinity;
    for(const row of rows){
      if(row.response_json===null)return c.json({error:'invalid_receipt'},422);
      let value:unknown;
      try{value=JSON.parse(row.response_json);}catch{return c.json({error:'invalid_receipt'},422);}
      const ack=storedAck.safeParse(value);
      if(!ack.success)return c.json({error:'invalid_receipt'},422);
      const {progress:p,operation_id,stars_gained,verification}=ack.data;
      if(ack.data.owner_id!==me.id||operation_id!==row.operation_id||p.lesson_id!==q.lesson_id||
        p.flawed>p.step||stars_gained>p.stars||p.revision>=previousRevision||!validReceiptTime(p.updated_at))return c.json({error:'invalid_receipt'},422);
      previousRevision=p.revision;
      receipts.push({operation_id,revision:p.revision,step:p.step,flawed:p.flawed,best_stars:p.stars,stars_gained,verification,recorded_at:p.updated_at});
    }
    return c.json({receipts});
  })();
});
router.get('/receipts',c=>{
  c.header('Cache-Control','private, no-store');
  const params=new URL(c.req.url).searchParams;
  if([...new Set(params.keys())].some(k=>params.getAll(k).length!==1))return c.json({error:'invalid_input'},400);
  const parsed=receiptQuery.safeParse(Object.fromEntries(params));
  if(!parsed.success)return c.json({error:'invalid_input'},400);
  const me=c.get('user'),q=parsed.data;
  if(q.owner_id!==me.id||q.account_created_at!==me.created_at)return c.json({error:'account_changed'},409);
  return db.transaction(()=>{
    const cookie=c.get('authenticatedCookie');
    if(!cookie||!sessionBelongsTo(cookie,me.id))return c.json({error:'session_revoked'},409);
    const row=db.prepare('SELECT lesson_id,request_hash,response_json FROM learn_save_receipts WHERE user_id=? AND operation_id=?').get(me.id,q.operation_id) as {lesson_id:string;request_hash:string;response_json:string}|undefined;
    if(!row)return c.json({error:'receipt_not_found'},404);
    if(row.lesson_id!==q.lesson_id||row.request_hash!==q.request_hash)return c.json({error:'operation_conflict'},409);
    let value:unknown;
    try{value=JSON.parse(row.response_json);}catch{return c.json({error:'invalid_receipt'},422);}
    const ack=storedAck.safeParse(value);
    if(!ack.success||ack.data.owner_id!==me.id||ack.data.operation_id!==q.operation_id||ack.data.progress.lesson_id!==q.lesson_id||ack.data.progress.flawed>ack.data.progress.step||ack.data.stars_gained>ack.data.progress.stars)return c.json({error:'invalid_receipt'},422);
    return c.json(ack.data);
  })();
});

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
