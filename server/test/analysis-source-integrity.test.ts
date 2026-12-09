import { installAnalysisEpochTriggers } from '../src/chess/analysisEpoch.js';
import { describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { Chess } from 'chess.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  analysisSourceHash, analysisMatchesGame, loadAnalysisGameSource,
  persistAnalysisIfFresh, analysisMovesMatchPgn, admitStoredAnalysis,
  loadAnalysisSnapshot, persistAnalysisSnapshotIfFresh,
} from '../src/chess/analysisSource.js';
import { SCORING_VERSION, cpToWinPct } from '../src/chess/classifier.js';
import { recalculateAnalysisFromMoves } from '../src/chess/accuracyBackfill.js';
import type { AnalysisResult, AnalyzedMove } from '../src/types.js';

const fools = '1. f3 e5 2. g4 Qh4# 0-1';
const scholars = '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0';
const equalA = '1. e4 e5 2. Nf3 Nc6 *';
const equalB = '1. d4 d5 2. c4 e6 *';
const blackFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1';
const blackFirst = `[SetUp "1"]\n[FEN "${blackFen}"]\n\n1... e5`;

function makeMoves(pgn: string): AnalyzedMove[] {
  const chess = new Chess();
  chess.loadPgn(pgn, { strict: false });
  const initial = chess.getHeaders().FEN;
  const replay = new Chess(initial);
  return chess.history({ verbose: true }).map((h, i) => {
    const before = replay.fen();
    replay.move(h.san);
    return {
      ply: i + 1, san: h.san, uci: h.from + h.to + (h.promotion ?? ''),
      fen_before: before, fen_after: replay.fen(), eval_before_cp: 0,
      eval_after_cp: 0, mate_before: null, mate_after: null,
      best_move_uci: null, best_move_san: null, best_pv: [],
      centipawn_loss: 0, classification: 'good',
    };
  }) as AnalyzedMove[];
}

function analysis(pgn: string): AnalysisResult {
  return {
    depth: 10, moves: makeMoves(pgn), accuracy_white: 80, accuracy_black: 80,
    estimated_elo_white: null, estimated_elo_black: null,
    performance_white: null, performance_black: null,
    opening_eco: null, opening_name: null,
    key_moments: [], phase_split: null,
  };
}

function fixture(pgn: string, db = new Database(':memory:')) {
  db.exec(`
    CREATE TABLE games (id INTEGER PRIMARY KEY, user_id INTEGER DEFAULT 1, pgn TEXT NOT NULL,
      start_fen TEXT, user_color TEXT, result TEXT, opponent_rating_before REAL,
      user_rd_before REAL, source_revision INTEGER NOT NULL DEFAULT 0, analysis_epoch INTEGER NOT NULL DEFAULT 0,
      eco TEXT, opening_name TEXT, bookmarked INTEGER, notes TEXT);
    CREATE TABLE analyses (game_id INTEGER PRIMARY KEY, depth INTEGER,
      accuracy_white REAL, accuracy_black REAL, estimated_elo_white REAL,
      estimated_elo_black REAL, performance_white REAL, performance_black REAL,
      opening_eco TEXT, opening_name TEXT, key_moments_json TEXT,
      phase_split_json TEXT, moves_json TEXT, scoring_version INTEGER,
      source_hash TEXT, source_revision INTEGER, engine_provenance_json TEXT,
      analysis_generation INTEGER NOT NULL DEFAULT 0, prose_json TEXT,
      prose_version INTEGER DEFAULT 0, prose_lang TEXT, prose_audience TEXT,
      created_at TEXT);
    CREATE TRIGGER trg_games_source_revision AFTER UPDATE OF
      pgn, start_fen, user_color, result, opponent_rating_before, user_rd_before ON games
    WHEN OLD.pgn IS NOT NEW.pgn OR OLD.start_fen IS NOT NEW.start_fen
      OR OLD.user_color IS NOT NEW.user_color OR OLD.result IS NOT NEW.result
      OR OLD.opponent_rating_before IS NOT NEW.opponent_rating_before
      OR OLD.user_rd_before IS NOT NEW.user_rd_before
    BEGIN UPDATE games SET source_revision = source_revision + 1 WHERE id = NEW.id; END;
  `);
  installAnalysisEpochTriggers(db);
  db.prepare('INSERT INTO games (id, pgn, user_color, result) VALUES (1, ?, ?, ?)')
    .run(pgn, 'white', null);
  const source = () => loadAnalysisGameSource(db, 1)!;
  const get = () => db.prepare('SELECT * FROM analyses WHERE game_id = 1').get() as
    { source_hash: string | null; source_revision: number | null; moves_json: string } | undefined;
  const save = (p: string, snap = source()) => persistAnalysisIfFresh(db, 1, analysis(p), snap, 9);
  return { db, source, get, save };
}

