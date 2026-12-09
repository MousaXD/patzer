import type {OpeningPending} from './openingSaveRecovery';

/** Match the Zod field order used by the two opening POST routes. The server
 * hashes JSON.stringify(['miss',parsedBody]) or
 * JSON.stringify(['review',cardId,parsedBody]); the browser's object order
 * is not necessarily that same canonical command. */
export function canonicalOpeningCommand(pending:OpeningPending){
  if(pending.kind==='miss'){
    const b=pending.body;
    return ['miss',{
      operation_id:b.operation_id,owner_id:b.owner_id,moves:b.moves,color:b.color,
      line_name:b.line_name,today:b.today,
    }];
  }
  const b=pending.body;
  return ['review',pending.id,{
    operation_id:b.operation_id,owner_id:b.owner_id,revision:b.revision,
    study_day:b.study_day,study_offer:b.study_offer,
    ...('reveal' in b?{reveal:true}:{uci:b.uci,first:b.first}),
    today:b.today,
  }];
}

export async function openingReceiptHash(pending:OpeningPending):Promise<string>{
  if(typeof crypto==='undefined'||!crypto.subtle)throw Error('secure_hash_unavailable');
  const bytes=new TextEncoder().encode(JSON.stringify(canonicalOpeningCommand(pending)));
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}

export interface OpeningCommittedReceipt {
  operation_id:string;kind:'drill_miss'|'review_first_try'|'review_answer';
  result:'queued'|'wrong_first_try'|'correct'|'incorrect';
  card_id:number|null;study_day:string|null;counted:boolean;recorded_at:string;
}
export function validOpeningReceipt(value:unknown):value is OpeningCommittedReceipt{
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const r=value as OpeningCommittedReceipt;
  if(Object.keys(r).sort().join(',')!=='card_id,counted,kind,operation_id,recorded_at,result,study_day')return false;
  const validDay=(day:string)=>/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day+'T00:00:00Z'))&&new Date(day+'T00:00:00Z').toISOString().slice(0,10)===day;
  const validTime=(time:string)=>/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(time)&&Number.isFinite(Date.parse(time.replace(' ','T')+'Z'))&&new Date(time.replace(' ','T')+'Z').toISOString().slice(0,19).replace('T',' ')===time;
  return typeof r.operation_id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(r.operation_id)&&
    ['drill_miss','review_first_try','review_answer'].includes(r.kind)&&
    ['queued','wrong_first_try','correct','incorrect'].includes(r.result)&&
    (r.kind==='drill_miss'?r.result==='queued':r.kind==='review_first_try'?r.result==='wrong_first_try':['correct','incorrect'].includes(r.result))&&
    (r.card_id===null||(Number.isSafeInteger(r.card_id)&&r.card_id>0))&&
    (r.study_day===null||(typeof r.study_day==='string'&&validDay(r.study_day)))&&
    (r.card_id===null)===(r.study_day===null)&&typeof r.counted==='boolean'&&
    (!r.counted||(r.kind==='review_answer'&&r.card_id!==null))&&
    typeof r.recorded_at==='string'&&validTime(r.recorded_at);
}

/** Exact GET reconciliation retires only a browser retry. A received outcome
 * is evidence of a prior commit; it never counts as newly earned practice. */
export function openingReceiptMatches(pending:OpeningPending,receipt:unknown):boolean{
  if(!validOpeningReceipt(receipt)||receipt.operation_id!==pending.body.operation_id)return false;
  if(pending.kind==='miss')return receipt.kind==='drill_miss'&&receipt.counted===false;
  if(receipt.kind==='drill_miss')return false;
  if(receipt.card_id!==null&&receipt.card_id!==pending.id)return false;
  if(receipt.study_day!==null&&pending.body.study_day!==undefined&&receipt.study_day!==pending.body.study_day)return false;
  if(receipt.kind==='review_first_try')return 'uci' in pending.body&&pending.body.first===true&&!receipt.counted;
  return !('reveal' in pending.body&&receipt.result==='correct');
}
