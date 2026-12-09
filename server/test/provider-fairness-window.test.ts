import {afterAll,afterEach,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import {acquireProviderImport,captureImportLink,claimRecentImport,enqueueRecentImport,
  readyAutomaticImports,recordProviderCooldown,recordProviderService,releaseProviderImport,
  type Provider,type ProviderClaim} from '../src/chess/providerImportJobs.js';

const scratch=mkdtempSync(join(tmpdir(),'patzer-provider-window-'));
process.env.DB_PATH=join(scratch,'history.db');
let db:Database.Database,other:Database.Database;
let jobs:typeof import('../src/chess/historyImportJobs.js');
let createSession:typeof import('../src/auth/sessions.js')['createSession'];
const target=66;
const owners=Array.from({length:target},(_,i)=>i+1);
const name=(owner:number)=>'window'+owner;
const link=(owner:number,provider:Provider)=>captureImportLink(db,owner,provider)!;
const release=(claim:ProviderClaim)=>expect(releaseProviderImport(db,claim)).toBe(true);
const opposite=(provider:Provider,owner=target,now=Date.now())=>db.transaction(()=>
  jobs.alternateBackgroundReady({owner,provider},now)).immediate();

beforeAll(async()=>{
  db=(await import('../src/db.js')).db;
  other=new Database(process.env.DB_PATH!);other.pragma('foreign_keys=ON');
  jobs=await import('../src/chess/historyImportJobs.js');
  ({createSession}=await import('../src/auth/sessions.js'));
  for(const owner of [...owners,100,101]){
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(?,?,'unused','user')").run(owner,name(owner));
    db.prepare('INSERT INTO profiles(user_id,display_name,chesscom_username,lichess_username) VALUES(?,?,?,?)')
      .run(owner,name(owner),name(owner),name(owner));
  }
});
beforeEach(()=>{
  db.exec('DELETE FROM provider_import_leases; DELETE FROM automatic_import_jobs; DELETE FROM history_import_jobs; DELETE FROM provider_import_owner_service; DELETE FROM provider_import_turns; DELETE FROM provider_import_dispatch; DELETE FROM provider_import_waiters;');
  vi.stubGlobal('fetch',vi.fn(async()=>{throw Error('unexpected provider request');}));
});
afterEach(()=>vi.unstubAllGlobals());
afterAll(()=>{other?.close();db?.close();rmSync(scratch,{recursive:true,force:true});});

function served(provider:Provider){
  db.transaction(()=>{
    const claim=acquireProviderImport(db,link(target,provider))!;
    expect(claim).toBeTruthy();
    recordProviderService(db,claim,'history',Date.now());
    release(claim);
  }).immediate();
}

// Use real job creation and session proofs while the provider lanes are
// occupied. No network work can occur during the setup.
async function seedHistory(includeChesscom=false){
  const lichess=acquireProviderImport(db,link(100,'lichess'))!;
  const chesscom=acquireProviderImport(db,link(101,'chesscom'))!;
  expect(lichess).toBeTruthy();expect(chesscom).toBeTruthy();
  let targetSession='';
  for(const owner of owners){
    const session=createSession(owner);
    expect(jobs.startHistoryImport(owner,'lichess',name(owner),session).state).toBe('running');
    if(owner===target){
      targetSession=session;
      if(includeChesscom)expect(jobs.startHistoryImport(owner,'chesscom',name(owner),session).state).toBe('running');
    }
  }
  await jobs.kickHistoryImports();
  expect(fetch).not.toHaveBeenCalled();
  release(lichess);release(chesscom);
  return targetSession;
}

describe('opposite provider readiness beyond the dispatch window',()=>{
  it('preserves a ready history turn outside 64 older owners, but not a revoked session',async()=>{
    served('chesscom');
    const session=await seedHistory();
    expect(db.prepare("SELECT COUNT(*) n FROM history_import_jobs WHERE provider='lichess' AND state='running'").get()).toEqual({n:66});
    const older=db.prepare(`SELECT h.owner_id FROM history_import_jobs h
      LEFT JOIN provider_import_owner_service s ON s.owner_id=h.owner_id
      WHERE h.provider='lichess' ORDER BY COALESCE(s.served_at,h.last_attempt_at),h.last_attempt_at,h.owner_id LIMIT 64`).all() as {owner_id:number}[];
    expect(older).toHaveLength(64);
    expect(older.some(row=>row.owner_id===target)).toBe(false);
    expect(opposite('chesscom')).toBe(true);
    const candidate=link(target,'chesscom'),binding={kind:'session' as const,session_token:createSession(target).split('.')[0]!},ticket=enqueueRecentImport(db,candidate,undefined,binding)!;
    expect(ticket).toBeTruthy();
    expect(claimRecentImport(db,candidate,ticket.token,()=>{},undefined,jobs.alternateBackgroundReady,binding)).toBeNull();
    // Independent connection revokes the real original session. A stale job
    // outside the window must not reserve an owner's next opportunity.
    expect(other.prepare('DELETE FROM sessions WHERE token=?').run(session.split('.')[0]).changes).toBe(1);
    expect(opposite('chesscom')).toBe(false);
    const admitted=claimRecentImport(db,candidate,ticket.token,()=>{},undefined,jobs.alternateBackgroundReady,binding)!;
    expect(admitted).toBeTruthy();release(admitted);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('uses the same exact opposite readiness in the background pump and resumes when the lane cools',async()=>{
    served('chesscom');
    await seedHistory(true);
    const fake=vi.fn(async(input:string|URL|Request)=>{
      const url=new URL(String(input));
      if(url.hostname==='lichess.org')return new Response('',{status:200});
      if(url.hostname==='api.chess.com'){
        if(url.pathname.endsWith('/games/archives'))return Response.json({archives:[]});
        return Response.json({username:name(target)});
      }
      throw Error('unexpected fixture request');
    });
    vi.stubGlobal('fetch',fake);
    await jobs.kickHistoryImports();
    expect(fake.mock.calls.some(([input])=>String(input).includes('api.chess.com'))).toBe(false);
    expect(jobs.getHistoryStatus(target,'chesscom',name(target)).state).toBe('running');
    expect(db.prepare("SELECT COUNT(*) n FROM history_import_jobs WHERE provider='lichess' AND state='complete'").get()).toEqual({n:3});
    expect(db.prepare('SELECT COUNT(*) n FROM provider_import_leases').get()).toEqual({n:0});
    const busy=acquireProviderImport(other,captureImportLink(other,100,'lichess')!)!;
    expect(busy).toBeTruthy();
    expect(opposite('chesscom')).toBe(false);
    expect(recordProviderCooldown(other,busy)).toBe(true);
    expect(releaseProviderImport(other,busy)).toBe(true);
    expect(opposite('chesscom')).toBe(false);
    await jobs.kickHistoryImports();
    expect(fake.mock.calls.some(([input])=>String(input).includes('api.chess.com'))).toBe(true);
    expect(jobs.getHistoryStatus(target,'chesscom',name(target)).state).toBe('complete');
    expect(db.prepare('SELECT COUNT(*) n FROM provider_import_leases').get()).toEqual({n:0});
  });

  it('does not let malformed linked identities consume the entire automatic dispatch window',()=>{
    const corrupt=owners.slice(0,64);
    const change=other.prepare('UPDATE profiles SET chesscom_username=? WHERE user_id=?');
    try{
      other.transaction(()=>{
        for(const owner of corrupt)change.run(name(owner)+'\0tail',owner);
      }).immediate();
      for(const owner of corrupt)expect(captureImportLink(db,owner,'chesscom')).toBeNull();
      const ready=readyAutomaticImports(db,Date.now(),{bootSince:0,bootOnly:false});
      expect(ready.map(row=>row.owner)).toEqual([65,66,100,101]);
    }finally{
      other.transaction(()=>{for(const owner of corrupt)change.run(name(owner),owner);}).immediate();
    }
  });

  it('checks the exact automatic owner beyond 64 candidates and respects durable due times',()=>{
    served('lichess');
    jobs.enableAutomaticImports(60_000,0,false);
    const now=Date.now();
    const first=readyAutomaticImports(other,now,{bootSince:0,bootOnly:false});
    expect(first).toHaveLength(64);
    expect(first.some(row=>row.owner===target)).toBe(false);
    expect(opposite('lichess',target,now)).toBe(true);
    const current=link(target,'chesscom');
    other.prepare('INSERT INTO automatic_import_jobs(owner_id,username,link_revision,last_attempt_at,next_attempt_at) VALUES(?,?,?,?,?)')
      .run(target,current.username,current.revision,now,now+60000);
    expect(opposite('lichess',target,now)).toBe(false);
    expect(opposite('lichess',target,now+60000)).toBe(true);
    other.prepare("UPDATE profiles SET chesscom_username=NULL WHERE user_id=?").run(target);
    expect(opposite('lichess',target,now+60000)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
});
