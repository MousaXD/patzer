import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { db } from '../db.js';
import { SESSION_COOKIE_NAME, sessionBelongsTo } from '../auth/sessions.js';
import { directLocalMcpRequest, readGrantUser } from './grants.js';
import { completedReplay, loadBoundedGame } from './completedGame.js';

type GameSnapshot = { id: number; revision: number };
type Denial = 'mcp_compute_revoked' | 'mcp_active_rated_game' | 'mcp_game_changed';

export function hasActiveRatedGame(owner: number): boolean {
  return !!db.prepare(`SELECT 1 FROM games WHERE user_id=? AND source='pvp'
    AND COALESCE(rated,1)<>0 AND (end_time IS NULL OR result IS NULL
      OR result NOT IN ('win','loss','draw')) LIMIT 1`).get(owner);
}

/** Bound to the original request authority; never extend session lifetime.
 * Poll while an admitted engine job runs, and check again synchronously at
 * result/cache delivery and in the transaction that saves game analysis.
 * This is a local policy, not detection of external competitive games. */
export function mcpComputeGuard(c: Context, owner: number, game?: GameSnapshot) {
  const scoped = c.get('grantScope') === 'local_analysis';
  const legacy = c.req.header('X-Patzer-MCP') === 'legacy-v1';
  const protectedRequest = scoped || legacy;
  const controller = new AbortController();
  let denial: Denial | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => { if (timer !== undefined) clearInterval(timer); timer = undefined; };
  function check(): Denial | null {
    if (!protectedRequest || denial) return denial;
    try {
      if (scoped) {
        const grant = readGrantUser(c);
        if (grant?.scope !== 'local_analysis' || grant.user.id !== owner) denial = 'mcp_compute_revoked';
      } else {
        const cookie = getCookie(c, SESSION_COOKIE_NAME);
        if (process.env.PATZER_LOCAL_MCP_LEGACY !== 'true' || process.env.ENGINE_BACKEND !== 'local'
          || !directLocalMcpRequest(c) || !cookie || !sessionBelongsTo(cookie, owner))
          denial = 'mcp_compute_revoked';
      }
      if (!denial && hasActiveRatedGame(owner)) denial = 'mcp_active_rated_game';
      if (!denial && game && !db.prepare(`SELECT 1 FROM games WHERE id=? AND user_id=?
        AND source_revision=? AND result IN ('win','loss','draw')
        AND (source<>'pvp' OR end_time IS NOT NULL)`).get(game.id, owner, game.revision))
        denial = 'mcp_game_changed';
    } catch { denial = 'mcp_compute_revoked'; }
    if (denial) { stop(); controller.abort(); }
    return denial;
  }
  // The middleware checked a completed game, but the handler may have taken
  // a newer snapshot after an asynchronous body read.
  if (protectedRequest && game && !check()) {
    try {
      const current = loadBoundedGame(game.id, owner);
      if (!current || current.source_revision !== game.revision || !completedReplay(current)) denial = 'mcp_game_changed';
    } catch { denial = 'mcp_game_changed'; }
    if (denial) controller.abort();
  }
  return {
    protectedRequest,
    signal: protectedRequest ? AbortSignal.any([controller.signal, c.req.raw.signal]) : c.req.raw.signal,
    check,
    start() {
      if (protectedRequest && !check() && timer === undefined) {
        timer = setInterval(check, 200);
        timer.unref();
      }
    },
    close: stop,
    assert() { const issue = check(); if (issue) throw new Error(issue); },
  };
}
