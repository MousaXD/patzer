#!/usr/bin/env node
// Isolated, authenticated built-app Library diagnostic; at most 2,000 owned
// synthetic games. No engine or provider work, and no production data.
// node --import tsx scripts/marathon-library-budget.mjs --baseline|--bounded
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {performance} from 'node:perf_hooks';
import {chromium} from 'playwright';

const mode=process.argv[2];
assert(['--baseline','--bounded'].includes(mode));
const bounded=mode==='--bounded';
const dir=mkdtempSync(join(tmpdir(),'patzer-library-budget-'));
const port=Number(process.env.PATZER_LIBRARY_PORT??18899),base='http://127.0.0.1:'+port;
Object.assign(process.env,{PORT:String(port),HOST:'127.0.0.1',DB_PATH:join(dir,'test.db'),SESSION_SECRET:'synthetic-library-budget',UPDATE_CHECK:'0',CHESSCOM_SYNC_MINUTES:'0'});
const TOTAL=2000, CAP=200;
const rows=[];
let browser,status=0;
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
    VALUES(?,?,'1. e4 e5 *',?,?,?,?,?,?,?,?,?,?,?)`);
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
      const id=Number(insert.run(owner,row.source,row.result,row.white,row.black,row.user_color,row.eco,row.opening_name,row.time_class,row.time_control,row.end_time,row.bookmarked,row.notes).lastInsertRowid);
      rows.push({...row,id});
      if(row.analyzed)saveFixtureAnalysis(db,id);
    }
    for(let i=0;i<20;i++)insert.run(other,'chesscom','win','José','БОРИС','white','C20','Literal %_ opening','rapid','600+0','2026-01-01T00:00:00Z',1,'Literal 100%_ note');
  })();
  browser=await chromium.launch(process.env.PATZER_CHROME_EXECUTABLE?{executablePath:process.env.PATZER_CHROME_EXECUTABLE}:{});
  const page=await browser.newPage({viewport:{width:1366,height:900},reducedMotion:'reduce'});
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
  const countText=n=>n.toLocaleString('en-US')+' of 2,000 games';
  const expected=rows.slice().reverse().map(r=>r.id);
  const received=[];
  let networkBytes=0;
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
  const stepMs=[round(performance.now()-begin)],profiles=[];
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
    if(loaded===400||loaded===2000)await profile(loaded);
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
    await nav.getByText(range(1601,1800),{exact:true}).waitFor();
    const reviewed=page.locator('main a[href="/review/251"]');
    await reviewed.scrollIntoViewIfNeeded();const beforeBack=await page.evaluate(()=>window.scrollY);
    await reviewed.click();await page.waitForURL(u=>u.pathname==='/review/251');
    await page.goBack();await nav.getByText(range(1601,1800),{exact:true}).waitFor();await frames();
    assert.deepEqual(await cardIds(),expected.slice(1600,1800));
    const afterBack=await page.evaluate(()=>window.scrollY);
    assert(Math.abs(afterBack-beforeBack)<=160,`Library Back scroll changed ${beforeBack} -> ${afterBack}`);
    console.log(JSON.stringify({loaded_group_oracle:'PASS',back_scroll_before:beforeBack,back_scroll_after:afterBack,extra_requests_during_window_navigation:additionalRequests}));
    await page.getByRole('searchbox').fill('JOSÉ');
    await page.getByText('40 of 40 games',{exact:true}).waitFor();await frames();
    assert.deepEqual(await cardIds(),rows.filter(r=>fold(r.white).includes(fold('JOSÉ'))).reverse().map(r=>r.id));
    assert.equal(await nav.count(),0);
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
  ],searches=[];
  for(const scenario of scenarios){
    const ids=rows.filter(scenario.match).reverse().map(r=>r.id);assert(ids.length<=200);
    const url=base+'/api/games?'+new URLSearchParams({limit:'200',...scenario.query});
    const samples=[];let bytes=0;
    for(let i=0;i<5;i++){
      const start=performance.now(),response=await page.request.get(url),body=await response.body();samples.push(round(performance.now()-start));
      assert.equal(response.status(),200);bytes=body.length;
      const value=JSON.parse(body.toString());
      const actual=value.games.map(g=>g.id);
      if(value.total!==ids.length||JSON.stringify(actual)!==JSON.stringify(ids)){
        const missing=ids.filter(id=>!actual.includes(id)),extra=actual.filter(id=>!ids.includes(id));
        console.error(JSON.stringify({scenario:scenario.name,expected:ids.length,actual:value.total,missing,extra,
          fixture:rows.filter(r=>missing.includes(r.id)||extra.includes(r.id)),stored:[...missing,...extra].map(id=>db.prepare('SELECT id,user_id,white,black,opening_name,notes FROM games WHERE id=?').get(id))}));
      }
      assert.equal(value.total,ids.length,scenario.name);assert.deepEqual(actual,ids,scenario.name);
    }
    searches.push({name:scenario.name,count:ids.length,samples_ms:samples,bytes});
  }
  const literal=`(instr(patzer_unicode_search_fold(COALESCE(g.white,'')),?)>0 OR instr(patzer_unicode_search_fold(COALESCE(g.black,'')),?)>0 OR instr(patzer_unicode_search_fold(COALESCE(g.opening_name,'')),?)>0 OR instr(patzer_unicode_search_fold(COALESCE(g.notes,'')),?)>0)`;
  const params=[owner,'josé','josé','josé','josé'];
  const countPlan=db.prepare('EXPLAIN QUERY PLAN SELECT COUNT(*) AS n,MAX(g.id) AS max_id FROM games g WHERE g.user_id=? AND '+literal).all(...params);
  const pagePlan=db.prepare('EXPLAIN QUERY PLAN SELECT g.id FROM games g WHERE g.user_id=? AND '+literal+' ORDER BY g.end_time DESC NULLS LAST,g.id DESC LIMIT 41').all(...params);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM analyses').get().n,8);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM auto_analysis_jobs').get().n,0);
  assert.deepEqual(db.prepare('SELECT id,opening_name,notes FROM games WHERE user_id=? ORDER BY id').all(owner),rows.map(({id,opening_name,notes})=>({id,opening_name,notes})));
  console.log(JSON.stringify({status:'PASS',mode,owned_games:TOTAL,other_owner_games:20,received_unique:received.length,profiles,searches,
    representative_plans:{count:countPlan,page:pagePlan},scope:'single-run browser and HTTP diagnostics; two-frame input/scroll timing proxies, not React profiler commits or SLA'}));
}catch(e){console.error(e);status=1;}
finally{await browser?.close();rmSync(dir,{recursive:true,force:true});process.exit(status);}
