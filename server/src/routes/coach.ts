import { Hono } from 'hono';
import { z } from 'zod';
import { streamSSE } from 'hono/streaming';
import { requireAuth } from '../auth/middleware.js';
import { browserWorkGuard } from '../auth/browserWorkGuard.js';
import { llmConfigured } from '../coach/llm.js';
import { coachExplain, coachHint } from '../coach/explain.js';
import { db } from '../db.js';
import { sessionBelongsTo } from '../auth/sessions.js';
import { USER_ANALYSIS_COLUMNS, CURRENT_USER_EVIDENCE_SQL, admitUserAnalysis, type UserAnalysisRow } from '../chess/currentUserAnalysis.js';
import { savedExplanation } from '../coach/savedExplanation.js';
import type { Audience, Classification, Language } from '../types.js';

const router = new Hono();
router.use('*', requireAuth);

router.get('/status', (c) => {
  return c.json({ configured: llmConfigured(), deterministic_saved: true });
});

const savedSchema=z.object({game_id:z.number().int().positive().safe(),ply:z.number().int().min(1).max(2048),
  source_revision:z.number().int().nonnegative().safe(),analysis_generation:z.number().int().positive().safe(),
  analysis_epoch:z.number().int().positive().safe(),owner_id:z.number().int().positive().safe()}).strict();

router.post('/saved-explain',async c=>{
  const user=c.get('user');
  const parsed=savedSchema.safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json({error:'invalid_input'},400);
  const q=parsed.data;
  if(q.owner_id!==user.id)return c.json({error:'not_found'},404);
  return db.transaction(()=>{
    const cookie=c.get('authenticatedCookie');
    if(!cookie||!sessionBelongsTo(cookie,user.id))return c.json({error:'unauthorized'},401);
    if(!db.prepare('SELECT 1 FROM games WHERE id=? AND user_id=?').get(q.game_id,user.id))return c.json({error:'not_found'},404);
    const row=db.prepare(`SELECT ${USER_ANALYSIS_COLUMNS} FROM games g JOIN analyses a ON a.game_id=g.id
      WHERE g.id=? AND g.user_id=? AND (${CURRENT_USER_EVIDENCE_SQL})`).get(q.game_id,user.id) as UserAnalysisRow|undefined;
    if(!row||row.current_source_revision!==q.source_revision||row.analysis_generation!==q.analysis_generation||row.current_analysis_epoch!==q.analysis_epoch)
      return c.json({error:'analysis_source_stale'},409);
    const admitted=admitUserAnalysis(row);
    if(admitted.status!=='valid')return c.json({error:'analysis_source_stale'},409);
    const move=admitted.analysis.moves[q.ply-1];
    if(!move||move.ply!==q.ply)return c.json({error:'invalid_ply'},400);
    const answer=savedExplanation(move,admitted.analysis.depth,row.user_color,user.profile.language);
    if(!answer)return c.json({error:'analysis_source_stale'},409);
    // A bounded, synchronous read snapshot; no asynchronous model/engine work
    // and no write or cache. Encode each line according to SSE framing.
    const data=answer.text.split('\n').map(line=>'data: '+line+'\n').join('');
    return c.body(data+'\nevent: done\ndata: \n\n',200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store'});
  })();
});

const explainSchema = z.object({
  fen: z.string(),
  player: z.enum(['White', 'Black']),
  played_san: z.string(),
  best_san: z.string().nullable(),
  classification: z.enum(['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'forced', 'inaccuracy', 'mistake', 'blunder', 'miss']),
  cp_loss: z.number(),
  // Optional engine eval (cp, white-perspective) before/after — when provided,
  // the FACTS payload gains win-probability and a natural-language eval state.
  // Strong grounding for small models that otherwise hallucinate trained prose.
  eval_before_cp: z.number().nullable().optional(),
  eval_after_cp: z.number().nullable().optional(),
  pv_san: z.array(z.string()).optional(),
  history: z.array(z.string()).optional(),
  user_perspective: z.boolean().optional(),
  language: z.enum(['en', 'bg', 'es', 'de', 'ru']).optional(),
  audience: z.enum(['kid', 'beginner', 'intermediate', 'advanced']).optional(),
});

router.post('/explain', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => null);
  const parsed = explainSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const lang: Language = parsed.data.language ?? user.profile.language;
  const aud: Audience = parsed.data.audience ?? user.profile.audience;
  const { language: _l, audience: _a, ...params } = parsed.data;

  return streamSSE(c, async (stream) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    c.req.raw.signal.addEventListener('abort', abort, { once: true });
    stream.onAbort(abort);
    if (c.req.raw.signal.aborted) abort();
    const guard=browserWorkGuard(c,user.id,controller.signal);
    guard.start();
    try {
      guard.assert();
      // Generated in full and checked against the verdict before it is sent
      // (see coach/explain.ts), so it arrives in one piece, not token by token.
      const answer = await coachExplain(
        { ...params, classification: params.classification as Classification },
        user.id, lang, aud, { signal: guard.signal },
      );
      guard.assert();
      if (answer.actions.length) await stream.writeSSE({ event: 'actions', data: JSON.stringify(answer.actions) });
      guard.assert();
      await stream.writeSSE({ data: answer.text });
    } catch (err) {
      if (!guard.signal.aborted) await stream.writeSSE({ event: 'error', data: err instanceof Error ? err.message : String(err) });
    } finally {
      guard.close();
      c.req.raw.signal.removeEventListener('abort', abort);
    }
    if (guard.check()&&!guard.signal.aborted) await stream.writeSSE({ event: 'done', data: '' });
  });
});

const hintReqSchema = z.object({
  fen: z.string(),
  history: z.array(z.string()).optional(),
  language: z.enum(['en', 'bg', 'es', 'de', 'ru']).optional(),
  audience: z.enum(['kid', 'beginner', 'intermediate', 'advanced']).optional(),
});

router.post('/hint', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => null);
  const parsed = hintReqSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const lang: Language = parsed.data.language ?? user.profile.language;
  const aud: Audience = parsed.data.audience ?? user.profile.audience;

  return streamSSE(c, async (stream) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    c.req.raw.signal.addEventListener('abort', abort, { once: true });
    stream.onAbort(abort);
    if (c.req.raw.signal.aborted) abort();
    const guard=browserWorkGuard(c,user.id,controller.signal);
    guard.start();
    try {
      guard.assert();
      const { actions } = await coachHint(
        parsed.data.fen, parsed.data.history ?? [], user.id, lang, aud,
        async (chunk) => { guard.assert(); await stream.writeSSE({ data: chunk }); },
        { signal: guard.signal },
      );
      guard.assert();
      if (actions.length) await stream.writeSSE({ event: 'actions', data: JSON.stringify(actions) });
    } catch (err) {
      if (!guard.signal.aborted) await stream.writeSSE({ event: 'error', data: err instanceof Error ? err.message : String(err) });
    } finally {
      guard.close();
      c.req.raw.signal.removeEventListener('abort', abort);
    }
    if (guard.check()&&!guard.signal.aborted) await stream.writeSSE({ event: 'done', data: '' });
  });
});

export default router;
