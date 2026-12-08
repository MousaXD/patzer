import { openingReceipt } from '../chess/openingReceipts.js';
// Opening tree — a trie built from every analyzed game in the user's history,
// keyed by (ply, san-sequence). Each node tells the user "this is how often
// you reach this position, and how you score from it". Used by the frontend
// Repertoire view to surface "lines you play well" vs. "lines you bleed in".
//
// Depth is capped at ply 20 (10 full moves) — past that the tree splays into
// the hundreds of leaves per node and stops being a repertoire view.
// Children per node are capped at 8 so the wire payload stays bounded.

import { Hono } from 'hono';
import { z } from 'zod';
import { Chess } from 'chess.js';
import { db } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { SCORING_VERSION } from '../chess/classifier.js';
import { admitUserAnalysis, hasMeasuredAccuracy, scoredChoice, USER_ANALYSIS_COLUMNS, type UserAnalysisRow } from '../chess/currentUserAnalysis.js';
import { lookupOpeningByEpd, fenToEpd } from '../chess/openings.js';
import { masterStats } from '../chess/explorer.js';
import {
  TRAINER_LINES, LEARNED_AFTER, MAX_LINE_PLIES, MAX_REPERTOIRE_PLIES,
  replayLine, lineName, repertoireLine, repertoireBranches, recordMiss, removeMiss, queueSummary, dueReviews, answerReview, checkReview, dayOf,
} from '../chess/openingTrainer.js';
import type { AnalysisResult, Color } from '../types.js';

const router = new Hono();
router.use('*', requireAuth);

const MAX_PLY = 20;
const MAX_CHILDREN = 8;

interface MutableNode {
  san: string;
  ply: number;
  fen: string;
  eco: string | null;
  opening_name: string | null;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  accSum: number;
  accN: number;
  children: Map<string, MutableNode>;
}

interface TreeNode {
  san: string;
  ply: number;
  fen: string;
  eco: string | null;
  opening_name: string | null;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  avg_accuracy: number | null;
  children: TreeNode[];
}

const standardFen = new Chess().fen();

function makeNode(san: string, ply: number, fen: string): MutableNode {
  // EPD lookup is cheap (Map.get); attach eco/name on first creation so
  // repeated visits to the same node don't re-query.
  const opening = lookupOpeningByEpd(fenToEpd(fen));
  return {
    san,
    ply,
    fen,
    eco: opening?.eco ?? null,
    opening_name: opening?.name ?? null,
    played: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    accSum: 0,
    accN: 0,
    children: new Map(),
  };
}

function finalize(node: MutableNode): TreeNode {
  const children = Array.from(node.children.values())
    .sort((a, b) => b.played - a.played)
    .slice(0, MAX_CHILDREN)
    .map(finalize);
  return {
    san: node.san,
    ply: node.ply,
    fen: node.fen,
    eco: node.eco,
    opening_name: node.opening_name,
    played: node.played,
    wins: node.wins,
    draws: node.draws,
    losses: node.losses,
    avg_accuracy: node.accN > 0 ? Math.round((node.accSum / node.accN) * 10) / 10 : null,
    children,
  };
}

/** Keep the reviewed-game population for now. All-game exposure is a
 * separate coverage contract; never treat an unverified row as measured. */
function* treeGames(userId: number): Generator<{ row: UserAnalysisRow; analysis: AnalysisResult }> {
  const rows = db.prepare(`
    SELECT ${USER_ANALYSIS_COLUMNS}
    FROM analyses a JOIN games g ON g.id = a.game_id
    WHERE g.user_id = ? AND a.scoring_version = ? AND g.start_fen IS NULL
      AND a.source_hash IS NOT NULL AND a.source_revision = g.source_revision
      AND a.analysis_generation > 0
    ORDER BY g.end_time DESC, g.id DESC
  `).iterate(userId, SCORING_VERSION) as IterableIterator<UserAnalysisRow>;
  for (const row of rows) {
    // A FEN-start PGN may lack the database's start_fen metadata. Exclude
    // setup games, and require the exact standard starting FEN after replay
    // admission before using SAN-sequence repertoire helpers.
    if (/^\s*\[SetUp\s+"1"\]/m.test(row.pgn)) continue;
    const admitted = admitUserAnalysis(row);
    if (admitted.status !== 'valid' || admitted.analysis.moves[0]?.fen_before !== standardFen) continue;
    yield { row, analysis: admitted.analysis };
  }
}

