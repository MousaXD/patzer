// Shared bounded wire representation for the local MCP transports.
export const MAX_REQUEST_BYTES=65536;
export const MAX_UPSTREAM_BYTES=4*1024*1024;
export const MAX_RESPONSE_BYTES=8*1024*1024;
export const MAX_PENDING=16;
export const rpcError=(id,code,message)=>({jsonrpc:'2.0',id,error:{code,message}});
export const validId=id=>typeof id==='string'?id.length<=256:Number.isSafeInteger(id);
export const decode=bytes=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
export function encode(result){
  const json=JSON.stringify(result);
  return Buffer.byteLength(json)<=MAX_RESPONSE_BYTES?json:JSON.stringify(rpcError(validId(result?.id)?result.id:null,-32001,'Response exceeds transport limit'));
}
// Discard an oversized frame incrementally, never accumulate it until newline.
export async function* frames(input){
  let parts=[],size=0,overflow=false;
  for await(const chunk of input){
    const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    let start=0;
    while(start<bytes.length){
      const end=bytes.indexOf(10,start);
      const part=bytes.subarray(start,end===-1?bytes.length:end);
      if(!overflow){
        size+=part.length;
        if(size>MAX_REQUEST_BYTES){overflow=true;parts=[];}
        else if(part.length)parts.push(part);
      }
      if(end===-1)break;
      yield overflow?null:Buffer.concat(parts,size);
      parts=[];size=0;overflow=false;start=end+1;
    }
  }
  if(size||overflow)yield null; // incomplete frame, never dispatch
}
export async function readResponse(response,limit=MAX_UPSTREAM_BYTES){
  if(!response.body)return '';
  const reader=response.body.getReader();
  const parts=[];let size=0,complete=false;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done){complete=true;break;}
      size+=value.byteLength;
      if(size>limit)throw Error('Upstream response exceeds transport limit');
      parts.push(Buffer.from(value));
    }
    return decode(Buffer.concat(parts,size));
  }finally{
    if(!complete)void reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}
export function discardResponse(response){void response.body?.cancel().catch(()=>{});}
