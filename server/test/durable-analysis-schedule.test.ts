import {afterAll,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import Database from 'better-sqlite3';
import {claimDurableAnalysis} from '../src/chess/durableAnalysisJobs.js';
import {claimAutoAnalysis,completeAutoAnalysis,failAutoAnalysis} from '../src/chess/autoAnalysisJobs.js';
import {enqueueFinishedAnalysis,completeFinishedAnalysis} from '../src/chess/finishedAnalysisJobs.js';
import {deferDurableAnalysis} from '../src/chess/durableAnalysisSchedule.js';
import {fixtureAnalysis} from './fixtures/admittedAnalysis.js';

const scratch=mkdtempSync(join(tmpdir(),'patzer-unified-analysis-'));
process.env.DB_PATH=join(scratch,'test.db');
let db:Database.Database,other:Database.Database;
const pgn='1. e4 e5 2. Nf3 Nc6 1-0',t=100_000;
beforeAll(async()=>{
  db=(await import('../src/db.js')).db;
  other=new Database(process.env.DB_PATH!);other.pragma('foreign_keys=ON');
  for(const id of [1,2,3,4])db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(?,?,'unused','user')").run(id,'unified'+id);
});
beforeEach(()=>db.exec('DELETE FROM games; DELETE FROM durable_analysis_owner_backoff;'));
afterAll(()=>{other?.close();db?.close();rmSync(scratch,{recursive:true,force:true});});
function imported(id:number,owner:number){
  db.prepare("INSERT INTO games(id,user_id,source,external_id,pgn,user_color,result) VALUES(?,?,'chesscom',?,?,'white','win')").run(id,owner,'auto'+id,pgn);
}
function pair(id:number){
  db.transaction(()=>{
    const insert=db.prepare("INSERT INTO games(id,user_id,source,external_id,pgn,user_color,result,opponent_user_id,end_time) VALUES(?,?,'pvp',?,?,?,?,?,datetime('now'))");
    insert.run(id,1,'pair'+id,pgn,'white','win',2);insert.run(id+1,2,'pair'+id,pgn,'black','loss',1);
    enqueueFinishedAnalysis(db,[id,id+1]);
  }).immediate();
}
describe('unified durable analysis selection',()=>{
  it('PF-01: newest three failures never starve two older games; failures back off and retry without fake completion',()=>{
    for(let id=201;id<=205;id++)imported(id,1);
    const failures=[203,204,205];
    // Execute the actual production claim/complete/fail transactions from
    // two connections, not a replacement scheduling algorithm.
    const seen:number[]=[];
    for(let n=0;n<5;n++){
      const claim=claimDurableAnalysis(n%2?other:db,t+n)!;
      expect(claim.kind).toBe('auto');
      if(claim.kind!=='auto')throw Error('fixture');
      seen.push(claim.job.id);
      if(failures.includes(claim.job.id))expect(failAutoAnalysis(db,claim.job,t+n)).toBe(true);
      else expect(completeAutoAnalysis(db,claim.job,fixtureAnalysis(pgn),t+n)).toBe(true);
    }
    expect(seen).toEqual([201,202,203,204,205]);
    expect(claimDurableAnalysis(other,t+6)).toBeNull();
    expect(db.prepare('SELECT game_id FROM analyses ORDER BY game_id').all()).toEqual([{game_id:201},{game_id:202}]);
    const second=t+60005;
    for(const id of failures){
      const claim=claimDurableAnalysis(other,second)!;
      expect(claim.kind).toBe('auto');
      if(claim.kind!=='auto')throw Error('fixture');
      expect(claim.job.id).toBe(id);expect(claim.job.failures).toBe(1);
      expect(failAutoAnalysis(db,claim.job,second)).toBe(true);
    }
    expect(claimDurableAnalysis(db,second+119999)).toBeNull();
    const third=claimDurableAnalysis(other,second+120000)!;
    expect(third.kind).toBe('auto');
    if(third.kind!=='auto')throw Error('fixture');
    expect(third.job.id).toBe(203);expect(third.job.failures).toBe(2);
    expect(completeAutoAnalysis(other,third.job,fixtureAnalysis(pgn),second+120001)).toBe(true);
    expect(db.prepare('SELECT game_id FROM analyses ORDER BY game_id').all()).toEqual([{game_id:201},{game_id:202},{game_id:203}]);
  });
  it('holds precedence for an older pair while allowing unrelated work, even as later single-owner jobs arrive',()=>{
    imported(1,1);pair(2);
    const first=claimDurableAnalysis(db,t)!;
    expect(first.kind).toBe('auto');expect(first.job.id).toBe(1);
    for(let id=4;id<44;id++)imported(id,id%2?1:2);
    imported(44,3);imported(45,4);
    const otherOwner=claimDurableAnalysis(other,t+1)!;
    expect(otherOwner.kind).toBe('auto');expect(otherOwner.job.id).toBe(44);
    expect(claimDurableAnalysis(db,t+2)).toBeNull(); // global two claims
    if(otherOwner.kind!=='auto'||first.kind!=='auto')throw Error('fixture');
    expect(completeAutoAnalysis(other,otherOwner.job,fixtureAnalysis(pgn),t+3)).toBe(true);
    const third=claimDurableAnalysis(other,t+4)!;
    expect(third.job.id).toBe(45);expect(third.kind).toBe('auto');
    if(third.kind!=='auto')throw Error('fixture');
    expect(completeAutoAnalysis(db,third.job,fixtureAnalysis(pgn),t+5)).toBe(true);
    expect(claimDurableAnalysis(other,t+6)).toBeNull(); // neither pair owner can overtake
    expect(completeAutoAnalysis(db,first.job,fixtureAnalysis(pgn),t+7)).toBe(true);
    const paired=claimDurableAnalysis(other,t+8)!;
    expect(paired.kind).toBe('finished');expect(paired.job.id).toBe(2);
    expect(claimAutoAnalysis(db,t+9)).toBeNull();
    if(paired.kind!=='finished')throw Error('fixture');
    expect(completeFinishedAnalysis(db,paired.job,fixtureAnalysis(pgn),t+10)).toBe(true);
    expect(claimDurableAnalysis(db,t+11)?.job.id).toBe(4);
  });
  it('defers resource contention without counting a game failure, and fences an expired worker',()=>{
    imported(50,1);pair(51);
    const claim=claimDurableAnalysis(db,t)!;
    expect(claim.kind).toBe('auto');
    expect(deferDurableAnalysis(other,claim.kind,claim.job.id,claim.job.token,t+1)).toBe(true);
    expect(claimDurableAnalysis(other,t+2)).toBeNull();
    // The older import is again eligible after the owner cooldown.
    const resumed=claimDurableAnalysis(other,t+5002)!;
    expect(resumed.kind).toBe('auto');
    if(resumed.kind!=='auto')throw Error('fixture');
    expect(completeAutoAnalysis(other,resumed.job,fixtureAnalysis(pgn),t+5003)).toBe(true);
    const paired=claimDurableAnalysis(other,t+5004)!;
    expect(paired.kind).toBe('finished');
    expect(claimDurableAnalysis(db,t+60003)).toBeNull();
    const takeover=claimDurableAnalysis(db,t+65005)!;
    expect(takeover.kind).toBe('finished');expect(takeover.job.id).toBe(51);
    expect(takeover.job.failures).toBe(0);
    expect(deferDurableAnalysis(other,paired.kind,paired.job.id,paired.job.token,t+65006)).toBe(false);
    if(claim.kind!=='auto'||takeover.kind!=='finished'||paired.kind!=='finished')throw Error('fixture');
    expect(completeAutoAnalysis(db,claim.job,fixtureAnalysis(pgn),t+65006)).toBe(false);
    expect(completeFinishedAnalysis(db,paired.job,fixtureAnalysis(pgn),t+65006)).toBe(false);
    expect(completeFinishedAnalysis(db,takeover.job,fixtureAnalysis(pgn),t+65007)).toBe(true);
  });
  it('applies paired contention to both owners and allows unrelated owners through',()=>{
    pair(70);imported(72,1);imported(73,2);imported(74,3);
    const paired=claimDurableAnalysis(db,t)!;
    expect(paired.kind).toBe('finished');
    expect(deferDurableAnalysis(db,paired.kind,paired.job.id,paired.job.token,t+1)).toBe(true);
    const unrelated=claimDurableAnalysis(other,t+2)!;
    expect(unrelated.job.id).toBe(74);
    expect(claimDurableAnalysis(other,t+3)).toBeNull();
    expect(db.prepare('SELECT owner_id FROM durable_analysis_owner_backoff ORDER BY owner_id').all()).toEqual([{owner_id:1},{owner_id:2}]);
    expect(claimDurableAnalysis(other,t+5002)?.job.id).toBe(70);
  });
  it('rolls back both paired analyses if the lease expires during the completion transaction',()=>{
    pair(100);
    const claim=claimDurableAnalysis(db,t)!;
    if(claim.kind!=='finished')throw Error('fixture');
    let now=t+1;
    const clock=vi.spyOn(Date,'now').mockImplementation(()=>now);
    db.function('fixture_advance_clock',()=>{now=t+60001;return 1;});
    db.exec("CREATE TEMP TRIGGER fixture_expiry AFTER INSERT ON analyses BEGIN SELECT fixture_advance_clock(); END");
    try{
      expect(completeFinishedAnalysis(db,claim.job,fixtureAnalysis(pgn))).toBe(false);
      expect(db.prepare('SELECT COUNT(*) n FROM analyses WHERE game_id IN (100,101)').get()).toEqual({n:0});
      expect(db.prepare('SELECT state,token FROM finished_analysis_jobs WHERE game_id=100').get()).toEqual({state:'pending',token:claim.job.token});
    }finally{db.exec('DROP TRIGGER fixture_expiry');clock.mockRestore();}
    const takeover=claimDurableAnalysis(other,t+60002)!;
    if(takeover.kind!=='finished')throw Error('fixture');
    expect(completeFinishedAnalysis(other,takeover.job,fixtureAnalysis(pgn),t+60003)).toBe(true);
    expect(completeFinishedAnalysis(db,claim.job,fixtureAnalysis(pgn),t+60004)).toBe(false);
  });
});