router.get('/tree', (c) => {
  const me = c.get('user');
  const expectedOwner = c.req.query('owner_id');
  if (expectedOwner !== undefined && expectedOwner !== String(me.id)) return c.json({error:'account_changed'},409);

  const root = makeNode('', 0, standardFen);

  for (const { row: r, analysis } of treeGames(me.id)) {

    // Per-game outcome from the user's perspective. Anything we don't
    // recognize as win/loss/draw is ignored for W/D/L bookkeeping.
    let win = 0, draw = 0, loss = 0;
    if (r.result === 'win') win = 1;
    else if (r.result === 'loss') loss = 1;
    else if (r.result === 'draw') draw = 1;

    const color = r.user_color;
    const acc = (color === 'white' || color === 'black') && hasMeasuredAccuracy(analysis.moves, color)
      ? color === 'white' ? analysis.accuracy_white : analysis.accuracy_black
      : null;

    // Root counts every game.
    root.played++;
    root.wins += win; root.draws += draw; root.losses += loss;
    if (acc !== null) { root.accSum += acc; root.accN++; }

    let cursor: MutableNode = root;
    const upper = Math.min(analysis.moves.length, MAX_PLY);
    for (let i = 0; i < upper; i++) {
      const move = analysis.moves[i]!;
      const fen = move.fen_after;
      const ply = i + 1;
      const key = move.san;
      let child = cursor.children.get(key);
      if (!child) {
        child = makeNode(move.san, ply, fen);
        cursor.children.set(key, child);
      }
      child.played++;
      child.wins += win; child.draws += draw; child.losses += loss;
      if (acc !== null) { child.accSum += acc; child.accN++; }
      cursor = child;
    }
  }

  return c.json({
    total_games: root.played,
    root: finalize(root),
  });
});

// Master-game statistics for a position, proxied from the Lichess Opening
// Explorer (server-side: no CORS, one cache, one rate limit). See
// chess/explorer.ts. Returns { available: false } — never an error — when the
// upstream is unreachable so the UI can hide the panel instead of breaking.
router.get('/explorer', async (c) => {
  const fen = c.req.query('fen') ?? '';
  if (fen.length < 10 || fen.length > 120) return c.json({ error: 'invalid_fen' }, 400);
  const result = await masterStats(fen);
  if (!result.ok) {
    if (result.reason === 'invalid_fen') return c.json({ error: 'invalid_fen' }, 400);
    return c.json({ available: false, cached: result.cached });
  }
  c.header('Cache-Control', 'private, max-age=3600');
  return c.json({ available: true, cached: result.cached, ...result.stats });
});

// ---- Opening trainer (roadmap #6) — see chess/openingTrainer.ts ----------

// The browser's calendar day (?today= or { today }), see dayOf.
const todayOf = (v: unknown) => dayOf(typeof v === 'string' ? v : null);

// Classifications that make a move a habit worth losing, not drilling.
const FLAWS = new Set(['mistake', 'blunder', 'miss']);

router.get('/trainer', (c) => {
  const me = c.get('user');
  const expectedOwner = c.req.query('owner_id');
  if (expectedOwner !== undefined && expectedOwner !== String(me.id)) return c.json({error:'account_changed'},409);
  return c.json({ lines: TRAINER_LINES, learned_after: LEARNED_AFTER, ...queueSummary(me.id, todayOf(c.req.query('today'))) });
});

// A line from your own repertoire: the moves up to a tree node, continued the
// way your games most often went on — once for each color, so the page can
// preselect the side you actually reach this position with.
router.get('/trainer/repertoire', (c) => {
  const me = c.get('user');
  const expectedOwner = c.req.query('owner_id');
  if (expectedOwner !== undefined && expectedOwner !== String(me.id)) return c.json({error:'account_changed'},409);
  const raw = (c.req.query('moves') ?? '').trim();
  const prefix = raw ? raw.split(/\s+/) : [];
  if (prefix.length > MAX_REPERTOIRE_PLIES) return c.json({ error: 'invalid_line' }, 400);
  const replayed = replayLine(prefix);
  if (!replayed) return c.json({ error: 'invalid_line' }, 400);
  const sans = replayed.map((m) => m.san);

  // The same games as the tree, with the analysis' verdict on every move.
  const byColor: Record<Color, { games: string[][]; flawed: boolean[][]; best: (string | null)[][] }> = {
    white: { games: [], flawed: [], best: [] },
    black: { games: [], flawed: [], best: [] },
  };
  for (const { row: r, analysis } of treeGames(me.id)) {
    if (r.user_color !== 'white' && r.user_color !== 'black') continue;
    const color = r.user_color;
    // The gate has compared every move's SAN, UCI and before/after FEN to
    // the exact PGN. A coincidentally equal SAN cannot lend a stale verdict.
    const moves = analysis.moves.slice(0, MAX_REPERTOIRE_PLIES);
    byColor[color].games.push(moves.map(m => m.san));
    byColor[color].flawed.push(moves.map(m => scoredChoice(m, color) && FLAWS.has(m.classification)));
    byColor[color].best.push(moves.map(m => scoredChoice(m, color) ? m.best_move_san : null));
  }
  const result = (color: Color) => {
    const { games, flawed, best } = byColor[color];
    const line = repertoireLine(games, sans, undefined, undefined, { color, flawed });
    const branches = repertoireBranches(games, line.moves, sans.length, color, flawed, best);
    return { ...line, name: lineName(line.moves), branches };
  };
  return c.json({ white: result('white'), black: result('black') });
});

