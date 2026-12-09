// Actual built-app authenticated cohort journey on a disposable DB.
// Synthetic metadata and scores; no private history or external providers.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';
const dir=mkdtempSync(join(tmpdir(),'patzer-cohort-browser-'));
const port=Number(process.env.PATZER_COHORT_PORT??18898),base='http://127.0.0.1:'+port;
Object.assign(process.env,{PORT:String(port),HOST:'127.0.0.1',DB_PATH:join(dir,'test.db'),SESSION_SECRET:'synthetic-cohort-browser',UPDATE_CHECK:'0',CHESSCOM_SYNC_MINUTES:'0'});
let browser,status=0;
try{
  await import('../server/src/index.ts');await delay(900);
  const setup=await fetch(base+'/api/setup/init',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'patzer'},body:JSON.stringify({username:'cohort-fixture',password:'fixture-password-1',display_name:'Cohort fixture',language:'en'})});
  assert.equal(setup.status,200);
  const {db}=await import('../server/src/db.ts');
  const {saveFixtureAnalysis}=await import('../server/test/fixtures/admittedAnalysis.ts');
  const {id:owner}=db.prepare("SELECT id FROM users WHERE username='cohort-fixture'").get();
  const other=Number(db.prepare("INSERT INTO users(username,password_hash,role) VALUES('other-fixture','unused','user')").run().lastInsertRowid);
  const insert=db.prepare(`INSERT INTO games(user_id,source,pgn,result,white,black,user_color,eco,time_class,end_time) VALUES(?,?,'1. e4 e5 *',?,'Fixture','Same','white','C20','rapid',?)`);
  const first=Number(insert.run(owner,'chesscom','win','2026-01-01T00:00:00Z').lastInsertRowid);
  saveFixtureAnalysis(db,first);
  insert.run(owner,'chesscom','draw','2026-01-01T23:59:59Z');
  insert.run(owner,'chesscom',null,'2026-01-01T12:00:00Z');
  insert.run(owner,'chesscom','loss','2026-01-02T00:00:00Z');
  insert.run(owner,'lichess','loss','2026-01-01T12:00:00Z');
  insert.run(other,'chesscom','loss','2026-01-01T12:00:00Z');
  browser=await chromium.launch(process.env.PATZER_CHROME_EXECUTABLE?{executablePath:process.env.PATZER_CHROME_EXECUTABLE}:{});
  const page=await browser.newPage({viewport:{width:1280,height:900},reducedMotion:'reduce'});
  await page.goto(base+'/login');
  await page.getByLabel('Username',{exact:true}).fill('cohort-fixture');
  const password=page.getByLabel('Password',{exact:true});await password.fill('fixture-password-1');await password.press('Enter');
  await page.waitForURL(url=>url.pathname!=='/login');
  await page.goto(base+'/insights');
  const card=page.getByRole('region',{name:'Compare a game cohort'});await card.waitFor();
  const source=card.getByLabel('Game source',{exact:true}),speed=card.getByLabel('Game speed',{exact:true});
  await source.focus();await page.keyboard.press('Tab');assert(await speed.evaluate(el=>document.activeElement===el));
  await source.selectOption('chesscom');await speed.selectOption('rapid');
  await card.getByLabel('Exact provider opponent username').fill('Same');
  await card.getByLabel('ECO',{exact:true}).fill('C20');
  await card.getByLabel('From UTC date (inclusive)').fill('2026-01-01');
  await card.getByLabel('Until UTC date (exclusive)').fill('2026-01-02');
  const submit=card.getByRole('button',{name:'Compare selected games'});
  await submit.focus();await submit.press('Enter');
  await card.getByText('Known-result score: 75% · Measured accuracy: 100%',{exact:true}).waitFor();
  assert(await card.getByText('2 known results · 1 unknown · W/D/L 1/1/0',{exact:true}).isVisible());
  assert(await card.getByText('1 admitted analyses · 1 measured accuracy · 0 unverified · 2 missing',{exact:true}).isVisible());
  const cdp=await page.context().newCDPSession(page);
  const ax=(await cdp.send('Accessibility.getFullAXTree')).nodes.filter(n=>!n.ignored);
  assert(ax.some(n=>n.role?.value==='combobox'&&n.name?.value==='Game source'));
  assert(ax.some(n=>n.role?.value==='textbox'&&n.name?.value==='Exact provider opponent username'));
  await cdp.detach();
  // Change provider, then assert old result disappears before the new query.
  await source.selectOption('lichess');
  assert.equal(await card.getByText('Known-result score: 75% · Measured accuracy: 100%',{exact:true}).count(),0);
  await card.getByLabel('Exact provider opponent username').fill('Same');
  await submit.click();await card.getByText('Known-result score: 0% · Measured accuracy: —',{exact:true}).waitFor();
  await page.setViewportSize({width:390,height:844});
  assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  const buttonSize=await submit.boundingBox();assert(buttonSize&&buttonSize.height>=44);
  await card.getByLabel('Until UTC date (exclusive)').fill('2026-01-01');await submit.click();
  await card.getByRole('alert').waitFor();
  assert.equal(await card.getByText('Known-result score: 0% · Measured accuracy: —',{exact:true}).count(),0);
  console.log(JSON.stringify({status:'PASS',scope:'actual authenticated cohort workflow',owner_isolation:true,provider_qualification:true,utc_boundary:true,known_outcome_score:true,measured_accuracy:true,stale_selection_cleared:true,invalid_range_alert:true,keyboard:true,ax_names:true,mobile_width:390,submit_height:buttonSize.height}));
}catch(e){console.error(e);status=1;}
finally{await browser?.close();rmSync(dir,{recursive:true,force:true});process.exit(status);}
