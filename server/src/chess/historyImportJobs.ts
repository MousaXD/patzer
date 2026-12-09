/** Explicit background history jobs survive a restart only while their
 * original browser session and linked-account incarnation remain valid.
 * Chess.com commits a durable month receipt with its batch and progress;
 * resumed claims skip those months. Lichess bounded date ranges retain
 * per-game receipts; interrupted ranges can replay without double counting.
 */
import { db } from '../db.js';
import { config } from '../config.js';
import {createHmac,randomUUID} from 'node:crypto';
import { sessionBelongsTo } from '../auth/sessions.js';
import { getPlayer,listArchives,getMonth } from './chesscom.js';
import { importChessComHistory,retryableChessComHistory } from './chesscomHistory.js';
import { streamAllGames, type LichessGame } from './lichess.js';
import { storeLichessGames } from './lichessImport.js';
import {captureImportLink,sameImportLink,acquireProviderImport,providerImportPermit,providerClaimCurrent,
  readyAutomaticImports,lastProviderKind,recordProviderService,claimAutomaticImport,finishAutomaticImport,failAutomaticImport,
  noteBackgroundDemand,backgroundYieldsToManual,providerLaneFree,readyManualOwner,backgroundOwnerEligible,
  advertiseAutomaticPolicy,automaticOwnerReady,
  type AutomaticPolicy,type AutoImportClaim,type ProviderClaim,type Provider} from './providerImportJobs.js';
import {importChessComGames} from './chesscomImport.js';
import {applicationDrain,scheduleUntilDrain} from '../applicationDrain.js';

export type HistorySource = Provider;
export interface HistoryStatus {
  source: HistorySource;
  username: string;
  state: 'idle' | 'running' | 'complete' | 'error';
  fetched: number;
  imported: number;
  duplicates: number;
  skipped: number;
  enriched: number;
  completed: number;
  total: number | null;
  unit: 'months' | 'games';
  error?: string;
  updatedAt?: string;
}
type Row={owner_id:number;provider:Provider;username:string;link_revision:number;job_id:string;
  session_token:string|null;session_proof:string;state:HistoryStatus['state'];status_json:string;token:string|null;
  failures:number;next_attempt_at:number};
const clock=()=>new Date().toISOString();
// The documented Lichess API accepts since/until in epoch milliseconds.
// Use overlapping complete ranges, not an exclusive timestamp cursor:
// multiple games can share a creation time. Omit since for the oldest
// range (account creation can precede the API's explicit minimum).
const LICHESS_MIN=1356998400070;
const LICHESS_SLICE=300;
type DateRange={lo:number;hi:number};
const initial=(source:Provider,username:string,state:HistoryStatus['state']):HistoryStatus=>({
  source,username,state,fetched:0,imported:0,duplicates:0,skipped:0,enriched:0,completed:0,total:null,
  unit:source==='chesscom'?'months':'games',updatedAt:clock(),
});
const proof=(token:string,jobId:string,owner:number,provider:Provider,username:string,revision:number)=>
  createHmac('sha256',config.sessionSecret).update(JSON.stringify(['history-import-session-v2',token,jobId,owner,provider,username,revision])).digest('hex');
