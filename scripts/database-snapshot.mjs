#!/usr/bin/env node
/** Offline restore staging and online SQLite backup. Never replaces a file. */
import Database from 'better-sqlite3';
import { chmodSync, closeSync, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const exists = path => {
  try { lstatSync(path); return true; }
  catch (e) { if (e.code === 'ENOENT') return false; throw e; }
};
function assertUnused(path) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (exists(path + suffix)) throw Error('destination_exists');
  }
}
function syncPath(path) {
  const fd = openSync(path, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function tableExists(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}
function verify(db) {
  for (const table of ['users','profiles','games','analyses','sessions']) {
    if (!tableExists(db, table)) throw Error('not_patzer_database');
  }
  if (db.pragma('integrity_check', { simple: true }) !== 'ok') throw Error('integrity_check_failed');
  // Fail rather than silently repair legacy orphaned records. No values are
  // returned to the operator log, including rows containing private data.
  if (db.prepare('SELECT 1 FROM pragma_foreign_key_check LIMIT 1').get()) throw Error('foreign_key_check_failed');
}

/** Creates a verified standalone SQLite file at a previously unused path.
 * The source may have an active writer: the SQLite backup API reads a
 * consistent committed snapshot (including WAL), not a raw file copy.
 * Restore is always into a new path, never over a running installation.
 */
export async function databaseSnapshot(mode, sourcePath, destinationPath) {
  if (!['backup','restore'].includes(mode) || !isAbsolute(sourcePath) || !isAbsolute(destinationPath)) throw Error('invalid_arguments');
  const destination = resolve(destinationPath);
  assertUnused(destination);
  const staging = mkdtempSync(join(dirname(destination), '.patzer-snapshot-'));
  const staged = join(staging, 'snapshot.db');
  let source, copy;
  try {
    source = new Database(sourcePath, { readonly: true, fileMustExist: true, timeout: 5000 });
    await source.backup(staged);
    source.close(); source = undefined;
    chmodSync(staged, 0o600);
    copy = new Database(staged, { fileMustExist: true, timeout: 5000 });
    copy.pragma('foreign_keys = ON');
    // A portable published file must not depend on private staging sidecars.
    if (copy.pragma('journal_mode = DELETE', { simple: true }) !== 'delete') throw Error('snapshot_journal_mode_failed');
    verify(copy);
    let revokedSessions = 0;
    if (mode === 'restore') {
      copy.transaction(() => {
        for (const table of ['mcp_read_grants','mcp_import_grants','auth_tokens']) {
          if (tableExists(copy, table)) copy.prepare(`DELETE FROM ${table}`).run();
        }
        revokedSessions = copy.prepare('DELETE FROM sessions').run().changes;
        // Existing account/invite attribution stays intact. Historical
        // invitation credentials must not become usable again on restore.
        if (tableExists(copy, 'invites')) copy.prepare("UPDATE invites SET revoked_at=datetime('now') WHERE revoked_at IS NULL").run();
      }).immediate();
      verify(copy);
    }
    copy.close(); copy = undefined;
    syncPath(staged);
    // Atomic no-clobber publication within the destination filesystem.
    // Interruptions before this leave no destination, only private staging.
    assertUnused(destination);
    linkSync(staged, destination);
    syncPath(dirname(destination));
    return { mode, verified: true, revoked_sessions: revokedSessions };
  } finally {
    copy?.close(); source?.close();
    rmSync(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [mode, ...args] = process.argv.slice(2);
  const source = args.find(a => a.startsWith('--source='))?.slice(9);
  const destination = args.find(a => a.startsWith('--destination='))?.slice(14);
  if (args.length !== 2 || !source || !destination || !['backup','restore'].includes(mode)) {
    console.error('Usage: node scripts/database-snapshot.mjs backup|restore --source=/absolute/source.db --destination=/absolute/new.db');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(await databaseSnapshot(mode, source, destination))); }
    catch { console.error('Snapshot failed; no existing destination was overwritten. Check paths, free disk space, permissions and database integrity.'); process.exitCode = 1; }
  }
}