const operation = {
  operation_id: z.string().uuid().optional(),
  owner_id: z.number().int().positive().optional(),
};
const missSchema = z.object({
  ...operation,
  moves: z.array(z.string().min(1).max(12)).min(1).max(MAX_LINE_PLIES),
  color: z.enum(['white', 'black']),
  line_name: z.string().max(200).nullish(),
  today: z.string().max(10).optional(),
});

// The user missed the last move of `moves` — put it in the review queue.
router.post('/trainer/miss', async (c) => {
  const me = c.get('user');
  const parsed = missSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const d = parsed.data;
  if (d.operation_id && d.owner_id === undefined) return c.json({error:'invalid_input'},400);
  if (d.owner_id !== undefined && d.owner_id !== me.id) return c.json({error:'account_changed'},409);
  const result = openingReceipt(me.id,d.operation_id,['miss',d],() => {
    const res = recordMiss(me.id, { moves:d.moves, color:d.color, lineName:d.line_name }, todayOf(d.today));
    if (res === 'invalid') return {status:400,body:{error:'invalid_line'}};
    if (res === 'full') return {status:409,body:{error:'queue_full'}};
    return {status:200,body:{ok:true}};
  });
  return c.json(result.body,result.status);
});

router.get('/trainer/review', (c) => {
  const me = c.get('user');
  const expectedOwner = c.req.query('owner_id');
  if (expectedOwner !== undefined && expectedOwner !== String(me.id)) return c.json({error:'account_changed'},409);
  return c.json({ items: dueReviews(me.id, todayOf(c.req.query('today'))) });
});

// "Remove from review": the move leaves the queue for good.
router.delete('/trainer/review/:id', (c) => {
  const me = c.get('user');
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'invalid_input' }, 400);
  const expectedOwner = c.req.query('owner_id');
  if (expectedOwner !== undefined && expectedOwner !== String(me.id)) return c.json({error:'account_changed'},409);
  const revision = c.req.query('revision');
  if (revision !== undefined) {
    if (!/^\d+$/.test(revision) || !Number.isSafeInteger(Number(revision))) return c.json({error:'invalid_input'},400);
    const deleted = db.prepare('DELETE FROM opening_misses WHERE id=? AND user_id=? AND revision=?')
      .run(id,me.id,Number(revision));
    if (!deleted.changes) return c.json({error:'stale_review'},409);
  } else if (!removeMiss(me.id,id)) return c.json({error:'not_found'},404);
  return c.json({ok:true});
});

// Either the move played, or { reveal: true } for "show me the move". With
// `first`, a wrong move only says so ({ retry: true }) and one more try follows.
const answerFields = {
  ...operation,
  revision: z.number().int().nonnegative().optional(),
};
const answerSchema = z.union([
  z.object({ ...answerFields, uci: z.string().regex(/^[a-h][1-8][a-h][1-8][nbrq]?$/i), first: z.boolean().optional(), today: z.string().max(10).optional() }),
  z.object({ ...answerFields, reveal: z.literal(true), today: z.string().max(10).optional() }),
]);

router.post('/trainer/review/:id', async (c) => {
  const me = c.get('user');
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'invalid_input' }, 400);
  const parsed = answerSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const d = parsed.data;
  if (d.operation_id && (d.owner_id === undefined || d.revision === undefined)) {
    return c.json({error:'invalid_input'},400);
  }
  if (d.owner_id !== undefined && d.owner_id !== me.id) return c.json({error:'account_changed'},409);
  const result = openingReceipt(me.id,d.operation_id,['review',id,d],() => {
    const today = todayOf(d.today);
    if (d.revision !== undefined) {
      const row = db.prepare('SELECT revision,due_on FROM opening_misses WHERE id=? AND user_id=?')
        .get(id,me.id) as {revision:number;due_on:string|null}|undefined;
      if (!row) return {status:404,body:{error:'not_found'}};
      if (row.revision !== d.revision || !row.due_on || row.due_on > today) {
        return {status:409,body:{error:'stale_review'}};
      }
    }
    if ('uci' in d && d.first) {
      const right = checkReview(me.id,id,d.uci.toLowerCase());
      if (right === null) return {status:404,body:{error:'not_found'}};
      if (!right) return {status:200,body:{correct:false,retry:true}};
    }
    const answer = answerReview(me.id,id,'uci' in d ? d.uci.toLowerCase() : null,today);
    return answer ? {status:200,body:answer} : {status:404,body:{error:'not_found'}};
  });
  return c.json(result.body,result.status);
});

export default router;
