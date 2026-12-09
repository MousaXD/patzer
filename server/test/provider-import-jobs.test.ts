import {afterAll,beforeAll,beforeEach,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import {acquireProviderImport,captureImportLink,claimAutomaticImport,finishAutomaticImport,
  failAutomaticImport,providerClaimCurrent,renewProviderImport,releaseProviderImport} from '../src/chess/providerImportJobs.js';

const scratch=mkdtempSync(join(tmpdir(),'patzer-provider-claims-'));
process.env.DB_PATH=join(scratch,'test.db');
let db:Database.Database,other:Database.Database;
const t=100_000;
beforeAll(async()=>{
  db=(await import('../src/db.js')).db;other=new Database(process.env.DB_PATH!);other.pragma('foreign_keys=ON');
  for(const owner of [1,2,3]){
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(?,?,'unused','user')").run(owner,'provider'+owner);
    db.prepare('INSERT INTO profiles(user_id,display_name,chesscom_username,lichess_username) VALUES(?,?,?,?)')
      .run(owner,'Fixture','public'+owner,'lich'+owner);
  }
});
beforeEach(()=>db.exec('DELETE FROM provider_import_leases; DELETE FROM automatic_import_jobs; DELETE FROM history_import_jobs; DELETE FROM provider_import_owner_service; DELETE FROM provider_import_turns; DELETE FROM games;'));
afterAll(()=>{other?.close();db?.close();rmSync(scratch,{recursive:true,force:true});});
describe('provider lane and durable recurring import',()=>{
  it('excludes same provider and same owner across connections, and protects replacement claims',()=>{
    const first=claimAutomaticImport(db,t)!;
    expect(first.owner).toBe(1);
    expect(claimAutomaticImport(other,t+1)).toBeNull();
    expect(acquireProviderImport(other,captureImportLink(other,1,'lichess')!,t+1)).toBeNull();
    const independent=acquireProviderImport(other,captureImportLink(other,2,'lichess')!,t+1)!;
    expect(independent.owner).toBe(2);
    expect(releaseProviderImport(other,independent)).toBe(true);
    expect(renewProviderImport(db,first,t+2)).toBe(true);
    expect(claimAutomaticImport(other,t+60001)).toBeNull();
    const takeover=claimAutomaticImport(other,t+60003)!;
    expect(takeover.owner).toBe(2); // never-served owner first
    expect(releaseProviderImport(db,first)).toBe(false);
    expect(providerClaimCurrent(other,takeover,t+60004)).toBe(true);
    expect(failAutomaticImport(db,first,t+60004)).toBe(false);
    expect(()=>db.transaction(()=>finishAutomaticImport(db,first,60_000,t+60004)).immediate()).toThrow('import_lease_lost');
  });
  it('commits successful recurring work with its receipt and preserves rollback/retry',()=>{
    const job=claimAutomaticImport(db,t)!;
    expect(()=>finishAutomaticImport(db,job,60000,t+1)).toThrow('requires_transaction');
    const game=()=>db.prepare("INSERT INTO games(user_id,source,external_id,pgn,user_color,result) VALUES(1,'chesscom','fixture','1. e4 1-0','white','win')").run();
    expect(()=>db.transaction(()=>{game();finishAutomaticImport(db,job,60000,t+1);throw Error('rollback');}).immediate()).toThrow('rollback');
    expect(db.prepare('SELECT COUNT(*) n FROM games').get()).toEqual({n:0});
    expect(db.prepare('SELECT token FROM automatic_import_jobs WHERE owner_id=1').get()).toEqual({token:job.token});
    db.transaction(()=>{game();finishAutomaticImport(db,job,60000,t+2);}).immediate();
    expect(releaseProviderImport(db,job)).toBe(true);
    expect(db.prepare('SELECT COUNT(*) n FROM games').get()).toEqual({n:1});
    const second=claimAutomaticImport(other,t+3)!;expect(second.owner).toBe(2);
    expect(failAutomaticImport(other,second,t+4)).toBe(true);
    expect(releaseProviderImport(other,second)).toBe(true);
    const third=claimAutomaticImport(db,t+5)!;expect(third.owner).toBe(3);
    db.transaction(()=>finishAutomaticImport(db,third,60000,t+6)).immediate();
    releaseProviderImport(db,third);
    expect(claimAutomaticImport(other,t+7)).toBeNull();
  });
  it('rejects linked account ABA including deletion/recreation',()=>{
    const link=captureImportLink(db,1,'chesscom')!;
    const job=acquireProviderImport(db,link,t)!;
    other.exec("UPDATE profiles SET chesscom_username='different' WHERE user_id=1; UPDATE profiles SET chesscom_username='public1' WHERE user_id=1");
    expect(providerClaimCurrent(db,job,t+1)).toBe(false);
    expect(renewProviderImport(db,job,t+1)).toBe(false);
    releaseProviderImport(db,job);
    const newer=captureImportLink(db,1,'chesscom')!;
    const active=acquireProviderImport(db,newer,t+2)!;
    other.exec("DELETE FROM profiles WHERE user_id=1; INSERT INTO profiles(user_id,display_name,chesscom_username,lichess_username) VALUES(1,'Fixture','public1','lich1')");
    expect(captureImportLink(other,1,'chesscom')!.revision).toBeGreaterThan(newer.revision);
    expect(providerClaimCurrent(db,active,t+3)).toBe(false);
    expect(()=>acquireProviderImport(other,link,t+4)).toThrow('linked_account_changed');
  });
  it('recovers an interrupted boot-only claim without repeating successful boot work',()=>{
    const boot=t-1;
    const first=claimAutomaticImport(db,t,boot)!;
    expect(first.owner).toBe(1);
    const second=claimAutomaticImport(other,t+60001,boot)!;
    expect(second.owner).toBe(2);
    db.transaction(()=>finishAutomaticImport(db,second,60000,t+60002)).immediate();
    releaseProviderImport(db,second);
    const third=claimAutomaticImport(other,t+60003,boot)!;
    expect(third.owner).toBe(3);
    db.transaction(()=>finishAutomaticImport(db,third,60000,t+60004)).immediate();
    releaseProviderImport(db,third);
    const recovered=claimAutomaticImport(other,t+60005,boot)!;
    expect(recovered.owner).toBe(1);
    expect(recovered.token).not.toBe(first.token);
    db.transaction(()=>finishAutomaticImport(db,recovered,60000,t+60006)).immediate();
    releaseProviderImport(db,recovered);
    expect(claimAutomaticImport(db,t+180000,boot)).toBeNull();
  });
});
