import {receiptOperationPattern,validReceiptDay,validReceiptTimestamp} from './receiptValidation';
/** Hash the *parsed server command*, not the browser's JSON property order.
 * Route validation in server/src/routes/tactics.ts uses the Zod schema order,
 * then moves owner_id and operation_id to the end before SHA-256 hashing.
 * This function lets a browser check a receipt without resending the command,
 * putting the signed recall offer in a URL, or guessing lost request bodies. */
type Recall={cutoff_utc:string;day:string;digest:string;offer:string};
export type TacticsReceiptCommand={
  id:string;solved:boolean;daily?:string;owner_id:number;operation_id:string;
  played_line?:string[];recall?:Recall;
};

export function canonicalTacticsCommand(command:TacticsReceiptCommand){
  return {
    id:command.id,solved:command.solved,
    ...(command.daily!==undefined?{daily:command.daily}:{}),
    ...(command.recall!==undefined?{recall:{
      cutoff_utc:command.recall.cutoff_utc,day:command.recall.day,
      digest:command.recall.digest,offer:command.recall.offer,
    }}:{}),
    ...(command.played_line!==undefined?{played_line:command.played_line}:{}),
    owner_id:command.owner_id,operation_id:command.operation_id,
  };
}

export async function tacticsReceiptHash(command:TacticsReceiptCommand):Promise<string>{
  if(typeof crypto==='undefined'||!crypto.subtle)throw Error('secure_hash_unavailable');
  const buffer=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(canonicalTacticsCommand(command))));
  return Array.from(new Uint8Array(buffer),b=>b.toString(16).padStart(2,'0')).join('');
}

export interface ConfirmedTacticsReceipt{
  operation_id:string;puzzle_id:string;mode:'regular'|'daily'|'recall';study_day:string|null;
  reported_solved:boolean;verification:'canonical_line'|'terminal_mate'|'self_reported';
  rated:boolean;daily_counted:boolean|null;recall_counted:boolean|null;recorded_at:string;
}

export function validTacticsReceipt(value:unknown):value is ConfirmedTacticsReceipt{
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const r=value as ConfirmedTacticsReceipt;
  if(Object.keys(r).sort().join(',')!=='daily_counted,mode,operation_id,puzzle_id,rated,recall_counted,recorded_at,reported_solved,study_day,verification')return false;
  if(typeof r.operation_id!=='string'||!receiptOperationPattern.test(r.operation_id)||
    typeof r.puzzle_id!=='string'||!/^[a-zA-Z0-9]{1,10}$/.test(r.puzzle_id)||
    typeof r.rated!=='boolean'||typeof r.reported_solved!=='boolean'||!validReceiptTimestamp(r.recorded_at)||
    !['canonical_line','terminal_mate','self_reported'].includes(r.verification)||
    (r.verification!=='self_reported'&&!r.reported_solved))return false;
  if(r.mode==='regular')return r.study_day===null&&r.daily_counted===null&&r.recall_counted===null;
  if(r.mode==='daily')return validReceiptDay(r.study_day)&&typeof r.daily_counted==='boolean'&&r.recall_counted===null;
  return r.mode==='recall'&&validReceiptDay(r.study_day)&&r.rated===false&&r.daily_counted===null&&typeof r.recall_counted==='boolean';
}

/** The server's authenticated, hash-checked acknowledgement is required before
 * the browser can retire its exact local retry. This check never awards credit. */
export function receiptMatchesCommand(receipt:ConfirmedTacticsReceipt,command:TacticsReceiptCommand):boolean{
  const mode=command.recall?'recall':command.daily?'daily':'regular';
  return validTacticsReceipt(receipt)&&receipt.operation_id===command.operation_id&&receipt.puzzle_id===command.id&&
    receipt.mode===mode&&receipt.study_day===(command.recall?.day??command.daily??null)&&
    receipt.reported_solved===command.solved&&typeof receipt.rated==='boolean'&&
    ['canonical_line','terminal_mate','self_reported'].includes(receipt.verification)&&
    (mode!=='daily'||typeof receipt.daily_counted==='boolean')&&
    (mode!=='recall'||(receipt.rated===false&&typeof receipt.recall_counted==='boolean'));
}
