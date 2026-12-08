import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import { analysisSourceHash, loadAnalysisGameSource } from '../src/chess/analysisSource.js';

// The route opens the real database on import, so point it at a throwaway file first.
const dir = mkdtempSync(join(tmpdir(), 'patzer-insights-'));
process.env.DB_PATH = join(dir, 'insights.db');

type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let router: Router;
let cookie: string;
let db: typeof import('../src/db.js')['db'];

/** Synthetic classifications on a legal position timeline; this test
 * isolates attribution, not engine scoring or full-history admission. */
function fixture(sans: string[], classes: string[], start?: string) {
  const board = new Chess(start);
  const moves = sans.map((san, index) => {
    const fen_before = board.fen();
    const move = board.move(san);
    return { ply: index + 1, san: move.san, uci: move.from + move.to, classification: classes[index],
      centipawn_loss: classes[index] === 'blunder' ? 300 : 0,
      eval_before_cp: 0, eval_after_cp: 0, fen_before, fen_after: board.fen() };
  });
  return { pgn: board.pgn(), moves };
}

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  const { SCORING_VERSION } = await import('../src/chess/classifier.js');
  router = (await import('../src/routes/insightsV2.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'me', 'x', 'user'), (2, 'other', 'x', 'user')`).run();
  db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (1, 'Me'), (2, 'Other')`).run();
  cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;

  const game = db.prepare(`INSERT INTO games (id, user_id, source, pgn, white, black, result, end_time, user_color) VALUES (?, ?, 'played', ?, ?, ?, ?, ?, ?)`);
  const analysis = db.prepare(`INSERT INTO analyses
    (game_id, depth, moves_json, scoring_version, source_hash, source_revision, analysis_generation)
    VALUES (?, 18, ?, ?, ?, 0, 1)`);
  const add = (id: number, owner: number, color: string | null, white: string, black: string, f: ReturnType<typeof fixture>) => {
    game.run(id, owner, f.pgn, white, black, 'win', `2026-09-0${id} 10:00:00`, color);
    analysis.run(id, JSON.stringify(f.moves), SCORING_VERSION, analysisSourceHash(loadAnalysisGameSource(db, id)!));
  };
  // Game 1 (older): you are White — plies 1, 3, 5 are yours.
  add(1, 1, 'white', 'me', 'Bot', fixture(['e4', 'e5', 'Nf3', 'f6', 'Nxe5'], ['book', 'brilliant', 'best', 'blunder', 'brilliant']));
  // Game 2 (newer): you are Black — plies 2 and 4 are yours.
  add(2, 1, 'black', 'Anna', 'me', fixture(['d4', 'Nf6', 'c4', 'e6'], ['brilliant', 'great', 'best', 'brilliant']));
  // Someone else's game never counts.
  add(3, 2, 'white', 'other', 'x', fixture(['e4'], ['brilliant']));
  // Historical FEN game whose start_fen database metadata is missing.
  const blackFirst = new Chess();
  blackFirst.move('e4');
  add(4, 1, 'black', 'Fen opponent', 'me',
    fixture(['e5', 'Nf3', 'Nc6', 'Bb5'], ['blunder', 'blunder', 'brilliant', 'miss'], blackFirst.fen()));
  add(5, 1, null, 'Unknown', 'Unknown', fixture(['e4', 'e5'], ['brilliant', 'blunder']));
  const corrupt = fixture(['e4', 'e5', 'Nf3'], ['blunder', 'brilliant', 'miss']);
  corrupt.moves[0]!.fen_before = 'invalid-fen';
  corrupt.moves[2]!.fen_before = '8/8/8/8/8/8/8/8 w - - 0 1';
  add(6, 1, 'white', 'me', 'Broken', corrupt);
});

afterAll(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

describe('Insights: move quality', () => {
  it('counts only your own moves, per classification', async () => {
    const res = await router.request('/', { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    const { move_quality, mistake_taxonomy } = await res.json() as { move_quality: { counts: Record<string, number>; brilliant: { game_id: number; ply: number; san: string; opponent: string }[] }; mistake_taxonomy: Record<string, number> };
    expect(move_quality.counts).toMatchObject({ brilliant: 3, great: 1, best: 1, book: 1, blunder: 1, mistake: 0, miss: 0 });
    expect(mistake_taxonomy).toMatchObject({ hung_pieces: 1, opening_pitfalls: 1, one_move_blunders: 1, missed_mate: 0 });
    // Newest game first, with the opponent's name for the list.
    expect(move_quality.brilliant.map(({ game_id, ply, san, opponent }) => ({ game_id, ply, san, opponent }))).toEqual([
      { game_id: 4, ply: 3, san: 'Nc6', opponent: 'Fen opponent' },
      { game_id: 2, ply: 4, san: 'e6', opponent: 'Anna' },
      { game_id: 1, ply: 5, san: 'Nxe5', opponent: 'Bot' },
    ]);
  });
});
