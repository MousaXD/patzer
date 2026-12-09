// Real built app and authenticated loopback browser, synthetic lesson state.
// Fault injection drops only the acknowledgement AFTER the server committed.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';
const dir=mkdtempSync(join(tmpdir(),'patzer-lesson-browser-'));
const port=Number(process.env.PATZER_LESSON_PORT??18899),base='http://127.0.0.1:'+port;
Object.assign(process.env,{PORT:String(port),HOST:'127.0.0.1',DB_PATH:join(dir,'test.db'),SESSION_SECRET:'synthetic-lesson-browser',UPDATE_CHECK:'0',CHESSCOM_SYNC_MINUTES:'0'});
let browser,status=0;
try{
  await import('../server/src/index.ts');await delay(900);
  const setup=await fetch(base+'/api/setup/init',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'patzer'},
    body:JSON.stringify({username:'lesson-fixture',password:'fixture-password-1',display_name:'Lesson fixture',language:'en'})});
  assert.equal(setup.status,200);
  const {db}=await import('../server/src/db.ts'),{createSession}=await import('../server/src/auth/sessions.ts');
  const {id:owner}=db.prepare("SELECT id FROM users WHERE username='lesson-fixture'").get();
  const second=createSession(owner);
  const row=lesson=>db.prepare('SELECT * FROM learn_progress WHERE user_id=? AND lesson_id=?').get(owner,lesson);
  const receipts=()=>db.prepare('SELECT COUNT(*) n FROM learn_save_receipts WHERE user_id=?').get(owner).n;
  const send=async(lesson,revision,result)=>{
    const body={owner_id:owner,revision,operation_id:randomUUID(),...result};
    const r=await fetch(base+'/api/learn/'+lesson,{method:'POST',headers:{Cookie:'chess_session='+second,'X-Requested-With':'patzer','Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(r.status,200);return r.json();
  };
  browser=await chromium.launch(process.env.PATZER_CHROME_EXECUTABLE?{executablePath:process.env.PATZER_CHROME_EXECUTABLE}:{});
  const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
  await page.goto(base+'/login');
  await page.getByLabel('Username',{exact:true}).fill('lesson-fixture');
  const password=page.getByLabel('Password',{exact:true});await password.fill('fixture-password-1');await password.press('Enter');
  await page.waitForURL(url=>url.pathname!=='/login');
  await page.goto(base+'/learn?lesson=board');
  const next=page.getByRole('button',{name:'Continue',exact:true});
  await next.waitFor();
  const lost=[],seen=[];
  const boardUrl='**/api/learn/board';
  await page.route(boardUrl,async route=>{
    if(route.request().method()!=='POST')return route.continue();
    const body=route.request().postDataJSON();seen.push(body);
    if(!lost.length){
      const response=await route.fetch();
      assert.equal(response.status(),200);const ack=await response.json();lost.push(ack);
      assert.equal(row('board').revision,1);assert.equal(row('board').step,1);
      await route.abort('failed');
    }else await route.continue();
  });
  await next.focus();await next.press('Enter');
  const retry=page.getByRole('button',{name:'Retry saving',exact:true});
  await retry.waitFor();
  const bounds=await retry.boundingBox();assert(bounds&&bounds.height>=44);
  assert.equal(receipts(),1);assert.equal(seen.length,1);assert.equal(seen[0].owner_id,owner);assert.equal(seen[0].revision,0);
  // Full document reload: retained exact head, not a mounted queue.
  page.once('dialog',dialog=>dialog.accept());
  await page.reload();
  await retry.waitFor();
  assert.equal(seen.length,1,'reload must not auto-submit retained input');
  assert(await page.getByText('A dispatched save from this lesson is unconfirmed.',{exact:false}).isVisible());
  const replay=page.waitForResponse(r=>r.url().endsWith('/api/learn/board')&&r.status()===200);
  await retry.focus();await retry.press('Enter');
  assert.deepEqual(await (await replay).json(),lost[0]);
  await retry.waitFor({state:'hidden'});
  assert.deepEqual(seen[0],seen[1]);assert.equal(receipts(),1);
  await page.getByText('Previous save confirmed. Current lesson progress loaded.',{exact:true}).waitFor();
  await send('board',1,{step:0,flawed:0});
  await next.focus();await next.press('Enter');
  const conflict=page.getByRole('alert').filter({hasText:'This lesson changed in another session.'});
  await conflict.waitFor();
  assert.equal(row('board').revision,2);assert.equal(row('board').step,0);assert.equal(receipts(),2);
  const discard=page.getByRole('button',{name:'Discard unsaved run and load saved progress',exact:true});
  assert(await discard.isVisible());await discard.focus();await discard.press('Enter');
  await conflict.waitFor({state:'hidden'});
  await page.getByText('1/8',{exact:true}).waitFor();
  const savedAgain=page.waitForResponse(r=>r.url().endsWith('/api/learn/board')&&r.status()===200);
  await next.focus();await next.press('Enter');
  const ack=await (await savedAgain).json();assert.equal(ack.progress.revision,3);
  assert.equal(seen.at(-1).revision,2);assert.notEqual(seen.at(-1).operation_id,seen[2].operation_id);
  await page.unroute(boardUrl);
  // An actual quiz with a deliberately flawed answer: still self-report,
  // not a server claim that previous lesson steps were independently solved.
  await send('bishop',0,{step:4,flawed:0});
  await page.goto(base+'/learn?lesson=bishop');
  const yes=page.getByRole('button',{name:'Yes',exact:true}),no=page.getByRole('button',{name:'No',exact:true});
  await yes.focus();await yes.press('Enter');await no.focus();await no.press('Enter');
  const finish=page.getByRole('button',{name:'Finish lesson',exact:true});
  await finish.waitFor();
  const final=[];
  await page.route('**/api/learn/bishop',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    const body=route.request().postDataJSON();
    if(!final.length){
      const response=await route.fetch();assert.equal(response.status(),200);
      const receipt=await response.json();final.push({body,receipt});
      assert.equal(receipt.stars_gained,2);assert.equal(receipt.verification,'self_reported');
      await route.abort('failed');
    }else{final.push({body});await route.continue();}
  });
  await finish.focus();await finish.press('Enter');
  await retry.waitFor();
  assert(await page.getByText('Lesson result awaiting save',{exact:true}).isVisible());
  assert.equal(await page.getByText('Lesson complete',{exact:true}).count(),0);
  const completedAt=row('bishop').completed_at;assert(completedAt);assert.equal(row('bishop').stars,2);
  const count=receipts();
  const finishReplay=page.waitForResponse(r=>r.url().endsWith('/api/learn/bishop')&&r.status()===200);
  await retry.focus();await retry.press('Enter');
  assert.deepEqual(await (await finishReplay).json(),final[0].receipt);
  await page.getByText('Lesson complete',{exact:true}).waitFor();
  assert(await page.getByText('Self-reported lesson progress, not verified mastery.',{exact:true}).isVisible());
  assert(await page.getByText('+2 stars',{exact:true}).isVisible());
  assert.deepEqual(final[1].body,final[0].body);assert.equal(receipts(),count);assert.equal(row('bishop').completed_at,completedAt);
  assert(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  const cdp=await page.context().newCDPSession(page);
  const ax=(await cdp.send('Accessibility.getFullAXTree')).nodes.filter(n=>!n.ignored);
  assert(ax.some(n=>n.name?.value==='Self-reported lesson progress, not verified mastery.'));
  await cdp.detach();
  const achievement=await page.request.get(base+'/api/achievements');
  assert.equal(achievement.status(),200);assert.equal((await achievement.json()).achievements.find(x=>x.id==='star_collector').progress,2);
  // A separate browser context has no original command or retained draft.
  // It may inspect committed historical snapshots, but cannot gain stars.
  const device=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
  try{
    const fresh=await device.newPage();
    await fresh.goto(base+'/login');
    await fresh.getByLabel('Username',{exact:true}).fill('lesson-fixture');
    const freshPassword=fresh.getByLabel('Password',{exact:true});
    await freshPassword.fill('fixture-password-1');await freshPassword.press('Enter');
    await fresh.waitForURL(url=>url.pathname!=='/login');
    await fresh.goto(base+'/learn?lesson=bishop');
    const history=fresh.getByRole('button',{name:'Check saved lesson history (read only)',exact:true});
    await history.waitFor();
    const attempts=[];fresh.on('request',r=>{if(r.url().includes('/api/learn/')&&r.method()==='POST')attempts.push(r.url());});
    const response=fresh.waitForResponse(r=>r.url().includes('/api/learn/receipt-history?')&&r.status()===200);
    await history.focus();await history.press('Enter');
    const saved=(await (await response).json()).receipts;
    assert(saved.some(r=>r.operation_id===final[0].body.operation_id&&r.stars_gained===2&&r.verification==='self_reported'));
    await fresh.getByText('Best stars at save: 2 · stars added then: 2',{exact:false}).waitFor();
    assert.equal(attempts.length,0);assert.equal(receipts(),count);assert.equal(row('bishop').completed_at,completedAt);
  }finally{await device.close();}
  console.log(JSON.stringify({status:'PASS',viewport:390,keyboard:true,retry_target_height:bounds.height,real_commit_lost_ack:true,exact_step_retry:true,document_reload_recovery:true,no_automatic_resubmit:true,stale_conflict:true,explicit_reload:true,
    actual_quiz_wrong_then_right:true,self_reported_stars:2,exact_finish_retry:true,receipt_count:count,first_completion_preserved:true,achievement_stars:2,ax_label:true,cross_device_read_only_history:true}));
}catch(e){console.error(e);status=1;}
finally{await browser?.close();rmSync(dir,{recursive:true,force:true});process.exit(status);}
