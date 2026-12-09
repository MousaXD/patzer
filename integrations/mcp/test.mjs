import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const auth='Bearer '+ 'x'.repeat(64);
const grantScratch=mkdtempSync(join(tmpdir(),'patzer-mcp-mock-grant-'));
const syntheticGrant='patzer_mcp_'+'a'.repeat(64);
const grantFile=join(grantScratch,'read-grant');
writeFileSync(grantFile,syntheticGrant,{mode:0o600});
let calls=[];
let loginUser={id:7,username:'test'};
let sessionUser={id:7,username:'test'};
let denyGame=false;
let gameError=0;
let redirectPath='';
let grantScope='cached_game_reads';
let grantExpired=false;
let learningConsent=false;
let identitySequence=[];
const mock=http.createServer(async(req,res)=>{
  calls.push(req.url);
  if(req.url.startsWith('/api/mcp-read/') && req.headers['x-patzer-mcp']) {res.writeHead(400);res.end('{}');return;}
  if(req.method==='POST' && req.url!=='/api/auth/login' && !req.headers.authorization && req.headers['x-patzer-mcp']!=='legacy-v1') {res.writeHead(403);res.end('{}');return;}
  if(req.url===redirectPath) {res.writeHead(307,{location:'/redirect-target'});res.end();return;}
  if(req.url==='/api/auth/login') {res.writeHead(200,{'content-type':'application/json','set-cookie':'patzer_session=testsession; HttpOnly'});res.end(JSON.stringify({user:loginUser}));return;}
  if(req.headers.authorization) {
    if(req.headers.authorization!=='Bearer '+syntheticGrant || req.headers.cookie || grantExpired) {res.writeHead(401);res.end('{}');return;}
    if(req.method==='POST' && (grantScope!=='local_analysis' || req.headers['x-patzer-mcp'] || !['/api/analyze','/api/analyze/position'].includes(req.url))) {res.writeHead(403);res.end('{}');return;}
    if(req.url==='/api/mcp-grants/identity') {res.setHeader('content-type','application/json');res.end(JSON.stringify({user:identitySequence.shift()??sessionUser,scope:grantScope,...(learningConsent?{learning_reads:true}:{})}));return;}
  } else if(req.headers.cookie !== 'patzer_session=testsession') {res.writeHead(401);res.end('{}');return;}
  if(req.url==='/api/mcp-read/learning'&&learningConsent&&req.headers.authorization){res.setHeader('content-type','application/json');res.end('{"scope":"owner_learning_aggregates"}');return;}
  if(req.url==='/api/mcp-read/learning?cohort=1&source=lichess&opponent=Same&from_utc=2026-01-01&until_utc=2026-02-01'&&learningConsent&&req.headers.authorization){res.setHeader('content-type','application/json');res.end('{"scope":"owner_game_cohort"}');return;}
  if(req.url==='/api/mcp-read/learning?practice_game_id=42&practice_ply=3&source_revision=0&analysis_generation=1&analysis_epoch=1'&&learningConsent&&req.headers.authorization){res.setHeader('content-type','application/json');res.end('{"scope":"blind_saved_position"}');return;}
  if(req.url==='/api/mcp-read/learning?practice_game_id=42&practice_ply=3&source_revision=0&analysis_generation=1&analysis_epoch=1&practice_reveal=1&exercise_ref='+'a'.repeat(64)+'&answer_uci=e2e4'&&learningConsent&&req.headers.authorization){res.setHeader('content-type','application/json');res.end('{"scope":"saved_practice_reveal","practice_credit":"none"}');return;}
  if(req.url==='/api/auth/me') {res.setHeader('content-type','application/json');res.end(JSON.stringify({user:sessionUser}));return;}
  if(req.url==='/api/mcp-read/games?source=chesscom&result=win&limit=1&cursor=abcde.'+'b'.repeat(64)) {res.setHeader('content-type','application/json');res.end('{\"games\":[{\"id\":41}],\"next_cursor\":null}');return;}
  if(req.url==='/api/mcp-read/games?limit=2') {res.setHeader('content-type','application/json');res.end('{"games":[{"id":42}]}');return;}
  if(req.url==='/api/mcp-read/games/42') {if(gameError){res.writeHead(gameError);res.end('private synthetic error payload');return;}if(denyGame){res.writeHead(401);res.end('{}');return;}res.setHeader('content-type','application/json');res.end('{"id":42,"pgn":"1. e4 e5"}');return;}
  if(req.url==='/api/analyze') {res.setHeader('content-type','application/json');res.end('{"analysis":{"accuracy_white":90}}');return;}
  if(req.url==='/api/games/42/review' && req.method==='POST') {res.writeHead(200,{'content-type':'text/event-stream'});res.end('event: progress\ndata: {"step":1}\n\nevent: done\ndata: {"review":{"summary":"Good game"}}\n\n');return;}
  res.writeHead(404);res.end('{}');
});
await new Promise(ok=>mock.listen(0,'127.0.0.1',ok));
const mockPort=mock.address().port;
const env={...process.env,MCP_HOST:'127.0.0.1',MCP_PORT:'18811',PATZER_URL:`http://127.0.0.1:${mockPort}`,PATZER_USERNAME:'test',PATZER_PASSWORD:'test',PATZER_PASSWORD_FILE:'',PATZER_OWNER_ID:'7',PATZER_ALLOW_LEGACY_TOOLS:'false',MCP_API_KEY:'x'.repeat(64)};
delete env.PATZER_MCP_GRANT_FILE;
const bridge=spawn(process.execPath,[fileURLToPath(new URL('./server.mjs',import.meta.url))],{env,stdio:['ignore','ignore','pipe']});
const url='http://127.0.0.1:18811/mcp';
async function rpc(method,params={},authorization=auth){return fetch(url,{method:'POST',headers:{authorization,'content-type':'application/json','accept':'application/json,text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});}
try {
  for(let i=0;i<60;i++){try {const r=await fetch('http://127.0.0.1:18811/healthz');if(r.ok)break;}catch{} await new Promise(r=>setTimeout(r,50));}
  await test('rejects missing or invalid tokens',async()=>{assert.equal((await rpc('tools/list',{},'')).status,401);assert.equal((await rpc('tools/list',{},'Bearer wrong')).status,401);});
  await test('MCP initialize and default tool discovery',async()=>{const init=await (await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'test',version:'1.0'}})).json();assert.equal(init.result.serverInfo.name,'patzer-mcp');const tools=(await (await rpc('tools/list')).json()).result.tools;assert.deepEqual(tools.map(t=>t.name),['list_games','get_game','get_game_review']);});
  await test('versioned discovery and sanitized structured errors preserve text compatibility',async()=>{
    const tools=(await (await rpc('tools/list')).json()).result.tools;
    for(const d of tools)assert.deepEqual(d._meta['patzer.dev/capability'],{
      version:1,access:'read',evidence_schema_version:1,external_provider:false,explicit_consent:false,untrusted_data:true
    });
    for(const [status,code,retryable] of [[403,'forbidden',false],[404,'not_found',false],[409,'stale_or_conflict',false],[413,'scope_limit',false],[429,'busy_or_rate_limited',true],[503,'unavailable',true]]){
      gameError=status;
      try {
        const response=await(await rpc('tools/call',{name:'get_game',arguments:{game_id:42}})).json();
        assert.equal(response.result.isError,true);
        assert.equal(response.result.structuredContent.error.version,1);
        assert.equal(response.result.structuredContent.error.code,code);
        assert.equal(response.result.structuredContent.error.retryable,retryable);
        assert.equal(typeof response.result.structuredContent.error.action,'string');
        assert.match(response.result.content[0].text,new RegExp('HTTP '+status));
        assert.ok(!JSON.stringify(response).includes('private synthetic error payload'));
      }finally{gameError=0;}
    }
  });
  await test('disabled tools make zero upstream calls even before login',async()=>{
    const before=calls.length;
    for(const name of ['analyze_game','analyze_position','generate_game_review','import_chesscom_games','import_lichess_games']){
      const response=await(await rpc('tools/call',{name,arguments:{}})).json();
      assert.equal(response.result.isError,true);
      assert.match(response.result.content[0].text,/unavailable/);
    }
    assert.equal(calls.length,before);
  });
  await test('lists saved games via session auth',async()=>{const response=await (await rpc('tools/call',{name:'list_games',arguments:{limit:2}})).json();assert.deepEqual(JSON.parse(response.result.content[0].text).games,[{id:42}]);});
  await test('list discovery, filters and cursor dispatch preserve scope',async()=>{
    const args={source:'chesscom',result:'win',limit:1,cursor:'abcde.'+'b'.repeat(64)};
    const before=calls.length;
    const bad=await (await rpc('tools/call',{name:'list_games',arguments:{...args,owner_id:2}})).json();
    assert.equal(bad.result.isError,true);assert.equal(calls.length,before);
    const badCursor=await (await rpc('tools/call',{name:'list_games',arguments:{...args,cursor:'bad'}})).json();
    assert.equal(badCursor.result.isError,true);assert.equal(calls.length,before);
    const list=(await (await rpc('tools/list')).json()).result.tools.find(t=>t.name==='list_games');
    assert.ok(new RegExp(list.inputSchema.properties.cursor.pattern).test(args.cursor));
    const good=await (await rpc('tools/call',{name:'list_games',arguments:args})).json();
    assert.deepEqual(JSON.parse(good.result.content[0].text),{games:[{id:41}],next_cursor:null});
    assert.deepEqual(calls.slice(before),['/api/auth/me','/api/mcp-read/games?source=chesscom&result=win&limit=1&cursor='+args.cursor]);
  });
  await test('fetch game',async()=>{const game=await(await rpc('tools/call',{name:'get_game',arguments:{game_id:42}})).json();assert.equal(JSON.parse(game.result.content[0].text).id,42);});
  await test('invalid arguments are rejected without API side effect',async()=>{const resp=await(await rpc('tools/call',{name:'get_game',arguments:{game_id:-5}})).json();assert.equal(resp.result.isError,true);});
  await test('rejects cross origin calls',async()=>{const res=await fetch(url,{method:'POST',headers:{authorization:auth,'content-type':'application/json',origin:'https://evil.example'},body:'{}'});assert.equal(res.status,403);});
  await test('session identity mismatch invalidates connection before game access',async()=>{
    sessionUser={id:8,username:'test'};
    let before=calls.length;
    const response=await(await rpc('tools/call',{name:'get_game',arguments:{game_id:42}})).json();
    assert.equal(response.result.isError,true);
    assert.match(response.result.content[0].text,/identity mismatch/);
    assert.deepEqual(calls.slice(before),['/api/auth/me']);
    sessionUser={id:7,username:'test'};
    before=calls.length;
    assert.equal((await(await rpc('tools/call',{name:'get_game',arguments:{game_id:42}})).json()).result.isError,true);
    assert.equal(calls.length,before);
  });
  // Fresh stdio process per case: no cookie or module state is shared.
  async function run(messages, overrides={}){
    const childEnv={...env,...overrides};
    if(overrides.PATZER_OWNER_ID===undefined && Object.hasOwn(overrides,'PATZER_OWNER_ID')) delete childEnv.PATZER_OWNER_ID;
    const child=spawn(process.execPath,[fileURLToPath(new URL('./stdio.mjs',import.meta.url))],{env:childEnv,stdio:['pipe','pipe','pipe']});
    let output='',error='';
    child.stdout.on('data',d=>output+=d);
    child.stderr.on('data',d=>error+=d);
    child.stdin.end(messages.map((message,id)=>JSON.stringify({jsonrpc:'2.0',id,...message})).join('\n')+'\n');
    const [code]=await once(child,'exit');
    assert.equal(code,0,error);
    return output.trim().split('\n').map(line=>JSON.parse(line).result);
  }
  const tool=(name,args)=>({method:'tools/call',params:{name,arguments:args}});
  const game=tool('get_game',{game_id:42});
  await test('explicit legacy opt-in restores analysis but does not advertise blocked prose generation',async()=>{
    const [list,analyzed,review]=await run([{method:'tools/list'},tool('analyze_game',{game_id:42}),tool('generate_game_review',{game_id:42})],{PATZER_ALLOW_LEGACY_TOOLS:'true'});
    assert.equal(list.tools.length,7);
    assert.ok(!list.tools.some(t=>t.name==='generate_game_review'));
    assert.equal(JSON.parse(analyzed.content[0].text).analysis.accuracy_white,90);
    assert.equal(review.isError,true);assert.match(review.content[0].text,/legacy_mcp_review_generation_unavailable/);
    assert.ok(!calls.includes('/api/games/42/review'));
  });
  await test('legacy missing purpose and unconfirmed refresh make zero upstream calls',async()=>{
    const before=calls.length;
    const fen='rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const results=await run([tool('analyze_position',{fen}),tool('analyze_position',{fen,purpose:'live'}),tool('analyze_game',{game_id:42,force:true})],{PATZER_ALLOW_LEGACY_TOOLS:'true'});
    assert.ok(results.every(r=>r.isError));
    assert.equal(calls.length,before);
  });
  await test('login owner mismatch cannot access any game or retry login',async()=>{
    loginUser={id:8,username:'test'};
    const before=calls.length;
    try{
      const results=await run([game,game]);
      assert.ok(results.every(r=>r.isError));
      assert.deepEqual(calls.slice(before),['/api/auth/login']);
    }finally{loginUser={id:7,username:'test'};}
  });
  await test('configured username is verified even without expected numeric ID',async()=>{
    loginUser={id:7,username:'other'};
    const before=calls.length;
    try{
      const results=await run([game],{PATZER_OWNER_ID:undefined});
      assert.equal(results[0].isError,true);
      assert.deepEqual(calls.slice(before),['/api/auth/login']);
    }finally{loginUser={id:7,username:'test'};}
  });
  await test('401 never triggers password re-login',async()=>{
    denyGame=true;
    const before=calls.length;
    try{
      const results=await run([game,game]);
      assert.ok(results.every(r=>r.isError));
      assert.deepEqual(calls.slice(before),['/api/auth/login','/api/auth/me','/api/mcp-read/games/42']);
    }finally{denyGame=false;}
  });
  await test('redirects are never followed during login, identity or game request',async()=>{
    for(const path of ['/api/auth/login','/api/auth/me','/api/mcp-read/games/42']){
      redirectPath=path;
      const before=calls.length;
      try{
        const results=await run([game]);
        assert.equal(results[0].isError,true);
        assert.equal(calls.slice(before).at(-1),path);
        assert.ok(!calls.slice(before).includes('/redirect-target'));
      }finally{redirectPath='';}
    }
  });
  const grantEnv={PATZER_MCP_GRANT_FILE:grantFile,PATZER_PASSWORD_FILE:join(grantScratch,'missing-password'),PATZER_ALLOW_LEGACY_TOOLS:'true'};
  await test('learning aggregates require connection opt-in and separately consented grant',async()=>{
    const request=tool('get_learning_summary',{});
    const before=calls.length;
    const [denied]=await run([request],grantEnv);
    assert.equal(denied.isError,true);assert.equal(calls.length,before);
    const learningEnv={...grantEnv,PATZER_MCP_LEARNING_READS:'true'};
    const [noConsent]=await run([request],learningEnv);
    assert.equal(noConsent.isError,true);
    assert.deepEqual(calls.slice(before),['/api/mcp-grants/identity']);
    learningConsent=true;
    try{
      const [list,result]=await run([{method:'tools/list'},request],learningEnv);
      assert.equal(list.tools.find(t=>t.name==='get_learning_summary').annotations.readOnlyHint,true);
      assert.equal(JSON.parse(result.content[0].text).scope,'owner_learning_aggregates');
      assert.deepEqual(calls.slice(before+1),['/api/mcp-grants/identity','/api/mcp-read/learning']);
    }finally{learningConsent=false;}
  });
  await test('cohort discovery, strict arguments and dispatch preserve learning consent',async()=>{
    const body={source:'lichess',opponent:'Same',from_utc:'2026-01-01',until_utc:'2026-02-01'},request=tool('get_game_cohort',body),env={...grantEnv,PATZER_MCP_LEARNING_READS:'true'};
    const [disabled]=await run([request],grantEnv);assert.equal(disabled.isError,true);
    const [denied]=await run([request],env);assert.equal(denied.isError,true);
    learningConsent=true;const before=calls.length;
    try{
      const [list,unqualified,badDate,otherOwner,badRange,result]=await run([{method:'tools/list'},tool('get_game_cohort',{opponent:'Same'}),tool('get_game_cohort',{from_utc:'2026-02-30'}),tool('get_game_cohort',{owner_id:2}),tool('get_game_cohort',{from_utc:'2026-02-01',until_utc:'2026-01-01'}),request],env);
      assert.equal(list.tools.find(t=>t.name==='get_game_cohort').annotations.readOnlyHint,true);
      for(const invalid of [unqualified,badDate,otherOwner,badRange])assert.equal(invalid.isError,true);
      assert.equal(JSON.parse(result.content[0].text).scope,'owner_game_cohort');
      assert.deepEqual(calls.slice(before),['/api/mcp-grants/identity','/api/mcp-read/learning?cohort=1&source=lichess&opponent=Same&from_utc=2026-01-01&until_utc=2026-02-01']);
    }finally{learningConsent=false;}
  });
  await test('blind prompt discovery, exact stamps and consent mirror the read-only dispatch',async()=>{
    const body={game_id:42,ply:3,source_revision:0,analysis_generation:1,analysis_epoch:1};
    const command=tool('get_practice_prompt',body),learningEnv={...grantEnv,PATZER_MCP_LEARNING_READS:'true'};
    let before=calls.length;
    const [disabled]=await run([command],grantEnv);assert.equal(disabled.isError,true);assert.equal(calls.length,before);
    const [denied]=await run([command],learningEnv);assert.equal(denied.isError,true);
    assert.deepEqual(calls.slice(before),['/api/mcp-grants/identity']);
    learningConsent=true;before=calls.length;
    try{
      const [list,invalid,result]=await run([{method:'tools/list'},tool('get_practice_prompt',{game_id:42,ply:3}),command],learningEnv);
      assert.equal(list.tools.find(t=>t.name==='get_practice_prompt').annotations.readOnlyHint,true);
      assert.equal(invalid.isError,true);
      assert.equal(JSON.parse(result.content[0].text).scope,'blind_saved_position');
      assert.deepEqual(calls.slice(before),['/api/mcp-grants/identity','/api/mcp-read/learning?practice_game_id=42&practice_ply=3&source_revision=0&analysis_generation=1&analysis_epoch=1']);
    }finally{learningConsent=false;}
  });
  await test('explicit reference-bound reveal remains learning-consented and read-only',async()=>{
    const body={game_id:42,ply:3,source_revision:0,analysis_generation:1,analysis_epoch:1,exercise_ref:'a'.repeat(64),confirm_reveal:true,answer_uci:'e2e4'};
    const command=tool('get_practice_reveal',body),learningEnv={...grantEnv,PATZER_MCP_LEARNING_READS:'true'};
    const [disabled]=await run([command],grantEnv);assert.equal(disabled.isError,true);
    const [denied]=await run([command],learningEnv);assert.equal(denied.isError,true);
    learningConsent=true;const before=calls.length;
    try{
      const [list,noConfirm,badRef,badMove,result]=await run([{method:'tools/list'},tool('get_practice_reveal',{...body,confirm_reveal:false}),tool('get_practice_reveal',{...body,exercise_ref:'bad'}),tool('get_practice_reveal',{...body,answer_uci:'e2e4 e7e5'}),command],learningEnv);
      assert.equal(list.tools.find(t=>t.name==='get_practice_reveal').annotations.readOnlyHint,true);
      assert([noConfirm,badRef,badMove].every(r=>r.isError));
      assert.deepEqual(JSON.parse(result.content[0].text),{scope:'saved_practice_reveal',practice_credit:'none'});
      assert.deepEqual(calls.slice(before),['/api/mcp-grants/identity','/api/mcp-read/learning?practice_game_id=42&practice_ply=3&source_revision=0&analysis_generation=1&analysis_epoch=1&practice_reveal=1&exercise_ref='+'a'.repeat(64)+'&answer_uci=e2e4']);
    }finally{learningConsent=false;}
  });
  await test('exclusive compute grant discovers and dispatches only analysis, never logs in',async()=>{
    grantScope='local_analysis';
    const before=calls.length;
    try {
      const [list,read,write,force,missing,invalid,result]=await run([
        {method:'tools/list'},game,tool('generate_game_review',{game_id:42}),
        tool('analyze_game',{game_id:42,force:true,confirm_force:true}),
        tool('analyze_position',{fen:'8/8/8/8/8/8/4k3/6K1 w - - 0 1'}),
        tool('analyze_position',{fen:'8/8/8/8/8/8/4k3/6K1 w - - 0 1',purpose:'live'}),tool('analyze_game',{game_id:42}),
      ],{...grantEnv,PATZER_MCP_GRANT_SCOPE:'local_analysis'});
      assert.deepEqual(list.tools.map(t=>t.name),['analyze_game','analyze_position']);
      assert.equal(list.tools[0].inputSchema.properties.force.const,false);
      assert.ok([read,write,force,missing,invalid].every(r=>r.isError));
      assert.equal(JSON.parse(result.content[0].text).analysis.accuracy_white,90);
      assert.deepEqual(calls.slice(before),['/api/mcp-grants/identity','/api/analyze']);
    } finally {grantScope='cached_game_reads';}
  });
  await test('compute configuration refuses a read grant without forwarding compute',async()=>{
    const before=calls.length;
    const [result]=await run([tool('analyze_game',{game_id:42})],{...grantEnv,PATZER_MCP_GRANT_SCOPE:'local_analysis'});
    assert.equal(result.isError,true);
    assert.deepEqual(calls.slice(before),['/api/mcp-grants/identity']);
  });
  await test('stdio grant mode ignores legacy opt-in and never logs in with a password',async()=>{
    const before=calls.length;
    const [list,denied,result]=await run([{method:'tools/list'},tool('analyze_game',{game_id:42}),game],grantEnv);
    assert.deepEqual(list.tools.map(t=>t.name),['list_games','get_game','get_game_review']);
    assert.equal(denied.isError,true);
    assert.equal(JSON.parse(result.content[0].text).id,42);
    assert.deepEqual(calls.slice(before),['/api/mcp-grants/identity','/api/mcp-read/games/42']);
  });
  await test('pins a reported account incarnation and refuses replacement or downgrade without forwarding',async()=>{
    for(const replacement of [{id:7,username:'test',created_at:'2026-12-09 00:00:01'},{id:7,username:'test'}]){
      identitySequence=[{id:7,username:'test',created_at:'2026-12-09 00:00:00'},replacement];
      const before=calls.length;
      try{
        const [first,changed,again]=await run([game,game,game],grantEnv);
        assert.equal(JSON.parse(first.content[0].text).id,42);
        assert.equal(changed.isError,true);assert.match(changed.content[0].text,/identity mismatch/);
        assert.equal(again.isError,true);
        assert.deepEqual(calls.slice(before),['/api/mcp-grants/identity','/api/mcp-read/games/42','/api/mcp-grants/identity']);
      }finally{identitySequence=[];}
    }
  });
  await test('grant mismatch, wrong scope and expiry fail closed without password login',async()=>{
    for(const scenario of ['owner','scope','expiry']){
      if(scenario==='owner') sessionUser={id:8,username:'test'};
      if(scenario==='scope') grantScope='other_scope';
      if(scenario==='expiry') grantExpired=true;
      const before=calls.length;
      try{
        const results=await run([game,game],grantEnv);
        assert.ok(results.every(r=>r.isError));
        assert.deepEqual(calls.slice(before),['/api/mcp-grants/identity']);
      }finally{
        sessionUser={id:7,username:'test'};grantScope='cached_game_reads';grantExpired=false;
      }
    }
  });
  await test('grant configuration rejects HTTP transport and non-loopback API before contacting upstream',async()=>{
    for(const [entry,overrides] of [
      ['server.mjs',{}],
      ['stdio.mjs',{PATZER_URL:'https://example.test',PATZER_ALLOW_REMOTE:'true'}],
      ['stdio.mjs',{PATZER_MCP_GRANT_FILE:join(grantScratch,'missing-grant')}],
    ]){
      const before=calls.length;
      const child=spawn(process.execPath,[fileURLToPath(new URL('./'+entry,import.meta.url))],{
        env:{...env,...grantEnv,...overrides},stdio:['ignore','ignore','ignore'],
      });
      const [code]=await once(child,'exit');
      assert.notEqual(code,0);
      assert.equal(calls.length,before);
    }
  });
} finally {bridge.kill('SIGTERM');mock.close();await once(bridge,'exit').catch(()=>{});rmSync(grantScratch,{recursive:true,force:true});}
