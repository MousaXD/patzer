import { installFinishedAnalysisJobs } from './chess/finishedAnalysisJobs.js';
import { installProviderImportJobs } from './chess/providerImportJobs.js';
import { installAutoAnalysisJobs } from './chess/autoAnalysisJobs.js';
import Database from 'better-sqlite3';
import { config } from './config.js';
import { widenGamesSourceCheck } from './dbMigrations.js';
import { installAnalysisEpochTriggers } from './chess/analysisEpoch.js';
import { registerPersonalSummaryDatabase } from './chess/personalAnalysisSummary.js';
import { registerOpeningExposureDatabase } from './chess/openingExposure.js';
import { reconcileGoals } from './chess/goals.js';
import { assertSupportedSchema, recordSchemaReady } from './schemaReadiness.js';

export const db = new Database(config.dbPath);
try { assertSupportedSchema(db); } catch (error) { db.close(); throw error; }
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin','user')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS profiles (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    avatar_emoji TEXT NOT NULL DEFAULT '♟',
    language TEXT NOT NULL DEFAULT 'en',
    audience TEXT NOT NULL DEFAULT 'intermediate' CHECK(audience IN ('kid','beginner','intermediate','advanced')),
    chesscom_username TEXT,
    coach_behavior TEXT NOT NULL DEFAULT 'on_demand' CHECK(coach_behavior IN ('silent','on_demand','always_on_pedagogical')),
    tts_enabled INTEGER NOT NULL DEFAULT 0,
    tts_voice TEXT,
    tts_rate REAL NOT NULL DEFAULT 1.0,
    tts_pitch REAL NOT NULL DEFAULT 1.0,
    board_theme TEXT NOT NULL DEFAULT 'wood',
    piece_set TEXT NOT NULL DEFAULT 'cburnett',
    site_theme TEXT NOT NULL DEFAULT 'light'
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS mcp_read_grants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT NOT NULL UNIQUE,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_token TEXT NOT NULL REFERENCES sessions(token) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_mcp_read_grants_session ON mcp_read_grants(session_token)`,
  `CREATE INDEX IF NOT EXISTS idx_mcp_read_grants_owner ON mcp_read_grants(owner_id)`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS games (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK(source IN ('chesscom','lichess','played','imported','pvp')),
    external_id TEXT,
    pgn TEXT NOT NULL,
    white TEXT,
    black TEXT,
    result TEXT,
    time_control TEXT,
    end_time TEXT,
    user_color TEXT CHECK(user_color IN ('white','black')),
    opponent_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, source, external_id)
  )`,
  `CREATE TABLE IF NOT EXISTS analyses (
    game_id INTEGER PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
    depth INTEGER NOT NULL,
    accuracy_white REAL,
    accuracy_black REAL,
    estimated_elo_white INTEGER,
    estimated_elo_black INTEGER,
    moves_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_games_user ON games(user_id, end_time DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at)`,
  `CREATE TABLE IF NOT EXISTS challenges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    color TEXT NOT NULL CHECK(color IN ('white','black','random')),
    time_control TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','declined','cancelled','expired')),
    game_id INTEGER REFERENCES games(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_challenges_to ON challenges(to_user_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_challenges_from ON challenges(from_user_id, status)`,
  // Per-user-per-time-class Glicko-1 rating row. Bullet/blitz/rapid/daily are
  // separate pools — a user has up to 4 rows in this table.
  `CREATE TABLE IF NOT EXISTS ratings (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    time_class TEXT NOT NULL CHECK(time_class IN ('bullet','blitz','rapid','daily')),
    rating REAL NOT NULL DEFAULT 1200,
    rd REAL NOT NULL DEFAULT 350,
    games_played INTEGER NOT NULL DEFAULT 0,
    last_played_at TEXT,
    PRIMARY KEY (user_id, time_class)
  )`,
  // Audit trail of rating changes — used by admin "mark unrated" reversal.
  `CREATE TABLE IF NOT EXISTS rating_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    time_class TEXT NOT NULL,
    rating_before REAL NOT NULL,
    rating_after REAL NOT NULL,
    rd_before REAL NOT NULL,
    rd_after REAL NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_rating_history_user ON rating_history(user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_rating_history_game ON rating_history(game_id)`,
];

for (const stmt of SCHEMA) db.exec(stmt);