describe('Analysis source provenance and atomic persistence', () => {
  it('caches an unchanged game, including harmless notes and bookmark edits', () => {
    const f = fixture(fools);
    expect(f.save(fools)).toBe(true);
    expect(analysisMatchesGame(f.source(), f.get()!)).toBe(true);
    f.db.prepare('UPDATE games SET notes = ?, bookmarked = 1 WHERE id = 1').run('practice this');
    expect(f.source().source_revision).toBe(0);
    expect(analysisMatchesGame(f.source(), f.get()!)).toBe(true);
    f.db.close();
  });

  it('increments generation and clears prose even for an identical forced reanalysis', () => {
    const f = fixture(fools);
    expect(f.save(fools)).toBe(true);
    const first = f.db.prepare('SELECT analysis_generation FROM analyses WHERE game_id = 1')
      .get() as { analysis_generation: number };
    expect(first.analysis_generation).toBe(1);
    f.db.prepare("UPDATE analyses SET prose_json = '{\"summary\":\"old\"}' WHERE game_id = 1").run();
    expect(f.save(fools)).toBe(true);
    const next = f.db.prepare('SELECT analysis_generation, prose_json FROM analyses WHERE game_id = 1')
      .get() as { analysis_generation: number; prose_json: string | null };
    expect(next).toEqual({ analysis_generation: 2, prose_json: null });
    f.db.close();
  });

  it('rolls back a write if an AFTER trigger changes the returned evidence', () => {
    const f = fixture(fools);
    expect(f.save(fools)).toBe(true);
    const original = f.get();
    f.db.exec(`CREATE TRIGGER corrupt_after_write AFTER UPDATE OF moves_json ON analyses
      BEGIN UPDATE analyses SET accuracy_white=1 WHERE game_id=NEW.game_id; END;`);
    expect(f.save(fools)).toBe(false);
    expect(f.get()).toEqual(original);
    f.db.close();
  });

  it('rejects different PGN for the same game and the same ply count', () => {
    const f = fixture(equalA);
    expect(f.save(equalA)).toBe(true);
    f.db.prepare('UPDATE games SET pgn = ? WHERE id = 1').run(equalB);
    expect(analysisMatchesGame(f.source(), f.get()!)).toBe(false);
    expect(f.save(equalB)).toBe(true);
    expect(analysisMatchesGame(f.source(), f.get()!)).toBe(true);
    f.db.close();
  });

  it('prevents Fool\'s Mate analysis being labeled Scholar\'s Mate', () => {
    const f = fixture(fools);
    expect(f.save(fools)).toBe(true);
    f.db.prepare('UPDATE games SET pgn = ? WHERE id = 1').run(scholars);
    expect(analysisMatchesGame(f.source(), f.get()!)).toBe(false);
    f.db.close();
  });

  it('refuses obsolete work after a PGN change while the engine was running', () => {
    const f = fixture(fools);
    const captured = f.source();
    f.db.prepare('UPDATE games SET pgn = ? WHERE id = 1').run(scholars);
    expect(f.save(fools, captured)).toBe(false);
    expect(f.get()).toBeUndefined();
    f.db.close();
  });

  it('prevents ABA even when original content is restored', () => {
    const f = fixture(fools);
    const captured = f.source();
    f.db.prepare('UPDATE games SET pgn = ? WHERE id = 1').run(scholars);
    f.db.prepare('UPDATE games SET pgn = ? WHERE id = 1').run(fools);
    expect(f.source().source_revision).toBe(2);
    expect(analysisSourceHash(f.source())).toBe(analysisSourceHash(captured));
    expect(f.save(fools, captured)).toBe(false);
    expect(f.save(fools)).toBe(true);
    f.db.close();
  });

  it('fails closed on legacy rows with no provenance', () => {
    const f = fixture(fools);
    expect(f.save(fools)).toBe(true);
    f.db.prepare('UPDATE analyses SET source_hash = NULL, source_revision = NULL').run();
    expect(analysisMatchesGame(f.source(), f.get()!)).toBe(false);
    f.db.close();
  });

  it('validates Black-first FEN with legal move identity', () => {
    const f = fixture(blackFirst);
    f.db.prepare('UPDATE games SET start_fen = ? WHERE id = 1').run(blackFen);
    expect(analysisMovesMatchPgn(blackFirst, makeMoves(blackFirst))).toBe(true);
    expect(f.save(blackFirst)).toBe(true);
    expect(analysisMatchesGame(f.source(), f.get()!)).toBe(true);
    f.db.close();
  });

  it('admits a self-consistent neutral presentation fixture under the current scoring gate', () => {
    const f = fixture(equalA);
    try {
      const result = analysis(equalA);
      result.moves = result.moves.map(m => ({
        ...m, classification: 'best', best_move_uci: m.uci,
        best_move_san: m.san,
      }));
      result.accuracy_white = 100;
      result.accuracy_black = 100;
      expect(persistAnalysisIfFresh(f.db, 1, result, f.source(), SCORING_VERSION)).toBe(true);
      expect(admitStoredAnalysis(f.source(), loadAnalysisSnapshot(f.db, 1, 1)!.analysis).status).toBe('valid');
    } finally { f.db.close(); }
  });

  it.each([
    '1. e4 a6 2. e5 d5 3. exd6 cxd6 *',
    '1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. O-O *',
    '[SetUp "1"]\n[FEN "4k3/P7/8/8/8/8/8/4K3 w - - 0 1"]\n\n1. a8=Q+ *',
    '1. e4 {comment} e5 (1... c5) 2. Nf3 *',
  ])('matches canonical special-move history against an independent replay: %s', (pgn) => {
    const f=fixture(pgn);
    try {
      const moves=makeMoves(pgn);
      expect(analysisMovesMatchPgn(pgn,moves)).toBe(true);
      expect(f.save(pgn)).toBe(true);
      expect(analysisMatchesGame(f.source(),f.get()!)).toBe(true);
      const changed=structuredClone(moves);
      changed[0]!.fen_after=changed[0]!.fen_after.replace(/\d+$/, '999');
      expect(analysisMovesMatchPgn(pgn,changed)).toBe(false);
    } finally {f.db.close();}
  });

  it('rejects forged engine moves even with a correct current source hash', () => {
    const f = fixture(equalA);
    expect(f.save(equalA)).toBe(true);
    f.db.prepare('UPDATE analyses SET moves_json = ?').run(JSON.stringify(makeMoves(equalB)));
    expect(analysisMatchesGame(f.source(), f.get()!)).toBe(false);
    f.db.close();
  });

  it('does not admit cancelled analysis with mismatched source snapshot', () => {
    const f = fixture(fools);
    const capture = f.source();
    f.db.prepare('UPDATE games SET result = ? WHERE id = 1').run('loss');
    expect(f.save(fools, capture)).toBe(false);
    f.db.close();
  });

  it('admits valid Black-first evidence, normalizes legacy moment side only on read, and rejects corrupt summaries', () => {
    const f = fixture(blackFirst);
    try {
      const result = analysis(blackFirst);
      Object.assign(result.moves[0]!, {
        eval_before_cp: -300, eval_after_cp: 300, centipawn_loss: 600, classification: 'miss',
      });
      const move = result.moves[0]!;
      result.key_moments = [{
        ply: 1, side: 'white', san: move.san, fen_before: move.fen_before,
        classification: 'miss', cp_loss: 600,
        win_pct_delta: Math.abs(cpToWinPct(-300) - cpToWinPct(300)), best_san: null, best_pv: [],
      }];
      const expected = recalculateAnalysisFromMoves(result.moves, {
        userColor: 'white', result: null, opponentRating: null,
      }, null);
      result.accuracy_white = expected.accuracyWhite;
      result.accuracy_black = expected.accuracyBlack;
      const saved = persistAnalysisSnapshotIfFresh(f.db, 1, result, f.source(), SCORING_VERSION);
      expect(saved.status).toBe('saved');
      if (saved.status !== 'saved') throw new Error('Valid synthetic evidence was rejected');
      expect(saved.stamp).toMatchObject({ source_revision: 0, analysis_generation: 1, scoring_version: SCORING_VERSION });
      expect(saved.analysis.key_moments[0]?.side).toBe('black');
      const raw = JSON.stringify(result.key_moments);
      f.db.prepare('UPDATE analyses SET key_moments_json = ?').run(raw);
      const snapshot = loadAnalysisSnapshot(f.db, 1, 1)!;
      const admitted = admitStoredAnalysis(snapshot.game, snapshot.analysis);
      expect(admitted.status).toBe('valid');
      if (admitted.status === 'valid') expect(admitted.analysis.key_moments[0]?.side).toBe('black');
      expect(loadAnalysisSnapshot(f.db, 1, 1)!.analysis?.key_moments_json).toBe(raw);
      for (const moments of [
        [{ ...result.key_moments[0], cp_loss: 3 }],
        [{ ...result.key_moments[0], win_pct_delta: 0 }],
        [{ ...result.key_moments[0], best_pv: ['d5'] }],
        [...result.key_moments, ...result.key_moments],
      ]) {
        expect(persistAnalysisIfFresh(f.db, 1, { ...result, key_moments: moments }, f.source(), SCORING_VERSION)).toBe(false);
        f.db.prepare('UPDATE analyses SET key_moments_json = ?').run(JSON.stringify(moments));
        expect(admitStoredAnalysis(f.source(), loadAnalysisSnapshot(f.db, 1, 1)!.analysis).status).toBe('invalid');
      }
      expect(loadAnalysisSnapshot(f.db, 1, 1)!.analysis?.analysis_generation).toBe(1);
    } finally { f.db.close(); }
  });

  it('keeps a coherent source and generation when a second WAL connection replaces A through B back to A between reads', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patzer-evidence-snapshot-'));
    const path = join(dir, 'scratch.db');
    const db = new Database(path);
    db.pragma('journal_mode = WAL');
    const f = fixture(equalA, db);
    const writer = new Database(path);
    try {
      expect(f.save(equalA)).toBe(true);
      const original = db.prepare.bind(db);
      const spy = vi.spyOn(db, 'prepare').mockImplementation((sql) => {
        if (sql === 'SELECT * FROM analyses WHERE game_id = ?') {
          writer.prepare('UPDATE games SET pgn = ? WHERE id = 1').run(equalB);
          writer.prepare('UPDATE games SET pgn = ? WHERE id = 1').run(equalA);
          expect(persistAnalysisIfFresh(writer, 1, analysis(equalA), loadAnalysisGameSource(writer, 1)!, 9)).toBe(true);
        }
        return original(sql);
      });
      const snapshot = loadAnalysisSnapshot(db, 1, 1)!;
      spy.mockRestore();
      expect(snapshot.game.source_revision).toBe(0);
      expect(snapshot.analysis).toMatchObject({ source_revision: 0, analysis_generation: 1 });
      const next = loadAnalysisSnapshot(db, 1, 1)!;
      expect(next.game.source_revision).toBe(2);
      expect(next.analysis).toMatchObject({ source_revision: 2, analysis_generation: 2 });
    } finally {
      writer.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects invalid phase boundaries, aggregate values and inconsistent legal PVs; accepts missing legacy scores', () => {
    const f = fixture(equalA);
    try {
      const result = analysis(equalA);
      result.moves.forEach((move) => { move.classification = 'excellent'; });
      result.accuracy_white = result.accuracy_black = 100;
      result.phase_split = { opening: {
        from_ply: 1, to_ply: 4, accuracy_white: 100, accuracy_black: 100,
        acpl_white: 0, acpl_black: 0,
      }, middlegame: null, endgame: null };
      expect(persistAnalysisIfFresh(f.db, 1, result, f.source(), SCORING_VERSION)).toBe(true);
      for (const change of [{ to_ply: 5 }, { accuracy_white: 70 }, { acpl_black: 15 }]) {
        const corrupt = { ...result, phase_split: { ...result.phase_split,
          opening: { ...result.phase_split.opening!, ...change },
        } };
        expect(persistAnalysisIfFresh(f.db, 1, corrupt, f.source(), SCORING_VERSION)).toBe(false);
        f.db.prepare('UPDATE analyses SET phase_split_json = ?').run(JSON.stringify(corrupt.phase_split));
        expect(admitStoredAnalysis(f.source(), loadAnalysisSnapshot(f.db, 1, 1)!.analysis).status).toBe('invalid');
      }
      const wrongPv = structuredClone(result);
      Object.assign(wrongPv.moves[0]!, { best_move_uci: 'e2e4', best_move_san: 'e4', best_pv: ['d4'], classification: 'best' });
      expect(persistAnalysisIfFresh(f.db, 1, wrongPv, f.source(), SCORING_VERSION)).toBe(false);
      const historical = structuredClone(result);
      historical.moves[0]!.eval_before_cp = null;
      historical.phase_split = null;
      expect(persistAnalysisIfFresh(f.db, 1, historical, f.source(), SCORING_VERSION)).toBe(true);
      expect(admitStoredAnalysis(f.source(), loadAnalysisSnapshot(f.db, 1, 1)!.analysis).status).toBe('valid');
    } finally { f.db.close(); }
  });
});
