import { createHmac, randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { config } from '../config.js';
import { db, getSetting } from '../db.js';
import { captureImportLink } from '../chess/providerImportJobs.js';
import { lookupUser } from '../auth/sessions.js';
import type { AuthedUser, Profile, User } from '../types.js';

const loopback = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const loopbackPeer = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const tokenPattern = /^patzer_mcp_[0-9a-f]{64}$/;
export const MAX_GRANT_SECONDS = 86400;
export type GrantScope = 'cached_game_reads' | 'local_analysis' | 'local_public_imports';
export type ImportProvider = 'chesscom' | 'lichess';
export const localImportEnabled = () => process.env.PATZER_LOCAL_MCP_IMPORTS === 'true';
const importTokenPattern = /^patzer_import_[0-9a-f]{64}$/;
const importDigest = (raw: string) => createHmac('sha256',config.sessionSecret).update('mcp-public-import\0').update(raw).digest('hex');
export function importProviderFor(path: string): ImportProvider | null {
  return path === '/api/games/import/chesscom' ? 'chesscom'
    : path === '/api/games/import/lichess' ? 'lichess' : null;
}
export function isGrantImportRoute(method: string, path: string) {
  return method === 'POST' && importProviderFor(path) !== null;
}
export function linkedImportAccount(owner: number, provider: ImportProvider) {
  const link=captureImportLink(db,owner,provider);
  return link?{username:link.username,revision:link.revision}:null;
}

export function localComputeEnabled(): boolean {
  return process.env.PATZER_LOCAL_MCP_COMPUTE === 'true' && process.env.ENGINE_BACKEND === 'local';
}

/** Only a directly connected local installation can issue/use grants.
 * Missing socket metadata, proxy mode or an advertised remote URL fails closed.
 * Operators must not put this local-only installation behind a tunnel/proxy. */
export function localGrantRequest(c: Context): boolean {
  return process.env.PATZER_LOCAL_MCP_GRANTS === 'true' && directLocalMcpRequest(c);
}

export function directLocalMcpRequest(c: Context): boolean {
  if (!loopback.has(config.host) || config.trustProxy) return false;
  try {
    const host = c.req.header('Host');
    if (!host || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?$/i.test(host)
      || !loopback.has(new URL('http://' + host).hostname)
      || !loopback.has(new URL(c.req.url).hostname)) return false;
    if (!loopbackPeer.has(getConnInfo(c).remote.address ?? '')) return false;
    for (const name of c.req.raw.headers.keys()) {
      if (name === 'forwarded' || name.startsWith('x-forwarded-') || name === 'via'
        || name === 'x-real-ip' || name === 'cf-connecting-ip') return false;
    }
    for (const base of [process.env.PUBLIC_BASE_URL, getSetting('public_base_url')]) {
      if (base && !loopback.has(new URL(base).hostname)) return false;
    }
    return true;
  } catch { return false; }
}

export function isGrantReadRoute(method: string, path: string): boolean {
  return method === 'GET' && (path === '/api/mcp-read/games' || path === '/api/mcp-read/learning' || path === '/api/mcp-grants/identity'
    || /^\/api\/mcp-read\/games\/[1-9]\d*(?:\/review)?$/.test(path));
}
export function isGrantComputeRoute(method: string, path: string): boolean {
  return method === 'POST' && (path === '/api/analyze' || path === '/api/analyze/position');
}

function digest(raw: string): string {
  // Domain separation from signed browser sessions; rotating the session
  // secret invalidates any outstanding read grant as well.
  return createHmac('sha256', config.sessionSecret).update('mcp-read-grant\0').update(raw).digest('hex');
}

export function issueReadGrant(signedSession: string | undefined, ownerId: number, seconds: number, scope: GrantScope = 'cached_game_reads', includeLearning=false) {
  if(includeLearning&&scope!=='cached_game_reads')return null;
  if (scope !== 'cached_game_reads' && (scope !== 'local_analysis' || !localComputeEnabled())) return null;
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > MAX_GRANT_SECONDS) return null;
  // Verify the signed cookie through the normal session authority before
  // extracting its FK. A grant can never create or extend a browser session.
  if (!signedSession || lookupUser(signedSession)?.id !== ownerId) return null;
  const sessionToken = signedSession.split('.')[0]!;
  return db.transaction(() => {
    const session = db.prepare(`SELECT unixepoch(expires_at) AS expires_epoch FROM sessions WHERE token = ? AND user_id = ?
      AND datetime(expires_at) > datetime('now')
      AND datetime(last_active_at) > datetime('now','-7 days')`)
      .get(sessionToken, ownerId) as { expires_epoch: number | null } | undefined;
    if (session?.expires_epoch == null) return null;
    const expires = new Date(Math.min(Date.now() + seconds * 1000, session.expires_epoch * 1000));
    if (!Number.isFinite(expires.getTime())) return null;
    const raw = 'patzer_mcp_' + randomBytes(32).toString('hex');
    const expires_at = expires.toISOString();
    const id = Number(db.prepare(`INSERT INTO mcp_read_grants (token_hash, owner_id, session_token, expires_at, scope, learning_reads)
      VALUES (?, ?, ?, ?, ?, ?)`).run(digest(raw), ownerId, sessionToken, expires_at, scope, Number(includeLearning)).lastInsertRowid);
    return { id, grant: raw, owner_id: ownerId, expires_at, scope, ...(includeLearning?{learning_reads:true}:{}) };
  })();
}

