/** Explicit background history jobs survive a restart only while their
 * original browser session and linked-account incarnation remain valid.
 * Committed batches are idempotent; an interrupted attempt replays from
 * the beginning with fresh attempt counters, never claims cumulative counts.
 */
import { db } from '../db.js';
import { config } from '../config.js';
import {createHmac,randomUUID} from 'node:crypto';
import { sessionBelongsTo } from '../auth/sessions.js';
import { getPlayer,listArchives,getMonth } from './chesscom.js';
import { importChessComHistory } from './chesscomHistory.js';
import { streamAllGames, type LichessGame } from './lichess.js';
import { storeLichessGames } from './lichessImport.js';
import {captureImportLink,sameImportLink,acquireProviderImport,providerImportPermit,providerClaimCurrent,type ProviderClaim,type Provider} from './providerImportJobs.js';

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
function statusOf(row:Row):HistoryStatus{
  const value=JSON.parse(row.status_json) as HistoryStatus;
  return {...value,source:row.provider,username:row.username,state:row.state};
}
function rowFor(owner:number,source:Provider){
  return db.prepare('SELECT * FROM history_import_jobs WHERE owner_id=? AND provider=?').get(owner,source) as Row|undefined;
}
export function getHistoryStatus(userId:number,source:HistorySource,username:string):HistoryStatus{
  const row=rowFor(userId,source);
  if(row?.username!==username.toLowerCase())return initial(source,username,'idle');
  if(row.state==='running'&&!authorized(row))return {...statusOf(row),state:'error',error:'linked_account_changed'};
  return statusOf(row);
}
function publicError(error:unknown,source:Provider):string{
  const code=error instanceof Error?error.message:String(error);
  if(['linked_account_changed','player_not_found','rate_limited','chesscom_429','analysis_session_revoked'].includes(code))
    return code==='chesscom_429'?'rate_limited':code;
  return source==='chesscom'?'chesscom_unavailable':'lichess_unavailable';
}
function claim(){
  return db.transaction(()=>{
    const now=Date.now();
    const rows=db.prepare(`SELECT h.* FROM history_import_jobs h WHERE state='running' AND next_attempt_at<=?
      AND NOT EXISTS(SELECT 1 FROM provider_import_leases l WHERE l.lease_until>?
        AND (l.owner_id=h.owner_id OR l.provider=h.provider))
      ORDER BY last_attempt_at,owner_id,provider LIMIT 64`).all(now,now) as Row[];
    for(const row of rows){
      if(!authorized(row)){
        const status={...statusOf(row),state:'error',error:'linked_account_changed',updatedAt:clock()};
        db.prepare("UPDATE history_import_jobs SET state='error',status_json=?,token=NULL,session_token=NULL,session_proof='' WHERE job_id=?").run(JSON.stringify(status),row.job_id);
        continue;
      }
      const lease=acquireProviderImport(db,link(row));
      if(!lease)continue;
      const status=initial(row.provider,row.username,'running');
      db.prepare('UPDATE history_import_jobs SET token=?,status_json=?,last_attempt_at=? WHERE job_id=?')
        .run(lease.token,JSON.stringify(status),Date.now(),row.job_id);
      return {row,lease,status};
    }
    return null;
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
async function processHistory(row:Row,lease:ProviderClaim,job:HistoryStatus){
  const permit=providerImportPermit(db,lease,()=>{
    if(!authorized(row))throw Error('linked_account_changed');
    if(!db.prepare("SELECT 1 FROM history_import_jobs WHERE job_id=? AND token=? AND state='running'").get(row.job_id,lease.token))
      throw Error('import_lease_lost');
  });
  try{
    permit.assert();
    const username=row.username;
    if(row.provider==='chesscom'){
      if(!await getPlayer(username,permit))throw Error('player_not_found');
      const result=await importChessComHistory(db,row.owner_id,username,{
        archives:name=>listArchives(name,permit),month:url=>getMonth(url,permit),verifyAccount:()=>permit.assert(),
        commitMonth:({archives,completed,fetched,added,duplicates,skipped})=>{
          job.total=archives;job.completed=completed;job.fetched+=fetched;job.imported+=added;
          job.duplicates+=duplicates;job.skipped+=skipped;job.updatedAt=clock();
          saveStatus(row,lease,job);
        },
      });
      job.total=result.archives;
    }else{
      let batch:LichessGame[]=[];
      const flush=()=>{
        if(!batch.length)return;
        storeLichessGames(row.owner_id,username,batch,permit,result=>{
          job.fetched+=result.total;job.imported+=result.imported;job.duplicates+=result.duplicates;
          job.skipped+=result.skipped;job.enriched+=result.enriched;job.completed++;job.updatedAt=clock();
          saveStatus(row,lease,job);
        });
        batch=[];
      };
      for await(const game of streamAllGames(username,undefined,undefined,permit)){
        permit.assert();batch.push(game);if(batch.length>=100)flush();
      }
      flush();job.total=job.fetched;
    }
    db.transaction(()=>{
      permit.assert();
      saveStatus(row,lease,{...job,state:'complete',updatedAt:clock()});
    }).immediate();
  }catch(error){
    // Only the original attempt can publish its failure; an expired claim
    // cannot overwrite the replacement attempt's status. Read committed
    // counters rather than an in-memory increment from a rolled-back batch.
    db.transaction(()=>{
      const current=db.prepare("SELECT * FROM history_import_jobs WHERE job_id=? AND token=? AND state='running'").get(row.job_id,lease.token) as Row|undefined;
      if(!current)return;
      const owns=db.prepare('SELECT 1 FROM provider_import_leases WHERE owner_id=? AND token=? AND lease_until>?').get(lease.owner,lease.token,Date.now());
      if(!owns)return;
      const message=error instanceof Error?error.message:String(error);
      const retry=authorized(current)&&current.failures<4&&
        /^(?:chesscom_(?:408|425|429|500|502|503|504)|lichess_(?:408|429|500|502|503|504)|rate_limited|fetch failed)$/.test(message);
      const status={...statusOf(current),state:retry?'running':'error',error:publicError(error,row.provider),updatedAt:clock()};
      const failures=current.failures+1;
      db.prepare(`UPDATE history_import_jobs SET state=?,status_json=?,token=NULL,failures=?,next_attempt_at=?,
        session_token=CASE WHEN ? THEN session_token ELSE NULL END,
        session_proof=CASE WHEN ? THEN session_proof ELSE '' END
        WHERE job_id=? AND token=?`)
        .run(status.state,JSON.stringify(status),failures,retry?Date.now()+Math.min(3600000,60000*2**(failures-1)):0,Number(retry),Number(retry),row.job_id,lease.token);
    }).immediate();
    console.warn('[history-import]',row.provider,row.owner_id,error instanceof Error?error.message:error);
  }finally{permit.close();}
}

let running:Promise<void>|null=null;
export function kickHistoryImports(){
  if(!running)running=(async()=>{
    for(let i=0;i<3;i++){
      const work=claim();if(!work)break;
      await processHistory(work.row,work.lease,work.status);
    }
  })().catch(e=>console.error('[history-import]',e)).finally(()=>{running=null;});
  return running;
}
export function startHistoryImportWorker(){
  setTimeout(()=>void kickHistoryImports(),1000).unref();
  setInterval(()=>void kickHistoryImports(),5000).unref();
}
export function startHistoryImport(userId:number,source:HistorySource,username:string,signedSession:string):HistoryStatus{
  const status=db.transaction(()=>{
    if(!sessionBelongsTo(signedSession,userId))throw Error('analysis_session_revoked');
    const authority=captureImportLink(db,userId,source);
    if(!authority||authority.username!==username.toLowerCase())throw Error('linked_account_changed');
    const existing=rowFor(userId,source);
    if(existing?.state==='running'&&authorized(existing)&&existing.link_revision===authority.revision)return statusOf(existing);
    const next=initial(source,authority.username,'running');
    const token=signedSession.split('.')[0]!;
    const jobId=randomUUID();
    db.prepare(`INSERT INTO history_import_jobs(owner_id,provider,username,link_revision,job_id,session_token,session_proof,state,status_json)
      VALUES(?,?,?,?,?,?,?,'running',?) ON CONFLICT(owner_id,provider) DO UPDATE SET
      username=excluded.username,link_revision=excluded.link_revision,job_id=excluded.job_id,session_token=excluded.session_token,
      session_proof=excluded.session_proof,state='running',status_json=excluded.status_json,token=NULL,last_attempt_at=0,failures=0,next_attempt_at=0`)
      .run(userId,source,authority.username,authority.revision,jobId,token,proof(token,jobId,userId,source,authority.username,authority.revision),JSON.stringify(next));
    return next;
  }).immediate();
  void kickHistoryImports();
  return status;
}
