import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import { SCORING_VERSION, classifyByWpDrop, cpLossForPly, cpToWinPct, normalizeEval, refineClassification, winDropForPly } from '../src/chess/classifier.js';
import { recalculateAnalysisFromMoves } from '../src/chess/accuracyBackfill.js';
import { loadAnalysisGameSource, persistAnalysisIfFresh } from '../src/chess/analysisSource.js';
import type { AnalysisResult, AnalyzedMove, Color } from '../src/types.js';

const dir = mkdtempSync(join(tmpdir(), 'patzer-personal-evidence-'));
process.env.DB_PATH = join(dir, 'scratch.db');
const trap = '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 *';
const quiet = '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 *';
const board = new Chess();
board.loadPgn('1. e4 e5 2. Qh5 Nc6 3. Bc4 *');
const blackFirst = `[SetUp "1"]\n[FEN "${board.fen()}"]\n\n3... Nf6 *`;

let db: typeof import('../src/db.js')['db'];
let memory: typeof import('../src/coach/memory.js');
let openings: typeof import('../src/routes/openings.js')['default'];
let cookies: Record<number, string>;

/** Synthetic scores, complete legal PGN and the production scoring model.
 * Deliberately no invented engine identity or hand-written source hashes. */
function fixtureResult(pgn: string, bad = false): AnalysisResult {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const history = chess.history({ verbose: true });
  const moves: AnalyzedMove[] = history.map((m, i) => {
    const mate = bad && i === history.length - 1;
    const before = 0, after = mate ? normalizeEval(null, 1, m.color === 'w' ? 'b' : 'w') : 0;
    const sign = m.color === 'w' ? 1 : -1;
    const loss = cpLossForPly(before, sign * after);
    const base = classifyByWpDrop(winDropForPly(before, sign * after, cpToWinPct(before), cpToWinPct(sign * after)), loss, false);
    const ply = i + 1;
    const classification = refineClassification({
      base, isBest: false, cpLoss: loss, fenBefore: m.before, fenAfter: m.after,
      sideToMove: m.color === 'w' ? 'white' : 'black', playerEvalBeforeCp: before,
      playerEvalAfterCp: sign * after, ply, legalMoveCount: new Chess(m.before).moves().length,
      candidatePlayerCps: [], inBook: false,
    });
    return {
      ply, san: m.san, uci: m.from + m.to + (m.promotion ?? ''), fen_before: m.before, fen_after: m.after,
      eval_before_cp: before, eval_after_cp: after, mate_before: null, mate_after: mate ? 1 : null,
      best_move_uci: mate ? 'g7g6' : null, best_move_san: mate ? 'g6' : null,
      best_pv: mate ? ['g6'] : [], centipawn_loss: loss, classification,
    };
  });
  const summary = recalculateAnalysisFromMoves(moves, { userColor: 'black', result: null, opponentRating: null }, null);
  return {
    depth: 8, moves, phase_split: null, key_moments: [], accuracy_white: summary.accuracyWhite,
    accuracy_black: summary.accuracyBlack, estimated_elo_white: summary.estimatedEloWhite,
    estimated_elo_black: summary.estimatedEloBlack, performance_white: summary.performanceWhite,
    performance_black: summary.performanceBlack, opening_eco: null, opening_name: null,
  };
}

function insert(id: number, pgn: string, color: Color | null = 'black', owner = 1, bad = false) {
  db.prepare("INSERT INTO games (id,user_id,source,pgn,user_color) VALUES (?,?,'imported',?,?)")
    .run(id, owner, pgn, color);
  save(id, fixtureResult(pgn, bad));
}

function save(id: number, result: AnalysisResult) {
  expect(persistAnalysisIfFresh(db, id, result, loadAnalysisGameSource(db, id)!, SCORING_VERSION)).toBe(true);
}

