/** Admin-only localhost control plane for the site's MCP connection wizard. */
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { lookupUser, SESSION_COOKIE_NAME } from '../auth/sessions.js';
import { z } from 'zod';
import { requireAdmin } from '../auth/middleware.js';
import { directLocalMcpRequest } from '../mcp/grants.js';
import { config } from '../config.js';
import { db } from '../db.js';
import { verifyPassword } from '../auth/passwords.js';
import { getTunnelStatus, saveTunnelSetup, startTunnel, stopTunnel, disconnectTunnel, testLocalMcp } from '../mcp/tunnel.js';

const router = new Hono();
router.use('*', requireAdmin);
router.use('*', async (c, next) => {
  if (!directLocalMcpRequest(c))
    return c.json({ error: 'Local MCP management is available only on a localhost-only Patzer installation.' }, 403);
  await next();
});

router.get('/status', async (c) => {
  try { return c.json(await getTunnelStatus(c.get('user'))); }
  catch { return c.json({ error: 'mcp_status_unavailable' }, 503); }
});

const setup = z.object({
  tunnelId: z.string().regex(/^tunnel_[0-9a-f]{32}$/),
  runtimeKey: z.string().max(512).optional(),
  patzerPassword: z.string().min(10).max(200).optional(),
  autoStart: z.boolean().default(true),
}).strict();
router.post('/setup', async (c) => {
  const data = setup.safeParse(await c.req.json().catch(() => null));
  if (!data.success) return c.json({ error: 'Please enter a valid tunnel ID and optional credentials.' }, 400);
  const user = c.get('user');
  if(config.oidc.only)return c.json({error:'Password-based tunnel setup is unavailable with OIDC-only login.'},409);
  if (data.data.patzerPassword) {
    const entry = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id) as { password_hash: string } | undefined;
    if (!entry || !(await verifyPassword(data.data.patzerPassword, entry.password_hash)))
      return c.json({ error: 'Your Patzer account password is incorrect.' }, 400);
  }
  try {
    const cookie=getCookie(c,SESSION_COOKIE_NAME);
    const authorize=()=>{const current=lookupUser(cookie);return current?.id===user.id&&current.created_at===user.created_at&&current.role==='admin';};
    if(!authorize())return c.json({error:'session_revoked'},409);
    const status = await saveTunnelSetup({ ...data.data, owner: user, authorize });
    return c.json(status);
  } catch (e) {
    console.warn('[mcp-setup] setup failed');
    return c.json({ error: e instanceof Error && /^(Invalid|The runtime|Enter|Install|Complete|The Patzer MCP|Unsafe local|Unsafe private|MCP setup failed;)/.test(e.message)
      ? e.message : 'MCP setup failed. Check the tunnel-client installation and systemd user service.' }, 500);
  }
});

for (const [name, fn] of [['start', startTunnel], ['stop', stopTunnel], ['disconnect',disconnectTunnel]] as const) {
  router.post(`/${name}`, async (c) => {
    try { return c.json(await fn(c.get('user'))); }
    catch { return c.json({ error: `Unable to ${name} the tunnel. Check the local systemd user service.` }, 500); }
  });
}
router.post('/test-local', async (c) => {
  try { return c.json(await testLocalMcp(c.get('user'))); }
  catch { return c.json({ ok: false, message: 'Unable to check the local MCP bridge.' }); }
});

export default router;