// Idempotent migrations for existing installs
function ensureColumn(table: string, col: string, def: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
    return true;
  }
  return false;
}
ensureColumn('mcp_read_grants', 'scope', "TEXT NOT NULL DEFAULT 'cached_game_reads' CHECK(scope IN ('cached_game_reads','local_analysis'))");
ensureColumn('mcp_read_grants','learning_reads','INTEGER NOT NULL DEFAULT 0 CHECK(learning_reads IN (0,1))');
ensureColumn('analyses', 'estimated_elo_white', 'INTEGER');
ensureColumn('analyses', 'estimated_elo_black', 'INTEGER');
// scoring_version lets us silently re-run analyses when the classifier or
// elo curve changes. Default 1 = "pre-versioned" = stale until re-analyzed.
ensureColumn('analyses', 'scoring_version', `INTEGER NOT NULL DEFAULT 1`);
ensureColumn('profiles', 'site_theme', `TEXT NOT NULL DEFAULT 'light'`);
ensureColumn('profiles', 'blunder_warning', `INTEGER NOT NULL DEFAULT 0`);
// A game played from a position (Game Review → "Play from here"): the FEN it
// started from. Such games are saved but kept out of the opening tree and
// Insights — they never had an opening.
ensureColumn('games', 'start_fen', 'TEXT');
ensureColumn('profiles', 'sound_enabled', `INTEGER NOT NULL DEFAULT 1`);
// v7.5.0 — "Living pieces" for kid profiles. When on, the board shows mood
// bubbles over the viewer's pieces (hero / stressed / guarding / sleeping)
// so kids can read the whole board emotionally rather than square by square.
// Off by default; intended to be toggled from Settings for audience='kid'.
ensureColumn('profiles', 'kid_piece_emotions', `INTEGER NOT NULL DEFAULT 0`);
// Which synthesized sound set plays check / game-end. 'classic' is the
// original bells and stays the default so nobody's game changes sound
// under them; 'soft' swaps those two for marimba-style wooden bars.
ensureColumn('profiles', 'sound_set', `TEXT NOT NULL DEFAULT 'classic'`);
// Move / capture / castle sounds: 'classic' = the synthesized wood knocks
// (default, unchanged), 'board' = recordings of real pieces on a board.
ensureColumn('profiles', 'move_sound_set', `TEXT NOT NULL DEFAULT 'classic'`);
ensureColumn('games', 'opponent_user_id', `INTEGER REFERENCES users(id) ON DELETE SET NULL`);
// PvP clock persistence — without these a refresh during a blitz game silently
// reset both clocks to the time control's initial. last_move_at is needed so
// the reconnecting peer doesn't get free time on their opponent's account.
ensureColumn('games', 'white_time_ms', 'INTEGER');
ensureColumn('games', 'black_time_ms', 'INTEGER');
ensureColumn('games', 'last_move_at', 'TEXT');
// Idle-expiry guard for sessions: an absolute 30-day expiry alone is too long
// for a stolen cookie. We now also reject sessions with >7 days of inactivity.
// SQLite refuses non-constant DEFAULTs on ALTER ADD COLUMN, so we add the
// column nullable and backfill existing rows to "now" — kicking everyone out
// at deploy time would be hostile for what's a transparent improvement.
ensureColumn('sessions', 'last_active_at', `TEXT`);
db.prepare(`UPDATE sessions SET last_active_at = datetime('now') WHERE last_active_at IS NULL`).run();

// v4.0.0 chess.com-parity additions: rated PvP, ECO openings, performance
// rating, prose cache. All idempotent — safe to deploy over an existing v3 DB.
ensureColumn('games', 'rated', `INTEGER NOT NULL DEFAULT 1`);
ensureColumn('games', 'time_class', `TEXT`);
ensureColumn('games', 'eco', `TEXT`);
ensureColumn('games', 'opening_name', `TEXT`);
ensureColumn('games', 'user_rating_before', `REAL`);
ensureColumn('games', 'user_rating_after', `REAL`);
ensureColumn('games', 'opponent_rating_before', `REAL`);
ensureColumn('games', 'opponent_rating_after', `REAL`);
ensureColumn('games', 'user_rd_before', `REAL`);
ensureColumn('games', 'user_rd_after', `REAL`);
ensureColumn('analyses', 'performance_white', `INTEGER`);
ensureColumn('analyses', 'performance_black', `INTEGER`);
ensureColumn('analyses', 'key_moments_json', `TEXT`);
ensureColumn('analyses', 'opening_eco', `TEXT`);
ensureColumn('analyses', 'opening_name', `TEXT`);
ensureColumn('analyses', 'phase_split_json', `TEXT`);
// Cached AI-written Game Review prose (the chess.com Game Report).
ensureColumn('analyses', 'prose_json', `TEXT`);
ensureColumn('analyses', 'prose_version', `INTEGER NOT NULL DEFAULT 0`);
ensureColumn('analyses', 'prose_lang', `TEXT`);
ensureColumn('analyses', 'prose_audience', `TEXT`);
// Batch 3 review integrity: legacy analysis rows have NULL provenance and are
// deliberately stale until a new engine calculation. No historical backfill.
// Production application of this additive schema requires the owner's separate
// migration approval; only disposable DBs are used on the agent branch.
ensureColumn('games', 'source_revision', `INTEGER NOT NULL DEFAULT 0`);
ensureColumn('analyses', 'source_hash', `TEXT`);
ensureColumn('analyses', 'source_revision', `INTEGER`);
// Every successful analysis write advances its own generation, even when a
// forced rerun produces identical moves and scores. AI prose must bind to it.
ensureColumn('analyses', 'analysis_generation', `INTEGER NOT NULL DEFAULT 0`);
// Epoch introduction is one atomic schema/data step. Older valid generation
// receipts seed the initial epoch; never silently repair a later impossible
// epoch on every startup or invent historical search evidence.
db.transaction(()=>{
  if(ensureColumn('games','analysis_epoch','INTEGER NOT NULL DEFAULT 0')){
    db.exec(`UPDATE games SET analysis_epoch=COALESCE((SELECT analysis_generation FROM analyses
      WHERE game_id=games.id AND typeof(analysis_generation)='integer' AND analysis_generation>0),0)`);
  }
}).immediate();
// Engine/search identity is independent of PGN source identity. Do not
// backfill an engine descriptor for historical scores.
ensureColumn('analyses', 'engine_provenance_json', `TEXT`);

