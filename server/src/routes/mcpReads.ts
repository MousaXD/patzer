import { Hono } from 'hono';
import { Chess } from 'chess.js';
import { db } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { admitStoredAnalysis, loadAnalysisSnapshot } from '../chess/analysisSource.js';
import type { AnalysisGameSource } from '../chess/analysisSource.js';

const router = new Hono();
router.use('*', requireAuth);
router.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  await next();
});
const envelope = { schema_version: 1, scope: 'completed_saved_games', score_perspective: 'white' };
const completed = (result: unknown) => result === 'win' || result === 'loss' || result === 'draw';
const safeId = (s: string) => /^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s)) ? Number(s) : null;

// Return only replay-derived chess data, never PGN comments, headers, notes,
// player names, raw SQL rows, or cached prose. Require an explicit final
// result consistent with the stored result when the player color is known.
function replay(game: AnalysisGameSource) {
  if (!completed(game.result) || typeof game.pgn !== 'string' || game.pgn.length > 256_000) return null;
  try {
    const board = new Chess();
    board.loadPgn(game.pgn);
    const result = board.getHeaders().Result;
    if (!result || !['1-0', '0-1', '1/2-1/2'].includes(result)) return null;
    if ((result === '1/2-1/2') !== (game.result === 'draw')) return null;
    const color = game.user_color === 'white' || game.user_color === 'black' ? game.user_color : null;
    if (color && game.result !== 'draw' && ((result === '1-0') === (color === 'white')) !== (game.result === 'win')) return null;
    const history = board.history({ verbose: true });
    if (history.length > 2048) return null;
    const initial = history[0]?.before ?? board.fen();
    if (game.start_fen !== null && new Chess(game.start_fen).fen() !== initial) return null;
    return { result, player_color: color, start_fen: initial, total_plies: history.length,
      moves: history.slice(0, 256).map(m => m.lan), moves_truncated: history.length > 256 };
  } catch { return null; }
}

router.get('/games', (c) => {
  const raw = c.req.query('limit') ?? '20';
  const limit = safeId(raw);
  if (limit === null || limit > 100) return c.json({ error: 'invalid_input' }, 400);
  // Bound replay work as well as output. Invalid rows within the scan window
  // are omitted, not replaced with unverified game metadata.
  const rows = db.prepare(`SELECT id, pgn, start_fen, user_color, result, source_revision,
      opponent_rating_before, user_rd_before FROM games
      WHERE user_id = ? AND result IN ('win','loss','draw')
        AND length(pgn) <= 256000 ORDER BY id DESC LIMIT ?`)
    .all(c.get('user').id, limit + 1) as (AnalysisGameSource & { id: number })[];
  const games = rows.slice(0, limit).flatMap(row => {
    const game = replay(row);
    return game ? [{ id: row.id, result: row.result, player_color: game.player_color,
      total_plies: game.total_plies, source_revision: row.source_revision }] : [];
  });
  return c.json({ ...envelope, games, limit, has_more: rows.length > limit,
    omitted_in_window: Math.min(rows.length, limit) - games.length });
});

function project(id: number, owner: number) {
  const snapshot = loadAnalysisSnapshot(db, id, owner);
  if (!snapshot) return null;
  const game = replay(snapshot.game);
  if (!game) return null;
  const evidence = admitStoredAnalysis(snapshot.game, snapshot.analysis);
  const analysis = evidence.status === 'valid' ? evidence.analysis : null;
  const moments = analysis?.key_moments.slice(0, 10).flatMap(moment => {
    const move = analysis.moves[moment.ply - 1];
    if (!move) return [];
    return [{ ply: move.ply, side: moment.side, move_number: Number(move.fen_before.split(' ')[5]),
      san: move.san, uci: move.uci, fen_before: move.fen_before, fen_after: move.fen_after,
      classification: move.classification, centipawn_loss: move.centipawn_loss,
      eval_before_cp: move.eval_before_cp, eval_after_cp: move.eval_after_cp,
      mate_before: move.mate_before, mate_after: move.mate_after,
      best_move_uci: move.best_move_uci, best_move_san: move.best_move_san,
      best_pv: move.best_pv.slice(0, 8) }];
  }) ?? [];
  return { ...envelope, game_id: id, source_revision: snapshot.game.source_revision,
    game, evidence_status: evidence.status === 'valid' ? 'current' : evidence.status,
    evidence_reason: 'reason' in evidence ? evidence.reason : null,
    analysis: evidence.status === 'valid' ? { ...evidence.stamp, depth: evidence.analysis.depth,
      engine_provenance: null, evaluated_plies: evidence.analysis.moves.length, key_moments: moments } : null };
}

router.get('/games/:id', (c) => {
  const id = safeId(c.req.param('id'));
  const data = id === null ? null : project(id, c.get('user').id);
  return data ? c.json(data) : c.json({ error: 'not_found' }, 404);
});
router.get('/games/:id/review', (c) => {
  const id = safeId(c.req.param('id'));
  const data = id === null ? null : project(id, c.get('user').id);
  if (!data) return c.json({ error: 'not_found' }, 404);
  // This endpoint intentionally never returns or generates cached prose.
  return c.json({ ...data, review: null, prose_status: 'not_exposed' });
});

export default router;
