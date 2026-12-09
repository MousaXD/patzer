import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { databaseSnapshot } from './database-snapshot.mjs';

test('online WAL backup and new-path restore preserve games and revoke historical authority', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'patzer-snapshot-test-'));
  const original = join(dir, 'original.db'), backup = join(dir, 'backup.db'), restored = join(dir, 'restored.db');
  const db = new Database(original);
  try {
    db.pragma('journal_mode = WAL'); db.pragma('foreign_keys = ON'); db.pragma('wal_autocheckpoint = 0');
    db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT);
      CREATE TABLE profiles(user_id INTEGER PRIMARY KEY REFERENCES users(id),display_name TEXT);
      CREATE TABLE games(id INTEGER PRIMARY KEY,user_id INTEGER REFERENCES users(id),pgn TEXT,notes TEXT);
      CREATE TABLE analyses(game_id INTEGER PRIMARY KEY REFERENCES games(id),moves_json TEXT);
      CREATE TABLE sessions(token TEXT PRIMARY KEY,user_id INTEGER REFERENCES users(id));
      CREATE TABLE mcp_read_grants(id INTEGER PRIMARY KEY,session_token TEXT REFERENCES sessions(token) ON DELETE CASCADE);
      CREATE TABLE mcp_import_grants(id INTEGER PRIMARY KEY,session_token TEXT REFERENCES sessions(token) ON DELETE CASCADE);
      CREATE TABLE auth_tokens(token TEXT PRIMARY KEY,user_id INTEGER REFERENCES users(id));
      CREATE TABLE invites(id INTEGER PRIMARY KEY,revoked_at TEXT);
      INSERT INTO users VALUES(1,'fixture'); INSERT INTO profiles VALUES(1,'Fixture');
      INSERT INTO games VALUES(1,1,'1. e4 *','fixture note'); INSERT INTO analyses VALUES(1,'[]');
      INSERT INTO sessions VALUES('fixture-session',1); INSERT INTO mcp_read_grants VALUES(1,'fixture-session');
      INSERT INTO mcp_import_grants VALUES(1,'fixture-session'); INSERT INTO auth_tokens VALUES('fixture-reset',1);
      INSERT INTO invites VALUES(1,NULL),(2,'2025-01-01');`);
    // Last committed game only exists in WAL while the source connection stays open.
    db.prepare('INSERT INTO games VALUES(?,?,?,?)').run(2,1,'1. d4 *','latest');
    assert.ok(statSync(original+'-wal').size > 0);
    const games = db.prepare('SELECT * FROM games ORDER BY id').all();
    assert.deepEqual(await databaseSnapshot('backup',original,backup),{mode:'backup',verified:true,revoked_sessions:0});
    assert.equal(statSync(backup).mode & 0o777,0o600);
    assert.equal(existsSync(backup+'-wal'),false);
    // A later committed write must not silently be included in the snapshot.
    db.prepare('INSERT INTO games VALUES(?,?,?,?)').run(3,1,'1. c4 *','after backup');
    assert.deepEqual(await databaseSnapshot('restore',backup,restored),{mode:'restore',verified:true,revoked_sessions:1});
    const b = new Database(backup,{readonly:true}), r = new Database(restored,{readonly:true});
    try {
      assert.deepEqual(b.prepare('SELECT * FROM games ORDER BY id').all(),games);
      assert.deepEqual(r.prepare('SELECT * FROM games ORDER BY id').all(),games);
      for (const table of ['users','profiles','analyses']) assert.deepEqual(r.prepare(`SELECT * FROM ${table}`).all(),b.prepare(`SELECT * FROM ${table}`).all());
      for (const table of ['sessions','mcp_read_grants','mcp_import_grants','auth_tokens']) {
        assert.equal(b.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n,1);
        assert.equal(r.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n,0);
        assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n,1);
      }
      assert.equal(r.prepare('SELECT COUNT(*) n FROM invites WHERE revoked_at IS NULL').get().n,0);
      assert.equal(b.prepare('SELECT COUNT(*) n FROM invites WHERE revoked_at IS NULL').get().n,1);
      assert.equal(r.prepare('SELECT revoked_at FROM invites WHERE id=2').get().revoked_at,'2025-01-01');
      assert.equal(r.pragma('quick_check',{simple:true}),'ok');
      assert.deepEqual(r.pragma('foreign_key_check'),[]);
    } finally { b.close(); r.close(); }
    await assert.rejects(databaseSnapshot('restore',backup,original),/destination_exists/);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM games').get().n,3);
    const blocked = join(dir,'blocked.db'); writeFileSync(blocked+'-wal','fixture');
    await assert.rejects(databaseSnapshot('backup',original,blocked),/destination_exists/);
    assert.equal(existsSync(blocked),false);
  } finally { db.close(); rmSync(dir,{recursive:true,force:true}); }
});

test('rejects non-Patzer and dangling foreign-key snapshots before publishing', async () => {
  const dir = mkdtempSync(join(tmpdir(),'patzer-snapshot-invalid-'));
  const source = join(dir,'source.db'), target = join(dir,'target.db');
  const db = new Database(source);
  try {
    db.exec('CREATE TABLE unrelated(x)');
    await assert.rejects(databaseSnapshot('backup',source,target),/not_patzer_database/);
    assert.equal(existsSync(target),false);
    db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY); CREATE TABLE profiles(id INTEGER PRIMARY KEY);
      CREATE TABLE games(id INTEGER PRIMARY KEY,user_id INTEGER REFERENCES users(id));
      CREATE TABLE analyses(id INTEGER PRIMARY KEY); CREATE TABLE sessions(id INTEGER PRIMARY KEY);`);
    db.pragma('foreign_keys = OFF'); db.exec('INSERT INTO games VALUES(1,99)');
    await assert.rejects(databaseSnapshot('backup',source,target),/foreign_key_check_failed/);
    assert.equal(existsSync(target),false);
  } finally { db.close(); rmSync(dir,{recursive:true,force:true}); }
});