// v6.0.0 — bookmarks + notes (per-game, per-user). Lets users star a game and
// jot personal notes. Both are user-scoped because games rows are per-user
// (one chess.com game imported by two users would have two rows already).
ensureColumn('games', 'bookmarked', `INTEGER NOT NULL DEFAULT 0`);
ensureColumn('games', 'notes', `TEXT`);
ensureColumn('games', 'notes_revision', `INTEGER NOT NULL DEFAULT 0`);

// v7.15 — Lichess import (#28). Existing installs have a CHECK on games.source
// that predates 'lichess'; widen it once. Runs after every ensureColumn on
// games so the rebuilt table keeps all of them. A failure is logged, not
// thrown: the transaction has rolled back, every game is still there, and
// only the Lichess import is unavailable until the cause is fixed.
try {
  if (widenGamesSourceCheck(db)) console.log('[db] games.source now accepts lichess');
} catch (e) {
  console.error('[db] could not widen games.source for Lichess import:', (e as Error).message);
}

// Create AFTER the legacy games-table rebuild, which otherwise drops triggers.
// This SQLite-side counter protects even if PGN writes come through a second
// process, the PvP socket or direct SQL. A -> B -> A increments twice.
// Notes, bookmarks, clocks, ECO display values and time stamps do NOT bump it.
db.exec(`
  CREATE TRIGGER IF NOT EXISTS trg_games_source_revision
  AFTER UPDATE OF pgn, start_fen, user_color, result,
                  opponent_rating_before, user_rd_before ON games
  WHEN OLD.pgn IS NOT NEW.pgn OR OLD.start_fen IS NOT NEW.start_fen
    OR OLD.user_color IS NOT NEW.user_color OR OLD.result IS NOT NEW.result
    OR OLD.opponent_rating_before IS NOT NEW.opponent_rating_before
    OR OLD.user_rd_before IS NOT NEW.user_rd_before
  BEGIN
    UPDATE games SET source_revision = source_revision + 1 WHERE id = NEW.id;
  END;
`);

installAnalysisEpochTriggers(db);
// Note edits have their own compare-and-set clock. A changed owner or reused
// numeric ID must not resurrect authority from an old editor. Keep only a
// revision floor, never deleted private text. Source/analysis clocks are
// deliberately independent of this note clock.
db.exec(`
  CREATE TABLE IF NOT EXISTS deleted_game_note_floors (
    game_id INTEGER PRIMARY KEY,
    notes_revision INTEGER NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS trg_games_notes_revision
  AFTER UPDATE OF notes,user_id ON games
  WHEN OLD.notes IS NOT NEW.notes OR OLD.user_id IS NOT NEW.user_id
  BEGIN UPDATE games SET notes_revision=OLD.notes_revision+1 WHERE id=NEW.id; END;
  CREATE TRIGGER IF NOT EXISTS trg_games_notes_delete BEFORE DELETE ON games
  BEGIN
    INSERT INTO deleted_game_note_floors(game_id,notes_revision) VALUES(OLD.id,OLD.notes_revision)
    ON CONFLICT(game_id) DO UPDATE SET notes_revision=MAX(notes_revision,excluded.notes_revision);
  END;
  CREATE TRIGGER IF NOT EXISTS trg_games_notes_insert AFTER INSERT ON games
  WHEN EXISTS(SELECT 1 FROM deleted_game_note_floors WHERE game_id=NEW.id)
  BEGIN
    UPDATE games SET notes_revision=MAX(notes_revision,(SELECT notes_revision+1 FROM deleted_game_note_floors WHERE game_id=NEW.id))
    WHERE id=NEW.id;
  END;
`);
// Source kind affects actor attribution. Explicit numeric ID reuse must
// not resurrect a deleted game's old analysis authority. Retain only a
// monotonic revision/epoch floor, not the deleted game's contents.
db.exec(`
  CREATE TABLE IF NOT EXISTS deleted_game_identity_floors (
    game_id INTEGER PRIMARY KEY,
    source_revision INTEGER NOT NULL,
    analysis_epoch INTEGER NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS trg_games_source_kind_revision
  AFTER UPDATE OF source ON games WHEN OLD.source IS NOT NEW.source
  BEGIN UPDATE games SET source_revision=source_revision+1 WHERE id=NEW.id; END;
  CREATE TRIGGER IF NOT EXISTS trg_games_identity_delete BEFORE DELETE ON games
  BEGIN
    INSERT INTO deleted_game_identity_floors(game_id,source_revision,analysis_epoch)
    VALUES(OLD.id,OLD.source_revision,OLD.analysis_epoch)
    ON CONFLICT(game_id) DO UPDATE SET
      source_revision=MAX(source_revision,excluded.source_revision),
      analysis_epoch=MAX(analysis_epoch,excluded.analysis_epoch);
  END;
  CREATE TRIGGER IF NOT EXISTS trg_games_identity_insert AFTER INSERT ON games
  WHEN EXISTS(SELECT 1 FROM deleted_game_identity_floors WHERE game_id=NEW.id)
  BEGIN
    UPDATE games SET
      source_revision=MAX(source_revision,(SELECT source_revision+1 FROM deleted_game_identity_floors WHERE game_id=NEW.id)),
      analysis_epoch=MAX(analysis_epoch,(SELECT analysis_epoch+1 FROM deleted_game_identity_floors WHERE game_id=NEW.id))
    WHERE id=NEW.id;
  END;
`);

