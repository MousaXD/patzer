import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import { SESSION_COOKIE_NAME } from '../auth/sessions.js';
import { issueReadGrant, localGrantRequest, localComputeEnabled, MAX_GRANT_SECONDS, revokeReadGrant, issueImportGrant, localImportEnabled, revokeImportGrant, readGrantUser } from '../mcp/grants.js';

const router = new Hono();
router.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  if (!localGrantRequest(c)) return c.json({ error: 'local_mcp_grants_unavailable' }, 403);
  await next();
});
router.use('*', requireAuth);

router.get('/identity', (c) => {
  if (c.req.header('Authorization') === undefined) return c.json({ error: 'unauthorized' }, 401);
  const grant=readGrantUser(c);
  if(!grant)return c.json({error:'unauthorized'},401);
  const {id,username,created_at}=grant.user;
  return c.json({user:{id,username,created_at},scope:grant.scope,...(grant.learning_reads?{learning_reads:true}:{}),...(grant.provider?{provider:grant.provider}:{})});
});

const issueSchema = z.object({
  expires_in: z.number().int().min(1).max(MAX_GRANT_SECONDS).default(3600),
  scope: z.enum(['cached_game_reads', 'local_analysis','local_public_imports']).default('cached_game_reads'),
  provider:z.enum(['chesscom','lichess']).optional(),
  confirm_imports:z.literal(true).optional(),
  include_learning:z.literal(true).optional(),
}).strict();

router.post('/', async (c) => {
  if (c.req.header('X-Requested-With') !== 'patzer') return c.json({ error: 'csrf_required' }, 403);
  const origin = c.req.header('Origin');
  if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: 'origin_not_allowed' }, 403);
  const parsed = issueSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  if(parsed.data.include_learning&&parsed.data.scope!=='cached_game_reads')return c.json({error:'invalid_input'},400);
  if (parsed.data.scope === 'local_analysis' && !localComputeEnabled()) return c.json({ error: 'local_mcp_compute_unavailable' }, 403);
  if(parsed.data.scope==='local_public_imports') {
    if(!localImportEnabled()) return c.json({error:'local_mcp_imports_unavailable'},403);
    if(!parsed.data.provider || parsed.data.confirm_imports!==true) return c.json({error:'import_consent_required'},400);
    const grant=issueImportGrant(getCookie(c,SESSION_COOKIE_NAME),c.get('user').id,parsed.data.expires_in,parsed.data.provider);
    return grant?c.json(grant,201):c.json({error:'import_grant_unavailable'},409);
  }
  if(parsed.data.provider!==undefined || parsed.data.confirm_imports!==undefined) return c.json({error:'invalid_input'},400);
  const grant = issueReadGrant(getCookie(c, SESSION_COOKIE_NAME), c.get('user').id, parsed.data.expires_in, parsed.data.scope,parsed.data.include_learning===true);
  if (!grant) return c.json({ error: 'unauthorized' }, 401);
  // Only this response contains the raw credential.
  return c.json(grant, 201);
});

router.delete('/imports/:id',(c)=>{
  if(c.req.header('X-Requested-With')!=='patzer') return c.json({error:'csrf_required'},403);
  const origin=c.req.header('Origin');
  if(origin && origin!==new URL(c.req.url).origin) return c.json({error:'origin_not_allowed'},403);
  const raw=c.req.param('id'), id=Number(raw);
  if(!/^[1-9]\d*$/.test(raw)||!Number.isSafeInteger(id)) return c.json({error:'invalid_input'},400);
  return revokeImportGrant(c.get('user').id,id)?c.json({ok:true}):c.json({error:'not_found'},404);
});

router.delete('/:id', (c) => {
  if (c.req.header('X-Requested-With') !== 'patzer') return c.json({ error: 'csrf_required' }, 403);
  const origin = c.req.header('Origin');
  if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: 'origin_not_allowed' }, 403);
  const raw = c.req.param('id');
  const id = Number(raw);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(id)) return c.json({ error: 'invalid_input' }, 400);
  if (!revokeReadGrant(c.get('user').id, id)) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true });
});

export default router;
