import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import Database from 'better-sqlite3';
import {claimAutoAnalysis,renewAutoAnalysis,completeAutoAnalysis,failAutoAnalysis} from '../src/chess/autoAnalysisJobs.js';
import {fixtureAnalysis} from './fixtures/admittedAnalysis.js';

const scratch=mkdtempSync(join(tmpdir(),'patzer-auto-jobs-'));
process.env.DB_PATH=join(scratch,'test.db');
let db:Database.Database,second:Database.Database;
const pgn='1. e4 e5 2. Nf3 Nc6 *';
beforeAll(async()=>{
  db=(await import('../src/db.js')).db;
  second=new Database(process.env.DB_PATH!);
  second.pragma('foreign_keys=ON');
  for(const id of [1,2]){
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(?,?,'unused','user')").run(id,'auto'+id);
    db.prepare('INSERT INTO profiles(user_id,display_name) VALUES(?,?)').run(id,'Auto '+id);
  }
  for(const [id,owner] of [[1,1],[2,1],[3,1],[4,2],[5,2]])db.prepare("INSERT INTO games(id,user_id,source,external_id,pgn,user_color,result) VALUES(?,?,'chesscom',?,?,'white','win')").run(id,owner,'job'+id,pgn);
});
afterAll(()=>{second?.close();db?.close();rmSync(scratch,{recursive:true,force:true});});
describe('durable automatic analysis admission',()=>{
  it('fences concurrent workers, serves a different owner, skips permanent failures, recovers expired leases and refuses stale receipts',()=>{
    const t=100_000;
    const a=claimAutoAnalysis(db,t)!;
    expect(a.id).toBe(1);
    const b=claimAutoAnalysis(second,t+1)!;
    expect(b.id).toBe(4);
    expect(claimAutoAnalysis(db,t+2)).toBeNull();
    expect(failAutoAnalysis(db,a,t+3)).toBe(true);
    expect(completeAutoAnalysis(second,b,fixtureAnalysis(pgn),t+4)).toBe(true);
    const c=claimAutoAnalysis(db,t+5)!;
    expect(c.id).toBe(2);
    expect(renewAutoAnalysis(db,c,t+6)).toBe(true);
    db.prepare('UPDATE games SET pgn=? WHERE id=2').run('1. d4 d5 *');
    expect(renewAutoAnalysis(second,c,t+7)).toBe(false);
    expect(completeAutoAnalysis(db,c,fixtureAnalysis(pgn),t+8)).toBe(false);
    expect(failAutoAnalysis(db,c,t+9)).toBe(true);
    const d=claimAutoAnalysis(second,t+10)!;
    expect(d.id).toBe(5);
    expect(completeAutoAnalysis(db,d,fixtureAnalysis(pgn),t+11)).toBe(true);
    const e=claimAutoAnalysis(db,t+12)!;
    expect(e.id).toBe(2); // changed source resets retry
    expect(e.failures).toBe(0);
    expect(completeAutoAnalysis(second,e,fixtureAnalysis(e.source.pgn),t+13)).toBe(true);
    const f=claimAutoAnalysis(db,t+14)!;
    expect(f.id).toBe(3);
    expect(completeAutoAnalysis(db,f,fixtureAnalysis(pgn),t+15)).toBe(true);
    expect(claimAutoAnalysis(db,t+16)).toBeNull();
    const retry=claimAutoAnalysis(second,t+60_004)!;
    expect(retry.id).toBe(1);
    expect(retry.failures).toBe(1);
    const recovered=claimAutoAnalysis(db,t+120_005)!;
    expect(recovered.id).toBe(1);
    expect(recovered.token).not.toBe(retry.token);
    expect(completeAutoAnalysis(second,retry,fixtureAnalysis(pgn),t+120_006)).toBe(false);
    expect(failAutoAnalysis(second,retry,t+120_006)).toBe(false);
    expect(completeAutoAnalysis(db,recovered,fixtureAnalysis(pgn),t+120_007)).toBe(true);
    expect(claimAutoAnalysis(db,t+120_008)).toBeNull();
    expect((db.prepare('SELECT COUNT(*) AS n FROM analyses').get() as {n:number}).n).toBe(5);
  });
});