installAutoAnalysisJobs(db);
installFinishedAnalysisJobs(db);
db.exec(`CREATE TABLE IF NOT EXISTS analysis_personal_summaries (
  game_id INTEGER PRIMARY KEY REFERENCES analyses(game_id) ON DELETE CASCADE,
  evidence_digest TEXT NOT NULL,
  summary_json TEXT NOT NULL,
  signature TEXT NOT NULL
)`);
registerPersonalSummaryDatabase(db,config.sessionSecret);
db.exec(`CREATE TABLE IF NOT EXISTS opening_source_prefixes (
  game_id INTEGER PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
  source_digest TEXT NOT NULL,
  prefix_json TEXT NOT NULL,
  signature TEXT NOT NULL
)`);
registerOpeningExposureDatabase(db,config.sessionSecret);

// Ownership is an authority boundary even when chess/scoring inputs remain
// unchanged. An ownership transfer (including A -> B -> A) must fence an
// in-flight result. Keep the existing source digest format and trigger.
db.exec(`
  CREATE TRIGGER IF NOT EXISTS trg_games_owner_revision
  AFTER UPDATE OF user_id ON games WHEN OLD.user_id IS NOT NEW.user_id
  BEGIN
    UPDATE games SET source_revision = source_revision + 1 WHERE id = NEW.id;
  END;
`);

// A rematch is a durable one-time successor of an exact finished pair.
// Do not cascade successor deletion into the receipt: a lost acknowledgement
// must never manufacture a second rematch of the same original pair.
db.exec(`CREATE TABLE IF NOT EXISTS pvp_rematch_receipts (
  origin_white_id INTEGER PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
  origin_black_id INTEGER NOT NULL UNIQUE REFERENCES games(id) ON DELETE CASCADE,
  offered_by TEXT CHECK(offered_by IN ('white','black')),
  next_white_id INTEGER,
  next_black_id INTEGER,
  CHECK((next_white_id IS NULL) = (next_black_id IS NULL))
)`);

// Lichess username for the game importer, next to the Chess.com one.
ensureColumn('profiles', 'lichess_username', 'TEXT');
// Separate table and token domain: an older binary can never interpret a
// public-import credential as a read/analysis grant. No existing grant rows
// are rewritten. Bind an import grant to a particular linked account epoch.
ensureColumn('profiles', 'mcp_import_link_revision', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`
  CREATE TABLE IF NOT EXISTS mcp_import_grants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT NOT NULL UNIQUE,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_token TEXT NOT NULL REFERENCES sessions(token) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    provider TEXT NOT NULL CHECK(provider IN ('chesscom','lichess')),
    linked_username TEXT NOT NULL,
    link_revision INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_mcp_import_grants_session ON mcp_import_grants(session_token);
  CREATE INDEX IF NOT EXISTS idx_mcp_import_grants_owner ON mcp_import_grants(owner_id);
  CREATE TRIGGER IF NOT EXISTS trg_profiles_mcp_import_delete
  AFTER DELETE ON profiles BEGIN DELETE FROM mcp_import_grants WHERE owner_id=OLD.user_id; END;
  CREATE TRIGGER IF NOT EXISTS trg_profiles_mcp_import_link_revision
  AFTER UPDATE OF chesscom_username, lichess_username ON profiles
  WHEN OLD.chesscom_username IS NOT NEW.chesscom_username
    OR OLD.lichess_username IS NOT NEW.lichess_username
  BEGIN
    UPDATE profiles SET mcp_import_link_revision = mcp_import_link_revision + 1
    WHERE user_id = NEW.user_id;
    DELETE FROM mcp_import_grants WHERE owner_id = NEW.user_id;
  END;
`);

