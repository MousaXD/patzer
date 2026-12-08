import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import { sessionBelongsTo, SESSION_COOKIE_NAME } from '../auth/sessions.js';
import { localImportEnabled, directLocalMcpRequest, readGrantUser, linkedImportAccount, importProviderFor, type ImportProvider } from './grants.js';
import type { ImportPermit } from '../chess/importPermit.js';

export function parseMcpImport(provider:ImportProvider,body:unknown) {
  return z.object({
    username:z.string().regex(provider==='chesscom'?/^[A-Za-z0-9_-]{2,40}$/:/^[A-Za-z0-9_-]{2,30}$/),
    limit:z.number().int().min(1).max(200).default(20),
    confirm_import:z.literal(true),
  }).strict().safeParse(body);
}
export async function admitMcpImport(c:Context,owner:number):Promise<Response|null> {
  const provider=importProviderFor(c.req.path);
  const length=c.req.header('Content-Length');
  if(!provider || !localImportEnabled() || !directLocalMcpRequest(c) || c.req.header('Origin')!==undefined
    || c.req.header('X-Requested-With')!=='patzer' || !length || !/^\d+$/.test(length) || Number(length)>4096)
    return c.json({error:'mcp_import_unavailable'},403);
  const parsed=parseMcpImport(provider,await c.req.json().catch(()=>null));
  if(!parsed.success) return c.json({error:'invalid_import_consent'},400);
  if(linkedImportAccount(owner,provider)?.username!==parsed.data.username.toLowerCase())
    return c.json({error:'linked_account_mismatch'},403);
  return null;
}

// Only instantiated for marked legacy or scoped import requests. Guard the
// linked-account epoch, not just its current spelling; check inside the
// importer write transaction and before EVERY provider HTTP request.
export function mcpImportPermit(c:Context,owner:number,provider:ImportProvider,username:string):ImportPermit|undefined {
  const scoped=c.get('grantScope')==='local_public_imports';
  const legacy=c.req.header('X-Patzer-MCP')==='legacy-v1';
  if(!scoped&&!legacy) return undefined;
  const linked=linkedImportAccount(owner,provider);
  const expires=performance.now()+60_000;
  const deadline=AbortSignal.timeout(60_000);
  const signal=AbortSignal.any([deadline,c.req.raw.signal]);
  function assert() {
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
  return {signal,assert};
}
