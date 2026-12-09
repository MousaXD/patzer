#!/usr/bin/env node
/** Shared Patzer MCP tools for the stdio and local HTTP transports; no third-party dependencies. */

// Node 22+ dotenv loader reads the private file without executing its contents as shell commands.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readResponse,discardResponse,validId } from './transport.mjs';
const envFile = new URL('./.env', import.meta.url);
if (existsSync(envFile)) {
  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envFile);
  } else {
    for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) {
        process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
      }
    }
  }
}
const apiBase = process.env.PATZER_URL || 'http://127.0.0.1:8800';
const username = (process.env.PATZER_USERNAME || '').trim();
const expectedId = process.env.PATZER_OWNER_ID;
const expectedIncarnation=process.env.PATZER_OWNER_CREATED_AT;
if (expectedId !== undefined && (!/^[1-9]\d*$/.test(expectedId) || !Number.isSafeInteger(Number(expectedId)))) {
  throw Error('PATZER_OWNER_ID must be a positive integer');
}
const grantFile = process.env.PATZER_MCP_GRANT_FILE;
const grantMode = grantFile !== undefined;
const grantScope = process.env.PATZER_MCP_GRANT_SCOPE ?? 'cached_game_reads';
if (grantMode && !['cached_game_reads','local_analysis','local_public_imports'].includes(grantScope)) throw Error('Invalid MCP grant scope');
const learningReads=grantMode&&grantScope==='cached_game_reads'&&process.env.PATZER_MCP_LEARNING_READS==='true';
const importProvider=process.env.PATZER_MCP_IMPORT_PROVIDER;
if(grantMode&&grantScope==='local_public_imports'&&!['chesscom','lichess'].includes(importProvider)) throw Error('Select PATZER_MCP_IMPORT_PROVIDER');
const legacyTools = !grantMode && process.env.PATZER_ALLOW_LEGACY_TOOLS === 'true';
const password = grantMode ? '' : process.env.PATZER_PASSWORD_FILE
  ? readFileSync(process.env.PATZER_PASSWORD_FILE, 'utf8').replace(/\r?\n$/, '')
  : (process.env.PATZER_PASSWORD || '');
if (!username || (!grantMode && !password)) {
  console.error('Set PATZER_USERNAME and PATZER_PASSWORD locally.');
  process.exit(1);
}
const parsedApi = new URL(apiBase);
if (!['http:', 'https:'].includes(parsedApi.protocol) || parsedApi.username || parsedApi.password) {
  throw Error('PATZER_URL must be an HTTP(S) URL without credentials');
}
const isLoopback = ['127.0.0.1', 'localhost', '[::1]'].includes(parsedApi.hostname);
let grant = '';
if (grantMode) {
  if (!isLoopback || !expectedId || !grantFile
    || !process.argv[1] || realpathSync(process.argv[1]) !== fileURLToPath(new URL('./stdio.mjs', import.meta.url))) {
    throw Error('Read grants require direct local stdio, PATZER_USERNAME and PATZER_OWNER_ID');
  }
  try {
    const stat = statSync(grantFile);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) throw Error('invalid');
    grant = readFileSync(grantFile, 'utf8').trim();
  } catch { throw Error('Read grant file is unavailable or not private'); }
  if (!(grantScope==='local_public_imports'?/^patzer_import_[0-9a-f]{64}$/:/^patzer_mcp_[0-9a-f]{64}$/).test(grant)) throw Error('Invalid read grant format');
}
if (!isLoopback && process.env.PATZER_ALLOW_REMOTE !== 'true') {
  throw Error('Refusing to transmit Patzer credentials to a non-loopback host without PATZER_ALLOW_REMOTE=true');
}
if (!isLoopback && parsedApi.protocol !== 'https:') {
  throw Error('Refusing to transmit Patzer credentials over plaintext HTTP to a non-loopback host; use https://');
}
let cookie = '';
let authInProgress;
let ownerId;
let ownerIncarnation;
let revoked = false;