async function get<T = unknown>(path: string, user = 1): Promise<T> {
  const response = await openings.request(path, { headers: { cookie: cookies[user]! } });
  expect(response.status).toBe(200);
  return response.json() as Promise<T>;
}

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  memory = await import('../src/coach/memory.js');
  openings = (await import('../src/routes/openings.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  cookies = {};
  for (const id of [1, 2, 3]) {
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES (?,?,'x','user')").run(id, 'evidence-' + id);
    db.prepare('INSERT INTO profiles(user_id,display_name) VALUES (?,?)').run(id, 'Synthetic ' + id);
    cookies[id] = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(id))}`;
  }
});

beforeEach(() => {
  db.exec('DELETE FROM analyses; DELETE FROM games;');
  memory.forgetPlayerMemory();
});

afterAll(() => {
  db?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('current owned personal evidence', () => {
  it('counts only valid attributed choices, including a Black-first move at ply one', () => {
    insert(1, blackFirst, 'black', 1, true);
    insert(2, blackFirst, 'white', 1, true); // no White move
    insert(3, trap, null, 1, true);
    insert(4, trap, 'black', 2, true);
    insert(5, trap, 'black', 1, true);
    insert(6, trap, 'black', 1, true);
    insert(7, trap, 'black', 1, true);
    insert(8, trap, 'black', 1, true);
    insert(9, trap, 'black', 1, true);
    insert(10, trap, 'black', 1, true);
    db.prepare("UPDATE analyses SET source_hash = NULL WHERE game_id = 5").run();
    db.prepare("UPDATE analyses SET analysis_generation = 0 WHERE game_id = 6").run();
    db.prepare("UPDATE analyses SET phase_split_json = '{' WHERE game_id = 7").run();
    db.prepare("UPDATE analyses SET moves_json = 'null' WHERE game_id = 8").run();
    db.prepare("UPDATE games SET pgn = ? WHERE id = 9").run(quiet);
    db.prepare("UPDATE analyses SET scoring_version = ? WHERE game_id = 10").run(SCORING_VERSION - 1);
    expect(memory.playerMemory(1)).toMatchObject({ gamesReviewed: 1, mistakeGames: { allowed_mate: 1 } });
    expect(memory.playerMemory(2)).toMatchObject({ gamesReviewed: 1, mistakeGames: { allowed_mate: 1 } });
    expect(memory.playerMemory(3).gamesReviewed).toBe(0);
  });

  it('invalidates a warm memory on reanalysis, ABA, direct corruption and deletion without an explicit cache clear', () => {
    insert(1, trap, 'black', 1, true);
    expect(memory.playerMemory(1).mistakeGames.allowed_mate).toBe(1);
    const original = memory.playerMemory(1);
    expect(memory.playerMemory(1)).toBe(original);
    save(1, fixtureResult(trap));
    expect(memory.playerMemory(1)).toMatchObject({ gamesReviewed: 1, mistakeGames: { allowed_mate: 0 } });
    db.prepare('UPDATE games SET pgn = ? WHERE id = 1').run(quiet);
    db.prepare('UPDATE games SET pgn = ? WHERE id = 1').run(trap);
    expect(memory.playerMemory(1).gamesReviewed).toBe(0);
    save(1, fixtureResult(trap, true));
    expect(memory.playerMemory(1).mistakeGames.allowed_mate).toBe(1);
    db.prepare("UPDATE analyses SET moves_json = 'null' WHERE game_id = 1").run();
    expect(memory.playerMemory(1).gamesReviewed).toBe(0);
    save(1, fixtureResult(trap, true));
    expect(memory.playerMemory(1).gamesReviewed).toBe(1);
    // JSON.stringify normally conflates Infinity and null. Cache identity
    // must distinguish invalid numeric evidence from valid optional absence.
    db.prepare('UPDATE analyses SET estimated_elo_white = NULL WHERE game_id = 1').run();
    expect(memory.playerMemory(1).gamesReviewed).toBe(1);
    db.prepare('UPDATE analyses SET estimated_elo_white = ? WHERE game_id = 1').run(Infinity);
    expect(memory.playerMemory(1).gamesReviewed).toBe(0);
    save(1, fixtureResult(trap, true));
    expect(memory.playerMemory(1).gamesReviewed).toBe(1);
    db.prepare('DELETE FROM games WHERE id = 1').run();
    expect(memory.playerMemory(1).gamesReviewed).toBe(0);
  });

  it('does not claim personal accuracy or motifs for unscored choices or zero-ply games', async () => {
    insert(1, trap, 'black', 1, true);
    const historical = fixtureResult(trap, true);
    for (const move of historical.moves) {
      move.eval_before_cp = move.eval_after_cp = null;
      move.mate_before = move.mate_after = null;
    }
    save(1, historical);
    insert(2, '*');
    expect(memory.playerMemory(1)).toMatchObject({ gamesReviewed: 0, mistakeGames: { allowed_mate: 0 }, phaseAccuracy: {} });
    expect(await get('/tree')).toMatchObject({ total_games: 1, root: { avg_accuracy: null } });
    expect(await get('/trainer/repertoire')).toMatchObject({ black: { games: 1, moves: [] } });
  });

  it('does not admit non-null invalid provenance into cached memory or openings', async () => {
    insert(1, trap, 'black', 1, true);
    expect(memory.playerMemory(1).gamesReviewed).toBe(1);
    const update = db.prepare('UPDATE analyses SET engine_provenance_json = ? WHERE game_id = 1');
    for (const raw of ['null', '{}', '{', ' '.repeat(256001)]) {
      update.run(raw);
      expect(memory.playerMemory(1).gamesReviewed).toBe(0);
      expect(await get('/tree')).toMatchObject({ total_games: 1, root:{analyzed_games:0,accuracy_games:0,avg_accuracy:null} });
    }
    update.run(null);
    expect(memory.playerMemory(1).gamesReviewed).toBe(1);
    expect(await get('/tree')).toMatchObject({ total_games: 1, root:{analyzed_games:1} });
  });

  it('counts legal standard-start exposure separately from exact current analysis, never imputing an unknown color', async () => {
    insert(1, trap, 'black', 1, true);
    insert(2, trap, 'black', 1, true);
    insert(3, quiet, null, 1);
    insert(4, quiet, 'black', 2);
    insert(5, trap, 'black', 1, true);
    insert(6, trap, 'black', 1, true);
    insert(7, trap, 'black', 1, true);
    insert(8, blackFirst, 'black', 1, true);
    insert(9, quiet, 'black', 1);
    insert(10, quiet, null, 3);
    db.prepare('UPDATE games SET pgn = ? WHERE id = 5').run(quiet);
    db.prepare("UPDATE analyses SET key_moments_json = 'null' WHERE game_id = 6").run();
    const row = db.prepare('SELECT moves_json FROM analyses WHERE game_id = 7').get() as { moves_json: string };
    const corrupt = JSON.parse(row.moves_json) as AnalyzedMove[];
    // Same SAN and legal position but not the actual timeline's exact FEN.
    corrupt[5]!.fen_before = corrupt[5]!.fen_before.replace(/\d+ \d+$/, '0 99');
    db.prepare('UPDATE analyses SET moves_json = ? WHERE game_id = 7').run(JSON.stringify(corrupt));
    db.prepare("UPDATE analyses SET source_hash = NULL WHERE game_id = 9").run();
    db.prepare("INSERT INTO games (id,user_id,source,pgn,user_color) VALUES (11,1,'imported',?,'black')").run(quiet);
    db.prepare("UPDATE games SET result='win' WHERE id=11").run();
    db.prepare("INSERT INTO games (id,user_id,source,pgn,user_color) VALUES (12,1,'imported','1. notamove *','black')").run();
    const score = fixtureResult(trap, true).accuracy_black;
    const data = await get('/tree');
    expect(data).toMatchObject({ total_games: 8, root: { played: 8, analyzed_games:3, accuracy_games:2, unknown_side:1, results_known:1, other_results:7, wins:1, avg_accuracy: score } });
    expect(await get('/tree', 3)).toMatchObject({ total_games: 1, root: { avg_accuracy: null } });
    const repertoire = await get('/trainer/repertoire');
    expect(repertoire).toMatchObject({
      white: { games: 0, exposure_games:0 }, black: { games: 2, exposure_games:7, moves: ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4'], stoppedBefore: 'Nf6' },
    });
    expect(await get('/trainer/repertoire', 2)).toMatchObject({ black: { games: 1 } });
    expect((await openings.request('/tree')).status).toBe(401);
  });

  it('scopes the historical tree to saved opening code and player side, not another owner', async () => {
    insert(1,quiet,'black');insert(2,quiet,'white');insert(3,quiet,'black',2);
    db.prepare("UPDATE games SET eco='C50' WHERE id IN (1,2,3)").run();
    expect(await get('/tree?eco=C50&color=black')).toMatchObject({total_games:1,root:{played:1}});
    expect(await get('/tree?eco=C50&color=white')).toMatchObject({total_games:1});
    expect(await get('/tree?eco=B00&color=black')).toMatchObject({total_games:0});
    expect(await get('/tree?eco=C50&color=black',2)).toMatchObject({total_games:1});
    expect(await get('/tree')).toMatchObject({total_games:2});
  });

  it('reuses exact aggregate evidence for tree counts but fully admits only matching trainer lines', async () => {
    insert(1, trap, 'black', 1, true);
    insert(2, quiet, 'black');
    insert(3, trap, 'black', 2, true);
    const {materializeOpeningPrefixBatch}=await import('../src/chess/openingExposure.js');
    expect(materializeOpeningPrefixBatch(db)).toMatchObject({written:3});
    const admission=await import('../src/chess/currentUserAnalysis.js');
    const spy=vi.spyOn(admission,'admitUserAnalysis');
    const replay=vi.spyOn(Chess.prototype,'loadPgn');
    const writer=new Database(db.name);
    try {
      const expected=(fixtureResult(trap,true).accuracy_black+fixtureResult(quiet).accuracy_black)/2;
      replay.mockClear();
      const original=await get('/tree');
      expect(original).toMatchObject({total_games:2,root:{analyzed_games:2,accuracy_games:2,avg_accuracy:Math.round(expected*10)/10}});
      expect(await get('/tree')).toEqual(original);
      expect(spy).not.toHaveBeenCalled();
      expect(replay).not.toHaveBeenCalled();
      expect(await get('/trainer/repertoire?moves=e4%20e5%20Qh5')).toMatchObject({black:{exposure_games:1,games:1,moves:['e4','e5','Qh5']}});
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]![0].game_id).toBe(1);
      spy.mockClear();
      const old=writer.prepare('SELECT moves_json FROM analyses WHERE game_id=1').get() as {moves_json:string};
      writer.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=1").run();
      expect(await get('/tree')).toMatchObject({total_games:2,root:{analyzed_games:1,accuracy_games:1,avg_accuracy:100}});
      expect(spy).toHaveBeenCalledTimes(1);
      writer.prepare('UPDATE analyses SET moves_json=? WHERE game_id=1').run(old.moves_json);
      expect(await get('/tree')).toEqual(original);
      expect(spy).toHaveBeenCalledTimes(2); // analysis epoch changed, old signature cannot suffice
      writer.prepare('UPDATE games SET pgn=? WHERE id=1').run(quiet);
      writer.prepare('UPDATE games SET pgn=? WHERE id=1').run(trap);
      expect(await get('/tree')).toMatchObject({total_games:2,root:{analyzed_games:1,accuracy_games:1}});
      expect(await get('/trainer/repertoire?moves=e4%20e5%20Qh5')).toMatchObject({black:{exposure_games:1,games:0}});
      save(1,fixtureResult(trap,true));
      expect(await get('/tree')).toEqual(original);
    }finally{writer.close();spy.mockRestore();replay.mockRestore();}
  });

  it('uses only current validated engine alternatives for repertoire branches', async () => {
    insert(1, quiet, 'black');
    insert(2, quiet, 'black');
    insert(3, trap, 'black', 1, true);
    const data = await get<{ black: unknown }>('/trainer/repertoire');
    expect(data.black).toMatchObject({
      games: 3, moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5'],
      branches: [{ at: 2, games: 1, moves: ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'g6'], played: 'Nf6' }],
    });
    db.prepare('UPDATE games SET pgn = ? WHERE id = 3').run(quiet);
    db.prepare('UPDATE games SET pgn = ? WHERE id = 3').run(trap);
    expect((await get<{ black: unknown }>('/trainer/repertoire')).black).toMatchObject({ games: 2, branches: [] });
  });
});
