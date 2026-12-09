import {receiptOperationPattern,validReceiptDay,validReceiptTimestamp} from './receiptValidation';
/** Match the server's Zod field ordering exactly, including nested failure
 * metadata. Hash locally; never send the signed alternative token or moves
 * in a GET URL. No receipt is inferred from a hash or a local command. */
export interface PersonalReceiptCommand {
  game_id:number;ply:number;source_revision:number;analysis_generation:number;analysis_epoch?:number;
  evidence_digest?:string;solved:boolean;attempted_uci?:string;today:string;study_day?:string;study_offer?:string;
  owner_id:number;operation_id:string;played_line?:string[];alternative_receipt?:string;
  first_failure?:{kind:'move'|'hint'|'reveal';step:number;prefix:string[]};
}
export function canonicalPersonalCommand(c:PersonalReceiptCommand){
  return {game_id:c.game_id,ply:c.ply,source_revision:c.source_revision,analysis_generation:c.analysis_generation,
    analysis_epoch:c.analysis_epoch,evidence_digest:c.evidence_digest,solved:c.solved,attempted_uci:c.attempted_uci,
    today:c.today,study_day:c.study_day,study_offer:c.study_offer,owner_id:c.owner_id,operation_id:c.operation_id,
    played_line:c.played_line,alternative_receipt:c.alternative_receipt,
    first_failure:c.first_failure?{kind:c.first_failure.kind,step:c.first_failure.step,prefix:c.first_failure.prefix}:undefined};
}
export async function personalReceiptHash(command:PersonalReceiptCommand){
  if(typeof crypto==='undefined'||!crypto.subtle)throw Error('secure_hash_unavailable');
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(canonicalPersonalCommand(command))));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}
export interface PersonalReceipt {
  operation_id:string;game_id:number;ply:number;study_day:string;reported_solved:boolean;
  verification:'canonical_line'|'self_reported'|'verified_alternative';counted:boolean;done:boolean;recorded_at:string;
}
export function validPersonalReceipt(r:unknown):r is PersonalReceipt{
  if(!r||typeof r!=='object')return false;
  const v=r as PersonalReceipt;
  if(Object.keys(v).sort().join(',')!=='counted,done,game_id,operation_id,ply,recorded_at,reported_solved,study_day,verification')return false;
  return typeof v.operation_id==='string'&&receiptOperationPattern.test(v.operation_id)&&Number.isSafeInteger(v.game_id)&&v.game_id>0&&Number.isSafeInteger(v.ply)&&v.ply>0&&
    validReceiptDay(v.study_day)&&typeof v.reported_solved==='boolean'&&
    ['canonical_line','self_reported','verified_alternative'].includes(v.verification)&&typeof v.counted==='boolean'&&typeof v.done==='boolean'&&validReceiptTimestamp(v.recorded_at)&&(v.verification==='self_reported'||v.reported_solved);
}
export function personalReceiptMatches(r:unknown,c:PersonalReceiptCommand):boolean{
  return validPersonalReceipt(r)&&r.operation_id===c.operation_id&&r.game_id===c.game_id&&r.ply===c.ply&&
    r.study_day===(c.study_day??c.today)&&r.reported_solved===c.solved&&
    (!c.alternative_receipt||r.verification==='verified_alternative')&&(!c.first_failure||r.verification==='self_reported');
}
