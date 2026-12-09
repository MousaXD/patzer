import { createHash } from 'node:crypto';
import { db } from '../db.js';
import { sessionBelongsTo } from '../auth/sessions.js';

type Result = { status: 200 | 400 | 404 | 409; body: object };

/** Owner-scoped, atomic command+receipt. Identical retries return the exact
 * prior answer before inspecting current queue state. Failed commands remain
 * retryable; reusing an ID for a different payload never changes progress. */
export function openingReceipt(
  owner: number, cookie:string|undefined, operationId: string | undefined, request: unknown,
  execute: () => Result,
): Result {
  return db.transaction((): Result => {
    // Body parsing may have yielded after requireAuth. Replay is a private
    // read as well as a possible mutation; fence both under the same lock.
    if(!cookie||!sessionBelongsTo(cookie,owner))return {status:409,body:{error:'session_revoked'}};
    const hash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    if (operationId) {
      const prior = db.prepare('SELECT request_hash,response_json FROM opening_save_receipts WHERE user_id=? AND operation_id=?')
        .get(owner, operationId) as { request_hash: string; response_json: string } | undefined;
      if (prior) {
        if (prior.request_hash !== hash) return { status: 409, body: { error:'operation_conflict' } };
        return { status:200, body:JSON.parse(prior.response_json) as object };
      }
    }
    const result = execute();
    if (operationId && result.status === 200) {
      db.prepare('INSERT INTO opening_save_receipts(user_id,operation_id,request_hash,response_json) VALUES(?,?,?,?)')
        .run(owner,operationId,hash,JSON.stringify(result.body));
    }
    return result;
  }).immediate();
}

/** The immutable opening command ledger is the authority for history. Queue
 * rows can be removed, replaced or rescheduled, so they cannot prove an old
 * save. An event gives the original study day only when the command actually
 * produced one; a successful no-op review has no recorded study day. */
type OpeningReceiptRow={
  operation_id:string;request_hash:string;response_json:string|null;created_at:string;
  card_id:number|null;study_day:string|null;verdict:string|null;counted:number|null;
};
export type OpeningReceiptSummary={
  operation_id:string;kind:'drill_miss'|'review_first_try'|'review_answer';
  result:'queued'|'wrong_first_try'|'correct'|'incorrect';
  card_id:number|null;study_day:string|null;counted:boolean;recorded_at:string;
};
// Never materialize an unbounded saved blob in JS, even if a database row has
// been corrupted. A legitimate miss/review answer is much smaller than 2 KiB.
const openingReceiptColumns=`r.operation_id,r.request_hash,
  CASE WHEN length(CAST(r.response_json AS BLOB)) BETWEEN 2 AND 2048 THEN r.response_json ELSE NULL END AS response_json,
  r.created_at,
  e.card_id,e.study_day,e.verdict,e.counted`;
const openingReceiptJoin=`FROM opening_save_receipts r
  LEFT JOIN opening_practice_events e ON e.user_id=r.user_id AND e.operation_id=r.operation_id
  WHERE r.user_id=?`;

function projectOpeningReceipt(row:OpeningReceiptRow):OpeningReceiptSummary|null{
  const timestamp=typeof row.created_at==='string'&&
    /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(row.created_at);
  const validTimestamp=!!timestamp&&Number(timestamp[2])<24&&Number(timestamp[3])<60&&Number(timestamp[4])<60&&
    !Number.isNaN(Date.parse(timestamp[1]+'T00:00:00Z'))&&
    new Date(timestamp[1]+'T00:00:00Z').toISOString().slice(0,10)===timestamp[1];
  if(!/^[a-f0-9]{64}$/.test(row.request_hash)||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.operation_id)||
    !validTimestamp||row.response_json===null||
    (row.study_day!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(row.study_day))||
    (row.card_id!==null&&(!Number.isSafeInteger(row.card_id)||row.card_id<=0))||
    (row.counted!==null&&row.counted!==0&&row.counted!==1)||
    (row.card_id===null)!==(row.study_day===null)||
    (row.verdict===null)!==(row.counted===null))return null;
  try{
    const body=JSON.parse(row.response_json) as Record<string,unknown>;
    if(!body||typeof body!=='object'||Array.isArray(body))return null;
    let kind:OpeningReceiptSummary['kind'],result:OpeningReceiptSummary['result'];
    if(body.ok===true&&Object.keys(body).length===1){
      kind='drill_miss';result='queued';
      if(row.verdict!==null&&(row.verdict!=='miss'||row.counted!==0))return null;
    }else if(body.correct===false&&body.retry===true&&Object.keys(body).length===2){
      kind='review_first_try';result='wrong_first_try';
      if(row.verdict!==null&&(row.verdict!=='first_miss'||row.counted!==0))return null;
    }else if(typeof body.correct==='boolean'&&typeof body.expected_san==='string'&&
      body.expected_san.length>0&&body.expected_san.length<=20&&
      typeof body.expected_uci==='string'&&/^[a-h][1-8][a-h][1-8][nbrq]?$/.test(body.expected_uci)&&
      Number.isSafeInteger(body.streak)&&typeof body.learned==='boolean'&&body.retry===undefined){
      kind='review_answer';result=body.correct?'correct':'incorrect';
      if(row.verdict!==null&&
        (!['independent_recall','assisted_recall','miss','reveal'].includes(row.verdict)||
          row.counted!==1||
          (body.correct!==['independent_recall','assisted_recall'].includes(row.verdict))))return null;
    }else return null;
    // Never return response_json: it can contain the expected SAN/UCI. Nor
    // return the hash, submitted line, signed study offer or attempted move.
    return {operation_id:row.operation_id,kind,result,card_id:row.card_id,
      study_day:row.study_day,counted:row.counted===1,recorded_at:row.created_at};
  }catch{return null;}
}

/** An exact hash proves that an already dispatched browser command matches
 * the original stored command. No mutation, replay or new practice credit. */
export function reconcileOpeningReceipt(owner:number,operationId:string,requestHash:string):
  {state:'confirmed';receipt:OpeningReceiptSummary}|
  {state:'not_found'|'payload_mismatch'|'unavailable'}{
  const row=db.prepare(`SELECT ${openingReceiptColumns} ${openingReceiptJoin} AND r.operation_id=?`)
    .get(owner,operationId) as OpeningReceiptRow|undefined;
  if(!row)return {state:'not_found'};
  if(row.request_hash!==requestHash)return {state:'payload_mismatch'};
  const receipt=projectOpeningReceipt(row);
  return receipt?{state:'confirmed',receipt}:{state:'unavailable'};
}

/** Bounded history across devices. An old practice event alone is never an
 * idempotent receipt, and the ordering always follows the immutable ledger. */
export function recentOpeningReceipts(owner:number):{receipts:OpeningReceiptSummary[];unavailable_count:number}{
  const rows=db.prepare(`SELECT ${openingReceiptColumns} ${openingReceiptJoin}
    ORDER BY r.created_at DESC,r.rowid DESC LIMIT 20`).all(owner) as OpeningReceiptRow[];
  const receipts:OpeningReceiptSummary[]=[],seen=new Set<string>();
  let unavailable_count=0;
  for(const row of rows){
    // The ledger has a UNIQUE(user_id,operation_id) key and events have the
    // same key. Do not emit duplicates even if an unexpected join changes.
    if(seen.has(row.operation_id)){unavailable_count++;continue;}
    seen.add(row.operation_id);
    const receipt=projectOpeningReceipt(row);
    if(receipt)receipts.push(receipt);
    else unavailable_count++;
  }
  return {receipts,unavailable_count};
}
