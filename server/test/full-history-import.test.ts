import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'patzer-full-history-'));
process.env.DB_PATH = join(dir, 'history.db');
let db: typeof import('../src/db.js')['db'];
let route: { request: (url: string, options?: RequestInit) => Response | Promise<Response> };
let auth: { Cookie: string; 'Content-Type': string };
const username = 'historyuser';

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  route = (await import('../src/routes/games.js')).default;
  db.prepare("INSERT INTO users (id,username,password_hash,role) VALUES (41,'history-tester','x','user')").run();
  db.prepare('INSERT INTO profiles (user_id, display_name, chesscom_username, lichess_username) VALUES (41,?,?,?)')
    .run('History Tester', username, username);
  auth = { Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(41))}`, 'Content-Type': 'application/json' };
});
afterEach(() => {
  vi.unstubAllGlobals();
  db.prepare('DELETE FROM games WHERE user_id = 41').run();
  db.prepare('UPDATE profiles SET chesscom_username=?,lichess_username=? WHERE user_id=41').run(username,username);
});
afterAll(() => { db?.close(); rmSync(dir, {recursive:true,force:true}); });

async function status(source: 'chesscom' | 'lichess') {
  const response = await route.request(`/import/history/${source}`, { headers: auth });
  expect(response.status).toBe(200);
  return response.json() as Promise<{state:string;fetched:number;imported:number;duplicates:number;skipped:number;completed:number;total:number|null;error?:string}>;
}
async function start(source: 'chesscom' | 'lichess') {
  const response = await route.request(`/import/history/${source}`, {
    method: 'POST', headers: auth, body:'{}',
  });
  expect(response.status).toBe(202);
  return response.json() as Promise<{state:string}>;
}
async function finished(source: 'chesscom' | 'lichess') {
  for (let attempt=0; attempt<250; attempt++) {
    const current = await status(source);
    if (current.state === 'complete' || current.state === 'error') return current;
    await new Promise(resolve=>setTimeout(resolve, 25));
  }
  throw new Error(`history-import-timeout:${source}`);
}

const pgn = '[Event "History"]\n[White "historyuser"]\n[Black "opponent"]\n[Result "1-0"]\n\n1. e4 e5 1-0';
const chessGame = (id:number) => ({
  url:`https://www.chess.com/game/live/${id}`, pgn, rules:'chess',time_control:'600',
  end_time:1760000000+id,rated:true,time_class:'rapid',
  white:{username,rating:1234,result:'win'}, black:{username:'opponent',rating:1200,result:'checkmated'},
});
const lichessGame = (id:number) => ({
  id:`history_${id}`, rated:true, variant:'standard', speed:'blitz',
  createdAt:1760000000000 + id*1000, lastMoveAt:1760000002000 + id*1000,
  status:'mate',winner:'white',
  players:{white:{user:{id:username,name:username}},black:{user:{id:'opponent',name:'opponent'}}},
  clock:{initial:300,increment:0}, pgn,
});

