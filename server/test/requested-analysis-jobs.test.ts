import {afterAll,beforeEach,describe,expect,it} from 'vitest';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import Database from 'better-sqlite3';
import {claimDurableAnalysis} from '../src/chess/durableAnalysisJobs.js';
import {renewAutoAnalysis,completeAutoAnalysis,settleObsoleteRequestedAnalysis,recordRequestedProgress} from '../src/chess/autoAnalysisJobs.js';
import {fixtureAnalysis,saveFixtureAnalysis} from './fixtures/admittedAnalysis.js';
const scratch=mkdtempSync(join(tmpdir(),'patzer-requested-jobs-'));
process.env.DB_PATH=join(scratch,'test.db');
process.env.ENGINE_BACKEND='local';
const native=process.env.PATZER_TEST_STOCKFISH;
if(native&&existsSync(native)){process.env.STOCKFISH_PATH=native;process.env.STOCKFISH_THREADS='1';process.env.STOCKFISH_HASH='16';}
const {db}=await import('../src/db.js');
const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
const route=(await import('../src/routes/analyze.js')).default;
const {requestedAnalysisStatus,enqueueRequestedAnalysis}=await import('../src/chess/requestedAnalysisJobs.js');
const owner={id:1,created_at:'2026-01-01T00:00:00Z'};
const otherOwner={id:2,created_at:'2026-01-01T00:00:01Z'};
for(const u of [owner,otherOwner]){
  db.prepare("INSERT INTO users(id,username,password_hash,role,created_at) VALUES(?,?,'unused','user',?)").run(u.id,'fixture'+u.id,u.created_at);
  db.prepare('INSERT INTO profiles(user_id,display_name) VALUES(?,?)').run(u.id,'Fixture');
}
const cookie=(id:number)=>SESSION_COOKIE_NAME+'='+encodeURIComponent(createSession(id));
const headers={Cookie:cookie(1),'Content-Type':'application/json','X-Patzer-Account-Created-At':owner.created_at};
const otherHeaders={Cookie:cookie(2),'Content-Type':'application/json','X-Patzer-Account-Created-At':otherOwner.created_at};
const pgn='1. e4 e5 2. Nf3 Nc6 *';
const t=100000;
const post=(id:number,body:unknown,head=headers,suffix='')=>route.request('/background/'+id+suffix,{method:'POST',headers:head,body:JSON.stringify(body)});
const command=(id:number)=>({...db.prepare('SELECT source_revision,analysis_epoch FROM games WHERE id=?').get(id) as {source_revision:number;analysis_epoch:number},operation_id:randomUUID(),confirm:true});
let second=new Database(process.env.DB_PATH!);second.pragma('foreign_keys=ON');
beforeEach(()=>{
  db.exec('DELETE FROM games; DELETE FROM durable_analysis_owner_backoff');
  const add=db.prepare("INSERT INTO games(id,user_id,source,external_id,pgn,user_color,result) VALUES(?,?,?,?,?,?,?)");
  add.run(1,1,'imported','pgn',pgn,null,null);
  add.run(2,1,'lichess','lichess',pgn,'white','win');
  add.run(3,2,'imported','other',pgn,null,null);
});
afterAll(()=>{second.close();db.close();rmSync(scratch,{recursive:true,force:true});});
describe('explicit cross-source background analysis',()=>{
  it.runIf(Boolean(native&&existsSync(native)))('executes two explicitly authorized imports with the actual local worker, leaving unrequested imports untouched',async()=>{
    const {kickFinishedAnalysis}=await import('../src/finishedAnalysisWorker.js');
    expect((await post(1,command(1))).status).toBe(200);
    expect((await post(2,command(2))).status).toBe(200);
    const saved=await kickFinishedAnalysis();
    expect([...saved].sort()).toEqual([1,2]);
    await new Promise<void>(resolve=>setImmediate(resolve));
    for(const id of [1,2])expect(requestedAnalysisStatus(db,owner,id)?.state).toBe('complete');
    expect(db.prepare('SELECT game_id FROM analyses ORDER BY game_id').all()).toEqual([{game_id:1},{game_id:2}]);
    expect(db.prepare('SELECT user_color,result FROM games WHERE id=1').get()).toEqual({user_color:null,result:null});
  },60000);

  it('does not enroll old imports, requires explicit consent and ownership, and does not overwrite stored analysis',async()=>{
    expect(claimDurableAnalysis(db,t)).toBeNull();
    const c=command(1);
    expect((await post(1,{...c,confirm:false})).status).toBe(400);
    expect((await post(1,c,otherHeaders)).status).toBe(404);
    expect((await post(1,c,{...headers,'X-Patzer-Account-Created-At':'wrong'})).status).toBe(409);
    saveFixtureAnalysis(db,2);
    expect((await post(2,command(2))).status).toBe(409);
    expect((await post(1,c)).status).toBe(200);
    expect((await post(1,c)).status).toBe(200);
    expect((await post(1,{...c,operation_id:randomUUID()})).status).toBe(409);
    const status=await route.request('/background/1',{headers});
    expect(status.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await status.json()).toMatchObject({state:'queued',operation_id:c.operation_id,can_request:false});
    expect((await route.request('/background/1',{headers:otherHeaders})).status).toBe(404);
    expect(db.prepare('SELECT COUNT(*) n FROM requested_analysis_jobs').get()).toEqual({n:1});
  });
  it('recovers both requested sources across connections without reviving an expired worker or changing neutral identity',()=>{
    const a=command(1),b=command(2);
    expect(enqueueRequestedAnalysis(db,owner,1,a,t)).toBe('ok');
    expect(enqueueRequestedAnalysis(db,owner,2,b,t)).toBe('ok');
    const first=claimDurableAnalysis(db,t)!;expect(first.kind).toBe('auto');
    if(first.kind!=='auto')throw Error('fixture');
    expect(first.job.requestId).toBe(a.operation_id);
    expect(first.job.source.user_color).toBeNull();
    second.close();second=new Database(process.env.DB_PATH!);second.pragma('foreign_keys=ON');
    expect(claimDurableAnalysis(second,t+1)).toBeNull();
    const retry=claimDurableAnalysis(second,t+60001)!;
    if(retry.kind!=='auto')throw Error('fixture');
    expect(retry.job.requestId).toBe(a.operation_id);expect(retry.job.token).not.toBe(first.job.token);
    expect(completeAutoAnalysis(db,first.job,fixtureAnalysis(pgn),t+60002)).toBe(false);
    expect(completeAutoAnalysis(second,retry.job,fixtureAnalysis(pgn),t+60002)).toBe(true);
    expect(requestedAnalysisStatus(db,owner,1,t+60003)?.state).toBe('complete');
    const lichess=claimDurableAnalysis(db,t+60003)!;
    if(lichess.kind!=='auto')throw Error('fixture');
    expect(lichess.job.requestId).toBe(b.operation_id);
    expect(completeAutoAnalysis(db,lichess.job,fixtureAnalysis(pgn),t+60004)).toBe(true);
    expect(requestedAnalysisStatus(db,owner,2,t+60005)?.state).toBe('complete');
    expect(db.prepare('SELECT user_color,result FROM games WHERE id=1').get()).toEqual({user_color:null,result:null});
    expect(claimDurableAnalysis(db,t+60006)).toBeNull();
  });
  it('cancels without clearing the active lease or committing, acknowledges settlement, and rejects replay of an old intent',async()=>{
    const a=command(1);expect(enqueueRequestedAnalysis(db,owner,1,a,t)).toBe('ok');
    const claim=claimDurableAnalysis(db,t)!;if(claim.kind!=='auto')throw Error('fixture');
    expect((await post(1,{operation_id:a.operation_id},headers,'/cancel')).status).toBe(200);
    expect(requestedAnalysisStatus(db,owner,1,t+1)?.state).toBe('cancel_requested');
    expect(renewAutoAnalysis(db,claim.job,t+2)).toBe(false);
    expect(completeAutoAnalysis(second,claim.job,fixtureAnalysis(pgn),t+3)).toBe(false);
    expect(claimDurableAnalysis(second,t+3)).toBeNull();
    expect(settleObsoleteRequestedAnalysis(db,claim.job,t+4)).toBe(true);
    expect(requestedAnalysisStatus(db,owner,1,t+5)?.state).toBe('cancelled');
    const b=command(1);expect(enqueueRequestedAnalysis(db,owner,1,b,t+6)).toBe('ok');
    expect(enqueueRequestedAnalysis(db,owner,1,a,t+7)).toBe('conflict');
    expect((await post(1,{operation_id:a.operation_id},headers,'/cancel')).status).toBe(409);
    const fresh=claimDurableAnalysis(db,t+8)!;if(fresh.kind!=='auto')throw Error('fixture');
    expect(fresh.job.requestId).toBe(b.operation_id);
    second.prepare('UPDATE games SET pgn=? WHERE id=1').run('1. d4 d5 *');
    second.prepare('UPDATE games SET pgn=? WHERE id=1').run(pgn);
    expect(completeAutoAnalysis(db,fresh.job,fixtureAnalysis(pgn),t+9)).toBe(false);
    expect(settleObsoleteRequestedAnalysis(db,fresh.job,t+10)).toBe(true);
    expect(requestedAnalysisStatus(db,owner,1,t+11)?.state).toBe('obsolete');
    expect(claimDurableAnalysis(db,t+11)).toBeNull();
    expect(db.prepare('SELECT COUNT(*) n FROM analyses').get()).toEqual({n:0});
  });
  it('projects bounded owner-only job history and attempt-scoped real progress without exposing any source or token',async()=>{
    const a=command(1),b=command(2),foreign=command(3);
    expect(enqueueRequestedAnalysis(db,owner,1,a,t)).toBe('ok');
    expect(enqueueRequestedAnalysis(db,owner,2,b,t+1)).toBe('ok');
    expect(enqueueRequestedAnalysis(db,otherOwner,3,foreign,t+1)).toBe('ok');
    const first=claimDurableAnalysis(db,t+2)!;if(first.kind!=='auto')throw Error('fixture');
    expect(recordRequestedProgress(db,first.job,1,4,t+3)).toBe(true);
    expect(recordRequestedProgress(db,first.job,0,4,t+4)).toBe(false);
    expect(recordRequestedProgress(db,first.job,2,5,t+4)).toBe(false);
    const {requestedAnalysisList}=await import('../src/chess/requestedAnalysisJobs.js');
    const list=requestedAnalysisList(db,owner,t+4);
    expect(list).toMatchObject({active_count:2,has_more:false,jobs:[{game_id:2,state:'queued'},{game_id:1,state:'running',progress_done:1,progress_total:4}]});
    expect(JSON.stringify(list)).not.toContain(first.job.token);
    expect(JSON.stringify(list)).not.toContain(pgn);
    expect(JSON.stringify(list)).not.toContain(foreign.operation_id);
    const res=await route.request('/background',{headers});
    expect(res.status).toBe(200);expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect((await res.json() as {jobs:{game_id:number}[]}).jobs.map(j=>j.game_id)).toEqual([2,1]);
    expect((await route.request('/background',{headers:{...headers,'X-Patzer-Account-Created-At':'wrong'}})).status).toBe(409);
    expect(recordRequestedProgress(db,first.job,2,4,t+60003)).toBe(false);
    expect((await post(1,{operation_id:a.operation_id},headers,'/cancel')).status).toBe(200);
    const cancelled=requestedAnalysisList(db,owner,t+60003);
    expect(cancelled.jobs.find(j=>j.game_id===1)).toMatchObject({state:'cancel_requested',can_request:false,progress_done:null});
    expect(enqueueRequestedAnalysis(db,owner,1,command(1),t+60004)).toBe('busy');
    expect(settleObsoleteRequestedAnalysis(db,first.job,t+60005)).toBe(true);
    expect(requestedAnalysisList(db,owner,t+60006).jobs.find(j=>j.game_id===1)).toMatchObject({state:'cancelled',can_request:true});
    expect(db.prepare('SELECT COUNT(*) n FROM analyses').get()).toEqual({n:0});
  });
  it('limits history to 40 while keeping active requests first',async()=>{
    const add=db.prepare("INSERT INTO games(id,user_id,source,pgn) VALUES(?,1,'imported',?)");
    const insert=db.prepare("INSERT INTO requested_analysis_jobs(operation_id,game_id,owner_id,account_created_at,source_revision,analysis_epoch,scoring_version,state,requested_at) VALUES(?,?,1,?,0,0,0,'obsolete',?)");
    for(let i=4;i<=55;i++){add.run(i,pgn);insert.run(randomUUID(),i,owner.created_at,t+i);}
    const a=command(1);expect(enqueueRequestedAnalysis(db,owner,1,a,t)).toBe('ok');
    const {requestedAnalysisList}=await import('../src/chess/requestedAnalysisJobs.js');
    const result=requestedAnalysisList(db,owner,t+100);
    expect(result).toMatchObject({active_count:1,has_more:true});
    expect(result.jobs).toHaveLength(40);
    expect(result.jobs[0]).toMatchObject({game_id:1,state:'queued'});
    expect(new Set(result.jobs.map(j=>j.game_id)).size).toBe(40);
  });
  it('rolls back analysis and completion together if the intent update fails',()=>{
    const a=command(1);expect(enqueueRequestedAnalysis(db,owner,1,a,t)).toBe('ok');
    const claim=claimDurableAnalysis(db,t)!;if(claim.kind!=='auto')throw Error('fixture');
    db.exec("CREATE TRIGGER reject_requested_complete BEFORE UPDATE OF state ON requested_analysis_jobs WHEN NEW.state='complete' BEGIN SELECT RAISE(ABORT,'fixture'); END");
    try{
      expect(()=>completeAutoAnalysis(db,claim.job,fixtureAnalysis(pgn),t+1)).toThrow();
      expect(db.prepare('SELECT COUNT(*) n FROM analyses').get()).toEqual({n:0});
      expect(requestedAnalysisStatus(db,owner,1,t+2)?.state).toBe('running');
    }finally{db.exec('DROP TRIGGER reject_requested_complete');}
    expect(completeAutoAnalysis(db,claim.job,fixtureAnalysis(pgn),t+3)).toBe(true);
  });
});
