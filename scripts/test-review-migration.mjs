#!/usr/bin/env node
// Synthetic fresh/legacy migration, restart, backup and failed-backfill rehearsal.
// No application instance, production path, network or engine is used.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { Chess } from 'chess.js';

const root = resolve(import.meta.dirname, '..');
const scratch = mkdtempSync(join(tmpdir(), 'patzer-schema-test-'));
const run = (args, env = {}) => execFileSync(process.execPath, args, {
  cwd: root, env: { ...process.env, SESSION_SECRET: 'synthetic-migration-only',
    OIDC_ISSUER: '', OIDC_CLIENT_ID: '', ...env }, timeout: 120_000, encoding: 'utf8',
});
function seed(file) {
  run(['--input-type=module', '-e', "const {db}=await import('./server/dist/db.js');db.close();"], { DB_PATH: file });
  const db = new Database(file);
  db.pragma('foreign_keys=ON');
  db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(1,'synthetic','unused','user')").run();
  db.prepare("INSERT INTO profiles(user_id,display_name) VALUES(1,'Synthetic')").run();
  for (let id = 1; id <= 4; id++) {
    const blackFirst = id === 2;
    const chess = new Chess(blackFirst ? 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1' : undefined);
    const moves = [];
    for (const san of blackFirst ? ['e5'] : ['e4', 'e5', 'Nf3', 'Nc6']) {
      const before = chess.fen(), m = chess.move(san), ply = moves.length + 1;
      moves.push({ ply, san: m.san, uci: m.from + m.to, fen_before: before, fen_after: chess.fen(),
        eval_before_cp: 0, eval_after_cp: ply * 60, mate_before: null, mate_after: null,
        best_move_uci: m.from + m.to, best_move_san: m.san, best_pv: [], centipawn_loss: 60,
        classification: id === 1 ? 'book' : id === 2 || (id === 3 && m.color === 'w') ? 'forced' : 'mistake' });
    }
    db.prepare(`INSERT INTO games(id,user_id,source,external_id,pgn,result,user_color,notes,bookmarked)
      VALUES(?,1,'imported',?,?,'win','white','retained note',1)`).run(id, `synthetic-${id}`, chess.pgn());
    db.prepare(`INSERT INTO analyses(game_id,depth,moves_json,scoring_version,accuracy_white,accuracy_black,
      prose_json,prose_version,prose_lang,prose_audience) VALUES(?,8,?,9,99,99,?,4,'en','beginner')`)
      .run(id, JSON.stringify(moves), JSON.stringify({ summary: `Retained original report ${id}`, accuracy_model_version: 9 }));
    db.prepare(`INSERT INTO rating_history(game_id,user_id,time_class,rating_before,rating_after,rd_before,rd_after)
      VALUES(?,1,'blitz',1200,1210,350,340)`).run(id);
    db.prepare(`INSERT INTO puzzle_attempts(user_id,game_id,ply,fen,solution_uci,solved)
      VALUES(1,?,1,?,?,0)`).run(id, moves[0].fen_before, moves[0].uci);
  }
  db.close();
}
try {
  for (const legacy of [false, true]) {
    const file = join(scratch, legacy ? 'legacy.db' : 'fresh.db');
    seed(file);
    if (legacy) {
      const db = new Database(file);
      db.pragma('foreign_keys=OFF');
      db.exec('DROP TABLE personal_practice_events; DROP TABLE personal_practice_legacy_snapshots; DROP TABLE tactics_daily_completions; DROP TABLE tactics_daily_assignments; DROP TABLE tactics_study_calendar; DROP TABLE tactics_practice_receipts; ALTER TABLE mcp_read_grants DROP COLUMN learning_reads');
      db.exec('DROP TRIGGER trg_games_notes_revision; DROP TRIGGER trg_games_notes_delete; DROP TRIGGER trg_games_notes_insert; DROP TABLE deleted_game_note_floors; ALTER TABLE games DROP COLUMN notes_revision');
      db.exec('DROP TRIGGER trg_games_identity_insert; DROP TRIGGER trg_games_identity_delete; DROP TRIGGER trg_games_source_kind_revision; DROP TABLE deleted_game_identity_floors; DROP TRIGGER trg_games_source_revision; DROP TRIGGER trg_games_owner_revision; DROP TRIGGER trg_games_pair_identity_revision; DROP TABLE finished_analysis_jobs; DROP TRIGGER trg_analysis_epoch_insert; DROP TRIGGER trg_analysis_epoch_update; DROP TRIGGER trg_analysis_epoch_delete; DROP TRIGGER trg_profile_link_floor_delete; DROP TRIGGER trg_profile_link_floor_insert; DROP TABLE profile_link_floors; DROP TABLE history_import_lichess_receipts; DROP TABLE history_import_lichess_ranges; DROP TABLE provider_import_waiter_bindings; DROP TABLE provider_import_waiters; DROP TABLE provider_import_dispatch; DROP TABLE durable_analysis_owner_backoff; DROP TABLE history_import_months; DROP TABLE provider_import_turns; DROP TABLE provider_import_owner_service; DROP TABLE history_import_jobs; DROP TABLE automatic_import_jobs; DROP TABLE provider_import_leases; DROP TRIGGER trg_profiles_mcp_import_delete; DROP TRIGGER trg_profiles_mcp_import_link_revision; DROP TABLE analysis_personal_summaries; DROP TABLE mcp_import_grants');
      for (const [table, column] of [['profiles', 'mcp_import_link_revision'], ['games', 'analysis_epoch'], ['games', 'source_revision'], ['analyses', 'source_hash'],
        ['analyses', 'source_revision'], ['analyses', 'analysis_generation']]) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
      const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name='games'").get().sql;
      const indexes = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='games' AND sql IS NOT NULL").all();
      db.transaction(() => {
        db.exec(sql.replace(/^CREATE TABLE "?games"?/, 'CREATE TABLE games_legacy').replace("'chesscom','lichess',", "'chesscom',"));
        db.exec('INSERT INTO games_legacy SELECT * FROM games');
        db.exec('DROP TABLE games');
        db.exec('ALTER TABLE games_legacy RENAME TO games');
        for (const { sql } of indexes) db.exec(sql);
      })();
      assert.equal(db.pragma('foreign_key_check').length, 0);
      db.close();
    }
    console.log(run(['scripts/rehearse-review-migration.mjs', `--source=${file}`]));
    console.log(`PASS: ${legacy ? 'legacy constraint rebuild + provenance upgrade' : 'fresh schema'} rehearsal`);
  }
  const epochUpgrade=join(scratch,'epoch-upgrade.db');
  seed(epochUpgrade);
  let epochDb=new Database(epochUpgrade);
  epochDb.exec('DROP TRIGGER trg_analysis_epoch_insert; DROP TRIGGER trg_analysis_epoch_update; DROP TRIGGER trg_analysis_epoch_delete; DROP TRIGGER trg_games_identity_insert; DROP TRIGGER trg_games_identity_delete; ALTER TABLE games DROP COLUMN analysis_epoch');
  epochDb.prepare('UPDATE analyses SET analysis_generation=7 WHERE game_id=1').run();
  const preEpoch=epochDb.prepare('SELECT * FROM analyses ORDER BY game_id').all();
  epochDb.close();
  const boot=()=>run(['--input-type=module','-e',"const {db}=await import('./server/dist/db.js');db.close();"],{DB_PATH:epochUpgrade});
  boot();
  epochDb=new Database(epochUpgrade);
  assert.equal(epochDb.prepare('SELECT analysis_epoch FROM games WHERE id=1').get().analysis_epoch,7);
  assert.deepEqual(epochDb.prepare('SELECT * FROM analyses ORDER BY game_id').all(),preEpoch);
  epochDb.prepare('UPDATE games SET analysis_epoch=1 WHERE id=1').run();epochDb.close();
  boot();
  epochDb=new Database(epochUpgrade);
  assert.equal(epochDb.prepare('SELECT analysis_epoch FROM games WHERE id=1').get().analysis_epoch,1,'startup must not silently authorize a corrupt epoch');
  assert.deepEqual(epochDb.prepare('SELECT * FROM analyses ORDER BY game_id').all(),preEpoch);
  epochDb.close();
  console.log('PASS: legacy positive generation initializes epoch once; later corrupt epoch and historical evidence are not rewritten');
  const noteUpgrade=join(scratch,'note-upgrade.db');
  seed(noteUpgrade);
  let noteDb=new Database(noteUpgrade);
  noteDb.exec('DROP TRIGGER trg_games_notes_revision; DROP TRIGGER trg_games_notes_delete; DROP TRIGGER trg_games_notes_insert; DROP TABLE deleted_game_note_floors; ALTER TABLE games DROP COLUMN notes_revision');
  const noteBefore=noteDb.prepare('SELECT notes,source_revision,analysis_epoch FROM games WHERE id=1').get();
  const analysisBefore=noteDb.prepare('SELECT * FROM analyses ORDER BY game_id').all();
  noteDb.close();
  const noteBoot=()=>run(['--input-type=module','-e',"const {db}=await import('./server/dist/db.js');db.close();"],{DB_PATH:noteUpgrade});
  noteBoot();
  noteDb=new Database(noteUpgrade);
  assert.deepEqual(noteDb.prepare('SELECT notes,notes_revision,source_revision,analysis_epoch FROM games WHERE id=1').get(),{...noteBefore,notes_revision:0});
  noteDb.prepare('UPDATE games SET notes=? WHERE id=1').run('updated note');
  noteDb.close();
  noteBoot();
  noteDb=new Database(noteUpgrade);
  assert.deepEqual(noteDb.prepare('SELECT notes,notes_revision,source_revision,analysis_epoch FROM games WHERE id=1').get(),{...noteBefore,notes:'updated note',notes_revision:1});
  assert.deepEqual(noteDb.prepare('SELECT * FROM analyses ORDER BY game_id').all(),analysisBefore);
  noteDb.close();
  console.log('PASS: legacy private notes preserved; revision advances independently and survives restart');
  const practiceFile=join(scratch,'practice-upgrade.db');seed(practiceFile);
  let practiceDb=new Database(practiceFile);
  practiceDb.exec('DROP TABLE personal_practice_events; DROP TABLE personal_practice_legacy_snapshots');
  const oldPractice=practiceDb.prepare('SELECT * FROM puzzle_attempts ORDER BY id').all();practiceDb.close();
  const practiceBoot=()=>run(['--input-type=module','-e',"const {db}=await import('./server/dist/db.js');db.close();"],{DB_PATH:practiceFile});
  practiceBoot();practiceDb=new Database(practiceFile);
  assert.deepEqual(practiceDb.prepare('SELECT * FROM puzzle_attempts ORDER BY id').all(),oldPractice);
  assert.equal(practiceDb.prepare('SELECT COUNT(*) AS n FROM personal_practice_events').get().n,0);
  practiceDb.prepare(`INSERT INTO personal_practice_events(user_id,game_id,ply,source_revision,analysis_generation,analysis_epoch,fen,solution_uci,study_day,reported_solved,verification,counted,done) VALUES(1,1,1,0,1,1,?,?,?,1,'self_reported',1,1)`).run(oldPractice[0].fen,oldPractice[0].solution_uci,'2026-12-09');
  const retainedEvents=practiceDb.prepare('SELECT * FROM personal_practice_events').all();practiceDb.close();
  practiceBoot();practiceDb=new Database(practiceFile);
  assert.deepEqual(practiceDb.prepare('SELECT * FROM personal_practice_events').all(),retainedEvents);
  assert.deepEqual(practiceDb.prepare('SELECT * FROM puzzle_attempts ORDER BY id').all(),oldPractice);practiceDb.close();
  console.log('PASS: practice-event migration retains legacy rows without inventing events; new observations survive restart');
  const dailyFile=join(scratch,'daily-upgrade.db');seed(dailyFile);
  let dailyDb=new Database(dailyFile);
  dailyDb.exec('DROP TABLE tactics_daily_completions; DROP TABLE tactics_daily_assignments; DROP TABLE tactics_study_calendar; DROP TABLE tactics_practice_receipts; ALTER TABLE mcp_read_grants DROP COLUMN learning_reads');
  dailyDb.prepare("INSERT INTO tactics_attempts(user_id,puzzle_id,solved,rating_before,rating_after,daily_on) VALUES(1,'legacy',1,1200,1210,'2026-12-08')").run();
  const legacyDaily=dailyDb.prepare('SELECT * FROM tactics_attempts').all();dailyDb.close();
  const dailyBoot=()=>run(['--input-type=module','-e',"const {db}=await import('./server/dist/db.js');db.close();"],{DB_PATH:dailyFile});
  dailyBoot();dailyDb=new Database(dailyFile);
  assert.deepEqual(dailyDb.prepare('SELECT * FROM tactics_attempts').all(),legacyDaily);
  assert.equal(dailyDb.prepare('SELECT COUNT(*) AS n FROM tactics_daily_completions').get().n,0);
  dailyDb.prepare("INSERT INTO tactics_study_calendar(user_id,timezone) VALUES(1,'Asia/Dubai')").run();dailyDb.close();
  dailyBoot();dailyDb=new Database(dailyFile);
  assert.deepEqual(dailyDb.prepare('SELECT * FROM tactics_attempts').all(),legacyDaily);
  assert.equal(dailyDb.prepare('SELECT timezone FROM tactics_study_calendar WHERE user_id=1').get().timezone,'Asia/Dubai');dailyDb.close();
  console.log('PASS: legacy rated daily history remains unchanged; new calendar survives restart');
  const malformed = join(scratch, 'malformed.db');
  seed(malformed);
  let db = new Database(malformed);
  db.prepare('UPDATE analyses SET moves_json=? WHERE game_id=4').run('[{"invalid":"no evaluation"}]');
  const before = db.prepare('SELECT * FROM analyses ORDER BY game_id').all(); db.close();
  assert.throws(() => run(['scripts/recalculate-accuracy.mjs', `--db=${malformed}`, '--apply']),
    'A malformed final row must refuse the whole batch');
  db = new Database(malformed);
  assert.deepEqual(db.prepare('SELECT * FROM analyses ORDER BY game_id').all(), before);
  db.close();
  console.log('PASS: malformed historical analysis refuses backfill without partial changes');
  const interrupted = join(scratch, 'transaction-failure.db');
  seed(interrupted);
  db = new Database(interrupted);
  db.exec(`CREATE TRIGGER synthetic_interrupt BEFORE UPDATE ON analyses
    WHEN OLD.game_id=4 BEGIN SELECT RAISE(ABORT,'synthetic interrupted migration'); END;`);
  const original = db.prepare('SELECT * FROM analyses ORDER BY game_id').all();
  const originalGames = db.prepare('SELECT * FROM games ORDER BY id').all(); db.close();
  assert.throws(() => run(['scripts/recalculate-accuracy.mjs', `--db=${interrupted}`, '--apply']));
  db = new Database(interrupted);
  assert.deepEqual(db.prepare('SELECT * FROM analyses ORDER BY game_id').all(), original);
  assert.deepEqual(db.prepare('SELECT * FROM games ORDER BY id').all(), originalGames, 'Epoch writes must roll back too');
  db.exec('DROP TRIGGER synthetic_interrupt'); db.close();
  console.log(run(['scripts/recalculate-accuracy.mjs', `--db=${interrupted}`, '--apply']));
  console.log('PASS: mid-transaction interruption rolls back all rows and a clean retry succeeds');
} finally { rmSync(scratch, { recursive: true, force: true }); }