installProviderImportJobs(db);

// v6.0.0 — Tactic Trainer attempts. Each row is one user attempt at a puzzle
// extracted from one of their own blunders / missed mates.
db.exec(`CREATE TABLE IF NOT EXISTS puzzle_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  ply INTEGER NOT NULL,
  fen TEXT NOT NULL,
  solution_uci TEXT NOT NULL,
  attempted_uci TEXT,
  solved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_puzzle_attempts_user ON puzzle_attempts(user_id, created_at DESC)`);
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_puzzle_attempts_unique ON puzzle_attempts(user_id, game_id, ply)`);
// Review queue (chess/gamePuzzles.ts): a puzzle not solved at the first try
// comes back on `due_on`; `last_day` is the calendar day of the last try that
// counted. Older rows have neither: a failed one is simply due.
ensureColumn('puzzle_attempts', 'due_on', 'TEXT');
ensureColumn('puzzle_attempts', 'last_day', 'TEXT');

// Immutable practice observations, independent of the mutable review queue.
// No fabricated history for pre-upgrade rows; game/account deletion cascades.
db.exec(`CREATE TABLE IF NOT EXISTS personal_practice_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  ply INTEGER NOT NULL,
  event_version INTEGER NOT NULL DEFAULT 1,
  source_revision INTEGER NOT NULL,
  analysis_generation INTEGER NOT NULL,
  analysis_epoch INTEGER NOT NULL,
  fen TEXT NOT NULL,
  solution_uci TEXT NOT NULL,
  attempted_uci TEXT,
  study_day TEXT NOT NULL,
  played_line_json TEXT,
  reported_solved INTEGER NOT NULL CHECK(reported_solved IN (0,1)),
  verification TEXT NOT NULL CHECK(verification IN ('canonical_line','self_reported')),
  counted INTEGER NOT NULL CHECK(counted IN (0,1)),
  done INTEGER NOT NULL CHECK(done IN (0,1)),
  due_on TEXT,
  operation_id TEXT,
  request_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id,operation_id)
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_personal_practice_events_user ON personal_practice_events(user_id,created_at,id)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_personal_practice_events_identity ON personal_practice_events(user_id,game_id,ply,id DESC)`);
// Preserve the previous verification column for old rows; the optional
// alternative proof distinguishes a checked position from a full solution.
ensureColumn('personal_practice_events','alternative_kind','TEXT');
ensureColumn('personal_practice_events','alternative_evidence_json','TEXT');
// Preserve displaced pre-ledger queue states without inventing historical
// analysis stamps or claiming that they were individually verified events.
db.exec(`CREATE TABLE IF NOT EXISTS personal_practice_legacy_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  original_attempt_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  ply INTEGER NOT NULL,
  fen TEXT NOT NULL,
  solution_uci TEXT NOT NULL,
  attempted_uci TEXT,
  solved INTEGER NOT NULL,
  due_on TEXT,
  last_day TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(user_id,original_attempt_id,fen,solution_uci,created_at,solved)
)`);

// Opening trainer — every move the user missed while practising a line, and
// when it is due in the daily review queue (see chess/openingTrainer.ts).
// `moves` is the line up to the position (space-separated SAN) so a review can
// show how you got there; `position` (EPD) is what makes two lines that reach
// the same position and expect the same move one entry. due_on is a UTC date;
// NULL means learned — out of the queue, kept for the count.
db.exec(`CREATE TABLE IF NOT EXISTS opening_misses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  line_name TEXT NOT NULL DEFAULT '',
  user_color TEXT NOT NULL CHECK(user_color IN ('white','black')),
  moves TEXT NOT NULL,
  position TEXT NOT NULL,
  expected_san TEXT NOT NULL,
  expected_uci TEXT NOT NULL,
  misses INTEGER NOT NULL DEFAULT 1,
  streak INTEGER NOT NULL DEFAULT 0,
  due_on TEXT,
  last_reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, position, expected_uci)
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_opening_misses_due ON opening_misses(user_id, due_on)`);
ensureColumn('opening_misses', 'revision', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('opening_misses','incarnation','TEXT');
ensureColumn('opening_misses','last_study_day','TEXT');
ensureColumn('opening_misses','recall_stage','INTEGER');
db.exec("UPDATE opening_misses SET incarnation=lower(hex(randomblob(16))) WHERE incarnation IS NULL");
db.exec(`CREATE TRIGGER IF NOT EXISTS opening_card_incarnation AFTER INSERT ON opening_misses
  WHEN NEW.incarnation IS NULL BEGIN UPDATE opening_misses SET incarnation=lower(hex(randomblob(16))) WHERE id=NEW.id; END;`);
// Receipts outlive queue entries so a lost acknowledgement cannot recreate
// a removed miss. User deletion cascades both progress and receipts.
db.exec(`CREATE TABLE IF NOT EXISTS opening_save_receipts (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(user_id, operation_id)
);
CREATE INDEX IF NOT EXISTS idx_opening_receipts_recent ON opening_save_receipts(user_id,created_at)
`);

// Learn section — one row per profile and lesson. The lessons themselves are
// content files in the web app (web/src/learn), so the server only knows
// their ids. `step` and `flawed` let you pick an unfinished lesson up where
// you left it (flawed = tasks solved with a mistake or a hint so far);
// `stars` is the best result (1–3), 0 while the lesson was never finished.
db.exec(`CREATE TABLE IF NOT EXISTS learn_progress (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lesson_id TEXT NOT NULL,
  step INTEGER NOT NULL DEFAULT 0,
  flawed INTEGER NOT NULL DEFAULT 0,
  stars INTEGER NOT NULL DEFAULT 0 CHECK(stars BETWEEN 0 AND 3),
  completed_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, lesson_id)
)`);

// Add a revision without rewriting historical stars, steps or timestamps.
db.transaction(()=>{
  ensureColumn('learn_progress','revision','INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0)');
  db.exec(`CREATE TABLE IF NOT EXISTS learn_save_receipts (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json TEXT NOT NULL,
  PRIMARY KEY(user_id,operation_id)
);
CREATE INDEX IF NOT EXISTS learn_save_receipts_lesson ON learn_save_receipts(user_id,lesson_id);`);
}).immediate();

// Tactic puzzles (Train → Puzzles): puzzles from the Lichess database that
// ship with Patzer (see chess/tactics.ts). One row per puzzle you tried —
// only the first try is rated, so `solved` and the ratings are from that try —
// and one puzzle rating per profile (Glicko-1, like the game ratings).
db.exec(`CREATE TABLE IF NOT EXISTS tactics_attempts (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  puzzle_id TEXT NOT NULL,
  solved INTEGER NOT NULL CHECK(solved IN (0, 1)),
  rating_before REAL NOT NULL,
  rating_after REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, puzzle_id)
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_tactics_attempts_user ON tactics_attempts(user_id, created_at DESC)`);
// The puzzle of the day (Home card): the calendar day an attempt was the
// daily puzzle on. Days in a row with one make the streak.
ensureColumn('tactics_attempts', 'daily_on', 'TEXT');
// The first explicitly supplied study timezone is retained across travel.
// Assignment and completion are separate from the immutable first-rated try.
db.exec(`CREATE TABLE IF NOT EXISTS tactics_study_calendar (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  timezone TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tactics_daily_assignments (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  timezone TEXT NOT NULL,
  cutoff_utc TEXT NOT NULL,
  selection_rating REAL NOT NULL,
  eligible_count INTEGER NOT NULL,
  puzzle_json TEXT,
  assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(user_id,day)
);
CREATE TABLE IF NOT EXISTS tactics_daily_completions (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  puzzle_id TEXT NOT NULL,
  solved INTEGER NOT NULL CHECK(solved IN (0,1)),
  verification TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  completed_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(user_id,day),
  FOREIGN KEY(user_id,day) REFERENCES tactics_daily_assignments(user_id,day) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS tactics_practice_receipts (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  puzzle_id TEXT NOT NULL,
  day TEXT,
  solved INTEGER NOT NULL CHECK(solved IN (0,1)),
  played_line_json TEXT,
  verification TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(user_id,operation_id)
);`);
ensureColumn('tactics_study_calendar','revision','INTEGER NOT NULL DEFAULT 0');
ensureColumn('tactics_study_calendar','recall_enabled','INTEGER NOT NULL DEFAULT 0 CHECK(recall_enabled IN (0,1))');
ensureColumn('puzzle_attempts','recall_stage','INTEGER');
ensureColumn('puzzle_attempts','recall_line_json','TEXT');
ensureColumn('personal_practice_events','recall_stage','INTEGER');
ensureColumn('personal_practice_events','expected_line_json','TEXT');
ensureColumn('personal_practice_events','evidence_digest','TEXT');
ensureColumn('personal_practice_events','study_calendar_revision','INTEGER');
// Version 4 records the first reported failure context, never infers it for older rows.
ensureColumn('personal_practice_events','first_failure_kind',"TEXT CHECK(first_failure_kind IN ('move','hint','reveal'))");
ensureColumn('personal_practice_events','first_failure_json','TEXT');
db.exec(`CREATE TABLE IF NOT EXISTS study_timezone_transitions (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  previous_day TEXT NOT NULL,
  first_day TEXT NOT NULL,
  timezone TEXT NOT NULL,
  effective_at TEXT NOT NULL,
  PRIMARY KEY(user_id,revision)
);
CREATE TABLE IF NOT EXISTS study_calendar_receipts (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  PRIMARY KEY(user_id,operation_id)
);`);
db.exec(`CREATE TABLE IF NOT EXISTS tactics_recall (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  puzzle_id TEXT NOT NULL,
  catalog_digest TEXT NOT NULL,
  solved INTEGER NOT NULL CHECK(solved IN (0,1)),
  recall_stage INTEGER NOT NULL CHECK(recall_stage BETWEEN 0 AND 5),
  last_day TEXT NOT NULL,
  due_on TEXT NOT NULL,
  PRIMARY KEY(user_id,puzzle_id)
);
CREATE INDEX IF NOT EXISTS idx_tactics_recall_due ON tactics_recall(user_id,due_on,puzzle_id);
CREATE TABLE IF NOT EXISTS opening_practice_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  card_id INTEGER NOT NULL,
  card_revision INTEGER NOT NULL,
  position TEXT NOT NULL,
  expected_uci TEXT NOT NULL,
  attempted_uci TEXT,
  study_day TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK(verdict IN ('first_miss','independent_recall','assisted_recall','miss','reveal')),
  operation_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id,operation_id)
);
CREATE INDEX IF NOT EXISTS idx_opening_practice_card ON opening_practice_events(user_id,card_id,card_revision,study_day);
`);
ensureColumn('opening_practice_events','incarnation','TEXT');
ensureColumn('opening_practice_events','counted','INTEGER NOT NULL DEFAULT 0');
ensureColumn('opening_practice_events','due_on','TEXT');
ensureColumn('opening_practice_events','recall_stage','INTEGER');
ensureColumn('opening_practice_events','study_calendar_revision','INTEGER');
db.exec(`CREATE INDEX IF NOT EXISTS idx_opening_first_miss ON opening_practice_events(user_id,card_id,incarnation,study_day) WHERE verdict='first_miss'`);
ensureColumn('tactics_practice_receipts','recall_day','TEXT');
ensureColumn('tactics_practice_receipts','recall_counted','INTEGER');
ensureColumn('tactics_practice_receipts','recall_stage','INTEGER');
ensureColumn('tactics_practice_receipts','study_calendar_revision','INTEGER');
db.exec(`CREATE TABLE IF NOT EXISTS tactics_ratings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  rating REAL NOT NULL,
  rd REAL NOT NULL,
  best REAL NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);

