// Application-owned work only. Cancellation is a request, not proof of
// completion; release must occur in the work's settlement/finally path.
export class ApplicationDrain {
  private readonly controller=new AbortController();
  private pending=0;
  get signal(){return this.controller.signal;}
  get draining(){return this.signal.aborted;}
  get active(){return this.pending;}
  enter(): (()=>void)|null {
    if(this.draining)return null;
    this.pending++;
    let released=false;
    return ()=>{if(!released){released=true;this.pending--;}};
  }
  begin(){
    if(!this.draining)this.controller.abort(Error('application_draining'));
  }
}

export const applicationDrain=new ApplicationDrain();

/** Stop recurring dispatch without waiting for the next scheduled tick.
 * In-flight sweeps remain tracked by their owning dispatcher. */
export function scheduleUntilDrain(kick:()=>void,firstMs:number,intervalMs?:number){
  if(applicationDrain.draining)return;
  const first=setTimeout(kick,firstMs);first.unref();
  const interval=intervalMs===undefined?undefined:setInterval(kick,intervalMs);
  interval?.unref();
  applicationDrain.signal.addEventListener('abort',()=>{
    clearTimeout(first);
    if(interval!==undefined)clearInterval(interval);
  },{once:true});
}

/** Bounded observation of ordinary server/socket closure and actual
 * application settlement. Does not forcibly exit or release native leases.
 * A failed close or deadline is explicitly NOT a successful drain. */
export async function observeApplicationDrain(
  scope:ApplicationDrain,closures:readonly Promise<unknown>[],
  resourcesIdle:()=>boolean,timeoutMs=10_000,
):Promise<'drained'|'deadline'|'failed'>{
  scope.begin();
  const end=performance.now()+timeoutMs;
  let closed=false,failed=false;
  void Promise.all(closures).then(()=>{closed=true;},()=>{failed=true;});
  for(;;){
    if(failed)return 'failed';
    const remaining=end-performance.now();
    if(remaining<=0)return 'deadline';
    try{if(closed&&scope.active===0&&resourcesIdle())return 'drained';}
    catch{return 'failed';}
    await new Promise<void>(resolve=>setTimeout(resolve,Math.min(25,remaining)));
  }
}