const link=(row:Row)=>({owner:row.owner_id,provider:row.provider,username:row.username,revision:row.link_revision});
function authorized(row:Row){
  return sameImportLink(db,link(row))&&!!row.session_token&&row.session_proof===proof(row.session_token,row.job_id,row.owner_id,row.provider,row.username,row.link_revision)&&
    !!db.prepare(`SELECT 1 FROM sessions WHERE token=? AND user_id=? AND datetime(expires_at)>datetime('now')
      AND datetime(last_active_at)>datetime('now','-7 days')`).get(row.session_token,row.owner_id);
}
// A damaged durable receipt must not block unrelated owners or turn arbitrary
// stored JSON into a successful progress report. Keep committed games intact;
// a new explicit import can safely deduplicate them.
function readStatus(row:Row):HistoryStatus|null{
  try{
    if(typeof row.status_json!=='string'||row.status_json.length>16_384)return null;
    const value=JSON.parse(row.status_json) as Record<string,unknown>|null;
    if(!value||typeof value!=='object'||Array.isArray(value))return null;
    const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
    const {fetched,imported,duplicates,skipped,enriched,completed,total,unit,updatedAt,error}=value;
    const expectedUnit=row.provider==='chesscom'?'months':'games';
    if(!count(fetched)||!count(imported)||!count(duplicates)||!count(skipped)||!count(enriched)||!count(completed)||
      (total!==null&&!count(total))||unit!==expectedUnit||
      (updatedAt!==undefined&&(typeof updatedAt!=='string'||!Number.isFinite(Date.parse(updatedAt))))||
      (error!==undefined&&(typeof error!=='string'||!['linked_account_changed','player_not_found','rate_limited','analysis_session_revoked','chesscom_unavailable','lichess_unavailable','invalid_import_status'].includes(error))))return null;
    return {source:row.provider,username:row.username,state:row.state,fetched,imported,duplicates,skipped,enriched,completed,total,unit:expectedUnit,
      ...(typeof updatedAt==='string'?{updatedAt}:{}),...(typeof error==='string'?{error}:{})};
  }catch{return null;}
}
function damagedStatus(row:Row):HistoryStatus{
  return {...initial(row.provider,row.username,'error'),error:'invalid_import_status'};
}
function statusOf(row:Row):HistoryStatus{
  return readStatus(row)??damagedStatus(row);
}
function rowFor(owner:number,source:Provider){
  return db.prepare('SELECT * FROM history_import_jobs WHERE owner_id=? AND provider=?').get(owner,source) as Row|undefined;
}
export function getHistoryStatus(userId:number,source:HistorySource,username:string):HistoryStatus{
  const row=rowFor(userId,source);
  if(row?.username!==username.toLowerCase())return initial(source,username,'idle');
  if(!sameImportLink(db,link(row)))return {...initial(source,username,'error'),error:'linked_account_changed'};
  if(row.state==='running'&&!authorized(row))
    return {...statusOf(row),state:'error',error:'linked_account_changed'};
  return statusOf(row);
}
function publicError(error:unknown,source:Provider):string{
  const code=error instanceof Error?error.message:String(error);
  if(['linked_account_changed','player_not_found','rate_limited','chesscom_429','analysis_session_revoked'].includes(code))
    return code==='chesscom_429'?'rate_limited':code;
  return source==='chesscom'?'chesscom_unavailable':'lichess_unavailable';
}
let automaticPolicy:(AutomaticPolicy&{interval:number})|null=null;
const automaticWorkerKey=randomUUID();
export function enableAutomaticImports(interval:number,bootSince:number,bootOnly:boolean){
  if(!Number.isSafeInteger(interval)||interval<=0)throw Error('invalid_import_interval');
  if(!Number.isSafeInteger(bootSince)||bootSince<0)throw Error('invalid_import_boot_time');
  const policy={interval,bootSince,bootOnly};
  db.transaction(()=>advertiseAutomaticPolicy(db,automaticWorkerKey,policy,Date.now())).immediate();
  automaticPolicy=policy;
}
type Work={kind:'history';row:Row;lease:ProviderClaim;status:HistoryStatus;months:Set<string>}|
  {kind:'auto';job:AutoImportClaim;interval:number};
function readyHistoryRows(provider:Provider,now:number,retireInvalid:boolean,owner?:number):Row[]{
    const rows=db.prepare(`SELECT h.* FROM history_import_jobs h
      LEFT JOIN provider_import_owner_service s ON s.owner_id=h.owner_id
      WHERE h.provider=? AND state='running' AND next_attempt_at<=?
        AND NOT EXISTS(SELECT 1 FROM provider_import_leases l
          WHERE l.owner_id=h.owner_id AND l.provider<>h.provider AND l.lease_until>?)
        ${owner===undefined?'':'AND h.owner_id=?'}
      ORDER BY COALESCE(s.served_at,h.last_attempt_at),h.last_attempt_at,h.owner_id,h.provider LIMIT 64`)
      .all(provider,now,now,...(owner===undefined?[]:[owner])) as Row[];
    const valid:Row[]=[];
    for(const row of rows){
      const status=readStatus(row);
      if(!status||!authorized(row)){
        if(!retireInvalid)continue;
        const invalid=status?{...status,state:'error',error:'linked_account_changed',updatedAt:clock()}:damagedStatus(row);
        db.prepare("UPDATE history_import_jobs SET state='error',status_json=?,token=NULL,session_token=NULL,session_proof='' WHERE job_id=?").run(JSON.stringify(invalid),row.job_id);
        continue;
      }
      // An active claim is still demand, but not eligible for another lease.
      valid.push(row);
    }
    return valid;
}
// Keep the bounded dispatch window for selection, but do not treat an
// absent owner in that window as evidence of no ready opposite work.
// Both history and automatic checks use their normal due/identity predicates,
// narrowed by owner before LIMIT. No job is retired by this read.
function ownerBackgroundReady(provider:Provider,owner:number,now:number){
  if(readyHistoryRows(provider,now,false,owner).length)return true;
  return provider==='chesscom'&&automaticOwnerReady(db,now,owner,automaticPolicy);
}
/** The recent-import route calls this inside the same claim transaction.
 * Authorization and ready times are rechecked rather than trusting a
 * process-local demand flag or an unverified history row. */