// v7.0.0 — Improvement Plan goals. Each goal is a one-week target with a kind
// (puzzles_solve / opening_play / review_games / accuracy / win_streak), a
// numeric target, and free-form metadata. Progress is computed live from
// per-kind queries rather than being incremented here.
db.exec(`CREATE TABLE IF NOT EXISTS goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  target INTEGER NOT NULL,
  metadata TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','completed','expired')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completes_at TEXT NOT NULL,
  completed_at TEXT
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_goals_user_status ON goals(user_id, status)`);
db.exec(`CREATE TABLE IF NOT EXISTS plan_regeneration_receipts (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  goal_ids_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(user_id, operation_id)
)`);

db.exec(`CREATE TABLE IF NOT EXISTS plan_focus_receipts (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  offer_hash TEXT NOT NULL,
  goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  PRIMARY KEY(user_id,operation_id)
)`);

// v7.0.0 — Achievement unlocks (one row per user × achievement). Progress is
// computed live; this table is just the unlock latch + timestamp.
db.exec(`CREATE TABLE IF NOT EXISTS achievements_unlocked (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  achievement_id TEXT NOT NULL,
  unlocked_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, achievement_id)
)`);

// v7.7.0 — self-service signup + email (verification / password reset).
// `email` is nullable: admin-created and pre-7.7.0 accounts may have none.
// `email_verified` defaults to 1 so every existing account (and any account
// without an email, which has nothing to verify) is treated as verified —
// turning on "require email verification" must never lock out accounts that
// predate the feature. Self-signups that supply an email are inserted with 0.
ensureColumn('users', 'email', `TEXT`);
ensureColumn('users', 'email_verified', `INTEGER NOT NULL DEFAULT 1`);
// Case-insensitive uniqueness for emails that are present. Partial index so the
// many NULLs (admin-created accounts) don't collide with each other.
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email
         ON users(lower(email)) WHERE email IS NOT NULL`);

// Single-use, hashed, expiring tokens for email verification and password
// reset. We store only sha256(token) — a stolen DB never yields a live link.
// kind ∈ ('verify','reset'). used_at latches single-use; expired/used rows are
// swept on startup below.
db.exec(`CREATE TABLE IF NOT EXISTS auth_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('verify','reset')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_auth_tokens_user ON auth_tokens(user_id, kind)`);
// Drop tokens that are spent or long expired so the table can't grow unbounded.
db.prepare(`DELETE FROM auth_tokens WHERE used_at IS NOT NULL OR datetime(expires_at) < datetime('now')`).run();

// v7.15 — invite-only signup (#26). Unlike auth_tokens the code is stored as
// is, not hashed: the admin has to be able to copy the link again later, and a
// code only ever opens an ordinary account. Dates are ISO 8601 strings written
// by the server. `language` has no CHECK on purpose — every new language would
// otherwise need a table rebuild on existing installs.
db.exec(`CREATE TABLE IF NOT EXISTS invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  note TEXT,
  max_uses INTEGER,
  uses INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  language TEXT,
  audience TEXT CHECK(audience IN ('kid','beginner','intermediate','advanced')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT
)`);
// Which invite an account came from. Deleting the invite keeps the account.
ensureColumn('users', 'invite_id', 'INTEGER REFERENCES invites(id) ON DELETE SET NULL');

// v7.14.0 — a bot game in progress, so closing the tab (or a phone putting the
// browser to sleep) doesn't destroy it. Deliberately NOT a `games` row: rows in
// `games` are finished games and feed the game list, Insights, ratings and the
// analysis pipeline, none of which should see a half-played position. One row
// per user, because you can only be in one bot game at a time; starting a new
// one replaces it. Deleted the moment the game ends and lands in `games`.
db.exec(`CREATE TABLE IF NOT EXISTS live_bot_games (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  difficulty TEXT NOT NULL,
  user_color TEXT NOT NULL CHECK(user_color IN ('white','black')),
  time_control TEXT NOT NULL,
  pgn TEXT NOT NULL,
  white_time_ms INTEGER,
  black_time_ms INTEGER,
  last_move_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
// Nullable for pre-existing snapshots; adopt an identity on explicit resume.
ensureColumn('live_bot_games', 'game_uid', 'TEXT');
ensureColumn('live_bot_games', 'controller_token', 'TEXT');
ensureColumn('live_bot_games', 'state_revision', 'INTEGER NOT NULL DEFAULT 0');

// An abandoned game is worth keeping for a while — you may well come back to it
// tomorrow — but not forever. A fortnight is long enough to be generous and
// short enough that the table stays small.
db.prepare(`DELETE FROM live_bot_games WHERE datetime(updated_at) < datetime('now','-14 days')`).run();

// SSO (OpenID Connect). One row per identity at the identity provider,
// keyed by (issuer, subject) as the spec says: `sub` is the only claim that is
// stable for a user, unlike usernames and emails. The unique index allows at
// most one identity per Patzer account per provider, which is what turns a
// second, different identity matching the same account into a conflict.
db.exec(`CREATE TABLE IF NOT EXISTS oidc_identities (
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT,
  PRIMARY KEY (issuer, subject)
)`);
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_oidc_identities_user ON oidc_identities(user_id, issuer)`);
// The ID token a session was opened with, kept so logout can hand it to the
// provider's end-session endpoint as id_token_hint. NULL for password logins.
ensureColumn('sessions', 'oidc_id_token', 'TEXT');
// How the account came to be: 'password' (setup wizard, sign-up, admin
// console) or 'sso' (created by a single sign-on login). Shown in Admin → Users.
ensureColumn('users', 'created_via', "TEXT NOT NULL DEFAULT 'password'");

// Automatic review. When a game finishes, ws/play.ts calls kickAutoReview()
// (see autoReview.ts), which writes the AI Game Review prose for every game
// that has an analysis row but no cached review yet. No dedicated column is
// needed: `analyses.prose_json` is the cache and its absence is the work queue.

// Open signup defaults ON — the operator explicitly wants family members to
// self-register. Admins can flip it off from the Admin → System console. Seeded
// only when absent so a deliberate later 'off' survives restarts.
if (getSetting('allow_signup') === null) setSetting('allow_signup', '1');

// Performance indexes for common lookups (PvP external_id, session revocation,
// source-filtered game library, head-to-head player stats).
db.exec(`CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_games_external_id ON games(external_id)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_games_user_source_end ON games(user_id, source, end_time DESC)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_games_user_opponent ON games(user_id, opponent_user_id)`);
// Stable newest-first traversal must not sort full analysis payloads when
// imported games share an end timestamp. Keep the legacy index available
// for old installations; this additive index also preserves NULL ordering.
db.exec(`CREATE INDEX IF NOT EXISTS idx_games_owner_end_id ON games(user_id, end_time DESC, id DESC)`);

export function pruneStaleRows(): void {
  try {
    reconcileGoals(db);
    db.prepare(`DELETE FROM sessions WHERE datetime(expires_at) < datetime('now')`).run();
    db.prepare(`DELETE FROM auth_tokens WHERE used_at IS NOT NULL OR datetime(expires_at) < datetime('now')`).run();
    db.prepare(`DELETE FROM live_bot_games WHERE datetime(updated_at) < datetime('now','-14 days')`).run();
    db.prepare(`UPDATE challenges SET status = 'expired'
                WHERE status = 'pending' AND datetime(created_at) < datetime('now','-15 minutes')`).run();
  } catch {
    // Non-fatal on shutdown or closed DB in tests.
  }
}

export const schemaRevision = recordSchemaReady(db);
pruneStaleRows();
setInterval(pruneStaleRows, 6 * 60 * 60_000).unref();

export function getSetting(key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setSetting(key: string, value: string): void {
  db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value);
}

export function userCount(): number {
  const row = db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number };
  return row.c;
}