export function issueImportGrant(signedSession: string|undefined, ownerId: number, seconds:number, provider:ImportProvider) {
  if (!localImportEnabled() || !signedSession || lookupUser(signedSession)?.id!==ownerId
    || !Number.isSafeInteger(seconds) || seconds<1 || seconds>MAX_GRANT_SECONDS
    || !['chesscom','lichess'].includes(provider)) return null;
  return db.transaction(()=>{
    const sessionToken=signedSession.split('.')[0]!;
    const session=db.prepare(`SELECT unixepoch(expires_at) AS expires_epoch FROM sessions
      WHERE token=? AND user_id=? AND datetime(expires_at)>datetime('now')
      AND datetime(last_active_at)>datetime('now','-7 days')`).get(sessionToken,ownerId) as {expires_epoch:number|null}|undefined;
    const linked=linkedImportAccount(ownerId,provider);
    if(session?.expires_epoch==null || !linked) return null;
    const expires_at=new Date(Math.min(Date.now()+seconds*1000,session.expires_epoch*1000)).toISOString();
    const raw='patzer_import_'+randomBytes(32).toString('hex');
    const id=Number(db.prepare(`INSERT INTO mcp_import_grants(token_hash,owner_id,session_token,expires_at,provider,linked_username,link_revision)
      VALUES(?,?,?,?,?,?,?)`).run(importDigest(raw),ownerId,sessionToken,expires_at,provider,linked.username,linked.revision).lastInsertRowid);
    return {id,grant:raw,owner_id:ownerId,expires_at,scope:'local_public_imports' as const,provider, revoke_path:`/api/mcp-grants/imports/${id}`};
  }).immediate();
}
export function revokeImportGrant(ownerId:number,id:number) {
  return db.prepare('DELETE FROM mcp_import_grants WHERE owner_id=? AND id=?').run(ownerId,id).changes===1;
}

export function revokeReadGrant(ownerId: number, id: number): boolean {
  return db.prepare('DELETE FROM mcp_read_grants WHERE owner_id = ? AND id = ?').run(ownerId, id).changes === 1;
}

/** Validate without refreshing the browser's idle lifetime. The grant is
 * usable only while the original browser session remains valid. */
export function readGrantUser(c: Context): { user: AuthedUser; scope: GrantScope; provider?: ImportProvider; import_grant_id?:number; learning_reads?:true } | null {
  const read = isGrantReadRoute(c.req.method, c.req.path);
  const compute = isGrantComputeRoute(c.req.method, c.req.path);
  const importing=isGrantImportRoute(c.req.method,c.req.path);
  if (!localGrantRequest(c) || (!read && !compute && !importing)) return null;
  const authorization = c.req.header('Authorization');
  const raw = authorization?.match(/^Bearer (\S+)$/i)?.[1];
  if(raw && importTokenPattern.test(raw)) return db.transaction(()=>{
    if(!localImportEnabled() || !(importing || c.req.path==='/api/mcp-grants/identity' && c.req.method==='GET')) return null;
    const row=db.prepare(`SELECT u.id,u.username,u.role,u.created_at,g.provider,g.linked_username,g.link_revision,g.id AS import_grant_id
      FROM mcp_import_grants g JOIN sessions s ON s.token=g.session_token AND s.user_id=g.owner_id
      JOIN users u ON u.id=g.owner_id WHERE g.token_hash=?
      AND datetime(g.expires_at)>datetime('now') AND datetime(s.expires_at)>datetime('now')
      AND datetime(s.last_active_at)>datetime('now','-7 days')`).get(importDigest(raw)) as
      (User & {provider:ImportProvider;linked_username:string;link_revision:number;import_grant_id:number})|undefined;
    if(!row || !['chesscom','lichess'].includes(row.provider) || (importing&&row.provider!==importProviderFor(c.req.path))) return null;
    const linked=linkedImportAccount(row.id,row.provider);
    if(!linked || linked.username!==row.linked_username || linked.revision!==row.link_revision) return null;
    const {provider,linked_username,link_revision,import_grant_id,...account}=row;
    const profile=db.prepare('SELECT * FROM profiles WHERE user_id=?').get(row.id) as Profile|undefined;
    return profile?{user:{...account,role:'user' as const,profile},scope:'local_public_imports' as const,provider,import_grant_id}:null;
  })();
  if (!raw || !tokenPattern.test(raw)) return null;
  const user = db.prepare(`SELECT u.id, u.username, u.role, u.created_at, g.scope,g.learning_reads
    FROM mcp_read_grants g
    JOIN sessions s ON s.token = g.session_token AND s.user_id = g.owner_id
    JOIN users u ON u.id = g.owner_id
    WHERE g.token_hash = ?
      AND datetime(g.expires_at) > datetime('now')
      AND datetime(s.expires_at) > datetime('now')
      AND datetime(s.last_active_at) > datetime('now','-7 days')`)
    .get(digest(raw)) as (User & { scope: GrantScope; learning_reads:number }) | undefined;
  if (!user) return null;
  const { scope, learning_reads, ...account } = user;
  if(c.req.path==='/api/mcp-read/learning'&&(scope!=='cached_game_reads'||learning_reads!==1))return null;
  if (scope !== 'cached_game_reads' && scope !== 'local_analysis') return null;
  const identity = c.req.method === 'GET' && c.req.path === '/api/mcp-grants/identity';
  if (scope === 'local_analysis' && (!localComputeEnabled() || (!compute && !identity))) return null;
  if (scope === 'cached_game_reads' && !read) return null;
  const profile = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(user.id) as Profile | undefined;
  return profile ? { user: { ...account, role: 'user', profile }, scope,...(learning_reads===1&&scope==='cached_game_reads'?{learning_reads:true as const}:{}) } : null;
}
