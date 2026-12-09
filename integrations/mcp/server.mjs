#!/usr/bin/env node
/** Optional localhost HTTP transport for clients which can supply Bearer keys. */
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { dispatch } from './core.mjs';
import { MAX_REQUEST_BYTES,decode,encode,rpcError } from './transport.mjs';

const host = process.env.MCP_HOST || '127.0.0.1';
const port = Number(process.env.MCP_PORT || 8811);
const token = process.env.MCP_API_KEY || '';
if (token.length < 32) {console.error('Set MCP_API_KEY to a random 32+ character secret for HTTP mode.');process.exit(1);}
if (!['127.0.0.1','::1','localhost'].includes(host)) {console.error('HTTP MCP transport only binds to loopback; use a trusted tunnel or proxy with OAuth for ChatGPT.');process.exit(1);}
function safeEq(a,b) {const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length && timingSafeEqual(x,y);}
function send(res,code,body,headers={}){
  if(res.destroyed)return;
  res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff',...headers});
  res.end(encode(body));
}
let occupied=false;
const server=http.createServer(async(req,res)=>{
  if(req.url==='/healthz' && req.method==='GET') return send(res,200,{ok:true});
  if(req.url!=='/mcp') return send(res,404,{error:'not_found'});
  if(req.headers.origin) return send(res,403,{error:'origin_not_allowed'});
  if(!safeEq(req.headers.authorization||'',`Bearer ${token}`)) return send(res,401,{error:'unauthorized'}, {'www-authenticate':'Bearer realm="patzer-mcp"'});
  if(req.method!=='POST') {res.writeHead(405,{'allow':'POST'});return res.end();}
  if(req.headers['mcp-protocol-version'] && req.headers['mcp-protocol-version']!=='2025-03-26') return send(res,400,rpcError(null,-32600,'Unsupported MCP protocol version; supported: 2025-03-26'));
  // One admitted operation; no unbounded HTTP dispatch queue or concurrent
  // login/identity changes. Busy clients must explicitly retry.
  if(occupied)return send(res,503,{error:'busy'},{'retry-after':'1','connection':'close'});
  occupied=true;
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  res.once('close',cancel);
  const timer=setTimeout(()=>{cancel();req.destroy();},12000);
  try{
    let size=0;
    const parts=[];
    for await(const chunk of req.iterator({destroyOnReturn:false})){
      size+=chunk.length;
      if(size>MAX_REQUEST_BYTES)return send(res,413,{error:'too_large'},{connection:'close'});
      parts.push(chunk);
    }
    clearTimeout(timer);
    let message;
    try{message=JSON.parse(decode(Buffer.concat(parts,size)));}catch{return send(res,400,rpcError(null,-32700,'Invalid JSON request'));}
    if(Array.isArray(message))return send(res,400,rpcError(null,-32600,'Batch requests not supported'));
    const result=await dispatch(message,AbortSignal.any([controller.signal,AbortSignal.timeout(205000)]));
    if(controller.signal.aborted||res.destroyed)return;
    if(result===null){res.writeHead(202);return res.end();}
    send(res,200,result);
  }catch{
    if(!controller.signal.aborted)send(res,400,rpcError(null,-32700,'Request failed'));
  }finally{
    clearTimeout(timer);
    res.removeListener('close',cancel);
    // Hold the admission until the bounded response has flushed or the
    // connection closes. Do not pile up slow-reader response buffers.
    if(!res.destroyed&&!res.writableFinished){
      await new Promise(resolve=>{
        const done=()=>{res.removeListener('finish',done);res.removeListener('close',done);resolve();};
        res.once('finish',done);res.once('close',done);
      });
    }
    occupied=false;
  }
});
server.maxConnections=16;
server.headersTimeout=12000;
server.requestTimeout=12000;
server.setTimeout(205000,socket=>socket.destroy());
server.listen(port,host,()=>console.error(`Patzer MCP HTTP on http://${host}:${port}/mcp (loopback only; Bearer auth)`));
