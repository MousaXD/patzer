/** Persistent browser recovery for an *already dispatched* idempotent training
 * command. This layer never manufactures an attempt, replays it, trusts its
 * result or mutates server history. The caller must validate the entire
 * payload and show a manual retry. Local records are scoped to the account's
 * incarnation so a recycled numeric ID cannot inherit someone else's work.
 * A separate key per operation preserves concurrent tabs' unconfirmed saves.
 */

export type DispatchedScope={owner:number;incarnation:string;subject?:string};
export type DispatchedKind='personal'|'tactics'|'lesson';
type Operation={owner_id:number;operation_id:string};
const OPERATION=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_OPERATIONS=32;
const MAX_KEYS_TO_SCAN=4096;

function validScope(scope:DispatchedScope|null):scope is DispatchedScope{
  return !!scope&&Number.isSafeInteger(scope.owner)&&scope.owner>0&&
    typeof scope.incarnation==='string'&&scope.incarnation.length>0&&scope.incarnation.length<=128&&
    (scope.subject===undefined||(typeof scope.subject==='string'&&scope.subject.length>0&&scope.subject.length<=128));
}
const prefix=(kind:DispatchedKind,scope:DispatchedScope)=>
  `patzer.${kind}.pending.v2:`+JSON.stringify(scope.subject===undefined?[scope.owner,scope.incarnation]:[scope.owner,scope.incarnation,scope.subject])+':';
const slot=(kind:DispatchedKind,scope:DispatchedScope,command:Operation)=>prefix(kind,scope)+command.operation_id;
const validOperation=(scope:DispatchedScope,command:Operation)=>
  command.owner_id===scope.owner&&typeof command.operation_id==='string'&&OPERATION.test(command.operation_id);

export function retainDispatchedAttempt<T extends Operation>(
  kind:DispatchedKind,scope:DispatchedScope|null,command:T,validate:(v:unknown,s:DispatchedScope)=>v is T,
  maxLength:number,
):boolean{
  if(!validScope(scope)||!validOperation(scope,command)||!validate(command,scope))return false;
  try{
    const key=slot(kind,scope,command),raw=JSON.stringify({scope,command});
    if(raw.length>maxLength)return false;
    const existing=localStorage.getItem(key);
    if(existing!==null)return existing===raw; // never overwrite another tab's first attempt
    let owned=0;
    const scoped=prefix(kind,scope);
    if(localStorage.length>MAX_KEYS_TO_SCAN)return false;
    for(let i=0;i<localStorage.length;i++)if(localStorage.key(i)?.startsWith(scoped))owned++;
    if(owned>=MAX_OPERATIONS)return false;
    localStorage.setItem(key,raw);
    return localStorage.getItem(key)===raw;
  }catch{return false;}
}

export function restoreDispatchedAttempts<T extends Operation>(
  kind:DispatchedKind,scope:DispatchedScope|null,validate:(v:unknown,s:DispatchedScope)=>v is T,
  maxLength:number,
):T[]{
  if(!validScope(scope))return [];
  const found:T[]=[];
  try{
    if(localStorage.length>MAX_KEYS_TO_SCAN)return [];
    const scoped=prefix(kind,scope);
    for(let i=0;i<localStorage.length&&found.length<MAX_OPERATIONS;i++){
      const key=localStorage.key(i);
      if(!key?.startsWith(scoped))continue;
      const raw=localStorage.getItem(key);
      if(!raw||raw.length>maxLength)continue;
      let value:unknown;
      try{value=JSON.parse(raw);}catch{continue;}
      if(!value||typeof value!=='object'||Array.isArray(value))continue;
      const {scope:s,command}=value as {scope?:DispatchedScope;command?:unknown};
      if(s?.owner!==scope.owner||s.incarnation!==scope.incarnation||s.subject!==scope.subject||
        !validate(command,scope)||!validOperation(scope,command)||key!==slot(kind,scope,command))continue;
      found.push(command);
    }
  }catch{return [];} // unavailable storage never turns into phantom credit
  return found.sort((a,b)=>a.operation_id.localeCompare(b.operation_id));
}

export function clearDispatchedAttempt<T extends Operation>(
  kind:DispatchedKind,scope:DispatchedScope|null,command:T,
):void{
  if(!validScope(scope)||!validOperation(scope,command))return;
  try{
    const key=slot(kind,scope,command);
    if(localStorage.getItem(key)===JSON.stringify({scope,command}))localStorage.removeItem(key);
  }catch{/* an unavailable browser store cannot affect the server receipt */}
}
