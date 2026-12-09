import type Database from 'better-sqlite3';

// Revision 1 marks the complete additive startup migration baseline, not the
// historical number of individual ensureColumn calls. Future releases must
// advance this only after their migrations and structural checks succeed.
export const SCHEMA_REVISION = 1;

export function assertSupportedSchema(db: Database.Database): void {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='patzer_schema_migrations'").get()) return;
  const rows = db.prepare('SELECT revision FROM patzer_schema_migrations ORDER BY revision').all() as {revision:number}[];
  if (rows.some(r => !Number.isSafeInteger(r.revision) || r.revision < 1 || r.revision > SCHEMA_REVISION)) {
    throw new Error('Unsupported Patzer database schema revision; use a compatible release.');
  }
}

const columns = {
  games: ['id','user_id','source_revision','analysis_epoch','notes_revision'],
  analyses: ['game_id','source_hash','source_revision','analysis_generation','scoring_version'],
  sessions: ['last_active_at'],
  profiles: ['mcp_import_link_revision'],
  requested_analysis_jobs: ['operation_id','owner_id','account_created_at','progress_done','progress_total'],
};
const objects = {
  table: ['history_import_jobs','finished_analysis_jobs','auto_analysis_jobs','requested_analysis_jobs','plan_focus_receipts','personal_practice_events','learn_save_receipts','tactics_daily_assignments','study_calendar_receipts','opening_practice_events'],
  trigger: ['trg_games_source_revision','trg_games_notes_revision','trg_games_identity_delete','trg_games_identity_insert','trg_games_owner_revision','trg_analysis_epoch_insert','trg_analysis_epoch_update','trg_analysis_epoch_delete','trg_profiles_mcp_import_link_revision'],
  index: ['idx_games_user_source_end','idx_games_owner_end_id','idx_opening_receipts_recent','history_import_ready','finished_analysis_ready','auto_analysis_jobs_owner','requested_analysis_pending','requested_analysis_incarnation_game'],
};

export function recordSchemaReady(db: Database.Database): number {
  return db.transaction(() => {
    assertSupportedSchema(db);
    if (db.pragma('foreign_keys', {simple:true}) !== 1) throw Error('Patzer schema is not ready: foreign keys disabled.');
    for (const [table, required] of Object.entries(columns)) {
      const actual = new Set((db.pragma(`table_info(${table})`) as {name:string}[]).map(c => c.name));
      if (required.some(column => !actual.has(column))) throw Error(`Patzer schema is not ready: ${table} columns missing.`);
    }
    const has = db.prepare('SELECT 1 FROM sqlite_master WHERE type=? AND name=?');
    for (const [type,names] of Object.entries(objects)) {
      for (const name of names) if (!has.get(type,name)) throw Error(`Patzer schema is not ready: ${type} ${name} missing.`);
    }
    db.exec(`CREATE TABLE IF NOT EXISTS patzer_schema_migrations (revision INTEGER PRIMARY KEY, completed_at TEXT NOT NULL DEFAULT (datetime('now')))`);
    db.prepare('INSERT OR IGNORE INTO patzer_schema_migrations(revision) VALUES (?)').run(SCHEMA_REVISION);
    return SCHEMA_REVISION;
  }).immediate();
}
