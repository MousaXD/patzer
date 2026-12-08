import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { lookupUser, SESSION_COOKIE_NAME } from '../auth/sessions.js';
import { admitMcpImport } from './importPolicy.js';
import { mcpPositionSchema } from './computePolicy.js';
import { hasActiveRatedGame } from './computeGuard.js';
import { directLocalMcpRequest } from './grants.js';
import { completedReplay, loadBoundedGame } from './completedGame.js';

// This marker identifies cooperative legacy bridge requests, NOT a new
// authentication mechanism. Ordinary browser cookie routes remain unchanged.
export const legacyMcpBoundary: MiddlewareHandler = async (c, next) => {
  const marker = c.req.header('X-Patzer-MCP');
  if (marker === undefined) return next();
  c.header('Cache-Control', 'no-store');
  const deny = (error = 'legacy_mcp_forbidden') => c.json({ error }, 403);
  if (marker !== 'legacy-v1' || c.req.method !== 'POST'
    || process.env.PATZER_LOCAL_MCP_LEGACY !== 'true'
    || !directLocalMcpRequest(c) || c.req.header('Origin') !== undefined
    || c.req.header('Authorization') !== undefined
    || c.req.header('X-Requested-With') !== 'patzer') return deny();
  const path = c.req.path;
  const review = /^\/api\/games\/([1-9]\d*)\/review$/.exec(path);
  const gameAnalysis = path === '/api/analyze';
  const position = path === '/api/analyze/position';
  const importGame = path === '/api/games/import/chesscom' || path === '/api/games/import/lichess';
  if (!review && !gameAnalysis && !position && !importGame) return deny();
  const user = lookupUser(getCookie(c, SESSION_COOKIE_NAME));
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  // Require a deployment-level pin: a mutable DB setting is not enough to
  // ensure the subsequent handler cannot select the hosted backend.
  if (!importGame && process.env.ENGINE_BACKEND !== 'local') return deny('legacy_mcp_local_engine_required');
  // All supported legacy bodies are small JSON objects. Require a bounded
  // Content-Length (the real Node HTTP parser enforces the framing).
  const length = c.req.header('Content-Length');
  if (!length || !/^\d+$/.test(length) || Number(length) > 4096) return deny('legacy_mcp_invalid_body');
  if(importGame) { const denied=await admitMcpImport(c,user.id); if(denied) return denied; }
  // Parse before the active-game check, so it is not separated from
  // admission by the asynchronous body read.
  const data = position || gameAnalysis ? await c.req.json().catch(() => null) : null;
  if (position && !mcpPositionSchema.safeParse(data).success) return c.json({ error: 'invalid_input' }, 400);
  if (gameAnalysis && data?.force === true && data?.confirm_force !== true) return c.json({ error: 'confirm_force_required' }, 400);
  if (position || gameAnalysis || review) {
    // Conservative: an unfinished rated row (including an ambiguous result)
    // blocks compute for this owner. No external-game detection is claimed.
    const active = hasActiveRatedGame(user.id);
    if (active) return deny('legacy_mcp_active_rated_game');
  }
  if (gameAnalysis || review) {
    let id: unknown = review ? Number(review[1]) : undefined;
    if (gameAnalysis) {
      // Hono caches req.json() for the downstream handler. Limit the body
      // before parsing; the global HTTP body limit is otherwise unrelated.
      id = data?.game_id;
    }
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return deny('legacy_mcp_invalid_game');
    const game = loadBoundedGame(id, user.id);
    if (!game || !completedReplay(game)) return c.json({ error: 'not_found' }, 404);
  }
  // The existing prose route can resolve mutable provider settings and
  // follow HTTP redirects during streaming. Until it has a pinned local
  // inference contract, do not let marked requests invoke it at all.
  if (review) return deny('legacy_mcp_review_generation_unavailable');
  await next();
};