export function alternateBackgroundReady(candidate:Pick<ProviderClaim,'owner'|'provider'>,now:number){
  if(!db.inTransaction)throw Error('provider_service_requires_transaction');
  const other:Provider=candidate.provider==='chesscom'?'lichess':'chesscom';
  if(!providerLaneFree(db,other,now)||backgroundYieldsToManual(db,other,now))return false;
  return ownerBackgroundReady(other,candidate.owner,now);
}
function claim(provider:Provider):Work|null{
  return db.transaction(():Work|null=>{
    const now=Date.now();
    const valid=readyHistoryRows(provider,now,true);
    const policy=provider==='chesscom'?automaticPolicy:null;
    if(policy)advertiseAutomaticPolicy(db,automaticWorkerKey,policy,now);
    const allAuto=policy?readyAutomaticImports(db,now,policy,true):[];
    noteBackgroundDemand(db,provider,valid.length>0||allAuto.length>0,now);
    if(!providerLaneFree(db,provider,now)||backgroundYieldsToManual(db,provider,now))return null;
    // Both pumps observe the same durable owner turn. Prefer the other
    // provider only when it can actually claim an authorized ready owner;
    // leave this lane available for unrelated owners and for work when the
    // other provider is occupied, cooling down, or has no compatible demand.
    const other:Provider=provider==='chesscom'?'lichess':'chesscom';
    const alternateManual=readyManualOwner(db,other,now);
    const alternateAvailable=providerLaneFree(db,other,now)&&!backgroundYieldsToManual(db,other,now);
    const alternateReady=(owner:number)=>alternateAvailable&&ownerBackgroundReady(other,owner,now);
    const allowed=(candidate:Pick<ProviderClaim,'owner'|'provider'>)=>backgroundOwnerEligible(db,candidate,alternateReady,alternateManual);
    const auto=policy?readyAutomaticImports(db,now,policy).find(allowed):undefined;
    if(policy?.bootOnly&&!auto&&!allAuto.length){
      advertiseAutomaticPolicy(db,automaticWorkerKey,null,now);
      automaticPolicy=null;
    }
    const history=valid.find(row=>allowed(link(row))&&!db.prepare('SELECT 1 FROM provider_import_leases WHERE lease_until>? AND (owner_id=? OR provider=?)').get(now,row.owner_id,provider));
    // Alternate ready Chess.com lanes, regardless of the rate of arrivals.
    // Separate provider pumps allow an unrelated owner to progress while
    // a long Lichess export waits on network I/O. The DB still excludes
    // simultaneous claims for the same provider OR owner.
    const useAuto=!!auto&&(!history||lastProviderKind(db,'chesscom')==='history');
    if(useAuto){
      const job=claimAutomaticImport(db,now,policy!.bootOnly?policy!.bootSince:0,auto);
      return job?{kind:'auto',job,interval:policy!.interval}:null;
    }
    const row=history;
    if(!row)return null;
    const lease=acquireProviderImport(db,link(row),now);
    if(!lease)return null;
    const months=new Set((db.prepare('SELECT archive FROM history_import_months WHERE job_id=?').all(row.job_id) as {archive:string}[]).map(m=>m.archive));
    const ranges=row.provider==='lichess'&&db.prepare('SELECT 1 FROM history_import_lichess_ranges WHERE job_id=?').get(row.job_id);
    const status=row.provider==='chesscom'&&months.size||ranges?statusOf(row):initial(row.provider,row.username,'running');
    if(row.provider==='lichess'&&!ranges)
      db.prepare('INSERT INTO history_import_lichess_ranges VALUES(?,?,?)').run(row.job_id,0,now+1);
    delete status.error;
    db.prepare('UPDATE history_import_jobs SET token=?,status_json=?,last_attempt_at=? WHERE job_id=?')
      .run(lease.token,JSON.stringify(status),now,row.job_id);
    recordProviderService(db,link(row),'history',now);
    return {kind:'history',row,lease,status,months};
  }).immediate();
}
function saveStatus(row:Row,lease:ProviderClaim,status:HistoryStatus){
  if(!providerClaimCurrent(db,lease)||!authorized(row))throw Error('linked_account_changed');
  const terminal=status.state!=='running';
  if(db.prepare(`UPDATE history_import_jobs SET state=?,status_json=?,
    token=CASE WHEN ? THEN NULL ELSE token END,
    session_token=CASE WHEN ? THEN NULL ELSE session_token END,
    session_proof=CASE WHEN ? THEN '' ELSE session_proof END
    WHERE job_id=? AND token=? AND state='running'`)
    .run(status.state,JSON.stringify(status),Number(terminal),Number(terminal),Number(terminal),row.job_id,lease.token).changes!==1)throw Error('import_lease_lost');
}
async function processHistory(row:Row,lease:ProviderClaim,job:HistoryStatus,months:Set<string>){
  const permit=providerImportPermit(db,lease,()=>{
    if(!authorized(row))throw Error('linked_account_changed');
    if(!db.prepare("SELECT 1 FROM history_import_jobs WHERE job_id=? AND token=? AND state='running'").get(row.job_id,lease.token))
      throw Error('import_lease_lost');
  },applicationDrain.signal);
  try{
    permit.assert();
    const username=row.username;
    if(row.provider==='chesscom'){
      if(!await getPlayer(username,permit))throw Error('player_not_found');
      const result=await importChessComHistory(db,row.owner_id,username,{
        archives:name=>listArchives(name,permit),month:url=>getMonth(url,permit),verifyAccount:()=>permit.assert(),
        alreadyCompleted:months,maxMonths:2,durableRetry:true,
        commitMonth:({archive,archives,completed,fetched,added,duplicates,skipped})=>{
          db.prepare('INSERT INTO history_import_months(job_id,archive) VALUES(?,?)').run(row.job_id,archive);
          job.total=archives;job.completed=months.size+completed;job.fetched+=fetched;job.imported+=added;
          job.duplicates+=duplicates;job.skipped+=skipped;job.updatedAt=clock();
          saveStatus(row,lease,job);
        },
      });
      job.total=result.archives;
      job.completed=months.size+result.completed;
      if(job.completed<result.archives){
        // Yield between bounded slices. Status stays running; the next
        // claimant must still possess the original session and link proof.
        db.transaction(()=>{
          permit.assert();
          saveStatus(row,lease,job);
          db.prepare('UPDATE history_import_jobs SET token=NULL,failures=0,next_attempt_at=0 WHERE job_id=? AND token=?')
            .run(row.job_id,lease.token);
        }).immediate();
        return;
      }
    }else{
      const range=db.prepare('SELECT lo,hi FROM history_import_lichess_ranges WHERE job_id=? ORDER BY hi DESC,lo DESC LIMIT 1').get(row.job_id) as DateRange|undefined;
      if(!range)throw Error('invalid_export_range');
      const receipts=db.prepare('SELECT created_at FROM history_import_lichess_receipts WHERE job_id=? AND game_id=?');
      const remember=db.prepare('INSERT INTO history_import_lichess_receipts VALUES(?,?,?)');
      let batch:LichessGame[]=[];
      const flush=()=>{
        if(!batch.length)return;
        storeLichessGames(row.owner_id,username,batch,permit,result=>{
          for(const game of batch)remember.run(row.job_id,game.id,game.createdAt);
          job.fetched+=result.total;job.imported+=result.imported;job.duplicates+=result.duplicates;
          job.skipped+=result.skipped;job.enriched+=result.enriched;job.completed++;job.updatedAt=clock();
          saveStatus(row,lease,job);
        });
        batch=[];
      };
      let count=0,split=false;
      const pending=new Map<string,number>();
      try{for await(const game of streamAllGames(username,undefined,undefined,permit,{
        since:range.lo?Math.max(LICHESS_MIN,range.lo-1):undefined,until:range.hi+1,maxMs:45_000
      })){
        permit.assert();
        if(typeof game.id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(game.id)||
          !Number.isSafeInteger(game.createdAt)||game.createdAt<=0)throw Error('invalid_export');
        // Accept either inclusive or exclusive API boundaries, but never
        // certify a range from a response that escaped its requested bounds.
        if(game.createdAt<(range.lo?Math.max(LICHESS_MIN,range.lo-1):0)||
          game.createdAt>range.hi+1)throw Error('invalid_export_range');
        // 301st record is a lookahead, never part of the committed slice.
        if(count++===LICHESS_SLICE){split=true;break;}
        const previous=pending.get(game.id)??(receipts.get(row.job_id,game.id) as {created_at:number}|undefined)?.created_at;
        if(previous!==undefined){if(previous!==game.createdAt)throw Error('invalid_export');continue;}
        pending.set(game.id,game.createdAt);
        batch.push(game);if(batch.length>=100)flush();
      }}catch(e){
        // A slowly trickling export also yields. With no progress, retry
        // the same range after durable backoff instead of subdividing forever.
        if(!(e instanceof Error&&['lichess_slice_timeout','lichess_slice_too_large'].includes(e.message)&&count>0))throw e;
        split=true;
      }
      flush();
      // Range coverage changes atomically with the job's status. A crash
      // before this transaction simply repeats a bounded slice; receipts
      // prevent recounting. A dense unsplittable range is a visible error.
      db.transaction(()=>{
        permit.assert();
        if(split){
          const lower=range.lo||LICHESS_MIN;
          const mid=Math.floor((lower+range.hi)/2);
          if(mid<=lower||mid>=range.hi)throw Error('invalid_export_range_density');
          db.prepare('INSERT INTO history_import_lichess_ranges VALUES(?,?,?),(?,?,?)')
            .run(row.job_id,range.lo,mid,row.job_id,mid,range.hi);
        }
        if(db.prepare('DELETE FROM history_import_lichess_ranges WHERE job_id=? AND lo=? AND hi=?')
          .run(row.job_id,range.lo,range.hi).changes!==1)throw Error('import_lease_lost');
        const more=!!db.prepare('SELECT 1 FROM history_import_lichess_ranges WHERE job_id=?').get(row.job_id);
        if(!more)job.total=job.fetched;
        saveStatus(row,lease,{...job,state:more?'running':'complete',updatedAt:clock()});
        if(more)db.prepare('UPDATE history_import_jobs SET token=NULL,failures=0,next_attempt_at=0 WHERE job_id=? AND token=?').run(row.job_id,lease.token);
      }).immediate();
      return;
    }
    db.transaction(()=>{
      permit.assert();
      saveStatus(row,lease,{...job,state:'complete',updatedAt:clock()});
    }).immediate();
  }catch(error){
    // Keep committed checkpoints and the original authority on orderly
    // cancellation. The next dispatcher reclaims after the owned permit
    // closes (or its lease expires); do not charge a provider failure.
    if(applicationDrain.draining)return;
    // Only the original attempt can publish its failure; an expired claim
    // cannot overwrite the replacement attempt's status. Read committed
    // counters rather than an in-memory increment from a rolled-back batch.
    db.transaction(()=>{
      const current=db.prepare("SELECT * FROM history_import_jobs WHERE job_id=? AND token=? AND state='running'").get(row.job_id,lease.token) as Row|undefined;
      if(!current)return;
      const owns=db.prepare('SELECT 1 FROM provider_import_leases WHERE owner_id=? AND token=? AND lease_until>?').get(lease.owner,lease.token,Date.now());
      if(!owns)return;
      const message=error instanceof Error?error.message:String(error);
      const capacityBusy=row.provider==='lichess'&&message==='lichess_local_busy';
      const committed=readStatus(current);
      const retry=!!committed&&authorized(current)&&(capacityBusy||current.failures<4&&
        (row.provider==='chesscom'?retryableChessComHistory(error):
        /^(?:lichess_(?:408|429|500|502|503|504|slice_timeout|idle_timeout)|rate_limited|fetch failed)$/.test(message)));
      const status=committed?{...committed,state:retry?'running':'error',error:publicError(error,row.provider),updatedAt:clock()}:damagedStatus(current);
      const failures=current.failures+(capacityBusy?0:1);
      db.prepare(`UPDATE history_import_jobs SET state=?,status_json=?,token=NULL,failures=?,next_attempt_at=?,
        session_token=CASE WHEN ? THEN session_token ELSE NULL END,
        session_proof=CASE WHEN ? THEN session_proof ELSE '' END
        WHERE job_id=? AND token=?`)
        .run(status.state,JSON.stringify(status),failures,retry?Date.now()+(capacityBusy?5000:Math.min(3600000,60000*2**(failures-1))):0,Number(retry),Number(retry),row.job_id,lease.token);
    }).immediate();
    console.warn('[history-import]',row.provider,row.owner_id,publicError(error,row.provider));
  }finally{permit.close();}
}

