#!/usr/bin/env node
// Isolated, authenticated Library diagnostic. Default: 2,000 two-ply games;
// opt in to 1,000/10,000 full-length legal games and concurrent mutations.
// No engine, provider, production data or external network work.
// node --import tsx scripts/marathon-library-budget.mjs --baseline|--bounded
//   [--full-length=1000|--full-length=10000] [--mutations] [--api-only]
//   [--search-load]  (extra filter/planner and 1/4/8 concurrent HTTP oracles)
//   [--fixture-only]  (validates long-game templates without starting a server)
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {performance} from 'node:perf_hooks';
import {chromium,request} from 'playwright';
import {Chess} from 'chess.js';

const mode=process.argv[2];
assert(['--baseline','--bounded'].includes(mode));
const bounded=mode==='--bounded';
const flags=process.argv.slice(3);
assert.equal(new Set(flags).size,flags.length,'Duplicate diagnostic flags');
assert(flags.every(flag=>['--full-length=1000','--full-length=10000','--mutations','--api-only','--fixture-only','--search-load'].includes(flag)),
  'Unknown flag; use --full-length=1000|10000, --mutations, --api-only, --search-load or --fixture-only');
assert(!(flags.includes('--full-length=1000')&&flags.includes('--full-length=10000')),
  'Choose one full-length fixture size');
const fullLengthCount=flags.includes('--full-length=1000')?1000:flags.includes('--full-length=10000')?10_000:null;
const withMutations=flags.includes('--mutations'),apiOnly=flags.includes('--api-only');
const searchLoad=flags.includes('--search-load');
const fixtureOnly=flags.includes('--fixture-only');
assert(!fixtureOnly||fullLengthCount!==null,'--fixture-only requires --full-length=1000|10000');
assert(!fixtureOnly||!withMutations,'--fixture-only cannot check mutations without a database');
assert(!fixtureOnly||!apiOnly,'Use either --fixture-only or --api-only');
assert(!fixtureOnly||!searchLoad,'--fixture-only cannot run the authenticated HTTP search matrix');

/** Deterministic, legal 80–140-ply games, with resignation/agreed-draw results.
 * Eight different legal histories are reused across a synthetic library; no
 * external PGN is downloaded and no Stockfish or model inference is invoked.
 * Each result variant is replayed independently before insertion. */
function fullLengthTemplates(){
  const templates=[],lengths=[80,100,120,140,80,100,120,140];
  for(let n=0;n<lengths.length;n++){
    const target=lengths[n];let board;
    for(let attempt=0;attempt<64;attempt++){
      const candidate=new Chess();let state=(Math.imul(n+1,2654435761)+attempt+13)>>>0;
      let ply=0;
      while(ply<target&&!candidate.isGameOver()){
        const legal=candidate.moves();
        state=(Math.imul(state,1664525)+1013904223)>>>0;
        candidate.move(legal[state%legal.length]);ply++;
      }
      // All three result variants represent a plausible resignation or
      // agreed draw, never a contradiction of an already-terminal position.
      if(ply===target&&!candidate.isGameOver()){board=candidate;break;}
    }
    assert(board,`Could not generate a ${target}-ply legal game`);
    const variants={};
    for(const result of ['1-0','0-1','1/2-1/2']){
      board.header('Result',result);
      const pgn=board.pgn({maxWidth:0});
      const replay=new Chess();replay.loadPgn(pgn,{strict:false});
      assert.equal(replay.history().length,target,`Invalid ${target}-ply replay`);
      assert.equal(replay.getHeaders().Result,result);
      variants[result]=pgn;
    }
    templates.push({plies:target,variants});
  }
  return templates;
}
const templates=fullLengthCount!==null?fullLengthTemplates():null;
if(fixtureOnly){
  console.log(JSON.stringify({status:'PASS',mode:'fixture-only',configured_games:fullLengthCount,materialized_games:0,
    template_count:templates.length,template_plies:templates.map(t=>t.plies),
    result_variants:['1-0','0-1','1/2-1/2'],verified_by:'chess.js loadPgn and legal move replay',
    scope:'templates only; no database, API, browser or 10k ingestion benchmark'}));
  process.exit(0);
}
const resultCode=row=>row.result==='draw'?'1/2-1/2':
  (row.result==='win')===(row.user_color==='white')?'1-0':'0-1';
