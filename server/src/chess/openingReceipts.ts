import { createHash } from 'node:crypto';
import { z } from 'zod';
import { db } from '../db.js';
import { sessionBelongsTo } from '../auth/sessions.js';

type Result = { status: 200 | 400 | 404 | 409 | 422; body: object };
const validDay=(day:string)=>/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day+'T00:00:00Z'))&&new Date(day+'T00:00:00Z').toISOString().slice(0,10)===day;
const receiptBody=z.union([
  z.object({ok:z.literal(true)}).strict(),
  z.object({correct:z.literal(false),retry:z.literal(true)}).strict(),
  z.object({correct:z.boolean(),expected_san:z.string().min(1).max(20).regex(/^[^\r\n]+$/),expected_uci:z.string().regex(/^[a-h][1-8][a-h][1-8][nbrq]?$/),streak:z.number().int().nonnegative().safe(),learned:z.boolean(),assisted:z.boolean().optional(),due_on:z.string().refine(validDay).nullable().optional()}).strict(),
]);
function parseReceiptBody(raw:string|null){
  if(raw===null||Buffer.byteLength(raw)>2048)return null;
  try{const parsed=receiptBody.safeParse(JSON.parse(raw));return parsed.success?parsed.data:null;}catch{return null;}
}

/** Owner-scoped, atomic command+receipt. Identical retries return the exact
 * prior answer before inspecting current queue state. Failed commands remain
 * retryable; reusing an ID for a different payload never changes progress. */
export function openingReceipt(
  owner: number, cookie:string|undefined, operationId: string | undefined, request: unknown,
  execute: () => Result, incarnation:string,
): Result {
  return db.transaction((): Result => {
    // Body parsing may have yielded after requireAuth. Replay is a private
    // read as well as a possible mutation; fence both under the same lock.
    if(!cookie||!sessionBelongsTo(cookie,owner))return {status:409,body:{error:'session_revoked'}};
    if(!db.prepare('SELECT 1 FROM users WHERE id=? AND created_at=?').get(owner,incarnation))return {status:409,body:{error:'account_changed'}};
    const hash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    if (operationId) {
      const prior = db.prepare('SELECT request_hash,CASE WHEN length(CAST(response_json AS BLOB)) BETWEEN 2 AND 2048 THEN response_json ELSE NULL END AS response_json FROM opening_save_receipts WHERE user_id=? AND operation_id=?')
        .get(owner, operationId) as { request_hash: string; response_json: string|null } | undefined;
      if (prior) {
        if (prior.request_hash !== hash) return { status: 409, body: { error:'operation_conflict' } };
        const ack=parseReceiptBody(prior.response_json);
        // A matching request hash does not make a malformed saved response
        // safe. A corrupt receipt stays unavailable; never replay the mutation.
        if(!ack||!Array.isArray(request)||(request[0]==='miss'?!('ok' in ack):request[0]!=='review'||'ok' in ack))return {status:422,body:{error:'invalid_receipt'}};
        return { status:200, body:ack };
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
  card_id:number|null;study_day:string|null;verdict:string|null;counted:number|null;event_expected_uci:string|null;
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
  e.card_id,e.study_day,e.verdict,e.counted,e.expected_uci AS event_expected_uci`;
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
    (row.study_day!==null&&!validDay(row.study_day))||
    (row.card_id!==null&&(!Number.isSafeInteger(row.card_id)||row.card_id<=0))||
    (row.counted!==null&&row.counted!==0&&row.counted!==1)||
    (row.card_id===null)!==(row.study_day===null)||
    (row.verdict===null)!==(row.counted===null)||(row.card_id===null)!==(row.verdict===null))return null;
  try{
    const body=parseReceiptBody(row.response_json);
    if(!body)return null;
    let kind:OpeningReceiptSummary['kind'],result:OpeningReceiptSummary['result'];
    if('ok' in body){
      kind='drill_miss';result='queued';
      if(row.verdict!==null&&(row.verdict!=='miss'||row.counted!==0))return null;
    }else if('retry' in body){
      kind='review_first_try';result='wrong_first_try';
      if(row.verdict!==null&&(row.verdict!=='first_miss'||row.counted!==0))return null;
    }else{
      kind='review_answer';result=body.correct?'correct':'incorrect';
      if(row.verdict!==null&&
        (!['independent_recall','assisted_recall','miss','reveal'].includes(row.verdict)||
          row.counted!==1||row.event_expected_uci!==body.expected_uci||
          (body.correct!==['independent_recall','assisted_recall'].includes(row.verdict))))return null;
    }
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