describe('full-history import API', () => {
  it('keeps private provider error payloads out of worker logs while retaining the durable failure status',async()=>{
    const {kickHistoryImports}=await import('../src/chess/historyImportJobs.js');
    await kickHistoryImports();
    const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
    const fake=vi.fn(async()=>{throw Error('fixture-private-provider-payload\nfixture-private-pgn');});
    vi.stubGlobal('fetch',fake);
    try{
      await start('chesscom');await kickHistoryImports();
      expect(await finished('chesscom')).toMatchObject({state:'error',error:'chesscom_unavailable',imported:0,completed:0});
      expect(fake).toHaveBeenCalled();
      const logged=warn.mock.calls.flat().join(' ');
      expect(logged).toContain('[history-import]');
      expect(logged).not.toContain('fixture-private-provider-payload');
      expect(logged).not.toContain('fixture-private-pgn');
      expect(logged).toContain('chesscom_unavailable');
    }finally{warn.mockRestore();}
  });
  it('defers an occupied local Lichess lane without losing the durable job or consuming a failure',async()=>{
    const {streamAllGames}=await import('../src/chess/lichess.js');
    const {kickHistoryImports}=await import('../src/chess/historyImportJobs.js');
    await kickHistoryImports();
    const payload=JSON.stringify(lichessGame(90001))+'\n';
    const legacy=streamAllGames(username,async()=>new Response(payload));
    expect((await legacy.next()).done).toBe(false);
    const fake=vi.fn(async()=>new Response(payload));
    vi.stubGlobal('fetch',fake);
    try {
      await start('lichess');await kickHistoryImports();
      expect(await status('lichess')).toMatchObject({state:'running',fetched:0});
      expect(db.prepare("SELECT failures,token FROM history_import_jobs WHERE owner_id=41 AND provider='lichess'").get()).toEqual({failures:0,token:null});
      expect(db.prepare('SELECT COUNT(*) n FROM provider_import_leases').get()).toEqual({n:0});
      expect(fake).not.toHaveBeenCalled();
    } finally {await legacy.return(undefined);}
    db.prepare("UPDATE history_import_jobs SET next_attempt_at=0 WHERE owner_id=41 AND provider='lichess'").run();
    await kickHistoryImports();
    expect(await finished('lichess')).toMatchObject({state:'complete',imported:1,fetched:1});
    expect(fake).toHaveBeenCalledTimes(1);
  });
  it('imports all Chess.com archives, not just 200 games, and deduplicates on retry', async () => {
    const january = `https://api.chess.com/pub/player/${username}/games/2026/01`;
    const february = `https://api.chess.com/pub/player/${username}/games/2026/02`;
    const fake = vi.fn(async (input: string | URL | Request) => {
      const url=String(input);
      if (url===`https://api.chess.com/pub/player/${username}`) return Response.json({username});
      if (url.endsWith('/games/archives')) return Response.json({archives:[january,february]});
      if (url===january) return Response.json({games:Array.from({length:120},(_,i)=>chessGame(i+1))});
      if (url===february) return Response.json({games:Array.from({length:120},(_,i)=>chessGame(i+121))});
      throw new Error(`unexpected-fetch:${url}`);
    });
    vi.stubGlobal('fetch',fake);
    await start('chesscom');
    const concurrent = await start('chesscom');
    expect(concurrent.state).toBe('running');
    const first = await finished('chesscom');
    expect(first).toMatchObject({state:'complete', fetched:240, imported:240, completed:2,total:2});
    expect(db.prepare("SELECT count(*) AS n FROM games WHERE user_id=41 AND source='chesscom'").get()).toEqual({n:240});
    await start('chesscom');
    const again=await finished('chesscom');
    expect(again).toMatchObject({state:'complete', fetched:240, imported:0, duplicates:240});
    expect(db.prepare('SELECT count(*) AS n FROM games WHERE user_id=41').get()).toEqual({n:240});
    expect(fake).toHaveBeenCalledTimes(8);
  });

  it('streams all Lichess NDJSON without max=200 and saves in bounded batches', async () => {
    const rows=Array.from({length:255},(_,i)=>lichessGame(i+1));
    const payload=rows.map(row=>JSON.stringify(row)).join('\n')+'\n';
    const bytes=new TextEncoder().encode(payload);
    const chunks: Uint8Array[]=[];
    for(let i=0;i<bytes.length;i+=777) chunks.push(bytes.subarray(i,i+777));
    const fake=vi.fn(async (input:string|URL|Request)=>new Response(new ReadableStream({
      pull(controller) { const chunk=chunks.shift(); if(chunk) controller.enqueue(chunk); else controller.close(); },
    }),{status:200,headers:{'Content-Type':'application/x-ndjson'}}));
    vi.stubGlobal('fetch',fake);
    await start('lichess');
    const result=await finished('lichess');
    expect(result).toMatchObject({state:'complete',fetched:255,imported:255,completed:3,total:255});
    expect(db.prepare("SELECT count(*) AS n FROM games WHERE user_id=41 AND source='lichess'").get()).toEqual({n:255});
    const requested=new URL(String(fake.mock.calls[0]?.[0]));
    expect(requested.pathname).toBe(`/api/games/user/${username}`);
    expect(requested.searchParams.has('max')).toBe(false);
    expect(requested.searchParams.get('pgnInJson')).toBe('true');
  });

  it('keeps completed Lichess batches after a truncated response and resumes safely on retry', async () => {
    const rows=Array.from({length:220},(_,i)=>lichessGame(i+1));
    let truncated=true;
    const fake=vi.fn(async ()=>new Response(
      truncated ? rows.slice(0,115).map(row=>JSON.stringify(row)).join('\n')+'\n{"id":' :
        rows.map(row=>JSON.stringify(row)).join('\n')+'\n',
      {status:200},
    ));
    vi.stubGlobal('fetch',fake);
    await start('lichess');
    const partial=await finished('lichess');
    expect(partial).toMatchObject({state:'error', fetched:100,imported:100});
    expect(db.prepare('SELECT count(*) AS n FROM games WHERE user_id=41').get()).toEqual({n:100});
    truncated=false;
    await start('lichess');
    const complete=await finished('lichess');
    expect(complete).toMatchObject({state:'complete', fetched:220,imported:120,duplicates:100});
    expect(db.prepare('SELECT count(*) AS n FROM games WHERE user_id=41').get()).toEqual({n:220});
  });

  it('refuses to store archived games if the linked Chess.com account changed mid-download', async () => {
    const month=`https://api.chess.com/pub/player/${username}/games/2026/01`;
    let release!: ()=>void;
    let entered!: ()=>void;
    const pause=new Promise<void>(r=>{release=r;});
    const started=new Promise<void>(r=>{entered=r;});
    vi.stubGlobal('fetch',vi.fn(async (input: string|URL|Request)=>{
      const url=String(input);
      if (url===`https://api.chess.com/pub/player/${username}`) return Response.json({username});
      if (url.endsWith('/games/archives')) return Response.json({archives:[month]});
      if (url===month) {entered(); await pause; return Response.json({games:[chessGame(999999)]});}
      throw new Error(`unexpected-fetch:${url}`);
    }));
    try {
      await start('chesscom');
      await started;
      db.prepare("UPDATE profiles SET chesscom_username='different' WHERE user_id=41").run();
      release();
      // The account-specific status endpoint no longer returns the old job.
      // Check the original job's state using its original linked identity.
      const {getHistoryStatus,kickHistoryImports}=await import('../src/chess/historyImportJobs.js');
      for(let i=0;i<100;i++) {
        if(getHistoryStatus(41,'chesscom',username).state==='error') break;
        await new Promise(r=>setTimeout(r,10));
      }
      expect(getHistoryStatus(41,'chesscom',username)).toMatchObject({state:'error',imported:0,error:'linked_account_changed'});
      expect(db.prepare('SELECT count(*) AS n FROM games WHERE user_id=41').get()).toEqual({n:0});
      await kickHistoryImports();
    } finally { release(); }
  });

  it('rejects a browser recent import after linked-account ABA during a provider request',async()=>{
    const month=`https://api.chess.com/pub/player/${username}/games/2026/01`;
    const fake=vi.fn(async(input:string|URL|Request)=>{
      const url=String(input);
      if(url.endsWith('/games/archives'))return Response.json({archives:[month]});
      if(url===month){
        db.exec("UPDATE profiles SET chesscom_username='different' WHERE user_id=41; UPDATE profiles SET chesscom_username='historyuser' WHERE user_id=41");
        return Response.json({games:[chessGame(777)]});
      }
      return Response.json({username});
    });
    vi.stubGlobal('fetch',fake);
    const response=await route.request('/import/chesscom',{method:'POST',headers:auth,body:'{}'});
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({error:'linked_account_changed'});
    expect(db.prepare('SELECT COUNT(*) n FROM games WHERE user_id=41').get()).toEqual({n:0});
  });

  it('retains only committed history batches after originating session revocation during a stalled stream',async()=>{
    const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
    const session=createSession(41);
    const previous=auth;
    auth={...auth,Cookie:`${SESSION_COOKIE_NAME}=${encodeURIComponent(session)}`};
    const bytes=new TextEncoder().encode(Array.from({length:100},(_,i)=>JSON.stringify(lichessGame(i+900))).join('\n')+'\n');
    let delivered=false,cancelled=false;
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(new ReadableStream({
      pull(controller){if(!delivered){delivered=true;controller.enqueue(bytes);}},
      cancel(){cancelled=true;},
    },{highWaterMark:0}))));
    try{
      await start('lichess');
      for(let i=0;i<100;i++){
        if((db.prepare("SELECT COUNT(*) n FROM games WHERE user_id=41").get() as {n:number}).n===100)break;
        await new Promise(r=>setTimeout(r,10));
      }
      expect(db.prepare('SELECT COUNT(*) n FROM games WHERE user_id=41').get()).toEqual({n:100});
      db.prepare('DELETE FROM sessions WHERE token=?').run(session.split('.')[0]);
      for(let i=0;i<300;i++){
        if(cancelled&&db.prepare("SELECT state FROM history_import_jobs WHERE owner_id=41 AND provider='lichess'").get()&&
          (db.prepare("SELECT state FROM history_import_jobs WHERE owner_id=41 AND provider='lichess'").get() as {state:string}).state==='error')break;
        await new Promise(r=>setTimeout(r,10));
      }
      expect(cancelled).toBe(true);
      expect(db.prepare("SELECT state,session_token FROM history_import_jobs WHERE owner_id=41 AND provider='lichess'").get()).toEqual({state:'error',session_token:null});
      expect(db.prepare('SELECT COUNT(*) n FROM games WHERE user_id=41').get()).toEqual({n:100});
    }finally{auth=previous;}
  });

  it('rolls back a monthly batch and its progress if the durable month receipt cannot commit',async()=>{
    const archive=`https://api.chess.com/pub/player/${username}/games/2026/01`;
    vi.stubGlobal('fetch',vi.fn(async(input:string|URL|Request)=>{
      const url=String(input);
      if(url.endsWith('/games/archives'))return Response.json({archives:[archive]});
      if(url===archive)return Response.json({games:[chessGame(800)]});
      return Response.json({username});
    }));
    db.exec("CREATE TRIGGER synthetic_month_failure BEFORE INSERT ON history_import_months BEGIN SELECT RAISE(ABORT,'synthetic_month_receipt'); END");
    try{
      await start('chesscom');
      expect(await finished('chesscom')).toMatchObject({state:'error',completed:0,imported:0});
      expect(db.prepare('SELECT COUNT(*) n FROM games WHERE user_id=41').get()).toEqual({n:0});
      expect(db.prepare('SELECT COUNT(*) n FROM history_import_months m JOIN history_import_jobs h ON h.job_id=m.job_id WHERE h.owner_id=41').get()).toEqual({n:0});
    }finally{db.exec('DROP TRIGGER synthetic_month_failure');}
    await start('chesscom');
    expect(await finished('chesscom')).toMatchObject({state:'complete',completed:1,imported:1});
  });

  it('alternates a waiting automatic owner with successive two-month history slices',async()=>{
    const {enableAutomaticImports,kickHistoryImports}=await import('../src/chess/historyImportJobs.js');
    await kickHistoryImports();
    db.exec('DELETE FROM provider_import_owner_service; DELETE FROM provider_import_turns; DELETE FROM automatic_import_jobs');
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(42,'automatic-owner','x','user')").run();
    db.prepare("INSERT INTO profiles(user_id,display_name,chesscom_username) VALUES(42,'Automatic','automatic')").run();
    const historyMonths=['01','02','03','04','05'];
    const fetched:string[]=[];
    vi.stubGlobal('fetch',vi.fn(async(input:string|URL|Request)=>{
      const url=new URL(String(input)),name=url.pathname.split('/')[3]!;
      const month=url.pathname.split('/').at(-1)!;
      if(month==='archives')return Response.json({archives:(name===username?historyMonths:['01']).map(m=>url.origin+'/pub/player/'+name+'/games/2026/'+m)});
      if(/^\d{2}$/.test(month)){
        fetched.push(name+':'+month);
        const game=chessGame(name===username?Number(month)+100:900);
        game.white.username=name;
        return Response.json({games:[game]});
      }
      return Response.json({username:name});
    }));
    // The profile of the history owner already received its recurring fetch;
    // another owner's overdue automatic work must not wait for all five months.
    const now=Date.now();
    db.prepare(`INSERT INTO automatic_import_jobs(owner_id,username,link_revision,last_attempt_at,next_attempt_at)
      SELECT user_id,chesscom_username,mcp_import_link_revision,?,? FROM profiles WHERE user_id=41`).run(now,now+60000);
    enableAutomaticImports(60_000,now,true);
    await start('chesscom');
    await kickHistoryImports();
    await kickHistoryImports();
    expect(await finished('chesscom')).toMatchObject({state:'complete',completed:5,imported:5,duplicates:0});
    expect(fetched).toEqual([username+':01',username+':02','automatic:01',username+':03',username+':04',username+':05']);
    expect(db.prepare('SELECT COUNT(*) n FROM games WHERE user_id=42').get()).toEqual({n:1});
    expect(db.prepare('SELECT COUNT(*) n FROM provider_import_leases').get()).toEqual({n:0});
  });

  it('releases the provider lane during durable retry and retains committed month counts',async()=>{
    const {kickHistoryImports}=await import('../src/chess/historyImportJobs.js');
    await kickHistoryImports();
    const jan=`https://api.chess.com/pub/player/${username}/games/2026/01`;
    const feb=jan.slice(0,-2)+'02';
    let fail=true;
    const calls:string[]=[];
    vi.stubGlobal('fetch',vi.fn(async(input:string|URL|Request)=>{
      const url=String(input);
      if(url.endsWith('/games/archives'))return Response.json({archives:[jan,feb]});
      if(url===jan||url===feb){
        calls.push(url);
        if(url===feb&&fail)return new Response('',{status:503});
        return Response.json({games:[chessGame(url===jan?1001:1002)]});
      }
      return Response.json({username});
    }));
    await start('chesscom');await kickHistoryImports();
    expect(await status('chesscom')).toMatchObject({state:'running',completed:1,imported:1});
    expect(db.prepare('SELECT COUNT(*) n FROM provider_import_leases').get()).toEqual({n:0});
    const retry=db.prepare("SELECT failures,next_attempt_at FROM history_import_jobs WHERE owner_id=41 AND provider='chesscom'").get() as {failures:number;next_attempt_at:number};
    expect(retry.failures).toBe(1);expect(retry.next_attempt_at).toBeGreaterThan(Date.now());
    await kickHistoryImports();expect(calls).toEqual([jan,feb]);
    // Synthetic time advance of the persisted retry only; real process
    // expiry is exercised separately by the recovery diagnostic.
    db.prepare("UPDATE history_import_jobs SET next_attempt_at=0 WHERE owner_id=41 AND provider='chesscom'").run();
    fail=false;await kickHistoryImports();
    expect(await finished('chesscom')).toMatchObject({state:'complete',completed:2,imported:2,duplicates:0});
    expect(calls).toEqual([jan,feb,feb]);
    db.exec("UPDATE profiles SET chesscom_username='different' WHERE user_id=41; UPDATE profiles SET chesscom_username='historyuser' WHERE user_id=41");
    expect(await status('chesscom')).toMatchObject({state:'error',error:'linked_account_changed',completed:0,imported:0});
  });

  it('retires a damaged durable status without losing committed games and allows explicit retry',async()=>{
    const {kickHistoryImports}=await import('../src/chess/historyImportJobs.js');
    await kickHistoryImports();
    const jan=`https://api.chess.com/pub/player/${username}/games/2026/01`;
    const feb=jan.slice(0,-2)+'02';
    let fail=true;
    const calls:string[]=[];
    vi.stubGlobal('fetch',vi.fn(async(input:string|URL|Request)=>{
      const url=String(input);
      if(url.endsWith('/games/archives'))return Response.json({archives:[jan,feb]});
      if(url===jan||url===feb){
        calls.push(url);
        if(url===feb&&fail)return new Response('',{status:503});
        return Response.json({games:[chessGame(url===jan?1101:1102)]});
      }
      return Response.json({username});
    }));
    await start('chesscom');await kickHistoryImports();
    expect(await status('chesscom')).toMatchObject({state:'running',completed:1,imported:1});
    db.prepare("UPDATE history_import_jobs SET status_json=?,next_attempt_at=0 WHERE owner_id=41 AND provider='chesscom'").run('{broken');
    expect(await status('chesscom')).toMatchObject({state:'error',error:'invalid_import_status'});
    await kickHistoryImports();
    expect(db.prepare("SELECT state,token,session_token FROM history_import_jobs WHERE owner_id=41 AND provider='chesscom'").get()).toEqual({state:'error',token:null,session_token:null});
    expect(calls).toEqual([jan,feb]);
    expect(db.prepare('SELECT COUNT(*) n FROM games WHERE user_id=41').get()).toEqual({n:1});
    fail=false;
    await start('chesscom');await kickHistoryImports();
    expect(await finished('chesscom')).toMatchObject({state:'complete',completed:2,imported:1,duplicates:1});
    expect(db.prepare('SELECT COUNT(*) n FROM games WHERE user_id=41').get()).toEqual({n:2});
  });

  it('allows unrelated Chess.com work while a Lichess stream is still open',async()=>{
    const {createSession}=await import('../src/auth/sessions.js');
    const {startHistoryImport,getHistoryStatus,kickHistoryImports}=await import('../src/chess/historyImportJobs.js');
    await kickHistoryImports();
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(43,'independent-owner','x','user')").run();
    db.prepare("INSERT INTO profiles(user_id,display_name,chesscom_username) VALUES(43,'Independent','automatic')").run();
    let entered!:()=>void;
    const started=new Promise<void>(resolve=>{entered=resolve;});
    let stream!:ReadableStreamDefaultController<Uint8Array>;
    vi.stubGlobal('fetch',vi.fn(async(input:string|URL|Request)=>{
      const url=new URL(String(input));
      if(url.hostname==='lichess.org')return new Response(new ReadableStream<Uint8Array>({
        start(c){stream=c;entered();}
      }));
      if(url.pathname.endsWith('/archives'))return Response.json({archives:['https://api.chess.com/pub/player/automatic/games/2026/01']});
      if(url.pathname.endsWith('/01')){const game=chessGame(1003);game.white.username='automatic';return Response.json({games:[game]});}
      return Response.json({username:'automatic'});
    }));
    const secondSession=createSession(43);
    try{
      await start('lichess');await started;
      startHistoryImport(43,'chesscom','automatic',secondSession);
      for(let i=0;i<100;i++){
        if(getHistoryStatus(43,'chesscom','automatic').state==='complete')break;
        await new Promise(r=>setTimeout(r,10));
      }
      expect(getHistoryStatus(43,'chesscom','automatic')).toMatchObject({state:'complete',completed:1,imported:1});
      expect(await status('lichess')).toMatchObject({state:'running'});
      const leases=db.prepare('SELECT owner_id,provider FROM provider_import_leases').all();
      expect(leases).toEqual([{owner_id:41,provider:'lichess'}]);
    }finally{stream?.close();await kickHistoryImports();}
    expect(await finished('lichess')).toMatchObject({state:'complete'});
  });

  it('rejects Lichess records outside the requested snapshot instead of completing coverage',async()=>{
    const future=Date.now()+60_000;
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({...lichessGame(1900),createdAt:future,lastMoveAt:future})+'\n')));
    await start('lichess');
    expect(await finished('lichess')).toMatchObject({state:'error',fetched:0,imported:0});
    expect(db.prepare('SELECT COUNT(*) n FROM games WHERE user_id=41').get()).toEqual({n:0});
  });

  it('splits a dense Lichess range, replays overlapping boundaries without recounting, and completes all records',async()=>{
    const {kickHistoryImports}=await import('../src/chess/historyImportJobs.js');
    await kickHistoryImports();
    const now=Date.now(),mid=Math.floor((1356998400070+now+1)/2);
    const games=Array.from({length:340},(_,i)=>({...lichessGame(2000+i),createdAt:mid+(i<170?-1000:1000),lastMoveAt:mid+(i<170?-999:1001)}));
    // Three equal-timestamp groups straddle the split. Source honours the
    // documented date filter, with exclusive bounds, not an ID cursor.
    games[169]!.createdAt=mid;games[169]!.lastMoveAt=mid;
    games[170]!.createdAt=mid;games[170]!.lastMoveAt=mid;
    games.sort((a,b)=>b.createdAt-a.createdAt);
    const calls:string[]=[];
    vi.stubGlobal('fetch',vi.fn(async(input:string|URL|Request)=>{
      const url=new URL(String(input));calls.push(url.toString());
      const since=Number(url.searchParams.get('since')??0),until=Number(url.searchParams.get('until')??Number.MAX_SAFE_INTEGER);
      return new Response(games.filter(g=>g.createdAt>since&&g.createdAt<until).map(g=>JSON.stringify(g)).join('\n')+'\n');
    }));
    await start('lichess');await kickHistoryImports();await kickHistoryImports();
    expect(await finished('lichess')).toMatchObject({state:'complete',fetched:340,imported:340,duplicates:0,total:340});
    expect(db.prepare("SELECT COUNT(*) n FROM games WHERE user_id=41 AND source='lichess'").get()).toEqual({n:340});
    expect(db.prepare("SELECT COUNT(*) n FROM history_import_lichess_receipts r JOIN history_import_jobs j ON j.job_id=r.job_id WHERE j.owner_id=41").get()).toEqual({n:340});
    expect(calls).toHaveLength(3);
    expect(new URL(calls[1]!).searchParams.has('since')).toBe(true);
    expect(new URL(calls[2]!).searchParams.has('since')).toBe(false);
  });
});
