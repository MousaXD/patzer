import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {operationalReadiness} from '../src/operationalReadiness.js';
import {installRequestedAnalysisJobs} from '../src/chess/requestedAnalysisJobs.js';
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
  it('observes readiness without writes or an engine spawn',()=>{
    const before=db.prepare('SELECT total_changes() n').get();
    expect(operationalReadiness(db,schemaRevision,()=>true)).toEqual({ok:true,database:true,local_engine_executable:true,schema_revision:1});
    expect(operationalReadiness(db,schemaRevision,()=>false)).toMatchObject({ok:false,database:true,local_engine_executable:false});
    db.pragma('query_only=ON');
    try{expect(operationalReadiness(db,schemaRevision,()=>true)).toMatchObject({ok:false,database:false});}
    finally{db.pragma('query_only=OFF');}
    expect(db.prepare('SELECT total_changes() n').get()).toEqual(before);
  });
  it('adds progress fields to legacy explicit intents without changing their authority',()=>{
    const old=new Database(':memory:');
    try{
      old.exec(`CREATE TABLE requested_analysis_jobs(operation_id TEXT PRIMARY KEY,game_id INTEGER,owner_id INTEGER,account_created_at TEXT,source_revision INTEGER,analysis_epoch INTEGER,scoring_version INTEGER,state TEXT,requested_at INTEGER,completed_epoch INTEGER);
      INSERT INTO requested_analysis_jobs VALUES('fixture',5,7,'old-account',4,6,10,'pending',123,NULL);`);
      const before=old.prepare('SELECT * FROM requested_analysis_jobs').get();
      installRequestedAnalysisJobs(old);installRequestedAnalysisJobs(old);
      expect(old.prepare('SELECT * FROM requested_analysis_jobs').get()).toEqual({...before as object,progress_done:0,progress_total:null});
    }finally{old.close();}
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
