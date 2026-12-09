import {afterAll,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import {acquireProviderImport,captureImportLink,claimAutomaticImport,finishAutomaticImport,
  failAutomaticImport,providerClaimCurrent,renewProviderImport,releaseProviderImport,
  enqueueRecentImport as enqueue,claimRecentImport as claimRecent,cancelRecentImport,recordProviderCooldown,providerCooling,
  noteBackgroundDemand,backgroundYieldsToManual,recordProviderService,installProviderImportJobs,
  providerLaneFree,readyManualOwner,backgroundOwnerEligible,type ImportLink,type ProviderWaiterAuthority} from '../src/chess/providerImportJobs.js';

const scratch=mkdtempSync(join(tmpdir(),'patzer-provider-claims-'));
process.env.DB_PATH=join(scratch,'test.db');
let db:Database.Database,other:Database.Database;
const t=100_000;
const authorities=new Map<number,ProviderWaiterAuthority>();
function enqueueRecentImport(conn:Database.Database,link:ImportLink,at?:number,authority=authorities.get(link.owner)!){
  return enqueue(conn,link,at,authority);
}
function claimRecentImport(conn:Database.Database,link:ImportLink,token:string,authority:()=>void,at?:number,alternate?: (link:ImportLink,now:number)=>boolean,binding=authorities.get(link.owner)!){
  return claimRecent(conn,link,token,authority,at,alternate,binding);
}
beforeAll(async()=>{
  db=(await import('../src/db.js')).db;other=new Database(process.env.DB_PATH!);other.pragma('foreign_keys=ON');
  const {createSession}=await import('../src/auth/sessions.js');
  for(const owner of [1,2,3]){
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(?,?,'unused','user')").run(owner,'provider'+owner);
    db.prepare('INSERT INTO profiles(user_id,display_name,chesscom_username,lichess_username) VALUES(?,?,?,?)')
      .run(owner,'Fixture','public'+owner,'lich'+owner);
    authorities.set(owner,{kind:'session',session_token:createSession(owner).split('.')[0]!});
  }
});
beforeEach(()=>db.exec('DELETE FROM provider_import_leases; DELETE FROM automatic_import_jobs; DELETE FROM history_import_jobs; DELETE FROM provider_import_owner_service; DELETE FROM provider_import_turns; DELETE FROM provider_import_dispatch; DELETE FROM provider_import_waiters; DELETE FROM games;'));
afterAll(()=>{other?.close();db?.close();rmSync(scratch,{recursive:true,force:true});});
describe('provider lane and durable recurring import',()=>{
  it('adds durable owner turns without inventing a provider for legacy service and persists alternation across connections',()=>{
    db.exec('DROP TABLE provider_import_owner_turns');
    db.prepare('INSERT INTO provider_import_owner_service VALUES(?,?)').run(1,t-1);
    installProviderImportJobs(db);installProviderImportJobs(other);
    expect(other.prepare('SELECT * FROM provider_import_owner_service').all()).toEqual([{owner_id:1,served_at:t-1}]);
    expect(other.prepare('SELECT * FROM provider_import_owner_turns').all()).toEqual([]);
    for(let i=0;i<12;i++){
      const provider=i%2===0?'chesscom':'lichess',alternate=provider==='chesscom'?'lichess':'chesscom';
      const conn=i%2===0?db:other;
      const claimed=conn.transaction(()=>{
        const link=captureImportLink(conn,1,provider)!;
        expect(backgroundOwnerEligible(conn,link,new Set([1]),undefined)).toBe(true);
        const lease=acquireProviderImport(conn,link,t+i)!;
        recordProviderService(conn,link,'history',t+i);
        expect(backgroundOwnerEligible(conn,link,new Set([1]),undefined)).toBe(false);
        expect(backgroundOwnerEligible(conn,{owner:1,provider:alternate},new Set([1]),undefined)).toBe(true);
        expect(backgroundOwnerEligible(conn,link,new Set(),undefined)).toBe(true);
        return lease;
      }).immediate();
      expect((conn===db?other:db).prepare('SELECT last_provider FROM provider_import_owner_turns WHERE owner_id=1').get()).toEqual({last_provider:provider});
      expect(releaseProviderImport(conn,claimed)).toBe(true);
    }
    expect(other.prepare('SELECT served_at FROM provider_import_owner_service WHERE owner_id=1').get()).toEqual({served_at:t+11});
  });
  it('protects a compatible short manual opportunity without reserving a busy or cooling alternate lane',()=>{
    const a=captureImportLink(db,1,'lichess')!,b=captureImportLink(other,2,'lichess')!;
    const ticket=enqueueRecentImport(db,a,t)!;
    const evaluate=(now:number)=>other.transaction(()=>{
      const manual=readyManualOwner(other,'lichess',now);
      return {manual,free:providerLaneFree(other,'lichess',now),eligible:backgroundOwnerEligible(other,{owner:1,provider:'chesscom'},new Set(),manual)};
    }).immediate();
    expect(evaluate(t+1)).toEqual({manual:1,free:true,eligible:false});
    const busy=acquireProviderImport(other,b,t+2)!;
    expect(evaluate(t+3)).toEqual({manual:undefined,free:false,eligible:true});
    expect(recordProviderCooldown(other,busy,t+4)).toBe(true);
    releaseProviderImport(other,busy);
    expect(evaluate(t+5)).toEqual({manual:undefined,free:false,eligible:true});
    expect(evaluate(t+60005)).toEqual({manual:undefined,free:true,eligible:true});
    expect(claimRecentImport(db,a,ticket.token,()=>{},t+60005)).toBeNull();
  });
  it('alternates repeated manual admission with ready opposite background demand',()=>{
    const a=captureImportLink(db,1,'chesscom')!,b=captureImportLink(other,1,'lichess')!;
    const first=enqueueRecentImport(db,a,t)!;
    const claim=claimRecentImport(db,a,first.token,()=>{},t+1,()=>true)!;
    expect(claim.provider).toBe('chesscom');
    releaseProviderImport(db,claim);
    const next=enqueueRecentImport(db,a,t+2)!;
    expect(claimRecentImport(db,a,next.token,()=>{},t+3,()=>true)).toBeNull();
    const history=other.transaction(()=>{
      expect(backgroundOwnerEligible(other,b,new Set(),readyManualOwner(other,'chesscom',t+4))).toBe(true);
      const work=acquireProviderImport(other,b,t+4)!;
      recordProviderService(other,b,'history',t+4);
      return work;
    }).immediate();
    expect(claimRecentImport(db,a,next.token,()=>{},t+5,()=>true)).toBeNull();
    releaseProviderImport(other,history);
    expect(claimRecentImport(db,a,next.token,()=>{},t+6,()=>true)?.provider).toBe('chesscom');
  });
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
  it('alternates manual and background service across connections, preserving FIFO, authority and owner exclusion',()=>{
    const one=captureImportLink(db,1,'chesscom')!,two=captureImportLink(other,2,'chesscom')!,three=captureImportLink(db,3,'chesscom')!;
    const active=acquireProviderImport(db,one,t)!;
    db.transaction(()=>recordProviderService(db,one,'history',t)).immediate();
    const a=enqueueRecentImport(other,two,t+1)!;
    const b=enqueueRecentImport(db,three,t+2)!;
    expect(enqueueRecentImport(db,captureImportLink(db,2,'lichess')!,t+3)).toBeNull();
    expect(claimRecentImport(db,three,b.token,()=>{},t+4)).toBeNull();
    expect(claimRecentImport(other,two,a.token,()=>{},t+4)).toBeNull();
    releaseProviderImport(db,active);
    expect(db.transaction(()=>backgroundYieldsToManual(db,'chesscom',t+5)).immediate()).toBe(true);
    expect(()=>claimRecentImport(other,two,a.token,()=>{throw Error('revoked');},t+5)).toThrow('revoked');
    cancelRecentImport(other,a.token);
    const manual=claimRecentImport(db,three,b.token,()=>{},t+6)!;
    expect(manual.owner).toBe(3);
    releaseProviderImport(db,manual);
    db.transaction(()=>noteBackgroundDemand(db,'chesscom',true,t+7)).immediate();
    const next=enqueueRecentImport(other,two,t+8)!;
    expect(claimRecentImport(other,two,next.token,()=>{},t+9)).toBeNull();
    expect(db.transaction(()=>backgroundYieldsToManual(db,'chesscom',t+9)).immediate()).toBe(false);
    const bg=acquireProviderImport(db,one,t+10)!;
    db.transaction(()=>recordProviderService(db,one,'auto',t+10)).immediate();
    releaseProviderImport(db,bg);
    expect(claimRecentImport(other,two,next.token,()=>{},t+11)?.owner).toBe(2);
    expect(claimRecentImport(db,three,b.token,()=>{},t+12)).toBeNull();
  });
  it('persists provider-wide 429 cooldown without blocking the other provider; stale lease cannot publish it',()=>{
    const link=captureImportLink(db,1,'chesscom')!,claim=acquireProviderImport(db,link,t)!;
    expect(recordProviderCooldown(db,claim,t+1)).toBe(true);
    expect(providerCooling(other,'chesscom',t+2)).toBe(true);
    releaseProviderImport(db,claim);
    expect(recordProviderCooldown(db,claim,t+3)).toBe(false);
    expect(claimAutomaticImport(other,t+3)).toBeNull();
    expect(enqueueRecentImport(other,captureImportLink(other,2,'chesscom')!,t+3)).toBeNull();
    expect(acquireProviderImport(other,captureImportLink(other,2,'lichess')!,t+3)?.owner).toBe(2);
    expect(providerCooling(other,'chesscom',t+60001)).toBe(false);
    expect(claimAutomaticImport(other,t+60002)?.owner).toBe(1);
  });
  it('expires abandoned waiters and fences linked account ABA before admission',()=>{
    const link=captureImportLink(db,1,'chesscom')!,ticket=enqueueRecentImport(db,link,t)!;
    expect(claimRecentImport(other,link,ticket.token,()=>{},t+1500)).toBeNull();
    const next=enqueueRecentImport(other,link,t+1501)!;
    db.exec("UPDATE profiles SET chesscom_username='different' WHERE user_id=1; UPDATE profiles SET chesscom_username='public1' WHERE user_id=1");
    expect(()=>claimRecentImport(other,link,next.token,()=>{},t+1502)).toThrow('linked_account_changed');
    expect(db.prepare('SELECT COUNT(*) n FROM provider_import_leases').get()).toEqual({n:0});
  });
  it('removes revoked and stale linked manual demand before its deadline without touching active provider leases',async()=>{
    const {createSession}=await import('../src/auth/sessions.js');
    const oldSession=createSession(1),replacement=createSession(1),second=createSession(2);
    const link1=captureImportLink(db,1,'chesscom')!,link2=captureImportLink(other,2,'chesscom')!;
    const one={kind:'session' as const,session_token:oldSession.split('.')[0]!};
    const two={kind:'session' as const,session_token:second.split('.')[0]!};
    const nextAuthority={kind:'session' as const,session_token:replacement.split('.')[0]!};
    const a=enqueueRecentImport(db,link1,t,one)!;
    const b=enqueueRecentImport(other,link2,t+1,two)!;
    const read=()=>other.transaction(()=>readyManualOwner(other,'chesscom',t+2)).immediate();
    expect(read()).toBe(1);
    // A second connection revokes the exact origin. The replacement live
    // session for the same owner does not make the old waiter authorized.
    other.prepare('DELETE FROM sessions WHERE token=?').run(one.session_token);
    expect(read()).toBe(2);
    const fresh=enqueueRecentImport(db,link1,t+3,nextAuthority)!;
    expect(fresh).not.toBeNull();
    expect(fresh.token).not.toBe(a.token);
    expect(claimRecentImport(other,link2,b.token,()=>{},t+4,undefined,two)?.owner).toBe(2);
    const active=other.prepare('SELECT * FROM provider_import_leases').all();
    db.exec("UPDATE profiles SET chesscom_username='different' WHERE user_id=1; UPDATE profiles SET chesscom_username='public1' WHERE user_id=1");
    // The opposite provider's owner turn must not be blocked by an
    // abandoned stale manual waiter; no provider lease is released.
    expect(other.transaction(()=>readyManualOwner(other,'chesscom',t+5)).immediate()).toBeUndefined();
    const newer=captureImportLink(db,1,'chesscom')!;
    const replacementTicket=enqueueRecentImport(db,newer,t+6,nextAuthority);
    expect(replacementTicket).not.toBeNull();
    cancelRecentImport(db,fresh.token);
    expect(db.prepare('SELECT token FROM provider_import_waiters WHERE owner_id=1').get()).toEqual({token:replacementTicket!.token});
    expect(other.prepare('SELECT * FROM provider_import_leases').all()).toEqual(active);
  });

  it('binds admission to the exact originating live session, grant and link',async()=>{
    const {createSession}=await import('../src/auth/sessions.js');
    const {issueImportGrant}=await import('../src/mcp/grants.js');
    const link=captureImportLink(db,1,'chesscom')!;
    const signed=createSession(1),alternate=createSession(1);
    const original={kind:'session' as const,session_token:signed.split('.')[0]!};
    const replacement={kind:'session' as const,session_token:alternate.split('.')[0]!};
    const head=enqueueRecentImport(db,link,t,original)!;
    expect(claimRecentImport(other,link,head.token,()=>{},t+1,undefined,replacement)).toBeNull();
    expect(db.prepare('SELECT token FROM provider_import_waiters').get()).toEqual({token:head.token});
    other.prepare("UPDATE sessions SET last_active_at=datetime('now','-8 days') WHERE token=?").run(original.session_token);
    expect(other.transaction(()=>readyManualOwner(other,'chesscom',t+2)).immediate()).toBeUndefined();
    expect(enqueueRecentImport(db,link,t+3,original)).toBeNull();
    expect(enqueueRecentImport(db,link,t+3,{kind:'session',session_token:createSession(2).split('.')[0]!})).toBeNull();
    vi.stubEnv('PATZER_LOCAL_MCP_IMPORTS','true');
    try{
      const grant=issueImportGrant(alternate,1,3600,'chesscom')!;
      expect(grant).toBeTruthy();
      const binding={kind:'grant' as const,grant_id:grant.id};
      expect(enqueueRecentImport(db,captureImportLink(db,1,'lichess')!,t+4,binding)).toBeNull();
      const ticket=enqueueRecentImport(db,link,t+4,binding)!;
      expect(ticket).toBeTruthy();
      expect(claimRecentImport(other,link,ticket.token,()=>{},t+5,undefined,replacement)).toBeNull();
      expect(other.transaction(()=>readyManualOwner(other,'chesscom',t+6)).immediate()).toBe(1);
      other.prepare('DELETE FROM mcp_import_grants WHERE id=?').run(grant.id);
      expect(other.transaction(()=>readyManualOwner(other,'chesscom',t+7)).immediate()).toBeUndefined();
      expect(claimRecentImport(db,link,ticket.token,()=>{},t+8,undefined,binding)).toBeNull();
      expect(db.prepare('SELECT token FROM sessions WHERE token=?').get(replacement.session_token)).toBeTruthy();
      expect(enqueueRecentImport(db,link,t+9,replacement)).toBeTruthy();
    }finally{vi.unstubAllEnvs();}
  });
  it('retires only the revoked same-scope grant ticket and admits a live replacement without inheriting its turn',async()=>{
    const {createSession}=await import('../src/auth/sessions.js');
    const {issueImportGrant}=await import('../src/mcp/grants.js');
    vi.stubEnv('PATZER_LOCAL_MCP_IMPORTS','true');
    try{
      const signed=createSession(1),link=captureImportLink(db,1,'chesscom')!;
      // Two real grants share the same owner, session, provider, and link epoch.
      // Revoking A must not invalidate B or transfer A's queued position to B.
      const grantA=issueImportGrant(signed,1,3600,'chesscom')!;
      const grantB=issueImportGrant(signed,1,3600,'chesscom')!;
      expect(grantA.id).not.toBe(grantB.id);
      const a={kind:'grant' as const,grant_id:grantA.id};
      const b={kind:'grant' as const,grant_id:grantB.id};
      const ticketA=enqueueRecentImport(db,link,t,a)!;
      expect(ticketA).toBeTruthy();
      expect(other.transaction(()=>readyManualOwner(other,'chesscom',t+1)).immediate()).toBe(1);
      const leasesBefore=other.prepare('SELECT * FROM provider_import_leases').all();
      const serviceBefore=other.prepare('SELECT * FROM provider_import_owner_service').all();
      const turnsBefore=other.prepare('SELECT * FROM provider_import_owner_turns').all();

      // Even before revocation, B cannot claim A's exact token or queue a
      // second same-owner waiter while A remains live.
      expect(claimRecentImport(other,link,ticketA.token,()=>{},t+2,undefined,b)).toBeNull();
      expect(enqueueRecentImport(other,link,t+2,b)).toBeNull();
      expect(other.prepare('SELECT token FROM provider_import_waiters WHERE owner_id=1').get()).toEqual({token:ticketA.token});

      // A separate database connection revokes A while B is still valid.
      expect(other.prepare('DELETE FROM mcp_import_grants WHERE id=?').run(grantA.id).changes).toBe(1);
      expect(other.prepare('SELECT id FROM mcp_import_grants WHERE id=?').get(grantB.id)).toEqual({id:grantB.id});
      expect(claimRecentImport(db,link,ticketA.token,()=>{},t+3,undefined,a)).toBeNull();
      expect(claimRecentImport(other,link,ticketA.token,()=>{},t+3,undefined,b)).toBeNull();
      expect(other.transaction(()=>readyManualOwner(other,'chesscom',t+3)).immediate()).toBeUndefined();

      // Re-admission occurs before A's original deadline; cleaning up A's
      // stale ticket cannot remove or claim the replacement.
      const ticketB=enqueueRecentImport(other,link,t+4,b)!;
      expect(ticketB).toBeTruthy();
      expect(ticketB.token).not.toBe(ticketA.token);
      cancelRecentImport(db,ticketA.token);
      expect(db.prepare('SELECT token FROM provider_import_waiters WHERE owner_id=1').get()).toEqual({token:ticketB.token});
      expect(claimRecentImport(db,link,ticketA.token,()=>{},t+5,undefined,b)).toBeNull();
      expect(db.transaction(()=>readyManualOwner(db,'chesscom',t+5)).immediate()).toBe(1);
      expect(db.prepare('SELECT waiter_token,grant_id FROM provider_import_waiter_bindings WHERE waiter_token=?').get(ticketB.token))
        .toEqual({waiter_token:ticketB.token,grant_id:grantB.id});
      expect(other.prepare('SELECT * FROM provider_import_leases').all()).toEqual(leasesBefore);
      expect(other.prepare('SELECT * FROM provider_import_owner_service').all()).toEqual(serviceBefore);
      expect(other.prepare('SELECT * FROM provider_import_owner_turns').all()).toEqual(turnsBefore);
    }finally{vi.unstubAllEnvs();}
  });
  it('retires legacy unbound waiters without inventing authority or touching provider service history',()=>{
    db.prepare('INSERT INTO provider_import_waiters(owner_id,provider,token,deadline) VALUES(?,?,?,?)').run(1,'chesscom','old-fixture-waiter',t+1500);
    const before=db.prepare('SELECT * FROM provider_import_owner_service').all();
    expect(other.transaction(()=>readyManualOwner(other,'chesscom',t+1)).immediate()).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) n FROM provider_import_waiters').get()).toEqual({n:0});
    expect(db.prepare('SELECT * FROM provider_import_owner_service').all()).toEqual(before);
  });

});
