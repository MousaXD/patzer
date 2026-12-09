/** A completed opening write may have reached the server even if its response
 * never reached this browser. Keep only the original, already-dispatched
 * idempotent command, scoped to a specific account incarnation. This minimal
 * record survives a closed tab; no board FEN, cookie or access token is stored.
 * Never submit a restored command without an explicit player action. */

export type OpeningRecoveryScope = {owner:number;incarnation:string};
export type OpeningMissBody = {
  moves:string[];color:'white'|'black';line_name:string;today:string;operation_id:string;owner_id:number;
};
export type OpeningReviewBody = ({uci:string;first?:boolean}|{reveal:true}) & {
  today:string;operation_id:string;owner_id:number;revision:number;study_day?:string;study_offer?:string;
};
export type OpeningPending =
  | {kind:'miss';body:OpeningMissBody}
  | {kind:'review';id:number;body:OpeningReviewBody};

const PREFIX='patzer.opening.pending.v1:';
const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DAY=/^\d{4}-\d{2}-\d{2}$/;
const UCI=/^[a-h][1-8][a-h][1-8][qrbn]?$/i;
const SAN=/^[a-hA-HKQRBNO0x+#=1-8\-!?]{1,20}$/;
const LIMIT=64;
const MAX_SCAN=4096;
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exactKeys=(v:Record<string,unknown>,allowed:string[])=>Object.keys(v).every(k=>allowed.includes(k));
const validScope=(s:OpeningRecoveryScope|null):s is OpeningRecoveryScope=>
  !!s&&Number.isSafeInteger(s.owner)&&s.owner>0&&
  typeof s.incarnation==='string'&&s.incarnation.length>0&&s.incarnation.length<=128;

export function openingRecoveryScope(user:{id:number;created_at?:string}|null|undefined):OpeningRecoveryScope|null {
  const scope=user&&typeof user.created_at==='string'?{owner:user.id,incarnation:user.created_at}:null;
  return validScope(scope)?scope:null;
}

export function validOpeningPending(v:unknown,scope:OpeningRecoveryScope):v is OpeningPending {
  if(!obj(v)||!obj(v.body))return false;
  const b=v.body;
  if(b.owner_id!==scope.owner||typeof b.operation_id!=='string'||!ID.test(b.operation_id)||
    typeof b.today!=='string'||!DAY.test(b.today))return false;
  if(v.kind==='miss')return exactKeys(v,['kind','body'])&&
    exactKeys(b,['moves','color','line_name','today','operation_id','owner_id'])&&
    (b.color==='white'||b.color==='black')&&typeof b.line_name==='string'&&b.line_name.length<=512&&
    Array.isArray(b.moves)&&b.moves.length>=1&&b.moves.length<=30&&b.moves.every(s=>typeof s==='string'&&SAN.test(s));
  if(v.kind!=='review'||!exactKeys(v,['kind','id','body'])||
    !Number.isSafeInteger(v.id)||Number(v.id)<=0||
    !Number.isSafeInteger(b.revision)||Number(b.revision)<0||
    !exactKeys(b,['uci','first','reveal','today','operation_id','owner_id','revision','study_day','study_offer'])||
    (b.study_day!==undefined&&(typeof b.study_day!=='string'||!DAY.test(b.study_day)))||
    (b.study_offer!==undefined&&(typeof b.study_offer!=='string'||!/^[a-f0-9]{64}$/.test(b.study_offer))))return false;
  const reveal=b.reveal===true;
  return reveal?(b.uci===undefined&&b.first===undefined):
    (b.reveal===undefined&&typeof b.uci==='string'&&UCI.test(b.uci)&&
      (b.first===undefined||typeof b.first==='boolean'));
}

const scopePrefix=(scope:OpeningRecoveryScope)=>PREFIX+JSON.stringify([scope.owner,scope.incarnation])+':';
const entryKey=(scope:OpeningRecoveryScope,pending:OpeningPending)=>scopePrefix(scope)+pending.body.operation_id;
export const openingRecoveryStoragePrefix=(scope:OpeningRecoveryScope|null):string|null=>
  validScope(scope)?scopePrefix(scope):null;

type PendingRecord={scope:OpeningRecoveryScope;pending:OpeningPending;conflict?:true};
export type OpeningPendingState='present'|'conflict'|'absent'|'unavailable';

function storedRecord(raw:string,scope:OpeningRecoveryScope):PendingRecord|null{
  if(raw.length>4096)return null;
  try{
    const value=JSON.parse(raw) as unknown;
    if(!obj(value)||!exactKeys(value,['scope','pending','conflict'])||
      !obj(value.scope)||!exactKeys(value.scope,['owner','incarnation'])||
      value.scope.owner!==scope.owner||value.scope.incarnation!==scope.incarnation||
      (value.conflict!==undefined&&value.conflict!==true)||
      !validOpeningPending(value.pending,scope))return null;
    return value as PendingRecord;
  }catch{return null;}
}

/** A persisted mismatch belongs to the *exact* original command and owner
 * incarnation. A different command under its UUID is also a conflict; neither
 * can be silently retried after another tab changes local storage. This status
 * is local to this browser, never synced or submitted as a practice attempt. */
export function openingPendingState(scope:OpeningRecoveryScope|null,pending:OpeningPending):OpeningPendingState{
  if(!validScope(scope)||!validOpeningPending(pending,scope))return 'absent';
  try{
    const raw=localStorage.getItem(entryKey(scope,pending));
    if(raw===null)return 'absent';
    const stored=storedRecord(raw,scope);
    if(!stored||JSON.stringify(stored.pending)!==JSON.stringify(pending))return 'conflict';
    return stored.conflict?'conflict':'present';
  }catch{return 'unavailable';}
}

/** Mark a confirmed payload mismatch in the same per-operation storage slot,
 * without altering the command, adding a device-wide marker or POSTing it.
 * Once marked it remains blocked across remounts and other tabs until an
 * explicit local dismissal. A removed/replaced slot is never recreated. */
export function markOpeningPendingConflict(scope:OpeningRecoveryScope|null,pending:OpeningPending):boolean{
  if(!validScope(scope)||!validOpeningPending(pending,scope))return false;
  try{
    const key=entryKey(scope,pending),raw=localStorage.getItem(key);
    if(raw===null)return false;
    const stored=storedRecord(raw,scope);
    if(!stored||JSON.stringify(stored.pending)!==JSON.stringify(pending))return false;
    if(stored.conflict)return true;
    const next=JSON.stringify({scope:stored.scope,pending:stored.pending,conflict:true});
    if(next.length>4096||localStorage.getItem(key)!==raw)return false;
    localStorage.setItem(key,next);
    return localStorage.getItem(key)===next;
  }catch{return false;}
}

/** One key per operation avoids losing a concurrent tab's pending command to
 * a read/modify/write of a shared array. A failed storage write is surfaced
 * to the user by the caller, without affecting the actual server request. */
export function retainOpeningPending(scope:OpeningRecoveryScope|null,pending:OpeningPending):boolean {
  if(!validScope(scope)||!validOpeningPending(pending,scope))return false;
  try {
    const key=entryKey(scope,pending);
    const json=JSON.stringify({scope,pending});
    if(json.length>4096)return false;
    const prior=localStorage.getItem(key);
    if(prior!==null){
      const record=storedRecord(prior,scope);
      return !!record&&!record.conflict&&JSON.stringify(record.pending)===JSON.stringify(pending);
    }
    if(localStorage.length>MAX_SCAN)return false;
    let owned=0;
    for(let i=0;i<localStorage.length;i++)if(localStorage.key(i)?.startsWith(scopePrefix(scope)))owned++;
    if(owned>=LIMIT)return false;
    localStorage.setItem(key,json);
    return localStorage.getItem(key)===json;
  }catch{return false;}
}

export function restoreOpeningPending(scope:OpeningRecoveryScope|null):OpeningPending[] {
  if(!validScope(scope))return [];
  const result:OpeningPending[]=[];
  try {
    if(localStorage.length>MAX_SCAN)return [];
    const prefix=scopePrefix(scope);
    for(let i=0;i<localStorage.length&&result.length<LIMIT;i++){
      const key=localStorage.key(i);
      if(!key?.startsWith(prefix))continue;
      const raw=localStorage.getItem(key);
      if(!raw||raw.length>4096)continue;
      const parsed=storedRecord(raw,scope);
      if(!parsed||key!==entryKey(scope,parsed.pending))continue;
      result.push(parsed.pending);
    }
  }catch{return result;}
  return result.sort((a,b)=>a.body.operation_id.localeCompare(b.body.operation_id));
}

/** Never erase a pending command from another account or a newer incarnation.
 * Confirmation is an exact body match, not just a colliding operation ID. */
export function clearOpeningPending(scope:OpeningRecoveryScope|null,pending:OpeningPending):boolean {
  if(!validScope(scope)||!validOpeningPending(pending,scope))return false;
  try {
    const key=entryKey(scope,pending);
    const raw=localStorage.getItem(key);
    if(raw===null)return false;
    const record=storedRecord(raw,scope);
    if(!record||JSON.stringify(record.pending)!==JSON.stringify(pending))return false;
    localStorage.removeItem(key);
    return localStorage.getItem(key)===null;
  }catch{return false;/* original server receipt is unaffected */}
}