const cohortSources=['chesscom','lichess','played','imported','pvp'];
const cohortClasses=['bullet','blitz','rapid','daily','classical','correspondence','other'];
const cohortProperties={source:{type:'string',enum:cohortSources},time_class:{type:'string',enum:cohortClasses},player_color:{type:'string',enum:['white','black']},eco:{type:'string',pattern:'^[A-E][0-9]{2}$'},opponent:{type:'string',pattern:'^[A-Za-z0-9_-]{2,40}$',description:'Exact provider username; source must be chesscom or lichess'},opponent_user_id:{type:'integer',minimum:1,maximum:2147483647,description:'Explicit local opponent ID; source must be pvp'},from_utc:{type:'string',pattern:'^\\d{4}-\\d{2}-\\d{2}$',description:'Inclusive UTC end-date'},until_utc:{type:'string',pattern:'^\\d{4}-\\d{2}-\\d{2}$',description:'Exclusive UTC end-date'}};
const defs = [
  {name:'get_game_cohort',description:'Compare one exact owned saved-game cohort using known outcomes and current admitted player accuracy. Dates are UTC; excludes recorded custom starts from metrics. Stored ECO is not proof of a verified variation. Requires learning consent; no new analysis.',inputSchema:{type:'object',properties:cohortProperties,additionalProperties:false}},
  { name:'get_practice_prompt',description:'Read a blind position from an explicitly selected owned completed game and current saved exercise. No answer, evaluation, notes, new analysis or practice credit. Requires learning opt-in; use get_practice_reveal only after the learner explicitly requests the answer.',inputSchema:{type:'object',properties:{game_id:{type:'integer',minimum:1,maximum:2147483647},ply:{type:'integer',minimum:1,maximum:2048},source_revision:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER},analysis_generation:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER},analysis_epoch:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER}},required:['game_id','ply','source_revision','analysis_generation','analysis_epoch'],additionalProperties:false}},
  {name:'get_practice_reveal',description:'After the learner explicitly requests the answer, reveal the saved solution for the exact current blind exercise reference. Optional reported UCI move is compared to the saved root or legal mate, not independently graded. No engine work, attempt writes or practice credit. Requires learning consent.',inputSchema:{type:'object',properties:{game_id:{type:'integer',minimum:1,maximum:2147483647},ply:{type:'integer',minimum:1,maximum:2048},source_revision:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER},analysis_generation:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER},analysis_epoch:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER},exercise_ref:{type:'string',pattern:'^[a-f0-9]{64}$'},confirm_reveal:{type:'boolean',const:true},answer_uci:{type:'string',pattern:'^[a-h][1-8][a-h][1-8][qrbn]?$'}},required:['game_id','ply','source_revision','analysis_generation','analysis_epoch','exercise_ref','confirm_reveal'],additionalProperties:false}},
  { name: 'get_learning_summary', description: 'Read bounded owner learning aggregates and current admitted evidence. Requires explicit learning grant consent; no game positions, notes or new analysis.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'list_games', description: 'List a bounded page of your completed saved games in descending saved-ID order. Filters use stored metadata; only legal completed replay is returned. Follow next_cursor even if games is empty. Keep filters unchanged between pages. No analysis or writes.', inputSchema: { type: 'object', properties: { ...cohortProperties, result:{type:'string',enum:['win','loss','draw']}, cursor:{type:'string',pattern:'^[A-Za-z0-9_-]{5,100}\\.[a-f0-9]{64}$'}, limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum candidates to replay per page' } }, additionalProperties: false } },
  { name: 'get_game', description: 'Retrieve bounded replay and current validated evidence for a completed saved game. No notes or PGN comments.', inputSchema: { type: 'object', properties: { game_id: { type: 'integer', minimum: 1, maximum: 2147483647 } }, required: ['game_id'], additionalProperties: false } },
  { name: 'analyze_game', description: 'Run or retrieve local Stockfish analysis for an owned completed saved game, for study or post-game review. Can use significant CPU. Legacy forced refresh requires separate explicit confirmation.', inputSchema: { type: 'object', properties: { game_id: { type: 'integer', minimum: 1, maximum: 2147483647 }, depth: { type: 'integer', minimum: 8, maximum: 22, default: 16 }, force: { type: 'boolean', default: false }, confirm_force: { type: 'boolean', description: 'Explicit confirmation of a legacy forced refresh; not available to scoped grants' } }, required: ['game_id'], additionalProperties: false } },
  { name: 'analyze_position', description: 'Analyze a FEN for independent study or post-game review only; never during competitive play. Declare purpose explicitly.', inputSchema: { type: 'object', properties: { fen: { type: 'string', minLength: 10, maxLength: 128 }, purpose: { type: 'string', enum: ['study','post_game'] }, depth: { type: 'integer', minimum: 8, maximum: 22, default: 16 }, lines: { type: 'integer', minimum: 1, maximum: 5, default: 3 } }, required: ['fen','purpose'], additionalProperties: false } },
  { name: 'get_game_review', description: 'Get validated review evidence for a completed saved game; cached prose is not exposed or generated.', inputSchema: { type: 'object', properties: { game_id: { type: 'integer', minimum: 1, maximum: 2147483647 } }, required: ['game_id'], additionalProperties: false } },
  { name: 'generate_game_review', description: 'Generate the AI coach game review (requires a configured LLM and completed Stockfish analysis); writes a review cache.', inputSchema: { type: 'object', properties: { game_id: { type: 'integer', minimum: 1, maximum: 2147483647 } }, required: ['game_id'], additionalProperties: false } },
  { name: 'import_chesscom_games', description: 'Import up to 200 completed public Chess.com games for your linked account, only after explicit confirmation.', inputSchema: { type: 'object', properties: { username: { type: 'string', pattern: '^[A-Za-z0-9_-]{2,40}$' }, limit: { type: 'integer', minimum: 1, maximum: 200, default: 20 }, confirm_import:{type:'boolean',const:true} }, required: ['username','confirm_import'], additionalProperties: false } },
  { name: 'import_lichess_games', description: 'Import up to 200 completed public Lichess games for your linked account, only after explicit confirmation.', inputSchema: { type: 'object', properties: { username: { type: 'string', pattern: '^[A-Za-z0-9_-]{2,30}$' }, limit: { type: 'integer', minimum: 1, maximum: 200, default: 20 }, confirm_import:{type:'boolean',const:true} }, required: ['username','confirm_import'], additionalProperties: false } },
];
// Advertise correct read/write semantics in MCP tool discovery.
for (const d of defs) {
  const readOnly = ['get_game_cohort','get_practice_prompt','get_practice_reveal','get_learning_summary','list_games','get_game','get_game_review','analyze_position'].includes(d.name);
  d.annotations = { readOnlyHint: readOnly, destructiveHint: false, openWorldHint: d.name.startsWith('import_'), idempotentHint: !d.name.startsWith('import_') && !['generate_game_review','analyze_game'].includes(d.name) };
}
for (const d of defs) {
  const access=d.name.startsWith('import_')?'import':
    d.name.startsWith('analyze_')?'compute':
    d.name==='generate_game_review'?'write':'read';
  d._meta={'patzer.dev/capability':{
    version:1,access,
    evidence_schema_version:access==='read'?1:null,
    external_provider:access==='import',
    explicit_consent:access!=='read'||['get_practice_reveal','get_practice_prompt','get_learning_summary','get_game_cohort'].includes(d.name),
    untrusted_data:true
  }};
}
const byName = new Map(defs.map(d => [d.name, d]));
const cachedReads = new Set(['list_games', 'get_game', 'get_game_review']);
const enabled = n => n==='generate_game_review'?false:['get_game_cohort','get_learning_summary','get_practice_prompt','get_practice_reveal'].includes(n)?learningReads:grantMode && grantScope === 'local_analysis'
  ? ['analyze_game','analyze_position'].includes(n)
  : grantMode && grantScope==='local_public_imports' ? n===('import_'+importProvider+'_games')
  : cachedReads.has(n) || (legacyTools && isLoopback && byName.has(n));
