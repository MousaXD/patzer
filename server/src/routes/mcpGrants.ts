import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import { SESSION_COOKIE_NAME } from '../auth/sessions.js';
import { issueReadGrant, localGrantRequest, localComputeEnabled, MAX_GRANT_SECONDS, revokeReadGrant } from '../mcp/grants.js';

const router = new Hono();
router.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  if (!localGrantRequest(c)) return c.json({ error: 'local_mcp_grants_unavailable' }, 403);
  await next();
});
router.use('*', requireAuth);

router.get('/identity', (c) => {
  if (c.req.header('Authorization') === undefined) return c.json({ error: 'unauthorized' }, 401);
  const { id, username } = c.get('user');
  return c.json({ user: { id, username }, scope: c.get('grantScope') });
});

const issueSchema = z.object({
  expires_in: z.number().int().min(1).max(MAX_GRANT_SECONDS).default(3600),
  scope: z.enum(['cached_game_reads', 'local_analysis']).default('cached_game_reads'),
}).strict();

router.post('/', async (c) => {
  if (c.req.header('X-Requested-With') !== 'patzer') return c.json({ error: 'csrf_required' }, 403);
  const origin = c.req.header('Origin');
  if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: 'origin_not_allowed' }, 403);
  const parsed = issueSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  if (parsed.data.scope === 'local_analysis' && !localComputeEnabled()) return c.json({ error: 'local_mcp_compute_unavailable' }, 403);
  const grant = issueReadGrant(getCookie(c, SESSION_COOKIE_NAME), c.get('user').id, parsed.data.expires_in, parsed.data.scope);
  if (!grant) return c.json({ error: 'unauthorized' }, 401);
  // Only this response contains the raw credential.
  return c.json(grant, 201);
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
