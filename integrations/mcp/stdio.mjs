#!/usr/bin/env node
/** Local stdio: bounded FIFO, byte framing and cancellation of admitted requests. */
import { dispatch } from './core.mjs';
import { frames,decode,encode,MAX_PENDING,rpcError,validId } from './transport.mjs';

const pending=[],active=new Map();
let worker=null;
let outputFailed=false;
const write=result=>new Promise((resolve,reject)=>{
  if(result===null)return resolve();
  const timer=setTimeout(()=>{reject(Error('Output deadline'));process.stdout.destroy();},12000);
  process.stdout.write(encode(result)+'\n',error=>{clearTimeout(timer);error?reject(error):resolve();});
});
process.stdout.on('error',()=>{
  outputFailed=true;
  for(const controller of active.values())controller.abort();
  process.stdin.destroy();
});
function schedule(entry){
  pending.push(entry);
  pump();
}
function pump(){
  if(worker||outputFailed||!pending.length)return;
  worker=(async()=>{
    while(pending.length&&!outputFailed){
      const {msg,controller,error,signal}=pending[0];
      try{
        const result=error??(signal?.aborted?rpcError(msg.id,-32002,'Request deadline or cancellation'):await dispatch(msg,signal));
        if(!controller?.signal.aborted)await write(result);
      }finally{
        if(controller&&active.get(msg.id)===controller)active.delete(msg.id);
        pending.shift();
      }
    }
  })().catch(()=>{
    outputFailed=true;
    for(const controller of active.values())controller.abort();
    process.stdin.destroy();
  }).finally(()=>{worker=null;pump();});
}
try{
  for await(const frame of frames(process.stdin)){
    if(outputFailed)break;
    while(pending.length>=MAX_PENDING&&!outputFailed)await worker; // backpressure; bounded admitted window
    if(outputFailed)break;
    let msg;
    try{
      if(frame===null)throw Error('frame');
      const line=decode(frame);
      if(!line.trim())continue;
      msg=JSON.parse(line);
    }catch{schedule({error:rpcError(null,-32700,'Invalid or oversized JSON frame')});continue;}
    if(msg?.jsonrpc==='2.0'&&msg.method==='notifications/cancelled'&&!Object.hasOwn(msg,'id')){
      if(validId(msg.params?.requestId))active.get(msg.params.requestId)?.abort();
      continue;
    }
    let controller;
    if(validId(msg?.id)){
      if(active.has(msg.id))continue; // original request alone owns its response
      controller=new AbortController();active.set(msg.id,controller);
    }
    schedule({msg,controller,signal:controller?AbortSignal.any([controller.signal,AbortSignal.timeout(205000)]):undefined});
  }
}finally{while(worker)await worker;}
if(outputFailed)process.exitCode=1;
