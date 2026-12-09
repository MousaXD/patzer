// Only the dispatched head is retained. Unsent queued steps are not a
// durable claim. Stored input is never auto-submitted and contains no cookie.
import {clearDispatchedAttempt,retainDispatchedAttempt,restoreDispatchedAttempts} from '../lib/dispatchedAttemptRecovery';
export type LessonResult={stars:number}|{step:number;flawed:number};
export type LessonCommand=LessonResult&{owner_id:number;revision:number;operation_id:string};
export type LessonScope={owner:number;incarnation:string;lesson:string};
/** Exact server canonical hash. Do not send the original command again just
 * to check whether a previous dispatch committed. */
export async function lessonReceiptHash(lesson:string,command:LessonCommand){
  if(typeof crypto==='undefined'||!crypto.subtle)throw Error('secure_hash_unavailable');
  const canonical={owner_id:command.owner_id,revision:command.revision,operation_id:command.operation_id,
    ...('stars' in command?{stars:command.stars}:{step:command.step,flawed:command.flawed})};
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([lesson,canonical])));
  return Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
}
const slot=(scope:LessonScope)=>'patzer.lesson.pending.v1:'+JSON.stringify([scope.owner,scope.incarnation,scope.lesson]);
export function validLessonCommand(value:unknown,scope:LessonScope):value is LessonCommand{
  if(!value||typeof value!=='object')return false;
  const d=value as Record<string,unknown>;
  const integer=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
  if(d.owner_id!==scope.owner||!integer(d.revision,0,Number.MAX_SAFE_INTEGER-1)||
    typeof d.operation_id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(d.operation_id))return false;
  const keys=Object.keys(d).sort().join(',');
  return keys==='operation_id,owner_id,revision,stars'?integer(d.stars,1,3):
    keys==='flawed,operation_id,owner_id,revision,step'&&integer(d.step,0,60)&&integer(d.flawed,0,d.step as number);
}
function restoreSessionLessonCommand(scope:LessonScope|null):LessonCommand|null{
  if(!scope)return null;
  try{
    const raw=sessionStorage.getItem(slot(scope));
    if(!raw||raw.length>1024)return null;
    const data=JSON.parse(raw) as {scope?:LessonScope;command?:unknown};
    return data.scope?.owner===scope.owner&&data.scope.incarnation===scope.incarnation&&data.scope.lesson===scope.lesson&&
      validLessonCommand(data.command,scope)?data.command:null;
  }catch{return null;}
}
const durableScope=(scope:LessonScope)=>({owner:scope.owner,incarnation:scope.incarnation,subject:scope.lesson});
export function restoreLessonCommand(scope:LessonScope|null):LessonCommand|null{
  if(!scope)return null;
  return restoreDispatchedAttempts('lesson',durableScope(scope),(value):value is LessonCommand=>validLessonCommand(value,scope),1024)[0]??restoreSessionLessonCommand(scope);
}
export function retainLessonCommand(scope:LessonScope|null,command:LessonCommand):boolean{
  if(!scope||!validLessonCommand(command,scope))return false;
  try{
    sessionStorage.setItem(slot(scope),JSON.stringify({scope,command}));
  }catch{/* preserve best-effort same-tab fallback */}
  return retainDispatchedAttempt('lesson',durableScope(scope),command,(value):value is LessonCommand=>validLessonCommand(value,scope),1024);
}
export function clearLessonCommand(scope:LessonScope|null,command:LessonCommand){
  if(!scope)return;
  clearDispatchedAttempt('lesson',durableScope(scope),command);
  try{
    if(JSON.stringify(restoreSessionLessonCommand(scope))===JSON.stringify(command))sessionStorage.removeItem(slot(scope));
  }catch{/* storage unavailable; no promise of reload recovery */}
}
