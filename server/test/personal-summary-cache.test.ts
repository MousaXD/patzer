import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PersonalSummaryCache, evidenceDigest } from '../src/chess/personalAnalysisSummary.js';
import { USER_ANALYSIS_COLUMNS, type UserAnalysisRow } from '../src/chess/currentUserAnalysis.js';
import { saveFixtureAnalysis } from './fixtures/admittedAnalysis.js';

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