// Additive machine-readable errors; keep the existing safe text content
// for clients using the older text-only contract. Never forward error bodies.
class ToolError extends Error {
  constructor(message, code='invalid_request', retryable=false, action='check_arguments') {
    super(message); this.details={version:1,code,retryable,action};
  }
}
function fail(message, code, retryable, action) { throw new ToolError(message,code,retryable,action); }
function failHttp(status, context='Patzer') {
  const detail={
    400:['invalid_request',false,'check_arguments'],
    403:['forbidden',false,'check_scope_and_consent'],
    404:['not_found',false,'select_current_saved_evidence'],
    409:['stale_or_conflict',false,'refresh_evidence'],
    413:['scope_limit',false,'narrow_request'],
    422:['invalid_evidence',false,'refresh_evidence'],
    429:['busy_or_rate_limited',true,'retry_explicitly_after_wait'],
    503:['unavailable',true,'retry_explicitly_after_wait'],
    504:['deadline',true,'check_outcome_before_retry'],
  }[status]??['upstream_failure',false,'check_outcome_before_retry'];
  fail(`${context} HTTP ${status}`,...detail);
}
function integer(v, name, min, max, fallback) {
  if (v === undefined && fallback !== undefined) return fallback;
  if (!Number.isInteger(v) || v < min || v > max) fail(`${name} must be an integer between ${min} and ${max}`);
  return v;
}
function name(v, max) { if (typeof v !== 'string' || !new RegExp(`^[A-Za-z0-9_-]{2,${max}}$`).test(v)) fail('Invalid public username'); return v; }
function gameId(a) { return integer(a.game_id, 'game_id', 1, 2147483647); }
function checkArgs(n, a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) fail('Arguments must be an object');
  const def = byName.get(n);
  if (!def) fail('Unknown tool');
  const keys = Object.keys(def.inputSchema.properties);
  for (const k of Object.keys(a)) if (!keys.includes(k)) fail('Unexpected argument');
  if (['get_game','get_game_review','generate_game_review','analyze_game'].includes(n)) gameId(a);
  if (n === 'analyze_game') { integer(a.depth,'depth',8,22,16); if(a.force !== undefined && typeof a.force !== 'boolean') fail('force must be boolean'); if(a.confirm_force !== undefined && typeof a.confirm_force !== 'boolean') fail('confirm_force must be boolean'); if(!grantMode && a.force === true && a.confirm_force !== true) fail('Explicit confirm_force=true required for forced refresh'); }
  if (n === 'analyze_position') { if (typeof a.fen !== 'string' || a.fen.length < 10 || a.fen.length > 128) fail('Invalid FEN'); if(!['study','post_game'].includes(a.purpose)) fail('Declare purpose: study or post_game'); integer(a.depth,'depth',8,22,16); integer(a.lines,'lines',1,5,3); }
  if (n.startsWith('import_')) { name(a.username,n==='import_chesscom_games'?40:30); integer(a.limit,'limit',1,200,20); if(a.confirm_import!==true) fail('Explicit confirm_import=true required'); }
  if(n==='get_practice_prompt'||n==='get_practice_reveal'){gameId(a);integer(a.ply,'ply',1,2048);integer(a.source_revision,'source_revision',0,Number.MAX_SAFE_INTEGER);integer(a.analysis_generation,'analysis_generation',1,Number.MAX_SAFE_INTEGER);integer(a.analysis_epoch,'analysis_epoch',1,Number.MAX_SAFE_INTEGER);}
  if(n==='get_practice_reveal'){
    if(a.confirm_reveal!==true||typeof a.exercise_ref!=='string'||!/^[a-f0-9]{64}$/.test(a.exercise_ref))fail('Explicit reveal confirmation and exercise reference required');
    if(a.answer_uci!==undefined&&(typeof a.answer_uci!=='string'||!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(a.answer_uci)))fail('Invalid reported move');
  }
  if(n==='get_game_cohort'||n==='list_games'){
    for(const [key,value] of Object.entries(a)){
      if(n==='list_games'&&['limit','cursor','result'].includes(key))continue;
      const rule=cohortProperties[key];
      if(rule.enum&&!rule.enum.includes(value))fail('Invalid cohort '+key);
      if(rule.type==='string'&&typeof value!=='string')fail('Invalid cohort '+key);
      if(rule.pattern&&!new RegExp(rule.pattern).test(value))fail('Invalid cohort '+key);
      if(rule.type==='integer')integer(value,key,rule.minimum,rule.maximum);
      if(key==='from_utc'||key==='until_utc'){
        const d=new Date(value+'T00:00:00.000Z');
        if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==value)fail('Invalid UTC date');
      }
    }
    if(a.opponent&&!['chesscom','lichess'].includes(a.source))fail('Opponent requires its provider');
    if(a.opponent_user_id&&a.source!=='pvp')fail('Local opponent requires pvp source');
    if(a.from_utc&&a.until_utc&&a.from_utc>=a.until_utc)fail('UTC date range is empty or reversed');
  }
  if(n==='list_games'){
    if(a.limit!==undefined)integer(a.limit,'limit',1,100);
    if(a.result!==undefined&&!['win','loss','draw'].includes(a.result))fail('Invalid result');
    if(a.cursor!==undefined&&(typeof a.cursor!=='string'||!/^[A-Za-z0-9_-]{5,100}\.[a-f0-9]{64}$/.test(a.cursor)))fail('Invalid cursor');
  }
}
function revoke(message) {
  revoked = true;
  cookie = '';
  grant = '';
  fail(message,'authorization_changed',false,'reconnect_explicitly');
}
function checkActive() {
  if (revoked) fail('Patzer connection invalidated; reconnect explicitly','authorization_changed',false,'reconnect_explicitly');
}
function verifyOwner(user) {
  if (!user || !Number.isSafeInteger(user.id) || user.id <= 0 || user.username !== username
    || (expectedId !== undefined && user.id !== Number(expectedId))
    || (ownerId !== undefined && user.id !== ownerId)
    || (expectedIncarnation!==undefined&&user.created_at!==expectedIncarnation)
    || (user.created_at!==undefined&&(typeof user.created_at!=='string'||!user.created_at.length||user.created_at.length>128))
    || (ownerIncarnation!==undefined&&user.created_at!==ownerIncarnation)) {
    revoke('Patzer account identity mismatch; reconnect explicitly');
  }
  ownerId = user.id;
  // Older servers omit the additive field. Once observed, never downgrade
  // to numeric-ID-only identity or accept a replacement account.
  if(user.created_at!==undefined)ownerIncarnation=user.created_at;
}
const deadline=(signal,ms)=>signal?AbortSignal.any([signal,AbortSignal.timeout(ms)]):AbortSignal.timeout(ms);
async function login(signal) {
  checkActive();
  if (authInProgress) return authInProgress;
  authInProgress = (async () => {
    const res = await fetch(new URL('/api/auth/login', apiBase), {method:'POST', redirect:'error', headers:{'Content-Type':'application/json','X-Requested-With':'patzer'}, body:JSON.stringify({username,password}), signal:deadline(signal,12000)});
    if (!res.ok) {discardResponse(res);if(res.status===401)revoke('Patzer authentication failed; reconnect explicitly');failHttp(res.status,'Patzer login failed');}
    const body = JSON.parse(await readResponse(res,65536));
    signal?.throwIfAborted();
    verifyOwner(body?.user);
    const header = res.headers.get('set-cookie') || '';
    const first = header.split(';')[0];
    if (!first.includes('=')) fail('Patzer did not return a session cookie');
    cookie=first;
  })();
  try { await authInProgress; } finally { authInProgress=undefined; }
}
async function request(path, method='GET', data, signal) {
  signal?.throwIfAborted();
  checkActive();
  if (!grantMode && !cookie) await login(signal);
  checkActive();
  const authHeaders = grantMode ? { Authorization: 'Bearer ' + grant } : { Cookie: cookie };
  // Check the cookie's actual principal before forwarding any game request.
  const identity = await fetch(new URL(grantMode ? '/api/mcp-grants/identity' : '/api/auth/me', apiBase), {redirect:'error', headers:{...authHeaders,'X-Requested-With':'patzer'}, signal:deadline(signal,12000)});
  if(!identity.ok){discardResponse(identity);if(identity.status===401)revoke('Patzer session expired; reconnect explicitly');failHttp(identity.status,'Patzer identity check failed');}
  const account = JSON.parse(await readResponse(identity,65536));
  signal?.throwIfAborted();
  checkActive();
  if (grantMode && account?.scope !== grantScope) revoke('Patzer grant scope mismatch; reconnect explicitly');
  if(grantMode && grantScope==='local_public_imports' && account?.provider!==importProvider) revoke('Patzer grant provider mismatch; reconnect explicitly');
  verifyOwner(account?.user);
  if((path==='/api/mcp-read/learning'||path.startsWith('/api/mcp-read/learning?'))&&account?.learning_reads!==true)fail('Learning read consent required','forbidden',false,'check_scope_and_consent');
  const response=await fetch(new URL(path,apiBase),{method,redirect:'error',headers:{...authHeaders,'X-Requested-With':'patzer',...(!grantMode&&method!=='GET'?{'X-Patzer-MCP':'legacy-v1'}:{}),...(data!==undefined?{'Content-Type':'application/json'}:{})},body:data===undefined?undefined:JSON.stringify(data),signal:deadline(signal,180000)});
  if(!response.ok){
    discardResponse(response);
    if(response.status===401)revoke('Patzer session expired; reconnect explicitly');
    failHttp(response.status);
  }
  checkActive();
  const raw=await readResponse(response);
  signal?.throwIfAborted();
  checkActive();
  if(response.headers.get('content-type')?.includes('text/event-stream')) {
    const events=raw.split(/\r?\n\r?\n/).map(segment=>{
      const event=segment.match(/^event:\s*(.*)$/m)?.[1];
      const data=segment.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).replace(/^ /,'')).join('\n');
      return {event,data};
    }).filter(e=>e.event);
    if(events.some(e=>e.event==='error'))fail('Patzer review stream failed');
    const done=events.filter(e=>e.event==='done');
    if(done.length!==1)fail('Review stream did not contain exactly one completion');
    return JSON.parse(done[0].data);
  }
  return JSON.parse(raw);
}
async function callTool(n,a,signal) {
  signal?.throwIfAborted();
  const forward=(path,method,data)=>request(path,method,data,signal);
  if(n==='generate_game_review'&&legacyTools&&isLoopback)fail('legacy_mcp_review_generation_unavailable');
  if (typeof n!=='string'||!enabled(n)) fail('Tool unavailable in this connection','forbidden',false,'check_scope_and_consent');
  checkArgs(n,a);
  if (grantMode && a.force === true) fail('Forced refresh is unavailable for scoped grants','forbidden',false,'check_scope_and_consent');
  switch(n) {
    case 'get_game_cohort': return forward('/api/mcp-read/learning?'+new URLSearchParams({cohort:'1',...a}));
    case 'get_practice_prompt': return forward('/api/mcp-read/learning?'+new URLSearchParams({practice_game_id:String(gameId(a)),practice_ply:String(a.ply),source_revision:String(a.source_revision),analysis_generation:String(a.analysis_generation),analysis_epoch:String(a.analysis_epoch)}));
    case 'get_practice_reveal': return forward('/api/mcp-read/learning?'+new URLSearchParams({practice_game_id:String(gameId(a)),practice_ply:String(a.ply),source_revision:String(a.source_revision),analysis_generation:String(a.analysis_generation),analysis_epoch:String(a.analysis_epoch),practice_reveal:'1',exercise_ref:a.exercise_ref,...(a.answer_uci===undefined?{}:{answer_uci:a.answer_uci})}));
    case 'get_learning_summary': return forward('/api/mcp-read/learning');
    case 'list_games': { const p=new URLSearchParams(a);return forward(`/api/mcp-read/games${p.size?'?'+p:''}`); }
    case 'get_game': return forward(`/api/mcp-read/games/${gameId(a)}`);
    case 'get_game_review': return forward(`/api/mcp-read/games/${gameId(a)}/review`);
    case 'generate_game_review': return forward(`/api/games/${gameId(a)}/review`,'POST',{});
    case 'analyze_game': return forward('/api/analyze','POST',{game_id:gameId(a),depth:a.depth??16,force:a.force??false,...(!grantMode&&a.confirm_force!==undefined?{confirm_force:a.confirm_force}:{})});
    case 'analyze_position': return forward('/api/analyze/position','POST',{fen:a.fen,purpose:a.purpose,depth:a.depth??16,lines:a.lines??3});
    case 'import_chesscom_games': return forward('/api/games/import/chesscom','POST',{username:a.username,limit:a.limit??20,confirm_import:true});
    case 'import_lichess_games': return forward('/api/games/import/lichess','POST',{username:a.username,limit:a.limit??20,confirm_import:true});
  }
}
function rpc(id,result){return {jsonrpc:'2.0',id,result};}
function rpcError(id,code,message){return {jsonrpc:'2.0',id,error:{code,message}};}
export async function dispatch(msg,signal) {
  if (!msg || Array.isArray(msg) || msg.jsonrpc!=='2.0' || typeof msg.method!=='string' || (Object.hasOwn(msg,'id')&&!validId(msg.id))) return rpcError(null,-32600,'Invalid request');
  if(msg.id===undefined) return null; // JSON-RPC notification
  if(msg.method==='initialize') return rpc(msg.id,{protocolVersion:'2025-03-26',capabilities:{tools:{listChanged:false}},serverInfo:{name:'patzer-mcp',version:'0.2.0'}});
  if(msg.method==='ping') return rpc(msg.id,{});
  if(msg.method==='tools/list') return rpc(msg.id,{tools:defs.filter(d => enabled(d.name)).map(d=>grantMode&&d.name==='analyze_game'?{...d,description:'Run or retrieve local Stockfish analysis for an owned completed game. Forced refresh is unavailable for scoped grants.',inputSchema:{...d.inputSchema,properties:{...d.inputSchema.properties,force:{type:'boolean',const:false,default:false},confirm_force:{type:'boolean',description:'Legacy compatibility field; does not authorize a scoped forced refresh'}}}}:d)});
  if(msg.method==='tools/call') {
    try { const n=msg.params?.name;const out=await callTool(n,msg.params?.arguments===undefined?{}:msg.params.arguments,signal);return rpc(msg.id,{content:[{type:'text',text:JSON.stringify(out)}]}); }
    catch(e){
      const cancelled=signal?.aborted===true;
      const timedOut=e?.name==='TimeoutError';
      const details=e instanceof ToolError?e.details:cancelled?
        {version:1,code:'cancelled',retryable:false,action:'check_outcome_before_retry'}:
        timedOut?{version:1,code:'deadline',retryable:true,action:'check_outcome_before_retry'}:
        {version:1,code:'transport_failure',retryable:false,action:'check_outcome_before_retry'};
      return rpc(msg.id,{isError:true,structuredContent:{error:details},content:[{type:'text',text:e instanceof ToolError?e.message:cancelled?'Request cancelled':'Patzer upstream request failed or exceeded transport limits'}]});
    }
  }
  return rpcError(msg.id,-32601,'Method not found');
}
