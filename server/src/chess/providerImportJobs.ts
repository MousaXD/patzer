// Same-app-database coordination for provider I/O. Separate from the native
// engine lane: a stalled provider must not consume Stockfish/play capacity.
// Expiry fences database writes, not proof that a remote HTTP call stopped.
import type Database from 'better-sqlite3';
import {randomUUID} from 'node:crypto';
import type {ImportPermit} from './importPermit.js';

export type Provider='chesscom'|'lichess';
export type ImportLink={owner:number;provider:Provider;username:string;revision:number};
export type ProviderWaiterAuthority={kind:'session';session_token:string}|{kind:'grant';grant_id:number};
export type ProviderClaim=ImportLink&{token:string};
export type AutoImportClaim=ProviderClaim&{failures:number};
const LEASE=60_000;
export function installProviderImportJobs(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS profile_link_floors(
    owner_id INTEGER PRIMARY KEY, revision INTEGER NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS trg_profile_link_floor_delete BEFORE DELETE ON profiles
  BEGIN INSERT INTO profile_link_floors VALUES(OLD.user_id,OLD.mcp_import_link_revision)
    ON CONFLICT(owner_id) DO UPDATE SET revision=MAX(revision,excluded.revision); END;
  CREATE TRIGGER IF NOT EXISTS trg_profile_link_floor_insert AFTER INSERT ON profiles
  WHEN EXISTS(SELECT 1 FROM profile_link_floors WHERE owner_id=NEW.user_id)
  BEGIN UPDATE profiles SET mcp_import_link_revision=MAX(mcp_import_link_revision,
    (SELECT revision+1 FROM profile_link_floors WHERE owner_id=NEW.user_id))
    WHERE user_id=NEW.user_id; END;
  CREATE TABLE IF NOT EXISTS provider_import_leases(
    owner_id INTEGER PRIMARY KEY,provider TEXT NOT NULL UNIQUE CHECK(provider IN ('chesscom','lichess')),
    token TEXT NOT NULL UNIQUE,lease_until INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS automatic_import_jobs(
    owner_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    username TEXT NOT NULL,link_revision INTEGER NOT NULL,token TEXT,
    last_attempt_at INTEGER NOT NULL,next_attempt_at INTEGER NOT NULL,failures INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS history_import_jobs(
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL CHECK(provider IN ('chesscom','lichess')),username TEXT NOT NULL,
    link_revision INTEGER NOT NULL,job_id TEXT NOT NULL UNIQUE,
    session_token TEXT REFERENCES sessions(token) ON DELETE SET NULL,session_proof TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('running','complete','error')),
    status_json TEXT NOT NULL,token TEXT,last_attempt_at INTEGER NOT NULL DEFAULT 0,
    failures INTEGER NOT NULL DEFAULT 0,next_attempt_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(owner_id,provider)
  );
  CREATE INDEX IF NOT EXISTS history_import_ready ON history_import_jobs(state,last_attempt_at,owner_id);
  CREATE TABLE IF NOT EXISTS history_import_months(
    job_id TEXT NOT NULL REFERENCES history_import_jobs(job_id) ON DELETE CASCADE,
    archive TEXT NOT NULL, PRIMARY KEY(job_id,archive)
  );
  CREATE TABLE IF NOT EXISTS history_import_lichess_ranges(
    job_id TEXT NOT NULL REFERENCES history_import_jobs(job_id) ON DELETE CASCADE,
    lo INTEGER NOT NULL, hi INTEGER NOT NULL,
    PRIMARY KEY(job_id,lo,hi)
  );
  CREATE TABLE IF NOT EXISTS history_import_lichess_receipts(
    job_id TEXT NOT NULL REFERENCES history_import_jobs(job_id) ON DELETE CASCADE,
    game_id TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY(job_id,game_id)
  );
  CREATE TABLE IF NOT EXISTS provider_import_turns(
    provider TEXT PRIMARY KEY CHECK(provider IN ('chesscom','lichess')),
    last_kind TEXT NOT NULL CHECK(last_kind IN ('auto','history'))
  );
  CREATE TABLE IF NOT EXISTS provider_import_owner_service(
    owner_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    served_at INTEGER NOT NULL
  );
  -- Separate additive table: legacy service timestamps do not establish a
  -- provider turn. Old databases retain their exact service observations.
  CREATE TABLE IF NOT EXISTS provider_import_owner_turns(
    owner_id INTEGER PRIMARY KEY REFERENCES provider_import_owner_service(owner_id) ON DELETE CASCADE,
    last_provider TEXT NOT NULL CHECK(last_provider IN ('chesscom','lichess'))
  );
  CREATE TABLE IF NOT EXISTS provider_import_dispatch(
    provider TEXT PRIMARY KEY CHECK(provider IN ('chesscom','lichess')),
    last_lane TEXT NOT NULL DEFAULT 'background' CHECK(last_lane IN ('background','manual')),
    background_until INTEGER NOT NULL DEFAULT 0,
    cooldown_until INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS provider_import_waiters(
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL CHECK(provider IN ('chesscom','lichess')),
    token TEXT NOT NULL UNIQUE,deadline INTEGER NOT NULL
  );
  -- Authority references are scheduling hints, never credentials to execute a request.
  CREATE TABLE IF NOT EXISTS provider_import_waiter_bindings(
    waiter_token TEXT PRIMARY KEY REFERENCES provider_import_waiters(token) ON DELETE CASCADE,
    username TEXT NOT NULL,link_revision INTEGER NOT NULL,
    session_token TEXT REFERENCES sessions(token) ON DELETE CASCADE,
    grant_id INTEGER REFERENCES mcp_import_grants(id) ON DELETE CASCADE,
    CHECK((session_token IS NOT NULL AND grant_id IS NULL) OR (session_token IS NULL AND grant_id IS NOT NULL))
  );
  -- Scheduling hints only: a worker's policy does not authorize another
  -- worker to fetch, grant a lease, or prove that a process is alive.
  CREATE TABLE IF NOT EXISTS provider_automatic_workers(
    worker_key TEXT PRIMARY KEY,boot_since INTEGER NOT NULL CHECK(boot_since>=0),
    boot_only INTEGER NOT NULL CHECK(boot_only IN (0,1)),expires_at INTEGER NOT NULL
  );`);
}

export function providerCooling(db:Database.Database,provider:Provider,now=Date.now()){
  return !!db.prepare('SELECT 1 FROM provider_import_dispatch WHERE provider=? AND cooldown_until>?').get(provider,now);
}
// A provider-wide backoff is separate from individual job retry. Only a
// currently owned claim may publish an observed 429.
export function recordProviderCooldown(db:Database.Database,claim:ProviderClaim,at?:number){
  return db.transaction(()=>{
    const now=at??Date.now();
    if(!providerClaimCurrent(db,claim,now))return false;
    db.prepare(`INSERT INTO provider_import_dispatch(provider,cooldown_until) VALUES(?,?)
      ON CONFLICT(provider) DO UPDATE SET cooldown_until=MAX(cooldown_until,excluded.cooldown_until)`).run(claim.provider,now+60_000);
    return true;
  }).immediate();
}
export function noteBackgroundDemand(db:Database.Database,provider:Provider,ready:boolean,now:number){
  if(!db.inTransaction)throw Error('provider_service_requires_transaction');
  db.prepare(`INSERT INTO provider_import_dispatch(provider,background_until) VALUES(?,?)
    ON CONFLICT(provider) DO UPDATE SET background_until=MAX(background_until,excluded.background_until)`).run(provider,ready?now+10_000:0);
}
function waiterAuthorityCurrent(db:Database.Database,link:ImportLink,authority:ProviderWaiterAuthority){
  if(!sameImportLink(db,link))return false;
  if(authority.kind==='session')return !!db.prepare(`SELECT 1 FROM sessions WHERE token=? AND user_id=?
    AND datetime(expires_at)>datetime('now') AND datetime(last_active_at)>datetime('now','-7 days')`)
    .get(authority.session_token,link.owner);
  return !!db.prepare(`SELECT 1 FROM mcp_import_grants g JOIN sessions s ON s.token=g.session_token AND s.user_id=g.owner_id
    WHERE g.id=? AND g.owner_id=? AND g.provider=? AND g.linked_username=? AND g.link_revision=?
    AND datetime(g.expires_at)>datetime('now') AND datetime(s.expires_at)>datetime('now')
    AND datetime(s.last_active_at)>datetime('now','-7 days')`)
    .get(authority.grant_id,link.owner,link.provider,link.username,link.revision);
}
function pruneWaiters(db:Database.Database,now:number){
  if(!db.inTransaction)throw Error('provider_service_requires_transaction');
  db.prepare('DELETE FROM provider_import_waiters WHERE deadline<=?').run(now);
  // At most 16 admitted waiters. Legacy unbound demand fails closed; a
  // deleted credential cannot reserve another owner's service opportunity.
  const rows=db.prepare(`SELECT w.token,w.owner_id,w.provider,b.username,b.link_revision,b.session_token,b.grant_id
    FROM provider_import_waiters w LEFT JOIN provider_import_waiter_bindings b ON b.waiter_token=w.token`).all() as
    {token:string;owner_id:number;provider:Provider;username:string|null;link_revision:number|null;session_token:string|null;grant_id:number|null}[];
  for(const row of rows){
    const authority:ProviderWaiterAuthority|null=row.session_token!==null?{kind:'session',session_token:row.session_token}:
      row.grant_id!==null?{kind:'grant',grant_id:row.grant_id}:null;
    if(!authority||row.username===null||row.link_revision===null||
      !waiterAuthorityCurrent(db,{owner:row.owner_id,provider:row.provider,username:row.username,revision:row.link_revision},authority))
      cancelRecentImport(db,row.token);
  }
}
function compatibleWaiter(db:Database.Database,provider:Provider,now:number){
  return db.prepare(`SELECT w.token,w.owner_id FROM provider_import_waiters w WHERE w.provider=? AND w.deadline>?
    AND NOT EXISTS(SELECT 1 FROM provider_import_leases l WHERE l.owner_id=w.owner_id AND l.lease_until>?)
    ORDER BY w.seq LIMIT 1`).get(provider,now,now) as {token:string;owner_id:number}|undefined;
}
export function backgroundYieldsToManual(db:Database.Database,provider:Provider,now:number){
  pruneWaiters(db,now);
  const lane=db.prepare('SELECT last_lane FROM provider_import_dispatch WHERE provider=?').get(provider) as {last_lane:string}|undefined;
  return lane?.last_lane!=='manual'&&!!compatibleWaiter(db,provider,now);
}
export function providerLaneFree(db:Database.Database,provider:Provider,now:number){
  return !providerCooling(db,provider,now)&&!db.prepare('SELECT 1 FROM provider_import_leases WHERE provider=? AND lease_until>?').get(provider,now);
}
/** Only an actually compatible head waiter can reserve its owner's next
 * short opportunity on another provider. An expired waiter or a provider
 * owed background service cannot hold the other lane indefinitely. */
export function readyManualOwner(db:Database.Database,provider:Provider,now:number){
  if(!db.inTransaction)throw Error('provider_service_requires_transaction');
  pruneWaiters(db,now);
  if(!providerLaneFree(db,provider,now))return undefined;
  const lane=db.prepare('SELECT last_lane,background_until FROM provider_import_dispatch WHERE provider=?').get(provider) as {last_lane:string;background_until:number}|undefined;
  if(lane?.last_lane==='manual'&&lane.background_until>now)return undefined;
  return compatibleWaiter(db,provider,now)?.owner_id;
}
/** Check the other lane under the same writer lock as the claim. A bounded
 * dispatch window is not an exhaustive readiness index. The scheduler can
 * supply a lazy exact-owner lookup, needed only for an owed opposite turn. */
export function backgroundOwnerEligible(db:Database.Database,link:Pick<ImportLink,'owner'|'provider'>,alternateReady:ReadonlySet<number>|((owner:number)=>boolean),alternateManual:number|undefined){
  if(!db.inTransaction)throw Error('provider_service_requires_transaction');
  const last=lastOwnerProvider(db,link.owner);
  // A first manual request wins an unknown turn, but a sustained manual
  // caller must not outrun its owner's ready opposite history lane.
  if(alternateManual===link.owner&&(!last||last===link.provider))return false;
  if(last!==link.provider)return true;
  return !(typeof alternateReady==='function'?alternateReady(link.owner):alternateReady.has(link.owner));
}
function lastOwnerProvider(db:Database.Database,owner:number){
  return (db.prepare('SELECT last_provider FROM provider_import_owner_turns WHERE owner_id=?').get(owner) as {last_provider:Provider}|undefined)?.last_provider;
}
function recordOwnerService(db:Database.Database,link:ImportLink,now:number){
  if(!db.inTransaction)throw Error('provider_service_requires_transaction');
  db.prepare(`INSERT INTO provider_import_owner_service VALUES(?,?) ON CONFLICT(owner_id)
    DO UPDATE SET served_at=MAX(served_at,excluded.served_at)`).run(link.owner,now);
  db.prepare(`INSERT INTO provider_import_owner_turns VALUES(?,?) ON CONFLICT(owner_id)
    DO UPDATE SET last_provider=excluded.last_provider`).run(link.owner,link.provider);
}
export function enqueueRecentImport(db:Database.Database,link:ImportLink,at:number|undefined,authority:ProviderWaiterAuthority){
  return db.transaction(()=>{
    const now=at??Date.now();
    if(!sameImportLink(db,link))throw Error('linked_account_changed');
    pruneWaiters(db,now);
    if(!waiterAuthorityCurrent(db,link,authority))return null;
    if(providerCooling(db,link.provider,now)||db.prepare('SELECT 1 FROM provider_import_waiters WHERE owner_id=?').get(link.owner)
      ||db.prepare('SELECT 1 FROM provider_import_leases WHERE owner_id=? AND lease_until>?').get(link.owner,now)
      ||(db.prepare('SELECT COUNT(*) n FROM provider_import_waiters').get() as {n:number}).n>=16)return null;
    const token=randomUUID(),deadline=now+1500;
    db.prepare('INSERT INTO provider_import_waiters(owner_id,provider,token,deadline) VALUES(?,?,?,?)').run(link.owner,link.provider,token,deadline);
    db.prepare('INSERT INTO provider_import_waiter_bindings VALUES(?,?,?,?,?)').run(token,link.username,link.revision,
      authority.kind==='session'?authority.session_token:null,authority.kind==='grant'?authority.grant_id:null);
    return {token,deadline};
  }).immediate();
}
export function cancelRecentImport(db:Database.Database,token:string){
  db.prepare('DELETE FROM provider_import_waiters WHERE token=?').run(token);
}
export function claimRecentImport(db:Database.Database,link:ImportLink,token:string,authority:()=>void,at:number|undefined,
  alternateBackgroundReady:((link:ImportLink,now:number)=>boolean)|undefined,binding:ProviderWaiterAuthority){
  return db.transaction(()=>{
    const now=at??Date.now();
    authority();
    if(!sameImportLink(db,link))throw Error('linked_account_changed');
    pruneWaiters(db,now);
    if(!db.prepare(`SELECT 1 FROM provider_import_waiters w JOIN provider_import_waiter_bindings b ON b.waiter_token=w.token
      WHERE w.token=? AND w.owner_id=? AND w.provider=? AND b.username=? AND b.link_revision=?
      AND b.session_token IS ? AND b.grant_id IS ?`).get(token,link.owner,link.provider,link.username,link.revision,
        binding.kind==='session'?binding.session_token:null,binding.kind==='grant'?binding.grant_id:null)
      ||compatibleWaiter(db,link.provider,now)?.token!==token)return null;
    const lane=db.prepare('SELECT last_lane,background_until FROM provider_import_dispatch WHERE provider=?').get(link.provider) as {last_lane:string;background_until:number}|undefined;
    if(lane?.last_lane==='manual'&&lane.background_until>now)return null;
    if(lastOwnerProvider(db,link.owner)===link.provider&&alternateBackgroundReady?.(link,now))return null;
    const claim=acquireProviderImport(db,link,now);
    if(!claim)return null;
    cancelRecentImport(db,token);
    db.prepare(`INSERT INTO provider_import_dispatch(provider,last_lane) VALUES(?,'manual')
      ON CONFLICT(provider) DO UPDATE SET last_lane='manual'`).run(link.provider);
    recordOwnerService(db,link,now);
    return claim;
  }).immediate();
}
export function captureImportLink(db:Database.Database,owner:number,provider:Provider):ImportLink|null{
  const field=provider==='chesscom'?'chesscom_username':'lichess_username';
  const row=db.prepare(`SELECT ${field} name,CAST(${field} AS BLOB) bytes,mcp_import_link_revision revision FROM profiles WHERE user_id=?`)
    .get(owner) as {name:string|null;bytes:Buffer|null;revision:number}|undefined;
  if(typeof row?.name!=='string'||!Buffer.isBuffer(row.bytes)||!row.bytes.equals(Buffer.from(row.name,'utf8'))
    ||!Number.isSafeInteger(row.revision)||row.revision<0)return null;
  const username=row.name.trim().toLowerCase();
  if(!(provider==='chesscom'?/^[a-z0-9_-]{2,40}$/:/^[a-z0-9_-]{2,30}$/).test(username))return null;
  return {owner,provider,username,revision:row.revision};
}
export function sameImportLink(db:Database.Database,link:ImportLink){
  const current=captureImportLink(db,link.owner,link.provider);
  return !!current&&current.username===link.username&&current.revision===link.revision;
}
export function acquireProviderImport(db:Database.Database,link:ImportLink,at?:number):ProviderClaim|null{
  return db.transaction(()=>{
    const now=at??Date.now();
    if(!sameImportLink(db,link))throw Error('linked_account_changed');
    if(providerCooling(db,link.provider,now))return null;
    db.prepare('DELETE FROM provider_import_leases WHERE lease_until<=?').run(now);
    if(db.prepare('SELECT 1 FROM provider_import_leases WHERE owner_id=? OR provider=?').get(link.owner,link.provider))return null;
    const token=randomUUID();
    db.prepare('INSERT INTO provider_import_leases VALUES(?,?,?,?)').run(link.owner,link.provider,token,now+LEASE);
    return {...link,token};
  }).immediate();
}
export function providerClaimCurrent(db:Database.Database,claim:ProviderClaim,now=Date.now()){
  return sameImportLink(db,claim)&&!!db.prepare('SELECT 1 FROM provider_import_leases WHERE owner_id=? AND provider=? AND token=? AND lease_until>?')
    .get(claim.owner,claim.provider,claim.token,now);
}
export function renewProviderImport(db:Database.Database,claim:ProviderClaim,at?:number){
  return db.transaction(()=>{
    const now=at??Date.now();
    if(!providerClaimCurrent(db,claim,now))return false;
    return db.prepare('UPDATE provider_import_leases SET lease_until=? WHERE owner_id=? AND token=?').run(now+LEASE,claim.owner,claim.token).changes===1;
  }).immediate();
}
export function releaseProviderImport(db:Database.Database,claim:ProviderClaim){
  return db.prepare('DELETE FROM provider_import_leases WHERE owner_id=? AND token=?').run(claim.owner,claim.token).changes===1;
}
export function providerImportPermit(db:Database.Database,claim:ProviderClaim,authority:()=>void=()=>{},extra?:AbortSignal,completedOnly=false):ImportPermit&{close():void}{
  const controller=new AbortController();
  const signal=AbortSignal.any([controller.signal,...(extra?[extra]:[])]);
  let denial:Error|undefined,closed=false;
  const assert=()=>{
    if(denial)throw denial;
    if(closed)throw Error('import_cancelled');
    authority();
    if(!sameImportLink(db,claim))throw Error('linked_account_changed');
    if(!providerClaimCurrent(db,claim))throw Error('import_lease_lost');
    signal.throwIfAborted();
  };
  const timer=setInterval(()=>{
    try{assert();if(!renewProviderImport(db,claim))throw Error('import_lease_lost');}
    catch(e){denial=e instanceof Error?e:Error('import_cancelled');controller.abort(denial);clearInterval(timer);}
  },2000);
  timer.unref();
  return {signal,assert,completedOnly,onRateLimit(){recordProviderCooldown(db,claim);},close(){
    if(closed)return;
    closed=true;clearInterval(timer);controller.abort();
    // A stale release cannot delete a replacement claim. Busy SQLite leaves
    // the old row charged until its lease expires; no false release proof.
    try{releaseProviderImport(db,claim);}catch(e){console.warn('[provider-import] release deferred',e instanceof Error?e.message:e);}
  }};
}

export type AutomaticPolicy={bootSince:number;bootOnly:boolean};

// The production pump runs every five seconds. Advertise configured demand
// for two pump intervals, never an indefinite reservation after worker exit.
const AUTOMATIC_POLICY_TTL=10_000;
export function advertiseAutomaticPolicy(db:Database.Database,worker:string,policy:AutomaticPolicy|null,now:number){
  if(!db.inTransaction)throw Error('provider_service_requires_transaction');
  db.prepare('DELETE FROM provider_automatic_workers WHERE expires_at<=?').run(now);
  if(!policy){
    db.prepare('DELETE FROM provider_automatic_workers WHERE worker_key=?').run(worker);
    return;
  }
  db.prepare(`INSERT INTO provider_automatic_workers(worker_key,boot_since,boot_only,expires_at) VALUES(?,?,?,?)
    ON CONFLICT(worker_key) DO UPDATE SET boot_since=excluded.boot_since,boot_only=excluded.boot_only,expires_at=excluded.expires_at`)
    .run(worker,policy.bootSince,Number(policy.bootOnly),now+AUTOMATIC_POLICY_TTL);
}

// The union of boot-only policies is represented by the newest boot time.
// Recurring due time is a separate predicate: boot-only can also catch up a
// prior successful import before its next regular due time. These are exact
// owner checks and do not enable automatic work in an unconfigured process.
export function automaticOwnerReady(db:Database.Database,now:number,owner:number,local:AutomaticPolicy|null){
  if(!db.inTransaction)throw Error('provider_service_requires_transaction');
  const active=db.prepare(`SELECT MAX(CASE WHEN boot_only=0 THEN 1 ELSE 0 END) recurring,
    MAX(CASE WHEN boot_only=1 THEN boot_since END) boot_since
    FROM provider_automatic_workers WHERE expires_at>?`).get(now) as {recurring:number|null;boot_since:number|null};
  if((active.recurring===1||local&&!local.bootOnly)&&readyAutomaticImports(db,now,{bootOnly:false,bootSince:0},false,owner).length)return true;
  const boot=local?.bootOnly?Math.max(active.boot_since??0,local.bootSince):active.boot_since;
  return boot!==null&&readyAutomaticImports(db,now,{bootOnly:true,bootSince:boot},false,owner).length>0;
}

// A zero-interval boot sweep may service a profile once per boot, respecting
// retained failure cooldown. Regular scheduling is based on durable due time.
export function readyAutomaticImports(db:Database.Database,now:number,policy:AutomaticPolicy,includeBusy=false,owner?:number):ImportLink[]{
  const rows=db.prepare(`SELECT p.user_id id FROM profiles p
    LEFT JOIN automatic_import_jobs j ON j.owner_id=p.user_id
    LEFT JOIN provider_import_owner_service s ON s.owner_id=p.user_id
    WHERE length(TRIM(p.chesscom_username)) BETWEEN 2 AND 40
      AND TRIM(p.chesscom_username) NOT GLOB '*[^A-Za-z0-9_-]*'
      AND typeof(p.chesscom_username)='text'
      AND length(CAST(TRIM(p.chesscom_username) AS BLOB))=length(TRIM(p.chesscom_username))
      AND typeof(p.mcp_import_link_revision)='integer'
      AND p.mcp_import_link_revision BETWEEN 0 AND 9007199254740991
      AND (j.owner_id IS NULL OR j.link_revision<>p.mcp_import_link_revision OR
        ((@bootOnly=0 OR j.last_attempt_at<@bootSince OR j.token IS NOT NULL) AND
         (j.next_attempt_at<=@now OR (@bootOnly=1 AND j.failures=0 AND j.token IS NULL))))
      AND (@includeBusy=1 OR NOT EXISTS(SELECT 1 FROM provider_import_leases l WHERE l.lease_until>@now
        AND (l.owner_id=p.user_id OR l.provider='chesscom')))
      ${owner===undefined?'':'AND p.user_id=@owner'}
    ORDER BY COALESCE(s.served_at,j.last_attempt_at,0),COALESCE(j.last_attempt_at,0),p.user_id
    LIMIT 64`).all({now,bootSince:policy.bootSince,bootOnly:Number(policy.bootOnly),includeBusy:Number(includeBusy),...(owner===undefined?{}:{owner})}) as {id:number}[];
  return rows.flatMap(row=>{const link=captureImportLink(db,row.id,'chesscom');return link?[link]:[];});
}

export function lastProviderKind(db:Database.Database,provider:Provider){
  return (db.prepare('SELECT last_kind FROM provider_import_turns WHERE provider=?').get(provider) as {last_kind:'auto'|'history'}|undefined)?.last_kind;
}
export function recordProviderService(db:Database.Database,link:ImportLink,kind:'auto'|'history',now:number){
  if(!db.inTransaction)throw Error('provider_service_requires_transaction');
  db.prepare('INSERT INTO provider_import_turns VALUES(?,?) ON CONFLICT(provider) DO UPDATE SET last_kind=excluded.last_kind')
    .run(link.provider,kind);
  recordOwnerService(db,link,now);
  db.prepare(`INSERT INTO provider_import_dispatch(provider,last_lane) VALUES(?,'background')
    ON CONFLICT(provider) DO UPDATE SET last_lane='background'`).run(link.provider);
}

export function claimAutomaticImport(db:Database.Database,at?:number,bootSince=0,selected?:ImportLink):AutoImportClaim|null{
  return db.transaction(()=>{
    const now=at??Date.now();
    if(backgroundYieldsToManual(db,'chesscom',now))return null;
    // Selection is recomputed under the same writer lock. A selected
    // background candidate cannot bypass cooldown, identity or busy checks.
    const links=readyAutomaticImports(db,now,{bootSince,bootOnly:bootSince>0});
    for(const link of links){
      if(selected&&(selected.owner!==link.owner||selected.revision!==link.revision||selected.username!==link.username))continue;
      if(!selected&&db.prepare("SELECT 1 FROM history_import_jobs WHERE state='running' AND next_attempt_at<=? AND (owner_id=? OR provider=?)").get(now,link.owner,link.provider))continue;
      const claim=acquireProviderImport(db,link,now);if(!claim)continue;
      const saved=db.prepare(`INSERT INTO automatic_import_jobs(owner_id,username,link_revision,token,last_attempt_at,next_attempt_at)
        VALUES(?,?,?,?,?,?) ON CONFLICT(owner_id) DO UPDATE SET
        failures=CASE WHEN username=excluded.username AND link_revision=excluded.link_revision THEN failures ELSE 0 END,
        username=excluded.username,link_revision=excluded.link_revision,token=excluded.token,
        last_attempt_at=excluded.last_attempt_at,next_attempt_at=excluded.next_attempt_at RETURNING failures`)
        .get(link.owner,link.username,link.revision,claim.token,now,now) as {failures:number};
      recordProviderService(db,link,'auto',now);
      return {...claim,failures:saved.failures};
    }
    return null;
  }).immediate();
}
export function finishAutomaticImport(db:Database.Database,claim:AutoImportClaim,interval:number,now=Date.now()){
  // Must commit with the imported rows; keep the network lease until finally.
  if(!db.inTransaction)throw Error('import_completion_requires_transaction');
  if(!providerClaimCurrent(db,claim,now))throw Error('import_lease_lost');
  if(db.prepare('UPDATE automatic_import_jobs SET token=NULL,failures=0,next_attempt_at=? WHERE owner_id=? AND token=? AND link_revision=?')
    .run(now+interval,claim.owner,claim.token,claim.revision).changes!==1)throw Error('import_lease_lost');
}
export function failAutomaticImport(db:Database.Database,claim:AutoImportClaim,at?:number){
  return db.transaction(()=>{
    const now=at??Date.now();
    if(!providerClaimCurrent(db,claim,now))return false;
    const failures=Math.min(30,claim.failures+1),delay=Math.min(6*60*60_000,60_000*2**Math.min(12,failures-1));
    return db.prepare('UPDATE automatic_import_jobs SET token=NULL,failures=?,next_attempt_at=? WHERE owner_id=? AND token=?')
      .run(failures,now+delay,claim.owner,claim.token).changes===1;
  }).immediate();
}
