import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PersonalSummaryCache, evidenceDigest, materializePersonalSummaryBatch, registerPersonalSummaryDatabase } from '../src/chess/personalAnalysisSummary.js';
import { USER_ANALYSIS_COLUMNS, type UserAnalysisRow } from '../src/chess/currentUserAnalysis.js';
import { loadAnalysisGameSource, persistAnalysisSnapshotIfFresh } from '../src/chess/analysisSource.js';
import { SCORING_VERSION } from '../src/chess/classifier.js';
import { fixtureAnalysis, saveFixtureAnalysis } from './fixtures/admittedAnalysis.js';

const scratch=mkdtempSync(join(tmpdir(),'patzer-summary-cache-'));
process.env.DB_PATH=join(scratch,'test.db');
let db:typeof import('../src/db.js')['db'];
let writer:Database.Database;
let route:typeof import('../src/routes/insightsV2.js')['default'];
let cookie:string;
beforeAll(async()=>{
  ({db}=await import('../src/db.js'));
  route=(await import('../src/routes/insightsV2.js')).default;
  const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
  db.exec("INSERT INTO users(id,username,password_hash,role) VALUES(1,'owner','x','user'),(2,'other','x','user'); INSERT INTO profiles(user_id,display_name) VALUES(1,'Owner'),(2,'Other');");
  db.prepare("INSERT INTO games(id,user_id,source,pgn,user_color,result,end_time,time_class,eco,opening_name) VALUES(?,?,'imported','1. e4 e5 *','white','win','2026-11-01','rapid','C20','King Pawn')").run(1,1);
  db.prepare("INSERT INTO games(id,user_id,source,pgn,user_color,result,end_time,time_class,eco,opening_name) VALUES(?,?,'imported','1. e4 e5 *','white','win','2026-11-01','rapid','C20','King Pawn')").run(2,2);
  saveFixtureAnalysis(db,1);saveFixtureAnalysis(db,2);
  cookie=SESSION_COOKIE_NAME+'='+encodeURIComponent(createSession(1));
  writer=new Database(process.env.DB_PATH!);
});
afterAll(()=>{writer?.close();db?.close();rmSync(scratch,{recursive:true,force:true});});
const read=(id=1)=>db.prepare(`SELECT ${USER_ANALYSIS_COLUMNS} FROM games g JOIN analyses a ON a.game_id=g.id WHERE g.id=?`).get(id) as UserAnalysisRow;
const insights=async()=>{
  const response=await route.request('/',{headers:{Cookie:cookie}});
  expect(response.status).toBe(200);
  return response.json();
};
describe('exact compact personal evidence cache',()=>{
  it('uses exact row identity and bounds retention including rejected entries',()=>{
    const cache=new PersonalSummaryCache(1);
    const one=read();
    const value=cache.get(one)!;
    expect(value.accuracy).toBe(100);
    expect(cache.get({...one})).toBe(value);
    expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(value.quality)).toBe(true);
    expect(Object.isFrozen(value.phaseQuality.opening)).toBe(true);
    const other=cache.get(read(2));
    expect(other).not.toBe(value);
    expect(cache.size).toBe(1);
    expect(cache.get(one)).not.toBe(value);
    expect(cache.get({...one,moves_json:'[]'})).toBeNull();
    expect(cache.size).toBe(1);
    expect(cache.get(one)?.accuracy).toBe(100);
  });
  it('does not conflate nullable evidence, nonfinite numbers, ownership or arbitrary object input',()=>{
    const one=read();
    const nullRow={...one,estimated_elo_white:null};
    const infinite={...nullRow,estimated_elo_white:Infinity};
    expect(evidenceDigest(nullRow)).not.toBe(evidenceDigest(infinite));
    expect(evidenceDigest(one)).not.toBe(evidenceDigest({...one,evidence_owner_id:2}));
    expect(evidenceDigest({...one,moves_json:Buffer.from(one.moves_json) as unknown as string})).toBeNull();
    const cache=new PersonalSummaryCache(2);
    expect(cache.get(nullRow)).not.toBeNull();
    expect(cache.get(infinite)).toBeNull();
  });
  it('binds SQLite text bytes even when distinct invalid UTF-8 decodes identically',()=>{
    saveFixtureAnalysis(db,1);
    const load=()=>read();
    const before=load();
    try{
      // SQLite permits invalid bytes in TEXT. Both byte sequences are decoded
      // by the JS driver into the same replacement character.
      writer.exec("UPDATE analyses SET opening_name=CAST(X'80' AS TEXT) WHERE game_id=1");
      const a=load();
      writer.exec("UPDATE analyses SET opening_name=CAST(X'81' AS TEXT) WHERE game_id=1");
      const b=load();
      expect(a.opening_name).toBe(b.opening_name);
      // Control the epoch solely in the digest fixture to isolate byte identity.
      const sameStamp={...b,current_analysis_epoch:a.current_analysis_epoch};
      expect(evidenceDigest(a,true)).not.toBeNull();
      expect(evidenceDigest(sameStamp,true)).not.toBeNull();
      expect(evidenceDigest(a,true)).not.toBe(evidenceDigest(sameStamp,true));
      expect(evidenceDigest(a,true)).not.toBe(evidenceDigest({...a,evidence_bytes_opening_name:Buffer.from(a.opening_name!)} as UserAnalysisRow,true));
      expect(evidenceDigest(before,true)).not.toBe(evidenceDigest(a,true));
    }finally{saveFixtureAnalysis(db,1);}
  });
  it('rejects signed and in-memory reuse across exact-byte ABA even with the same generation',async()=>{
    saveFixtureAnalysis(db,1);
    const original=read(), cache=new PersonalSummaryCache(2);
    const first=cache.get(original,db);
    const admission=await import('../src/chess/currentUserAnalysis.js');
    const spy=vi.spyOn(admission,'admitUserAnalysis');
    try {
      writer.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=1").run();
      writer.prepare('UPDATE analyses SET moves_json=? WHERE game_id=1').run(original.moves_json);
      const current=read();
      expect(current.analysis_generation).toBe(original.analysis_generation);
      expect(current.current_analysis_epoch).toBeGreaterThan(original.current_analysis_epoch);
      expect(evidenceDigest(current)).not.toBe(evidenceDigest(original));
      expect(cache.get(current,db)).not.toBe(first);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {spy.mockRestore();saveFixtureAnalysis(db,1);}
  });
  it('rejects an impossible epoch across fresh and warm summary admission',async()=>{
    saveFixtureAnalysis(db,1);
    const row=read(),cache=new PersonalSummaryCache(4);
    const oldEpoch=row.current_analysis_epoch;
    expect(cache.get(row,db)?.accuracy).toBe(100);
    try{
      writer.prepare('UPDATE games SET analysis_epoch=0 WHERE id=1').run();
      const broken=read();
      expect(cache.get(broken,db)).toBeNull();
      expect(new PersonalSummaryCache(1).get(broken,db)).toBeNull();
      expect(await insights()).toMatchObject({games_analyzed:0});
    }finally{writer.prepare('UPDATE games SET analysis_epoch=? WHERE id=1').run(oldEpoch);}
  });
  it('fences analysis commits across an owner transfer and ownership ABA',()=>{
    const snapshot=loadAnalysisGameSource(db,1)!;
    const result=fixtureAnalysis(snapshot.pgn);
    const revision=snapshot.source_revision;
    writer.prepare('UPDATE games SET user_id=2 WHERE id=1').run();
    expect(loadAnalysisGameSource(db,1)).toMatchObject({user_id:2,source_revision:revision+1});
    expect(persistAnalysisSnapshotIfFresh(db,1,result,snapshot,SCORING_VERSION).status).toBe('stale');
    writer.prepare('UPDATE games SET user_id=1 WHERE id=1').run();
    expect(loadAnalysisGameSource(db,1)).toMatchObject({user_id:1,source_revision:revision+2});
    expect(persistAnalysisSnapshotIfFresh(db,1,result,snapshot,SCORING_VERSION).status).toBe('stale');
    expect(new PersonalSummaryCache(1).get(read())).toBeNull();
    saveFixtureAnalysis(db,1);
    expect(new PersonalSummaryCache(1).get(read())?.accuracy).toBe(100);
  });
  it('rejects stale analysis after source kind ABA and game ID reincarnation',()=>{
    const insert=db.prepare("INSERT INTO games(id,user_id,source,pgn,user_color,result) VALUES(?,1,'imported','1. e4 e5 *','white','win')");
    insert.run(10);insert.run(11);
    try{
      const kind=loadAnalysisGameSource(db,10)!;
      const incarnation=loadAnalysisGameSource(db,11)!;
      writer.exec("UPDATE games SET source='chesscom' WHERE id=10; UPDATE games SET source='imported' WHERE id=10; DELETE FROM games WHERE id=11");
      insert.run(11);
      expect(persistAnalysisSnapshotIfFresh(db,10,fixtureAnalysis(kind.pgn),kind,SCORING_VERSION).status).toBe('stale');
      expect(persistAnalysisSnapshotIfFresh(db,11,fixtureAnalysis(incarnation.pgn),incarnation,SCORING_VERSION).status).toBe('stale');
      saveFixtureAnalysis(db,10);saveFixtureAnalysis(db,11);
      expect(new PersonalSummaryCache(2).get(read(10),db)?.accuracy).toBe(100);
      expect(new PersonalSummaryCache(2).get(read(11),db)?.accuracy).toBe(100);
    }finally{db.exec('DELETE FROM games WHERE id IN (10,11)');}
  });
  it('fences concurrent newer generation, same-stamp mutation ABA and delete/reinsert',()=>{
    const original=loadAnalysisGameSource(db,1)!;
    const result=fixtureAnalysis(original.pgn);
    const same=loadAnalysisGameSource(writer,1)!;
    const first=persistAnalysisSnapshotIfFresh(writer,1,result,same,SCORING_VERSION);
    expect(first.status).toBe('saved');
    expect(persistAnalysisSnapshotIfFresh(db,1,result,original,SCORING_VERSION).status).toBe('stale');
    const fresh=loadAnalysisGameSource(db,1)!;
    const moves=read().moves_json;
    writer.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=1").run();
    writer.prepare('UPDATE analyses SET moves_json=? WHERE game_id=1').run(moves);
    expect(persistAnalysisSnapshotIfFresh(db,1,result,fresh,SCORING_VERSION).status).toBe('stale');
    const previous=read().analysis_generation!;
    const preDelete=loadAnalysisGameSource(db,1)!;
    writer.prepare('DELETE FROM analyses WHERE game_id=1').run();
    saveFixtureAnalysis(db,1);
    expect(read().analysis_generation!).toBeGreaterThan(previous);
    expect(persistAnalysisSnapshotIfFresh(db,1,result,preDelete,SCORING_VERSION).status).toBe('stale');
  });
  it('reuses authenticated materialization on a cold cache, rejects forged payload/signature and safely backfills',async()=>{
    saveFixtureAnalysis(db,1);
    const row=read(),digest=evidenceDigest(row)!;
    const persisted=db.prepare('SELECT * FROM analysis_personal_summaries WHERE game_id=1').get() as {evidence_digest:string;summary_json:string;signature:string};
    expect(persisted.evidence_digest).toBe(digest);
    const admission=await import('../src/chess/currentUserAnalysis.js');
    const spy=vi.spyOn(admission,'admitUserAnalysis');
    try {
      expect(new PersonalSummaryCache(1).get(row,db)?.accuracy).toBe(100);
      expect(spy).not.toHaveBeenCalled();
      writer.prepare('UPDATE analysis_personal_summaries SET summary_json=? WHERE game_id=1').run(JSON.stringify({...JSON.parse(persisted.summary_json),accuracy:17}));
      expect(new PersonalSummaryCache(1).get(row,db)?.accuracy).toBe(100);
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockClear();
      writer.prepare('UPDATE analysis_personal_summaries SET summary_json=?,signature=? WHERE game_id=1').run(persisted.summary_json,persisted.signature);
      writer.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=1").run();
      expect(new PersonalSummaryCache(1).get(read(),db)).toBeNull();
      expect(spy).toHaveBeenCalledTimes(1);
      writer.prepare('UPDATE analyses SET moves_json=? WHERE game_id=1').run(row.moves_json);
      writer.prepare('DELETE FROM analysis_personal_summaries WHERE game_id=1').run();
      expect(materializePersonalSummaryBatch(db,0,1)).toMatchObject({written:1,last_id:1});
      spy.mockClear();
      expect(new PersonalSummaryCache(1).get(read(),db)?.accuracy).toBe(100);
      expect(spy).not.toHaveBeenCalled();
      registerPersonalSummaryDatabase(db,'different-installation-key-test');
      expect(new PersonalSummaryCache(1).get(read(),db)?.accuracy).toBe(100);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
      registerPersonalSummaryDatabase(db,(await import('../src/config.js')).config.sessionSecret);
    }
  });
  it('projects both sides on the actual library route from signed admission, with corruption and legacy-domain fallback',async()=>{
    const library=(await import('../src/routes/games.js')).default;
    db.prepare("INSERT INTO games(id,user_id,source,pgn,user_color,result,end_time) VALUES(3,1,'imported','1. e4 e5 *',NULL,'unknown','2026-12-01')").run();
    saveFixtureAnalysis(db,3,{book:[1]});
    const row=read(3);
    const saved=db.prepare('SELECT * FROM analysis_personal_summaries WHERE game_id=3').get() as {summary_json:string;signature:string;evidence_digest:string};
    const admission=await import('../src/chess/currentUserAnalysis.js');
    const spy=vi.spyOn(admission,'admitUserAnalysis');
    const page=async()=>{
      const response=await library.request('/?limit=1',{headers:{Cookie:cookie}});
      expect(response.status).toBe(200);
      const body=await response.json() as {games:unknown[]};
      return body.games[0];
    };
    try {
      expect(await page()).toMatchObject({id:3,analyzed:1,accuracy_white:null,accuracy_black:100,performance_white:null});
      expect(spy).not.toHaveBeenCalled();
      writer.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=3").run();
      expect(await page()).toMatchObject({id:3,analyzed:0,analysis_candidate:1,accuracy_white:null,accuracy_black:null});
      expect(spy).toHaveBeenCalledTimes(1);
      writer.prepare('UPDATE analyses SET moves_json=? WHERE game_id=3').run(row.moves_json);
      const oldJson=JSON.stringify({...JSON.parse(saved.summary_json),library:undefined});
      const secret=(await import('../src/config.js')).config.sessionSecret;
      const oldSignature=createHmac('sha256',secret).update(JSON.stringify(['patzer-personal-evidence-v2',SCORING_VERSION,saved.evidence_digest,oldJson])).digest('hex');
      writer.prepare('UPDATE analysis_personal_summaries SET summary_json=?,signature=? WHERE game_id=3').run(oldJson,oldSignature);
      spy.mockClear();
      expect(await page()).toMatchObject({id:3,analyzed:1,accuracy_white:null,accuracy_black:100});
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {spy.mockRestore();db.prepare('DELETE FROM games WHERE id=3').run();}
  });
  it('revalidates cross-connection payload changes and refreshes non-evidence metadata',async()=>{
    expect(await insights()).toMatchObject({games_analyzed:1,time_class_stats:{rapid:{accuracy_games:1,avg_accuracy:100}}});
    writer.prepare("UPDATE games SET time_class='blitz',eco='B00' WHERE id=1").run();
    expect(await insights()).toMatchObject({games_analyzed:1,time_class_stats:{blitz:{accuracy_games:1,avg_accuracy:100}},opening_repertoire:[{eco:'B00'}]});
    const row=read();
    writer.prepare("UPDATE analyses SET phase_split_json='{' WHERE game_id=1").run();
    expect(await insights()).toMatchObject({games_analyzed:0,time_class_stats:{blitz:{accuracy_games:0,avg_accuracy:null}}});
    writer.prepare('UPDATE analyses SET phase_split_json=? WHERE game_id=1').run(row.phase_split_json);
    expect(await insights()).toMatchObject({games_analyzed:1});
    writer.prepare("UPDATE analyses SET engine_provenance_json='null' WHERE game_id=1").run();
    expect(await insights()).toMatchObject({games_analyzed:0});
    writer.prepare('UPDATE analyses SET engine_provenance_json=NULL WHERE game_id=1').run();
    expect(await insights()).toMatchObject({games_analyzed:1});
    writer.prepare('DELETE FROM games WHERE id=1').run();
    expect(await insights()).toMatchObject({games_total:0,games_analyzed:0});
  });
});
