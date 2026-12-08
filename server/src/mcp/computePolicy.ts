import type { Context } from 'hono';
import { Chess } from 'chess.js';
import { z } from 'zod';
import { db } from '../db.js';
import { localComputeEnabled } from './grants.js';
import { completedReplay, loadBoundedGame } from './completedGame.js';

const gameSchema = z.object({
  game_id: z.number().int().positive().safe(),
  depth: z.number().int().min(8).max(22).optional(),
  force: z.literal(false).optional(),
}).strict();
const positionSchema = z.object({
  fen: z.string().min(10).max(128),
  depth: z.number().int().min(8).max(22).optional(),
  lines: z.number().int().min(1).max(5).optional(),
}).strict();

export async function admitGrantCompute(c: Context, owner: number): Promise<Response | null> {
  const deny = (error: string) => c.json({ error }, 403);
  if (!localComputeEnabled() || c.req.header('Origin') !== undefined
      || c.req.header('X-Requested-With') !== 'patzer'
      || c.req.header('X-Patzer-MCP') !== undefined) return deny('local_mcp_compute_unavailable');
  const length = c.req.header('Content-Length');
  if (!length || !/^\d+$/.test(length) || Number(length) > 4096) return deny('invalid_compute_body');
  const body = await c.req.json().catch(() => null);
  if (c.req.path === '/api/analyze') {
    const parsed = gameSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
    const game = loadBoundedGame(parsed.data.game_id, owner);
    if (!game || !completedReplay(game)) return c.json({ error: 'not_found' }, 404);
  } else if (c.req.path === '/api/analyze/position') {
    const parsed = positionSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
    try { new Chess(parsed.data.fen); } catch { return c.json({ error: 'invalid_fen' }, 400); }
  } else return deny('forbidden');
  // Check immediately before forwarding, after the async body read.
  const active = db.prepare(`SELECT 1 FROM games WHERE user_id=? AND source='pvp'
    AND COALESCE(rated,1)<>0 AND (end_time IS NULL OR result IS NULL
      OR result NOT IN ('win','loss','draw')) LIMIT 1`).get(owner);
  if (active) return deny('mcp_active_rated_game');
  return null;
}
