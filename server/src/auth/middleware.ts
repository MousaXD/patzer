import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { lookupUser, SESSION_COOKIE_NAME } from './sessions.js';
import { userCount } from '../db.js';
import type { AuthedUser } from '../types.js';
import { isGrantReadRoute, isGrantComputeRoute, isGrantImportRoute, readGrantUser, type GrantScope } from '../mcp/grants.js';
import { admitMcpImport } from '../mcp/importPolicy.js';
import { admitGrantCompute } from '../mcp/computePolicy.js';

declare module 'hono' {
  interface ContextVariableMap {
    user: AuthedUser;
    grantScope: GrantScope | undefined;
    /** Original authenticated browser credential, never returned to clients. */
    authenticatedCookie: string | undefined;
  }
}

export const requireSetupComplete: MiddlewareHandler = async (c, next) => {
  if (userCount() === 0) return c.json({ error: 'setup_required' }, 409);
  await next();
};

export const requireAuth: MiddlewareHandler = async (c, next) => {
  if (c.req.header('Authorization') !== undefined) {
    const grant = readGrantUser(c);
    if (!grant) return c.json({ error: 'unauthorized' }, 401);
    if (isGrantComputeRoute(c.req.method, c.req.path) || isGrantImportRoute(c.req.method,c.req.path)) {
      const denied = isGrantImportRoute(c.req.method,c.req.path) ? await admitMcpImport(c,grant.user.id) : await admitGrantCompute(c, grant.user.id);
      if (denied) return denied;
      // Body parsing yields to other work; recheck revocation and owner before
      // entering the downstream handler.
      const current = readGrantUser(c);
      if (!current || current.user.id !== grant.user.id || current.scope !== grant.scope) return c.json({ error: 'unauthorized' }, 401);
    }
    c.set('user', grant.user);
    c.set('grantScope', grant.scope);
    return next();
  }
  const cookie = getCookie(c, SESSION_COOKIE_NAME);
  const user = lookupUser(cookie);
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  // Optional browser incarnation fence. Old clients omit it; new recovery
  // commands cannot accidentally target a recycled numeric user ID.
  const incarnation=c.req.header('X-Patzer-Account-Created-At');
  if(incarnation!==undefined&&incarnation!==user.created_at)return c.json({error:'account_changed'},409);
  c.set('user', user);
  c.set('authenticatedCookie',cookie);
  await next();
};

export const requireAdmin: MiddlewareHandler = async (c, next) => {
  if (c.req.header('Authorization') !== undefined) return c.json({ error: 'forbidden' }, 403);
  const cookie = getCookie(c, SESSION_COOKIE_NAME);
  const user = lookupUser(cookie);
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  if (user.role !== 'admin') return c.json({ error: 'forbidden' }, 403);
  c.set('user', user);
  await next();
};

/** Apply before route dispatch so a grant cannot reach endpoints that do not
 * use requireAuth (including auth/setup) or fall back to a browser cookie. */
export const grantRouteBoundary: MiddlewareHandler = async (c, next) => {
  if (c.req.header('Authorization') !== undefined) {
    c.header('Cache-Control', 'no-store');
    if (!isGrantReadRoute(c.req.method, c.req.path) && !isGrantComputeRoute(c.req.method, c.req.path) && !isGrantImportRoute(c.req.method,c.req.path)) return c.json({ error: 'forbidden' }, 403);
    // Enforce at the global boundary even if a later route is accidentally
    // mounted without requireAuth. The actual analyze router checks again.
    if (isGrantComputeRoute(c.req.method, c.req.path) || isGrantImportRoute(c.req.method,c.req.path)) {
      const grant = readGrantUser(c);
      if (!grant) return c.json({ error: 'forbidden' }, 403);
      return requireAuth(c, next);
    }
  }
  await next();
};