const gamePgn=(row,index)=>templates?templates[index%templates.length].variants[resultCode(row)]:'1. e4 e5 *';
const dir=mkdtempSync(join(tmpdir(),'patzer-library-budget-'));
const port=Number(process.env.PATZER_LIBRARY_PORT??18899),base='http://127.0.0.1:'+port;
Object.assign(process.env,{PORT:String(port),HOST:'127.0.0.1',DB_PATH:join(dir,'test.db'),SESSION_SECRET:'synthetic-library-budget',UPDATE_CHECK:'0',CHESSCOM_SYNC_MINUTES:'0'});
const TOTAL=fullLengthCount??2000, CAP=200;
const rows=[];
let browser,httpContext,status=0;
const round=n=>Math.round(n*10)/10;
const fold=s=>String(s??'').normalize('NFC').toLowerCase();
try{
  await import('../server/src/index.ts');await delay(900);
  const setup=await fetch(base+'/api/setup/init',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'patzer'},body:JSON.stringify({username:'library-fixture',password:'fixture-password-1',display_name:'Library fixture',language:'en'})});
  assert.equal(setup.status,200);
  const {db}=await import('../server/src/db.ts');
  const {saveFixtureAnalysis}=await import('../server/test/fixtures/admittedAnalysis.ts');
  const {id:owner}=db.prepare("SELECT id FROM users WHERE username='library-fixture'").get();
  const other=Number(db.prepare("INSERT INTO users(username,password_hash,role) VALUES('other-fixture','unused','user')").run().lastInsertRowid);
  const insert=db.prepare(`INSERT INTO games(user_id,source,pgn,result,white,black,user_color,eco,opening_name,time_class,time_control,end_time,bookmarked,notes)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  db.transaction(()=>{
    // Keep the isolated fixture stable across the normal boot-time scheduler.
    // No production scheduler or engine settings are altered.
    const backoff=db.prepare('INSERT INTO durable_analysis_owner_backoff(owner_id,until_ms) VALUES(?,?)');
    for(const id of [owner,other])backoff.run(id,Date.now()+3600_000);
    for(let i=0;i<TOTAL;i++){
      const row={source:i%2?'lichess':'chesscom',result:['win','loss','draw'][i%3],
        white:i%100===0?'José':i%100===1?'Jose\u0301':'White '+i,
        black:i%80===0?'БОРИС':'Black '+i,user_color:i%2?'black':'white',
        eco:'C20',opening_name:i%100===2?'Literal %_ opening':'King Pawn Game',
        time_class:i%2?'blitz':'rapid',time_control:i%2?'300+0':'600+0',
        end_time:new Date(Date.UTC(2026,0,1)+i*3600_000).toISOString(),
        bookmarked:i%25===0?1:0,notes:i%100===3?'Literal 100%_ note':'',analyzed:i%250===0?1:0};
      const id=Number(insert.run(owner,row.source,gamePgn(row,i),row.result,row.white,row.black,row.user_color,row.eco,row.opening_name,row.time_class,row.time_control,row.end_time,row.bookmarked,row.notes).lastInsertRowid);
      rows.push({...row,id});
      if(row.analyzed)saveFixtureAnalysis(db,id);
    }
    for(let i=0;i<20;i++)insert.run(other,'chesscom',gamePgn({result:'win',user_color:'white'},TOTAL+i),'win','José','БОРИС','white','C20','Literal %_ opening','rapid','600+0','2026-01-01T00:00:00Z',1,'Literal 100%_ note');
  })();
  const expected=rows.slice().reverse().map(r=>r.id);
  const received=[],profiles=[],stepMs=[];
  let networkBytes=0,http,page;
  if(apiOnly){
    // Request-only mode exercises the real authenticated handler and its
    // cursor/owner/search oracles without installing or launching Chromium.
    // Browser-specific card/keyboard/scroll measurements remain in normal mode.
    httpContext=await request.newContext({baseURL:base,extraHTTPHeaders:{'X-Requested-With':'patzer'}});
    http=httpContext;
    const login=await http.post('/api/auth/login',{
      data:{username:'library-fixture',password:'fixture-password-1'},
    });
    assert.equal(login.status(),200,'API-only authenticated login');
    let cursor=null;
    for(let offset=0;offset<TOTAL;offset+=40){
      const params=new URLSearchParams({limit:'40'});
      if(cursor)params.set('cursor',cursor);
      const started=performance.now();
      const response=await http.get('/api/games?'+params);
      assert.equal(response.status(),200,`Cursor page ${offset/40}`);
      const body=await response.body();networkBytes+=body.length;
      const value=JSON.parse(body.toString());
      const ids=value.games.map(g=>g.id);
      assert.equal(value.total,TOTAL);
      assert.deepEqual(ids,expected.slice(offset,offset+40),`Cursor page ${offset/40}`);
      assert.equal(value.has_more,offset+40<TOTAL);
      assert.equal(typeof value.next_cursor==='string',offset+40<TOTAL);
      assert.equal(params.has('offset'),false);
      received.push(...ids);cursor=value.next_cursor;
      stepMs.push(round(performance.now()-started));
    }
    assert.deepEqual(received,expected);
    console.log(JSON.stringify({api_cursor_oracle:'PASS',owned_games:TOTAL,
      traversed_pages:TOTAL/40,bytes:networkBytes,elapsed_page_samples_ms:stepMs,
      scope:'authenticated local HTTP, no DOM/scroll/profile claims'}));
  }else{
  browser=await chromium.launch(process.env.PATZER_CHROME_EXECUTABLE?{executablePath:process.env.PATZER_CHROME_EXECUTABLE}:{});
  page=await browser.newPage({baseURL:base,viewport:{width:1366,height:900},reducedMotion:'reduce'});
  await page.addInitScript(()=>{
    window.__libraryLongTasks=[];
    if(PerformanceObserver.supportedEntryTypes.includes('longtask'))new PerformanceObserver(list=>{
      for(const e of list.getEntries())if(window.__libraryLongTasks.length<5000)window.__libraryLongTasks.push(e.duration);
    }).observe({type:'longtask',buffered:true});
  });
  await page.goto(base+'/login');
  await page.getByLabel('Username',{exact:true}).fill('library-fixture');
  const password=page.getByLabel('Password',{exact:true});await password.fill('fixture-password-1');await password.press('Enter');
  await page.waitForURL(url=>url.pathname!=='/login');
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  const listResponse=r=>new URL(r.url()).pathname==='/api/games'&&new URL(r.url()).searchParams.get('limit')==='40';
  const cardIds=()=>page.evaluate(()=>Array.from(document.querySelectorAll('main a[href^="/review/"]')).map(a=>a.getAttribute('href')).filter(h=>/^\/review\/\d+$/.test(h)).map(h=>Number(h.split('/').at(-1))));
  const countText=n=>n.toLocaleString('en-US')+' of '+TOTAL.toLocaleString('en-US')+' games';
  const accept=async response=>{
    assert.equal(response.status(),200);
    const bytes=await response.body();networkBytes+=bytes.length;
    const result=JSON.parse(bytes.toString());
    assert.equal(result.total,TOTAL);
    received.push(...result.games.map(g=>g.id));
    assert.deepEqual(received,expected.slice(0,received.length));
    return result;
  };
  const initial=page.waitForResponse(listResponse);const begin=performance.now();
  await page.goto(base+'/review');await accept(await initial);
  await page.getByText(countText(40),{exact:true}).waitFor();await frames();
  stepMs.push(round(performance.now()-begin));
  async function profile(loaded){
    const expectedMounted=bounded?((loaded-1)%CAP)+1:loaded;
    assert.equal((await cardIds()).length,expectedMounted);
    for(const width of [1366,390]){
      await page.setViewportSize({width,height:900});await frames();
      const metricsBefore=Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]));
      const before=await page.evaluate(()=>({nodes:document.querySelectorAll('*').length,scrollHeight:document.documentElement.scrollHeight,
        longtasks:window.__libraryLongTasks.slice(),scroll:window.scrollY}));
      // A space changes controlled input state but trims to the same query;
      // the actual input event exercises rendering without a search reset.
      const search=page.getByRole('searchbox');await search.focus();
      const inputPaint=page.evaluate(()=>new Promise(resolve=>{
        document.querySelector('[type=search]').addEventListener('input',()=>{
          const start=performance.now();requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(performance.now()-start)));
        },{once:true});
      }));
      await search.press('Space');const inputMs=await inputPaint;await search.press('Backspace');
      await frames();
      const scrollMs=await page.evaluate(async()=>{const start=performance.now();window.scrollTo(0,document.documentElement.scrollHeight);await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return performance.now()-start;});
      await page.evaluate(y=>window.scrollTo(0,y),before.scroll);await frames();
      const after=Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]));
      const now=await page.evaluate(()=>({longtasks:window.__libraryLongTasks.slice(),width:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}));
      assert.equal((await cardIds()).length,expectedMounted);
      profiles.push({loaded,mounted:expectedMounted,width,dom_elements:before.nodes,scroll_height:before.scrollHeight,
        horizontal_overflow:now.width-now.client,heap_bytes:after.JSHeapUsedSize,layout_ms:round(1000*(after.LayoutDuration-metricsBefore.LayoutDuration)),
        script_ms:round(1000*(after.ScriptDuration-metricsBefore.ScriptDuration)),input_to_two_frames_ms:round(inputMs),scroll_to_two_frames_ms:round(scrollMs),
        observed_longtasks:now.longtasks.length,observed_longtask_max_ms:Math.max(0,...now.longtasks),
        game_list_body_bytes:networkBytes,last_load_to_render_ms:stepMs.at(-1)});
      console.log(JSON.stringify({profile:profiles.at(-1)}));
    }
    await page.setViewportSize({width:1366,height:900});
  }
  await profile(40);
  for(let loaded=80;loaded<=TOTAL;loaded+=40){
    const more=page.getByRole('button',{name:'Load more games',exact:true});
    const pending=page.waitForResponse(listResponse),started=performance.now();
    await more.click();await accept(await pending);
    await page.getByText(countText(loaded),{exact:true}).waitFor();await frames();
    const start=bounded?Math.floor((loaded-1)/CAP)*CAP:0;
    assert.deepEqual(await cardIds(),expected.slice(start,loaded));
    stepMs.push(round(performance.now()-started));
    if(loaded===400||loaded===TOTAL)await profile(loaded);
  }
  assert.deepEqual(received,expected);
  assert.equal(await page.getByRole('button',{name:'Load more games',exact:true}).count(),0);
  if(bounded){
    const nav=page.getByRole('group',{name:'Loaded game groups',exact:true});
    const range=(start,end)=>`Showing loaded games ${start.toLocaleString('en-US')}–${end.toLocaleString('en-US')}`;
    let additionalRequests=0;
    const countRequest=r=>{if(new URL(r.url()).pathname==='/api/games')additionalRequests++;};
    page.on('request',countRequest);
    // Every visited group remains accessible; only the 600-row retained window
    // is served without fetching. Evicted groups use original cursor checkpoints.
    for(let start=TOTAL-2*CAP;start>=0;start-=CAP){
      await nav.getByRole('button',{name:'Previous loaded games',exact:true}).press('Enter');
      await nav.getByText(range(start+1,start+CAP),{exact:true}).waitFor();await frames();
      assert.deepEqual(await cardIds(),expected.slice(start,start+CAP));
      assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('href')),`/review/${expected[start]}`);
    }
    assert.equal(await nav.getByRole('button',{name:'Previous loaded games'}).isDisabled(),true);
    for(let start=CAP;start<TOTAL;start+=CAP){
      await nav.getByRole('button',{name:'Next loaded games',exact:true}).click();
      await nav.getByText(range(start+1,start+CAP),{exact:true}).waitFor();await frames();
      assert.deepEqual(await cardIds(),expected.slice(start,start+CAP));
    }
    assert.equal(additionalRequests,2*(TOTAL-600)/40);page.off('request',countRequest);
    await nav.getByRole('button',{name:'Previous loaded games'}).click();
    const backGroupStart=TOTAL-2*CAP;
    await nav.getByText(range(backGroupStart+1,backGroupStart+CAP),{exact:true}).waitFor();
    const reviewed=page.locator(`main a[href="/review/${expected[backGroupStart+CAP-51]}"]`);
    await reviewed.scrollIntoViewIfNeeded();const beforeBack=await page.evaluate(()=>window.scrollY);
    await reviewed.click();await page.waitForURL(u=>u.pathname===`/review/${expected[backGroupStart+CAP-51]}`);
    await page.goBack();await nav.getByText(range(backGroupStart+1,backGroupStart+CAP),{exact:true}).waitFor();await frames();
    assert.deepEqual(await cardIds(),expected.slice(backGroupStart,backGroupStart+CAP));
    const afterBack=await page.evaluate(()=>window.scrollY);
    assert(Math.abs(afterBack-beforeBack)<=160,`Library Back scroll changed ${beforeBack} -> ${afterBack}`);
    console.log(JSON.stringify({loaded_group_oracle:'PASS',back_scroll_before:beforeBack,back_scroll_after:afterBack,extra_requests_during_window_navigation:additionalRequests}));
    await page.getByRole('searchbox').fill('JOSÉ');
    const matches=rows.filter(r=>fold(r.white).includes(fold('JOSÉ'))).reverse().map(r=>r.id);
    await page.getByText(`${matches.length} of ${matches.length} games`,{exact:true}).waitFor();await frames();
    assert.deepEqual(await cardIds(),matches);
    assert.equal(await nav.count(),0);
  }
  http=page.request;
  }
  // Real API exact search oracle plus bounded timings; same SQLite predicates
  // used for a representative count and ID-selection plan, no index changes.
  const scenarios=[
    {name:'nfc_casefold',query:{q:'JOSÉ'},match:r=>[r.white,r.black,r.opening_name,r.notes].some(v=>fold(v).includes(fold('JOSÉ')))},
    {name:'cyrillic',query:{q:'борис'},match:r=>fold(r.black).includes('борис')},
    {name:'literal_percent',query:{q:'%'},match:r=>[r.white,r.black,r.opening_name,r.notes].some(v=>v.includes('%'))},
    {name:'literal_underscore',query:{q:'_'},match:r=>[r.white,r.black,r.opening_name,r.notes].some(v=>v.includes('_'))},
    {name:'combined',query:{q:'JOSÉ',source:'chesscom',bookmarked:'1',from_date:'2026-01-01',to_date:'2026-03-31'},match:r=>fold(r.white).includes('josé')&&r.source==='chesscom'&&r.bookmarked===1&&r.end_time>='2026-01-01'&&r.end_time<'2026-04-01'},
    {name:'analyzed',query:{q:'José',analyzed:'1'},match:r=>fold(r.white).includes('josé')&&r.analyzed===1},
    {name:'absent',query:{q:'no-such-fixture'},match:()=>false},
    ...(searchLoad?[
      {name:'source_chesscom',query:{source:'chesscom'},match:r=>r.source==='chesscom'},
      {name:'source_lichess',query:{source:'lichess'},match:r=>r.source==='lichess'},
      {name:'bookmarked_only',query:{bookmarked:'1'},match:r=>r.bookmarked===1},
      {name:'date_from',query:{from_date:'2026-12-01'},match:r=>r.end_time>='2026-12-01'},
      {name:'date_to',query:{to_date:'2026-01-31'},match:r=>r.end_time<'2026-02-01'},
      {name:'date_range',query:{from_date:'2026-02-01',to_date:'2026-02-28'},
        match:r=>r.end_time>='2026-02-01'&&r.end_time<'2026-03-01'},
      {name:'analyzed_only',query:{analyzed:'1'},match:r=>r.analyzed===1},
      {name:'not_analyzed',query:{analyzed:'0'},match:r=>r.analyzed!==1},
    ]:[]),
  ],searches=[];
  for(const scenario of scenarios){
    const ids=rows.filter(scenario.match).reverse().map(r=>r.id);
    if(!searchLoad)assert(ids.length<=200);
    const url=base+'/api/games?'+new URLSearchParams({limit:'200',...scenario.query});
    const samples=[];let bytes=0;
    for(let i=0;i<5;i++){
      const start=performance.now(),response=await http.get(url),body=await response.body();samples.push(round(performance.now()-start));
      assert.equal(response.status(),200);bytes=body.length;
      const value=JSON.parse(body.toString());
      const actual=value.games.map(g=>g.id);
      const expectedPage=ids.slice(0,200);
      if(value.total!==ids.length||JSON.stringify(actual)!==JSON.stringify(expectedPage)){
        const missing=expectedPage.filter(id=>!actual.includes(id)),extra=actual.filter(id=>!expectedPage.includes(id));
        console.error(JSON.stringify({scenario:scenario.name,expected:ids.length,actual:value.total,missing,extra,
          fixture:rows.filter(r=>missing.includes(r.id)||extra.includes(r.id)),stored:[...missing,...extra].map(id=>db.prepare('SELECT id,user_id,white,black,opening_name,notes FROM games WHERE id=?').get(id))}));
      }
      assert.equal(value.total,ids.length,scenario.name);
      assert.deepEqual(actual,ids.slice(0,200),scenario.name);
    }
    searches.push({name:scenario.name,count:ids.length,samples_ms:samples,bytes});
  }
  const literal=`(instr(patzer_unicode_search_fold(COALESCE(g.white,'')),?)>0 OR instr(patzer_unicode_search_fold(COALESCE(g.black,'')),?)>0 OR instr(patzer_unicode_search_fold(COALESCE(g.opening_name,'')),?)>0 OR instr(patzer_unicode_search_fold(COALESCE(g.notes,'')),?)>0)`;
  const params=[owner,'josé','josé','josé','josé'];
  const countPlan=db.prepare('EXPLAIN QUERY PLAN SELECT COUNT(*) AS n,MAX(g.id) AS max_id FROM games g WHERE g.user_id=? AND '+literal).all(...params);
  const pagePlan=db.prepare('EXPLAIN QUERY PLAN SELECT g.id FROM games g WHERE g.user_id=? AND '+literal+' ORDER BY g.end_time DESC NULLS LAST,g.id DESC LIMIT 41').all(...params);
  let searchLoadEvidence;
  if(searchLoad){
    const {SCORING_VERSION}=await import('../server/src/chess/classifier.ts');
    const analysisCandidate=`a.game_id IS NOT NULL AND a.scoring_version >= ?
      AND a.source_hash IS NOT NULL AND a.source_revision = g.source_revision
      AND a.analysis_generation > 0`;
    const details=[];
    const allQueries=scenarios.map(scenario=>({scenario,ids:rows.filter(scenario.match).reverse().map(r=>r.id)}));
    for(const {scenario,ids} of allQueries){
      // Representative plans use the same indexed owner fence, predicates,
      // Unicode UDF and order as the real handler, not a fabricated FTS index.
      // Check the hand-written SQL against the independent fixture oracle too.
      const filters=['g.user_id=?'],sqlParams=[owner],q=scenario.query;
      const withAnalysis=q.analyzed!==undefined;
      if(q.bookmarked==='1')filters.push('g.bookmarked=1');
      if(q.source){filters.push('g.source=?');sqlParams.push(q.source);}
      if(q.analyzed!==undefined){
        filters.push(q.analyzed==='1'?`(${analysisCandidate})`:`COALESCE((${analysisCandidate}),0)=0`);
        sqlParams.push(SCORING_VERSION);
      }
      if(q.from_date){filters.push('g.end_time>=?');sqlParams.push(q.from_date);}
      if(q.to_date){filters.push("g.end_time<date(?,'+1 day')");sqlParams.push(q.to_date);}
      if(q.q){filters.push('('+literal+')');sqlParams.push(...Array(4).fill(fold(q.q.trim())));}
      const countFrom=withAnalysis?'FROM games g LEFT JOIN analyses a ON a.game_id=g.id':'FROM games g';
      const pageFrom='FROM games g LEFT JOIN analyses a ON a.game_id=g.id';
      const where=' WHERE '+filters.join(' AND ');
      const countSql=`SELECT COUNT(*) n,MAX(g.id) max_id ${countFrom}${where}`;
      const pageSql=`SELECT g.id ${pageFrom}${where} ORDER BY g.end_time DESC NULLS LAST,g.id DESC LIMIT 41`;
      const actualCount=db.prepare(countSql).get(...sqlParams).n;
      const firstIds=db.prepare(pageSql).all(...sqlParams).map(row=>row.id);
      assert.equal(actualCount,ids.length,`SQL count plan oracle: ${scenario.name}`);
      assert.deepEqual(firstIds,ids.slice(0,41),`SQL page plan oracle: ${scenario.name}`);
      details.push({name:scenario.name,expected_count:ids.length,
        count_plan:db.prepare('EXPLAIN QUERY PLAN '+countSql).all(...sqlParams),
        page_plan:db.prepare('EXPLAIN QUERY PLAN '+pageSql).all(...sqlParams)});
    }

    const cursorChecks=[];
    for(const {scenario,ids} of allQueries.filter(({ids})=>ids.length>200)){
      const found=[];let cursor=null,pages=0;
      do{
        const requestParams=new URLSearchParams({limit:'200',...scenario.query});
        if(cursor)requestParams.set('cursor',cursor);
        const response=await http.get('/api/games?'+requestParams);
        assert.equal(response.status(),200,`Search continuation: ${scenario.name}`);
        const result=await response.json(),actual=result.games.map(game=>game.id);
        assert.equal(result.total,ids.length,`Exact cursor count: ${scenario.name}`);
        assert.deepEqual(actual,ids.slice(found.length,found.length+200),`Search continuation: ${scenario.name}`);
        assert.equal(result.has_more,found.length+actual.length<ids.length);
        if(result.has_more)assert(typeof result.next_cursor==='string'&&result.next_cursor.length>0);
        else assert.equal(result.next_cursor,null);
        found.push(...actual);cursor=result.next_cursor;pages++;
        assert(pages<=Math.ceil(ids.length/200),`Unbounded search cursor: ${scenario.name}`);
      }while(cursor);
      assert.deepEqual(found,ids,`Complete search cursor: ${scenario.name}`);
      assert.equal(new Set(found).size,found.length,`Duplicate search cursor ID: ${scenario.name}`);
      cursorChecks.push({name:scenario.name,total:ids.length,pages});
    }

    const concurrent=[];
    const selected=new Set(['nfc_casefold','literal_percent','literal_underscore',
      'source_chesscom','bookmarked_only','date_range','analyzed_only']);
    const percentile=(numbers,p)=>numbers.slice().sort((a,b)=>a-b)[Math.ceil(numbers.length*p)-1];
    for(const {scenario,ids} of allQueries.filter(({scenario})=>selected.has(scenario.name))){
      const url='/api/games?'+new URLSearchParams({limit:'200',...scenario.query});
      for(const parallel of [1,4,8]){
        const samples=[],batches=[];
        for(let batch=0;batch<5;batch++){
          const started=performance.now();
          const elapsed=await Promise.all(Array.from({length:parallel},async()=>{
            const begin=performance.now(),response=await http.get(url);
            assert.equal(response.status(),200,`Concurrent ${scenario.name}`);
            const result=await response.json();
            assert.equal(result.total,ids.length,`Concurrent count ${scenario.name}`);
            assert.deepEqual(result.games.map(game=>game.id),ids.slice(0,200),`Concurrent IDs ${scenario.name}`);
            return round(performance.now()-begin);
          }));
          samples.push(...elapsed);batches.push(round(performance.now()-started));
        }
        concurrent.push({name:scenario.name,parallel,requests:samples.length,
          request_p50_ms:percentile(samples,0.5),request_p95_ms:percentile(samples,0.95),
          batch_p50_ms:percentile(batches,0.5),batch_p95_ms:percentile(batches,0.95)});
      }
    }
    searchLoadEvidence={status:'PASS',sql_plan_oracles:details,cursor_count_oracles:cursorChecks,
      concurrent_http:concurrent,scope:'isolated localhost, five batches per 1/4/8 concurrency; observed sample quantiles only, not sustained load or SLA'};
    console.log(JSON.stringify({search_load_oracle:searchLoadEvidence}));
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM analyses').get().n,Math.ceil(TOTAL/250));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM auto_analysis_jobs').get().n,0);
  assert.deepEqual(db.prepare('SELECT id,opening_name,notes FROM games WHERE user_id=? ORDER BY id').all(owner),rows.map(({id,opening_name,notes})=>({id,opening_name,notes})));
  let mutationOracle;
  if(withMutations){
    const getPage=async(url,expectedStatus=200)=>{
      const response=await http.get(url);
      assert.equal(response.status(),expectedStatus,`HTTP ${url.slice(0,95)}`);
      return response.json();
    };
    // Begin a separate cursor walk before mutations, then insert games both
    // newer and older than the original timeline. Both inserts have IDs above
    // the original high-water mark and must stay outside the old cursor.
    const visible=()=>page.locator('main a[href^="/review/"]').evaluateAll(links=>links
      .map(link=>link.getAttribute('href')).filter(href=>/^\/review\/\d+$/.test(href)).map(href=>Number(href.slice(8))));
    if(!apiOnly){
      // Use the already-running browser, with its original first-page cursor,
      // while the underlying fixture is about to change. No second browser.
      await page.goto(base+'/review');
      await page.getByText(`40 of ${TOTAL.toLocaleString('en-US')} games`,{exact:true}).waitFor();
      assert.deepEqual(await visible(),expected.slice(0,40));
    }
    const first=await getPage('/api/games?limit=40');
    assert.equal(first.total,TOTAL);
    assert.deepEqual(first.games.map(g=>g.id),expected.slice(0,40));
    assert.equal(typeof first.next_cursor,'string');
    const originalMaxId=rows.at(-1).id;
    const seenAnchor=expected[39],unseenDeleted=expected[90];
    const secondUrl='/api/games?'+new URLSearchParams({limit:'40',cursor:first.next_cursor});
    // Dispatch four HTTP reads before the atomic write. Depending on event
    // loop scheduling, each read can see the before or after count; the page
    // identity and pinned cursor boundary must be identical either way.
    const overlapping=Array.from({length:4},()=>http.get(secondUrl));
    let newestId,oldestId;
    db.transaction(()=>{
      const synthetic=(label,endTime,index)=>Number(insert.run(owner,'chesscom',
        gamePgn({result:'win',user_color:'white'},index),'win',label,'Concurrent fixture',
        'white','C20','King Pawn Game','rapid','600+0',endTime,0,'Concurrent cursor fixture').lastInsertRowid);
      newestId=synthetic('Newer concurrent arrival','2090-01-01T00:00:00.000Z',TOTAL+20);
      oldestId=synthetic('Older concurrent arrival','1900-01-01T00:00:00.000Z',TOTAL+21);
      const del=db.prepare('DELETE FROM games WHERE user_id=? AND id=?');
      assert.equal(del.run(owner,seenAnchor).changes,1);
      assert.equal(del.run(owner,unseenDeleted).changes,1);
    })();
    assert(newestId>originalMaxId&&oldestId>originalMaxId);
    const concurrentPages=await Promise.all(overlapping);
    const secondPages=[];
    for(const response of concurrentPages){
      assert.equal(response.status(),200);
      const second=await response.json();secondPages.push(second);
      assert([TOTAL,TOTAL-2].includes(second.total));
      assert.deepEqual(second.games.map(g=>g.id),expected.slice(40,80));
      assert.equal(second.next_cursor,secondPages[0].next_cursor);
      assert.equal(second.games.some(g=>g.id===newestId||g.id===oldestId),false);
    }
    const accepted=[...first.games.map(g=>g.id),...secondPages[0].games.map(g=>g.id)];
    const expectedInFlight=expected.filter(id=>id!==unseenDeleted);
    let next=secondPages[0].next_cursor,position=80,pagesAfterMutation=0;
    while(next){
      const value=await getPage('/api/games?'+new URLSearchParams({limit:'40',cursor:next}));
      const ids=value.games.map(g=>g.id);
      assert.equal(value.total,TOTAL-2,'Old max-ID cursor must exclude both concurrent inserts');
      assert.deepEqual(ids,expectedInFlight.slice(position,position+40),`Changed population cursor at ${position}`);
      assert.equal(ids.some(id=>id===newestId||id===oldestId||id===unseenDeleted),false);
      assert(ids.length>0,'Cursor cannot advance through an empty page');
      accepted.push(...ids);position+=ids.length;
      next=value.next_cursor;pagesAfterMutation++;
      assert(pagesAfterMutation<=Math.ceil(TOTAL/40),'Cursor walk did not terminate');
    }
    // A deleted *already returned* anchor remains in the caller's old first
    // page. An unseen deletion is omitted; do not claim deletion snapshots
    // stay frozen across requests or silently compare against a new offset.
    assert.deepEqual(accepted,expectedInFlight);
    assert.equal(new Set(accepted).size,accepted.length);
    assert.equal(accepted.includes(seenAnchor),true);
    assert.equal(accepted.includes(unseenDeleted),false);
    assert.equal(accepted.includes(newestId)||accepted.includes(oldestId),false);
    const fresh=await getPage('/api/games?limit=40');
    const freshExpected=[newestId,...expected.filter(id=>id!==seenAnchor&&id!==unseenDeleted),oldestId];
    assert.equal(fresh.total,TOTAL,'Two inserts and two deletes must preserve fresh total');
    assert.deepEqual(fresh.games.map(g=>g.id),freshExpected.slice(0,40));
    const oldest=await getPage('/api/games?limit=40&sort=oldest');
    assert.equal(oldest.total,TOTAL);
    assert.equal(oldest.games[0].id,oldestId);
    const wrongCursor=first.next_cursor.slice(0,10)+
      (first.next_cursor[10]==='A'?'B':'A')+first.next_cursor.slice(11);
    assert.equal((await getPage('/api/games?'+new URLSearchParams({limit:'40',cursor:wrongCursor}),400)).error,'invalid_cursor');
    assert.equal((await getPage('/api/games?'+new URLSearchParams({limit:'40',cursor:first.next_cursor,bookmarked:'1'}),400)).error,'invalid_cursor');
    assert.equal((await getPage('/api/games?'+new URLSearchParams({limit:'40',cursor:first.next_cursor,offset:'0'}),400)).error,'invalid_input');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM games WHERE user_id=?').get(owner).n,TOTAL);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM games WHERE user_id=?').get(other).n,20);
    if(!apiOnly){
      await page.getByRole('button',{name:'Load more games',exact:true}).click();
      await page.getByText(`80 of ${(TOTAL-2).toLocaleString('en-US')} games`,{exact:true}).waitFor();
      assert.deepEqual(await visible(),expected.slice(0,80),
        'Live browser cursor must keep its original first two groups despite concurrent writes');
      // A fresh Library navigation must display the *new* epoch, not leak
      // old cursor rows into it.
      await page.goto(base+'/review');
      await page.getByText(`${40} of ${TOTAL.toLocaleString('en-US')} games`,{exact:true}).waitFor();
      assert.deepEqual(await visible(),freshExpected.slice(0,40));
      await page.getByRole('button',{name:'Load more games',exact:true}).click();
      await page.getByText(`${80} of ${TOTAL.toLocaleString('en-US')} games`,{exact:true}).waitFor();
      assert.deepEqual(await visible(),freshExpected.slice(0,80));
    }
    mutationOracle={status:'PASS',concurrent_http_reads:4,cursor_pages_after_mutation:pagesAfterMutation,
      old_window_unique:accepted.length,old_window_excludes_new_ids:true,
      deleted_seen_anchor_retained_in_original_response:true,unseen_deleted_game_omitted:true,
      fresh_total:TOTAL,fresh_newest_id:newestId,fresh_oldest_id:oldestId,
      invalid_cross_filter_and_tampered_cursors_rejected:true,other_owner_count:20,
      ...(apiOnly?{}:{active_browser_cursor_first_80:'PASS',fresh_browser_first_80:'PASS'})};
    console.log(JSON.stringify({mutation_oracle:mutationOracle}));
  }
  console.log(JSON.stringify({status:'PASS',mode,owned_games:TOTAL,other_owner_games:20,received_unique:received.length,profiles,searches,
    ...(fullLengthCount===null?{}:{full_length_fixture:{legal_ply_lengths:templates.map(t=>t.plies),
      replay_verified:true,generated_game_count:TOTAL,
      stored_pgn_bytes:db.prepare('SELECT SUM(LENGTH(pgn)) n FROM games WHERE user_id=?').get(owner).n}}),
    ...(withMutations?{mutation_oracle:mutationOracle}:{}),
    ...(searchLoad?{search_load_summary:{plan_cases:searchLoadEvidence.sql_plan_oracles.length,
      complete_cursor_cases:searchLoadEvidence.cursor_count_oracles.length,
      concurrency_cases:searchLoadEvidence.concurrent_http.length}}:{}),
    ...(apiOnly?{api_cursor_pages:TOTAL/40,api_list_bytes:networkBytes}:{}),
    representative_plans:{count:countPlan,page:pagePlan},scope:apiOnly?
      'authenticated local HTTP diagnostics; no browser rendering, keyboard or scroll measurements':
      'single-run browser and HTTP diagnostics; two-frame input/scroll timing proxies, not React profiler commits or SLA'}));
}catch(e){console.error(e);status=1;}
finally{await browser?.close();await httpContext?.dispose();rmSync(dir,{recursive:true,force:true});process.exit(status);}
