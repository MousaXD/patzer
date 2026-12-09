// Report/model streams are not native engine reservations. Bound their
// independent lifetime, including slow readers, without claiming coalescing.
import type {Context} from 'hono';
import {streamSSE,type SSEMessage} from 'hono/streaming';
import {ApplicationDrain,applicationDrain} from './applicationDrain.js';

type OwnedStream={writeSSE(message:SSEMessage):Promise<void>;abort():void};
export class OwnedSse {
  private active=0;
  private owners=new Map<number,number>();
  constructor(private readonly scope:ApplicationDrain,private readonly limit=4,private readonly perOwner=2,private readonly writeTimeoutMs=15_000){}
  get inUse(){return this.active;}
  run(c:Context,owner:number,work:(stream:OwnedStream,signal:AbortSignal)=>Promise<void>):Response{
    if(this.scope.draining)return c.json({error:'application_draining'},503,{'Cache-Control':'no-store'});
    const count=this.owners.get(owner)??0;
    if(this.active>=this.limit||count>=this.perOwner)return c.json({error:'stream_busy'},429,{'Cache-Control':'no-store'});
    const release=this.scope.enter();
    if(!release)return c.json({error:'application_draining'},503,{'Cache-Control':'no-store'});
    this.active++;this.owners.set(owner,count+1);
    let released=false;
    const finish=()=>{
      if(released)return;released=true;
      this.active--;
      const left=(this.owners.get(owner)??1)-1;
      if(left===0)this.owners.delete(owner);else this.owners.set(owner,left);
      release();
    };
    try{
      return streamSSE(c,async stream=>{
        const controller=new AbortController();
        const cancel=()=>{controller.abort();stream.abort();};
        // Cancelling the readable side also releases an awaited writer.write
        // when a client has stopped consuming. It is NOT work settlement.
        stream.onAbort(()=>controller.abort());
        this.scope.signal.addEventListener('abort',cancel,{once:true});
        c.req.raw.signal.addEventListener('abort',cancel,{once:true});
        const boundedWrite=async(write:()=>Promise<void>)=>{
          const timer=setTimeout(cancel,this.writeTimeoutMs);timer.unref();
          try{await write();}finally{clearTimeout(timer);}
        };
        const output:OwnedStream={
          abort:cancel,
          async writeSSE(message){
            controller.signal.throwIfAborted();
            await boundedWrite(()=>stream.writeSSE(message));
            controller.signal.throwIfAborted();
          },
        };
        try{
          if(this.scope.draining||c.req.raw.signal.aborted)cancel();
          if(!controller.signal.aborted)await work(output,controller.signal);
        }catch{
          // Route-specific errors should already be handled by the callback.
          // Never log arbitrary upstream error bodies.
          if(!controller.signal.aborted)console.warn('[stream] work_failed');
        }finally{
          try{await boundedWrite(()=>stream.close());}
          finally{
            this.scope.signal.removeEventListener('abort',cancel);
            c.req.raw.signal.removeEventListener('abort',cancel);
            finish();
          }
        }
      });
    }catch(error){finish();throw error;}
  }
}
export const ownedSse=new OwnedSse(applicationDrain);
