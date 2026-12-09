import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import { sessionBelongsTo, SESSION_COOKIE_NAME } from '../auth/sessions.js';
import { localImportEnabled, directLocalMcpRequest, readGrantUser, linkedImportAccount, importProviderFor, type ImportProvider } from './grants.js';
import { AnalysisAdmission } from '../chess/analysisAgentWork.js';
import type { ImportPermit } from '../chess/importPermit.js';
import {applicationDrain} from '../applicationDrain.js';

export function parseMcpImport(provider:ImportProvider,body:unknown) {
  return z.object({
    username:z.string().regex(provider==='chesscom'?/^[A-Za-z0-9_-]{2,40}$/:/^[A-Za-z0-9_-]{2,30}$/),
    limit:z.number().int().min(1).max(200).default(20),
    confirm_import:z.literal(true),
  }).strict().safeParse(body);
}
type ValidatedImportBody={username:string;limit:number;confirm_import:true};
type ValidatedImportAuthority={owner:number;provider:ImportProvider;username:string;revision:number};
declare module 'hono' {
  interface ContextVariableMap { validatedMcpImport:ValidatedImportBody|undefined; validatedMcpImportAuthority:ValidatedImportAuthority|undefined }
}
// The declared HTTP framing is not sufficient for synthetic/internal Request
// adapters. Consume once, with actual byte and time bounds, then pass the
// validated object through context (never reparse an unbounded stream).
async function readImportBody(c:Context,length:number):Promise<unknown> {
  const body=c.req.raw.body;
  if(!body||length<1)return null;
  const reader=body.getReader();
  const deadline=AbortSignal.any([c.req.raw.signal,AbortSignal.timeout(5000),applicationDrain.signal]);
  const abort=()=>{void reader.cancel().catch(()=>undefined);};
  deadline.addEventListener('abort',abort,{once:true});
  const bytes=new Uint8Array(length);
  let at=0;
  try {
    if(deadline.aborted)return null;
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if(at+value.byteLength>length)return null;
      bytes.set(value,at);at+=value.byteLength;
    }
    if(deadline.aborted||at!==length)return null;
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  }catch{return null;}
  finally{deadline.removeEventListener('abort',abort);void reader.cancel().catch(()=>undefined);reader.releaseLock();}
}
export async function admitMcpImport(c:Context,owner:number):Promise<Response|null> {
  const provider=importProviderFor(c.req.path);
  const length=c.req.header('Content-Length');
  if(!provider || !localImportEnabled() || !directLocalMcpRequest(c) || c.req.header('Origin')!==undefined
    || c.req.header('X-Requested-With')!=='patzer' || !length || !/^\d+$/.test(length) || Number(length)>4096)
    return c.json({error:'mcp_import_unavailable'},403);
  // Capture link authority before any asynchronous consent body read.
  const captured=c.get('validatedMcpImportAuthority');
  const linked=linkedImportAccount(owner,provider);
  if(!linked || (captured && (captured.owner!==owner || captured.provider!==provider || captured.username!==linked.username || captured.revision!==linked.revision)))
    return c.json({error:'linked_account_mismatch'},403);
  const authority=captured??{owner,provider,...linked};
  const parsed=parseMcpImport(provider,c.get('validatedMcpImport')??await readImportBody(c,Number(length)));
  if(!parsed.success) return c.json({error:'invalid_import_consent'},400);
  const current=linkedImportAccount(owner,provider);
  if(!current || current.revision!==authority.revision || current.username!==authority.username || authority.username!==parsed.data.username.toLowerCase())
    return c.json({error:'linked_account_mismatch'},403);
  c.set('validatedMcpImport',parsed.data);
  c.set('validatedMcpImportAuthority',authority);
  return null;
}

// Two bounded scoped imports per server process, at most one per owner
// across providers. Browser imports retain their existing admission policy.
const slots = new AnalysisAdmission(2);
const owners = new Set<number>();

// Only instantiated for marked legacy or scoped import requests. Guard the
// linked-account epoch, not just its current spelling; check inside the
// importer write transaction and before EVERY provider HTTP request.
export function mcpImportPermit(c:Context,owner:number,provider:ImportProvider,username:string):(ImportPermit & {close():void})|undefined {
  const scoped=c.get('grantScope')==='local_public_imports';
  const legacy=c.req.header('X-Patzer-MCP')==='legacy-v1';
  if(!scoped&&!legacy) return undefined;
  const confirmed=c.get('validatedMcpImport');
  if(!confirmed||confirmed.confirm_import!==true||confirmed.username.toLowerCase()!==username.toLowerCase())throw Error('mcp_import_revoked');
  const linked=c.get('validatedMcpImportAuthority');
  if(!linked || linked.owner!==owner || linked.provider!==provider || linked.username!==username.toLowerCase())throw Error('mcp_import_revoked');
  const expires=performance.now()+60_000;
  const deadline=AbortSignal.timeout(60_000);
  const controller=new AbortController();
  const signal=AbortSignal.any([deadline,c.req.raw.signal,controller.signal,applicationDrain.signal]);
  let denial:Error|undefined;
  let closed=false;
  function assert() {
    if(denial) throw denial;
    if(closed) throw new Error('mcp_import_revoked');
    if(signal.aborted || performance.now()>=expires) throw new Error('mcp_import_timeout');
    const current=linkedImportAccount(owner,provider);
    if(!localImportEnabled() || !directLocalMcpRequest(c) || !linked || !current ||
      linked.revision!==current.revision || current.username!==username.toLowerCase())
      throw new Error('mcp_import_revoked');
    if(scoped) {
      const grant=readGrantUser(c);
      if(grant?.scope!=='local_public_imports'||grant.provider!==provider||grant.user.id!==owner)
        throw new Error('mcp_import_revoked');
    } else {
      const cookie=getCookie(c,SESSION_COOKIE_NAME);
      if(process.env.PATZER_LOCAL_MCP_LEGACY!=='true'||!cookie||!sessionBelongsTo(cookie,owner))
        throw new Error('mcp_import_revoked');
    }
  }
  assert();
  if(owners.has(owner)) throw new Error('mcp_import_busy');
  const release=slots.tryAcquire();
  if(!release) throw new Error('mcp_import_busy');
  owners.add(owner);
  // Abort stalled network work on observed revocation, rather than waiting
  // for the next response chunk. The final transaction checks remain decisive.
  const watch=setInterval(()=>{
    try {assert();} catch(error) {
      denial=error instanceof Error?error:new Error('mcp_import_revoked');
      controller.abort(denial);
      clearInterval(watch);
    }
  },200);
  watch.unref();
  return {signal,assert,close(){
    if(closed)return;
    closed=true;clearInterval(watch);owners.delete(owner);release();
  }};
}