const running:Partial<Record<Provider,Promise<void>>>={};
function kickProvider(provider:Provider){
  if(!running[provider]){
    const release=applicationDrain.enter();
    if(!release)return Promise.resolve();
    running[provider]=(async()=>{
    for(let i=0;i<3&&!applicationDrain.draining;i++){
      const work=claim(provider);if(!work)break;
      if(work.kind==='history')await processHistory(work.row,work.lease,work.status,work.months);
      else{
        const permit=providerImportPermit(db,work.job,undefined,applicationDrain.signal);
        try{
          await importChessComGames(work.job.owner,work.job.username,20,permit,
            ()=>finishAutomaticImport(db,work.job,work.interval));
        }catch(e){
          if(!applicationDrain.draining){
            failAutomaticImport(db,work.job);
            console.warn('[chesscom-sync]',work.job.owner,publicError(e,'chesscom'));
          }
        }finally{permit.close();}
      }
    }
    })().catch(()=>console.error('[history-import]',provider,'worker_failed')).finally(()=>{delete running[provider];release();});
  }
  return running[provider]!;
}
export function kickHistoryImports(){
  return Promise.all([kickProvider('chesscom'),kickProvider('lichess')]).then(()=>undefined);
}
export function startHistoryImportWorker(){
  scheduleUntilDrain(()=>void kickHistoryImports(),1000,5000);
}
export function startHistoryImport(userId:number,source:HistorySource,username:string,signedSession:string):HistoryStatus{
  const status=db.transaction(()=>{
    if(!sessionBelongsTo(signedSession,userId))throw Error('analysis_session_revoked');
    const authority=captureImportLink(db,userId,source);
    if(!authority||authority.username!==username.toLowerCase())throw Error('linked_account_changed');
    const existing=rowFor(userId,source);
    if(existing?.state==='running'&&authorized(existing)&&existing.link_revision===authority.revision){
      const status=readStatus(existing);
      if(status)return status;
    }
    const next=initial(source,authority.username,'running');
    const token=signedSession.split('.')[0]!;
    const jobId=randomUUID();
    if(existing){
      db.prepare('DELETE FROM history_import_months WHERE job_id=?').run(existing.job_id);
      db.prepare('DELETE FROM history_import_lichess_ranges WHERE job_id=?').run(existing.job_id);
      db.prepare('DELETE FROM history_import_lichess_receipts WHERE job_id=?').run(existing.job_id);
    }
    db.prepare(`INSERT INTO history_import_jobs(owner_id,provider,username,link_revision,job_id,session_token,session_proof,state,status_json)
      VALUES(?,?,?,?,?,?,?,'running',?) ON CONFLICT(owner_id,provider) DO UPDATE SET
      username=excluded.username,link_revision=excluded.link_revision,job_id=excluded.job_id,session_token=excluded.session_token,
      session_proof=excluded.session_proof,state='running',status_json=excluded.status_json,token=NULL,failures=0,next_attempt_at=0`)
      .run(userId,source,authority.username,authority.revision,jobId,token,proof(token,jobId,userId,source,authority.username,authority.revision),JSON.stringify(next));
    return next;
  }).immediate();
  void kickProvider(source);
  return status;
}
