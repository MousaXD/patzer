import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { assertSupportedSchema, recordSchemaReady, SCHEMA_REVISION } from '../src/schemaReadiness.js';
const dir = mkdtempSync(join(tmpdir(),'patzer-schema-ready-'));
process.env.DB_PATH = join(dir,'ready.db');
const {db,schemaRevision} = await import('../src/db.js');
afterAll(() => {db.close(); rmSync(dir,{recursive:true,force:true});});
describe('schema readiness',()=>{
  it('records one verified startup baseline and idempotently rechecks it',()=>{
    expect(schemaRevision).toBe(SCHEMA_REVISION);
    const rows=()=>db.prepare('SELECT * FROM patzer_schema_migrations').all();
    const before=rows();
    expect(before).toHaveLength(1);
    expect(recordSchemaReady(db)).toBe(SCHEMA_REVISION);
    expect(rows()).toEqual(before);
  });
  it('does not publish readiness for an incomplete migration',()=>{
    const incomplete=new Database(':memory:');
    try {
      incomplete.pragma('foreign_keys=ON');
      expect(()=>recordSchemaReady(incomplete)).toThrow(/columns missing/);
      expect(incomplete.prepare("SELECT 1 FROM sqlite_master WHERE name='patzer_schema_migrations'").get()).toBeUndefined();
    } finally {incomplete.close();}
  });
  it('rejects a newer schema before performing migration writes',()=>{
    const future=new Database(':memory:');
    try {
      future.exec('CREATE TABLE patzer_schema_migrations(revision INTEGER PRIMARY KEY); INSERT INTO patzer_schema_migrations VALUES (999)');
      expect(()=>assertSupportedSchema(future)).toThrow(/Unsupported Patzer database schema/);
      expect(()=>recordSchemaReady(future)).toThrow(/Unsupported Patzer database schema/);
      expect(future.prepare('SELECT revision FROM patzer_schema_migrations').all()).toEqual([{revision:999}]);
    } finally {future.close();}
  });
});
