// Only the dispatched head is retained. Unsent queued steps are not a
// durable claim. Stored input is never auto-submitted and contains no cookie.
export type LessonResult={stars:number}|{step:number;flawed:number};
export type LessonCommand=LessonResult&{owner_id:number;revision:number;operation_id:string};
export type LessonScope={owner:number;incarnation:string;lesson:string};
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
export function restoreLessonCommand(scope:LessonScope|null):LessonCommand|null{
  if(!scope)return null;
  try{
    const raw=sessionStorage.getItem(slot(scope));
    if(!raw||raw.length>1024)return null;
    const data=JSON.parse(raw) as {scope?:LessonScope;command?:unknown};
    return data.scope?.owner===scope.owner&&data.scope.incarnation===scope.incarnation&&data.scope.lesson===scope.lesson&&
      validLessonCommand(data.command,scope)?data.command:null;
  }catch{return null;}
}
export function retainLessonCommand(scope:LessonScope|null,command:LessonCommand):boolean{
  if(!scope||!validLessonCommand(command,scope))return false;
  try{
    sessionStorage.setItem(slot(scope),JSON.stringify({scope,command}));
    return true;
  }catch{return false;}
}
export function clearLessonCommand(scope:LessonScope|null,command:LessonCommand){
  if(!scope)return;
  try{
    if(restoreLessonCommand(scope)?.operation_id===command.operation_id)sessionStorage.removeItem(slot(scope));
  }catch{/* storage unavailable; no promise of reload recovery */}
}
