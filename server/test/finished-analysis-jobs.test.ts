import {afterAll,beforeAll,beforeEach,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import Database from 'better-sqlite3';
import {claimFinishedAnalysis,renewFinishedAnalysis,completeFinishedAnalysis,failFinishedAnalysis,enqueueFinishedAnalysis} from '../src/chess/finishedAnalysisJobs.js';
import {recalculateAnalysisFromMoves} from '../src/chess/accuracyBackfill.js';
import {fixtureAnalysis,saveFixtureAnalysis} from './fixtures/admittedAnalysis.js';

const scratch=mkdtempSync(join(tmpdir(),'patzer-finished-jobs-'));
process.env.DB_PATH=join(scratch,'test.db');
let db:Database.Database,second:Database.Database;
const pgn='1. e4 e5 2. Nf3 Nc6 1-0';
const t=100_000;
beforeAll(async()=>{
  db=(await import('../src/db.js')).db;
  second=new Database(process.env.DB_PATH!);
  second.pragma('foreign_keys=ON');
  for(const id of [1,2,3,4])db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(?,?,'unused','user')").run(id,'finished'+id);
});
beforeEach(()=>{
  db.exec('DELETE FROM games; DELETE FROM finished_analysis_jobs;');
});
afterAll(()=>{second?.close();db?.close();rmSync(scratch,{recursive:true,force:true});});
function add(id:number,owner:number,kind:'played'|'pvp',peer:number|null,color:string,result:string,external:string,rating:number){
  db.prepare("INSERT INTO games(id,user_id,source,external_id,pgn,user_color,result,opponent_user_id,end_time,opponent_rating_before) VALUES(?,?,?,?,?,?,?,?,datetime('now'),?)")
    .run(id,owner,kind,external,pgn,color,result,peer,rating);
}
function pair(){
  add(10,1,'pvp',2,'white','win','pair',1800);
  add(11,2,'pvp',1,'black','loss','pair',1300);
  db.transaction(()=>enqueueFinishedAnalysis(db,[11,10])).immediate();
}
function bot(id:number,owner:number,enqueue=true){
  add(id,owner,'played',null,'white','win','bot-'+id,1500);
  if(enqueue)db.transaction(()=>enqueueFinishedAnalysis(db,[id])).immediate();
}
const count=()=> (db.prepare('SELECT COUNT(*) n FROM analyses').get() as {n:number}).n;
const state=(id:number)=>db.prepare('SELECT state,failures,token FROM finished_analysis_jobs WHERE game_id=?').get(id);

describe('durable finished-game analysis receipts',()=>{
  it('claims both owners atomically, retries with cooldown, recovers expired claims, and writes both perspectives once',()=>{
    pair();bot(12,2);bot(13,3);bot(14,4,false);
    const a=claimFinishedAnalysis(db,t)!;
    expect(a.owners).toEqual([1,2]);expect(a.work.map(x=>x.member.id)).toEqual([10,11]);
    const b=claimFinishedAnalysis(second,t+1)!;
    expect(b.id).toBe(13);
    expect(claimFinishedAnalysis(second,t+2)).toBeNull();
    expect(failFinishedAnalysis(db,a,t+3)).toBe(true);
    expect(completeFinishedAnalysis(second,b,fixtureAnalysis(pgn),t+4)).toBe(true);
    const c=claimFinishedAnalysis(second,t+5)!;
    expect(c.id).toBe(12);
    expect(completeFinishedAnalysis(db,c,fixtureAnalysis(pgn),t+6)).toBe(true);
    const old=claimFinishedAnalysis(second,t+60_004)!;
    expect(old.id).toBe(10);expect(old.failures).toBe(1);
    const recovered=claimFinishedAnalysis(db,t+120_005)!;
    expect(recovered.token).not.toBe(old.token);
    expect(completeFinishedAnalysis(second,old,fixtureAnalysis(pgn),t+120_006)).toBe(false);
    expect(failFinishedAnalysis(second,old,t+120_006)).toBe(false);
    expect(completeFinishedAnalysis(db,recovered,fixtureAnalysis(pgn),t+120_007)).toBe(true);
    expect(completeFinishedAnalysis(db,recovered,fixtureAnalysis(pgn),t+120_008)).toBe(false);
    expect(state(10)).toMatchObject({state:'complete',failures:0,token:null});
    expect(count()).toBe(4);
    expect(claimFinishedAnalysis(db,t+120_009)).toBeNull();
    const rows=db.prepare('SELECT performance_white,performance_black FROM analyses WHERE game_id IN (10,11) ORDER BY game_id').all();
    const analysis=fixtureAnalysis(pgn);
    for(const [index,userColor,result,opponentRating] of [[0,'white','win',1800],[1,'black','loss',1300]] as const){
      const expected=recalculateAnalysisFromMoves(analysis.moves,{userColor,result,opponentRating},analysis.phase_split);
      expect(rows[index]).toEqual({performance_white:expected.performanceWhite,performance_black:expected.performanceBlack});
    }
  });
  it('rolls back both perspectives and the completion receipt when the second insert fails',()=>{
    pair();const job=claimFinishedAnalysis(db,t)!;
    db.exec("CREATE TRIGGER fail_second BEFORE INSERT ON analyses WHEN NEW.game_id=11 BEGIN SELECT RAISE(ABORT,'second write'); END");
    try{
      expect(()=>completeFinishedAnalysis(db,job,fixtureAnalysis(pgn),t+1)).toThrow('second write');
      expect(count()).toBe(0);expect(state(10)).toMatchObject({state:'pending',token:job.token});
    }finally{db.exec('DROP TRIGGER fail_second');}
    expect(completeFinishedAnalysis(db,job,fixtureAnalysis(pgn),t+2)).toBe(true);expect(count()).toBe(2);
  });
  it('does not overwrite a manual result and retries only the other unchanged perspective',()=>{
    pair();const job=claimFinishedAnalysis(db,t)!;
    saveFixtureAnalysis(second,10);
    expect(renewFinishedAnalysis(db,job,t+1)).toBe(false);
    expect(completeFinishedAnalysis(db,job,fixtureAnalysis(pgn),t+2)).toBe(false);
    expect(failFinishedAnalysis(db,job,t+3)).toBe(true);
    const retry=claimFinishedAnalysis(second,t+60_004)!;
    expect(retry.owners).toEqual([1,2]);expect(retry.work.map(x=>x.member.id)).toEqual([11]);
    const original=db.prepare('SELECT * FROM analyses WHERE game_id=10').get();
    expect(completeFinishedAnalysis(second,retry,fixtureAnalysis(pgn),t+60_005)).toBe(true);
    expect(db.prepare('SELECT * FROM analyses WHERE game_id=10').get()).toEqual(original);
  });
  it('fences pair identity ABA and deleted analysis ABA without scheduling historical work',()=>{
    pair();const job=claimFinishedAnalysis(db,t)!;
    second.exec("UPDATE games SET external_id='changed' WHERE id=11; UPDATE games SET external_id='pair' WHERE id=11");
    expect(renewFinishedAnalysis(db,job,t+1)).toBe(false);
    expect(completeFinishedAnalysis(db,job,fixtureAnalysis(pgn),t+2)).toBe(false);
    expect(failFinishedAnalysis(db,job,t+3)).toBe(true);
    expect(claimFinishedAnalysis(second,t+60_004)).toBeNull();
    expect(state(10)).toMatchObject({state:'superseded'});
    bot(20,3);const single=claimFinishedAnalysis(db,t+60_005)!;
    saveFixtureAnalysis(second,20);second.exec('DELETE FROM analyses WHERE game_id=20');
    expect(completeFinishedAnalysis(db,single,fixtureAnalysis(pgn),t+60_006)).toBe(false);
    expect(failFinishedAnalysis(db,single,t+60_007)).toBe(true);
    expect(claimFinishedAnalysis(second,t+120_008)).toBeNull();
    expect(state(20)).toMatchObject({state:'superseded'});expect(count()).toBe(0);
  });
  it('enqueues only inside a finalization transaction, and rolls back its receipt with the game',()=>{
    expect(()=>enqueueFinishedAnalysis(db,[10])).toThrow('requires_transaction');
    expect(()=>db.transaction(()=>{pair();throw Error('abort finalization');}).immediate()).toThrow('abort finalization');
    expect(db.prepare('SELECT COUNT(*) n FROM games').get()).toEqual({n:0});
    expect(db.prepare('SELECT COUNT(*) n FROM finished_analysis_jobs').get()).toEqual({n:0});
  });
});
