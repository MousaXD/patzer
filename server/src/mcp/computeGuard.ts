import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { db } from '../db.js';
import { SESSION_COOKIE_NAME, sessionBelongsTo } from '../auth/sessions.js';
import { directLocalMcpRequest, readGrantUser } from './grants.js';
import { completedReplay, loadBoundedGame } from './completedGame.js';
import {applicationDrain} from '../applicationDrain.js';

type GameSnapshot = { id: number; revision: number };
type Denial = 'mcp_compute_revoked' | 'mcp_active_rated_game' | 'mcp_game_changed' | 'mcp_compute_timeout' | 'mcp_compute_busy' | 'analysis_session_revoked' | 'application_draining';
const activeOwners = new Set<number>();
export const MCP_POSITION_BUDGET_MS = 30_000;
export const MCP_GAME_BUDGET_MS = 120_000;
export function mcpComputeStatus(issue: Denial): 403 | 429 | 504 | 503 {
  return issue === 'application_draining' ? 503 : issue === 'mcp_compute_busy' ? 429 : issue === 'mcp_compute_timeout' ? 504 : 403;
}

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
  const browserCookie=protectedRequest?undefined:c.get('authenticatedCookie');
  const controller = new AbortController();
  let denial: Denial | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let acquired = false;
  let deadline: number | undefined;
  const stop = () => { if (timer !== undefined) clearInterval(timer); timer = undefined; };
  function check(): Denial | null {
    if (denial) return denial;
    if(applicationDrain.draining){denial='application_draining';stop();controller.abort();return denial;}
    if(!protectedRequest) {
      if(browserCookie!==undefined) {
        try {if(!sessionBelongsTo(browserCookie,owner)) denial='analysis_session_revoked';}
        catch {denial='analysis_session_revoked';}
        if(denial){stop();controller.abort();}
      }
      return denial;
    }
    try {
      if (deadline !== undefined && performance.now() >= deadline) denial = 'mcp_compute_timeout';
      if (!denial && scoped) {
        const grant = readGrantUser(c);
        if (grant?.scope !== 'local_analysis' || grant.user.id !== owner) denial = 'mcp_compute_revoked';
      } else if (!denial) {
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
    signal: AbortSignal.any([controller.signal, c.req.raw.signal, applicationDrain.signal]),
    check,
    start() {
      if(check()||acquired||timer!==undefined)return;
      if(!protectedRequest) {
        if(browserCookie!==undefined){timer=setInterval(check,200);timer.unref();}
        return;
      }
      // The ordinary HTTP routes already share a global fail-fast two-slot
      // budget. Also prevent one MCP owner occupying both slots across the
      // distinct game and position endpoints. No queue; lease is held until
      // the owning engine work/teardown has settled, not merely until abort.
      if (activeOwners.has(owner)) {
        denial = 'mcp_compute_busy';
        controller.abort();
        return;
      }
      activeOwners.add(owner);
      acquired = true;
      deadline = performance.now() + (game ? MCP_GAME_BUDGET_MS : MCP_POSITION_BUDGET_MS);
      timer = setInterval(check, 200);
      timer.unref();
    },
    close() {
      stop();
      if (acquired) activeOwners.delete(owner);
      acquired = false;
    },
    assert() { const issue = check(); if (issue) throw new Error(issue); },
  };
}
