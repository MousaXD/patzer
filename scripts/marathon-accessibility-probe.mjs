// Supplemental actual-browser diagnostic, not a WCAG certificate.
// Synthetic local instance. Report observed gaps instead of changing the
// pass criteria of the operational browser journeys.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';
const dir=mkdtempSync(join(tmpdir(),'patzer-a11y-probe-'));
const port=Number(process.env.PATZER_A11Y_PORT??18896),base='http://127.0.0.1:'+port;
Object.assign(process.env,{PORT:String(port),HOST:'127.0.0.1',DB_PATH:join(dir,'test.db'),
  SESSION_SECRET:'synthetic-a11y-probe',UPDATE_CHECK:'0',CHESSCOM_SYNC_MINUTES:'0'});
let browser;
const observations=[];
function observe(name,value){observations.push({name,value});console.log(JSON.stringify({name,value}));}
let exit=0;
try{
  await import('../server/src/index.ts');
  await delay(900);
  const setup=await fetch(base+'/api/setup/init',{method:'POST',
    headers:{'Content-Type':'application/json','X-Requested-With':'patzer'},
    body:JSON.stringify({username:'accessibility',password:'fixture-password-1',display_name:'Accessibility fixture',language:'en'})});
  assert.equal(setup.status,200);
  browser=await chromium.launch(process.env.PATZER_CHROME_EXECUTABLE?{executablePath:process.env.PATZER_CHROME_EXECUTABLE}:{});
  const page=await browser.newPage({viewport:{width:1280,height:900},reducedMotion:'reduce'});
  await page.goto(base+'/login');
  const username=page.getByLabel('Username',{exact:true}),password=page.getByLabel('Password',{exact:true});
  await username.fill('accessibility');await username.focus();await page.keyboard.press('Tab');
  const next=await password.evaluate(el=>document.activeElement===el);
  observe('username-password-keyboard-order',next);
  assert(next);
  await password.fill('incorrect-fixture-password');await password.press('Enter');
  const alert=page.getByRole('alert').first();
  await alert.waitFor({state:'visible'});
  const live=await alert.getAttribute('aria-live');
  observe('invalid-credentials-alert',live);
  assert.equal(live,'assertive');
  await password.fill('fixture-password-1');await password.press('Enter');
  await page.waitForURL(url=>url.pathname!=='/login');
  const skip=page.getByRole('link',{name:/skip to main content/i});
  await skip.focus();await skip.press('Enter');
  const skipTarget=await page.evaluate(()=>document.activeElement?.id??null);
  observe('skip-link-focus-target',skipTarget);
  assert.equal(skipTarget,'patzer-main');
  for(const route of ['/train','/openings']){
    await page.goto(base+route);
    const tabs=page.getByRole('tab');
    await tabs.first().waitFor({state:'visible'});
    const snapshot=await tabs.evaluateAll(nodes=>nodes.map(el=>({
      name:el.textContent?.trim(),selected:el.getAttribute('aria-selected'),controls:el.getAttribute('aria-controls'),
      tabindex:el.tabIndex,
    })));
    assert.equal(snapshot.length,2);
    async function check(index){
      await page.waitForFunction(index=>{
        const tabs=[...document.querySelectorAll('[role=tab]')];
        return tabs[index]?.getAttribute('aria-selected')==='true'&&document.activeElement===tabs[index];
      },index);
      const state=await tabs.evaluateAll(nodes=>nodes.map(el=>{
        const panel=document.getElementById(el.getAttribute('aria-controls'));
        return {selected:el.getAttribute('aria-selected')==='true',tabindex:el.tabIndex,
          reciprocal:panel?.getAttribute('aria-labelledby')===el.id&&panel?.getAttribute('role')==='tabpanel',
          hidden:panel?.hidden};
      }));
      assert.deepEqual(state,[0,1].map(i=>({selected:i===index,tabindex:i===index?0:-1,reciprocal:true,hidden:i!==index})));
      assert.equal(await page.getByRole('tabpanel').count(),1);
    }
    await tabs.first().focus();await check(0);
    for(const [key,index] of [['ArrowRight',1],['ArrowRight',0],['End',1],['Home',0],['ArrowLeft',1]]){
      await page.keyboard.press(key);await check(index);
    }
    await page.keyboard.press('Tab');
    assert(await page.getByRole('tabpanel').evaluate(el=>document.activeElement===el));
    await page.keyboard.press('Shift+Tab');await check(1);
    const query=route==='/train'?'puzzles':'trainer';
    assert.equal(new URL(page.url()).searchParams.get('tab'),query);
    await page.keyboard.press('Home');await check(0);
    // A keyboard-activated button inside the empty panel changes route and
    // unmounts itself. Focus must not be stranded on document.body.
    const action=page.getByRole('tabpanel').getByRole('button',{name:route==='/train'?/^Puzzles$/i:/Practise classic openings/i});
    await action.waitFor({state:'visible'});
    await action.focus();await action.press('Enter');await check(1);
    assert.equal(new URL(page.url()).searchParams.get('tab'),query);
    await page.goBack();await check(0);
    await page.goForward();await check(1);
    const cdp=await page.context().newCDPSession(page);
    const {nodes}=await cdp.send('Accessibility.getFullAXTree');
    const visible=nodes.filter(n=>!n.ignored);
    assert.equal(visible.filter(n=>n.role?.value==='tab').length,2);
    assert.equal(visible.filter(n=>n.role?.value==='tabpanel').length,1);
    assert.equal(visible.filter(n=>n.role?.value==='tab'&&n.properties?.some(p=>p.name==='selected'&&p.value.value===true)).length,1);
    await cdp.detach();
    observe(route+'-browser-history-and-ax',{back:true,forward:true,selectedTabs:1,exposedPanels:1});
    observe(route+'-tab-contract',{tabs:snapshot,keyboard:'PASS',reciprocal:true,roving:true,panelFocus:true,unmountFocus:true,url:page.url()});
  }
  // The authenticated empty-state journeys above use the actual API. A
  // deterministic repertoire payload now exercises populated tree controls
  // without importing private games or running extra engines.
  const {Chess}=await import('chess.js');
  const board=new Chess(),startFen=board.fen();
  board.move('e4');
  const node=(san,ply,fen,children)=>({san,ply,fen,children,eco:null,opening_name:null,played:1,wins:1,draws:0,losses:0,avg_accuracy:null});
  await page.route('**/api/openings/tree?*',route=>route.fulfill({json:{total_games:1,root:node('',0,startFen,[node('e4',1,board.fen(),[])])}}));
  await page.goto(base+'/openings');
  const collapse=page.getByRole('button',{name:'Collapse Start position'});
  const select=page.getByRole('button',{name:/^Start position/});
  const leaf=page.getByRole('button',{name:/^1\.\s*e4/});
  await collapse.waitFor({state:'visible'});
  await leaf.waitFor({state:'visible'});
  await collapse.focus();await collapse.press('Enter');
  const expand=page.getByRole('button',{name:'Expand Start position'});
  assert.equal(await expand.getAttribute('aria-expanded'),'false');
  assert(await expand.evaluate(el=>document.activeElement===el));
  assert.equal(await leaf.count(),0);
  await expand.press('Space');await leaf.waitFor({state:'visible'});
  await leaf.focus();await leaf.press('Enter');
  assert.equal(await leaf.getAttribute('aria-pressed'),'true');
  assert.equal(await select.getAttribute('aria-pressed'),'false');
  assert.equal(await collapse.getAttribute('aria-expanded'),'true');
  assert.match(await page.locator('aside[aria-label]').getByRole('status').textContent(),/e4/);
  const cdp=await page.context().newCDPSession(page);
  const ax=(await cdp.send('Accessibility.getFullAXTree')).nodes.filter(n=>!n.ignored);
  assert(ax.some(n=>n.role?.value==='button'&&/e4/.test(n.name?.value??'')&&n.properties?.some(p=>p.name==='pressed'&&String(p.value.value)==='true')));
  assert(ax.some(n=>n.role?.value==='status'&&n.properties?.some(p=>p.name==='live'&&p.value.value==='polite')));
  await cdp.detach();
  observe('populated-repertoire-controls',{fixture:true,independentExpandSelect:true,keyboard:true,focus:true});
  // Actual pointer moves on the authenticated Lab board. No inference or
  // network engine request: the browser's legal chess move is sufficient.
  for(const [color,orientation,fen,from,to] of [
    ['white','white','4k3/P7/8/8/8/8/8/4K3 w - - 0 1','a7','a8'],
    ['black','black','4k3/8/8/8/8/8/p7/4K3 b - - 0 1','a2','a1'],
  ]){
    await page.goto(base+'/lab?promotion='+color+'#'+encodeURI(fen));
    const container=page.locator('cg-container').first();
    await container.waitFor({state:'visible'});
    if(orientation==='black')await page.getByRole('button',{name:'Flip board'}).click();
    const move=async()=>{
      const box=await container.boundingBox();assert(box);
      for(const sq of [from,to]){
        let file='abcdefgh'.indexOf(sq[0]),rank=8-Number(sq[1]);
        if(orientation==='black'){file=7-file;rank=7-rank;}
        await page.mouse.click(box.x+box.width*(file+.5)/8,box.y+box.height*(rank+.5)/8);
        await delay(150);
      }
    };
    const dialog=page.getByRole('dialog',{name:'Choose promotion piece'});
    const queen=dialog.getByRole('button',{name:'Promote to Queen'}),knight=dialog.getByRole('button',{name:'Promote to Knight'});
    const cancel=dialog.getByRole('button',{name:'Cancel',exact:true});
    await move();await dialog.waitFor({state:'visible'});
    assert(await queen.evaluate(el=>document.activeElement===el));
    // The explicit Cancel control is part of the modal's tab order.
    await page.keyboard.press('Shift+Tab');assert(await cancel.evaluate(el=>document.activeElement===el));
    await page.keyboard.press('Shift+Tab');assert(await knight.evaluate(el=>document.activeElement===el));
    await page.keyboard.press('Tab');assert(await cancel.evaluate(el=>document.activeElement===el));
    await page.keyboard.press('Tab');assert(await queen.evaluate(el=>document.activeElement===el));
    await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
    assert(await page.evaluate(()=>document.activeElement!==document.body));
    assert(await page.getByText(fen,{exact:true}).isVisible());
    await move();await dialog.waitFor({state:'visible'});
    assert(await queen.evaluate(el=>document.activeElement===el));
    await page.keyboard.press('Shift+Tab');assert(await cancel.evaluate(el=>document.activeElement===el));
    await page.keyboard.press('Enter');await dialog.waitFor({state:'hidden'});
    assert(await page.evaluate(()=>document.activeElement!==document.body));
    assert(await page.getByText(fen,{exact:true}).isVisible());
    await move();await dialog.waitFor({state:'visible'});
    await page.keyboard.press('Shift+Tab');assert(await cancel.evaluate(el=>document.activeElement===el));
    await page.keyboard.press('Shift+Tab');assert(await knight.evaluate(el=>document.activeElement===el));
    await page.keyboard.press('Enter');await dialog.waitFor({state:'hidden'});
    const expected=new Chess(fen);expected.move({from,to,promotion:'n'});
    await page.getByText(expected.fen(),{exact:true}).waitFor({state:'visible'});
    assert(await page.evaluate(()=>document.activeElement!==document.body));
    observe('promotion-'+color,{orientation,pointer:true,initialFocus:true,tabCycle:true,escape:true,explicitCancel:true,restoredFocus:true,exactKnight:true});
  }
  // Two actual browser sessions on the disposable instance. The second editor
  // saves via the real authenticated API while the first keeps a dirty draft.
  const {db}=await import('../server/src/db.ts');
  const user=db.prepare('SELECT id FROM users WHERE username=?').get('accessibility');
  const gameId=Number(db.prepare(`INSERT INTO games(user_id,source,pgn,result,user_color,white,black,notes)
    VALUES(?,'imported','1. e4 e5 1/2-1/2','draw','white','Fixture','Opponent','initial note')`).run(user.id).lastInsertRowid);
  const original=db.prepare('SELECT source_revision,analysis_epoch FROM games WHERE id=?').get(gameId);
  const second=await browser.newContext();
  try{
    const headers={'X-Requested-With':'patzer'};
    const login=await second.request.post(base+'/api/auth/login',{headers,data:{username:'accessibility',password:'fixture-password-1'}});
    assert.equal(login.status(),200);
    const revision=()=>db.prepare('SELECT notes_revision FROM games WHERE id=?').get(gameId).notes_revision;
    const remoteSave=async notes=>{
      const result=await second.request.patch(base+`/api/games/${gameId}/notes`,{headers,data:{notes,expected_revision:revision(),owner_id:user.id}});
      assert.equal(result.status(),200);
    };
    await page.goto(base+`/review/${gameId}?ply=1`);
    await page.getByRole('button',{name:'Notes',exact:true}).click();
    const editor=page.getByPlaceholder('Your private notes on this game…');
    const conflict=page.locator('[data-review-notes-save-error]');
    await editor.fill('unsaved first draft');
    await remoteSave('saved elsewhere');
    await editor.press('Tab');
    await conflict.getByText('saved elsewhere',{exact:true}).waitFor({state:'visible'});
    assert.equal(await editor.inputValue(),'unsaved first draft');
    await page.getByRole('link',{name:'Back',exact:true}).click();
    const leave=page.getByRole('alertdialog',{name:'Notes not saved yet'});
    await leave.waitFor({state:'visible'});
    assert.equal(await leave.getByRole('button',{name:'Retry save',exact:true}).count(),0);
    await leave.getByRole('button',{name:'Keep editing',exact:true}).click();
    assert.equal(await editor.inputValue(),'unsaved first draft');
    await conflict.getByRole('button',{name:'Use saved version'}).click();
    assert.equal(await editor.inputValue(),'saved elsewhere');
    assert.equal(revision(),1);
    await editor.fill('chosen local draft');
    await remoteSave('second external edit');
    await editor.press('Tab');
    await conflict.getByText('second external edit',{exact:true}).waitFor({state:'visible'});
    assert.equal(await editor.inputValue(),'chosen local draft');
    const chosen=page.waitForResponse(response=>response.url().endsWith(`/api/games/${gameId}/notes`)&&response.status()===200);
    await conflict.getByRole('button',{name:'Save my draft instead'}).click();
    await chosen;
    await conflict.waitFor({state:'hidden'});
    assert.deepEqual(db.prepare('SELECT notes,notes_revision,source_revision,analysis_epoch FROM games WHERE id=?').get(gameId),
      {...original,notes:'chosen local draft',notes_revision:3});
    assert(await editor.evaluate(el=>document.activeElement===el));
    observe('private-note-conflict',{actualSessions:2,keptBoth:true,blockedNavigation:true,explicitUseSaved:true,explicitSaveDraft:true,sourceUnchanged:true,focusRestored:true});
  }finally{await second.close();}
  const {saveFixtureAnalysis}=await import('../server/test/fixtures/admittedAnalysis.ts');
  const coachId=Number(db.prepare(`INSERT INTO games(user_id,source,pgn,result,user_color,white,black)
    VALUES(?,'imported','1. f3 e5 2. g4 0-1','loss','white','Fixture','Opponent')`).run(user.id).lastInsertRowid);
  saveFixtureAnalysis(db,coachId,{scores:[24,0,0,-700],best:{3:'e4'},pv:{3:['e4']}});
  await page.goto(base+`/review/${coachId}?ply=0`);
  await page.getByRole('img',{name:'Evaluation +0.24 for White'}).waitFor({state:'visible'});
  const timeline=page.getByRole('slider',{name:'Move evaluation timeline'});
  await timeline.focus();await timeline.press('End');
  await page.getByText(/The opponent has an immediate checkmate: Qh4#/).waitFor({state:'visible'});
  await timeline.focus();await timeline.press('Home');
  await page.getByRole('img',{name:'Evaluation +0.24 for White'}).waitFor({state:'visible'});
  await page.locator('#review-tab-report').click();
  await page.getByRole('button',{name:'Write local report'}).click();
  await page.getByText('Local report from saved engine evidence',{exact:true}).waitFor({state:'visible'});
  assert.equal(JSON.parse(db.prepare('SELECT prose_json FROM analyses WHERE game_id=?').get(coachId).prose_json).generation_mode,'local');
  observe('saved-coach-review',{syntheticScores:true,actualSession:true,initialScore:true,keyboardEndpoints:true,legalMateWitness:true,localReport:true});
  await page.goto(base+`/review/${coachId}?ply=3`);
  await page.getByRole('link',{name:'Practice this position in Training'}).click();
  await page.getByText('Specific position selected from Review',{exact:true}).waitFor({state:'visible'});
  assert.equal(new URL(page.url()).searchParams.get('game_id'),String(coachId));
  assert.equal(new URL(page.url()).searchParams.get('ply'),'3');
  observe('review-training-target',{actualSession:true,exactPly:true,sourceStamped:true});
  const practiceBoard=page.locator('cg-container').first();
  await practiceBoard.waitFor({state:'visible'});
  const box=await practiceBoard.boundingBox();assert(box);
  assert.equal(await page.getByText(/The opponent has an immediate checkmate/).count(),0);
  const receiptResponse=page.waitForResponse(r=>r.url().endsWith('/api/train/attempt')&&r.request().method()==='POST');
  for(const sq of ['e2','e4']){
    await page.mouse.click(box.x+box.width*('abcdefgh'.indexOf(sq[0])+.5)/8,box.y+box.height*(8-Number(sq[1])+.5)/8);
    await delay(150);
  }
  const receipt=await (await receiptResponse).json();assert.equal(receipt.verification,'canonical_line');assert.equal(receipt.counted,true);
  await page.getByText(/The opponent has an immediate checkmate: Qh4#/).waitFor({state:'visible'});
  await page.getByText(/Recorded practice: 1 \/ 1 reported solves/).waitFor({state:'visible'});
  const stored=db.prepare('SELECT game_id,played_line_json,operation_id,counted,verification FROM personal_practice_events WHERE user_id=?').all(user.id);
  assert.deepEqual(stored,[{game_id:coachId,played_line_json:'["e2e4"]',operation_id:receipt.operation_id,counted:1,verification:'canonical_line'}]);
  observe('retained-personal-practice',{actualSession:true,actualBoard:true,canonicalReceipt:true,postSolveCoach:true,retainedEvent:true});
  // Separate saved position preserves the first successful post-solve
  // coaching journey while exercising an actual lost acknowledgement.
  const recoveryId=Number(db.prepare(`INSERT INTO games(user_id,source,pgn,result,user_color,white,black)
    VALUES(?,'imported','1. f3 e5 2. g4 0-1','loss','white','Recovery fixture','Opponent')`).run(user.id).lastInsertRowid);
  saveFixtureAnalysis(db,recoveryId,{scores:[24,0,0,-700],best:{3:'e4'},pv:{3:['e4']}});
  await page.goto(base+`/review/${recoveryId}?ply=3`);
  await page.getByRole('link',{name:'Practice this position in Training'}).click();
  await page.getByText('Specific position selected from Review',{exact:true}).waitFor();
  const personalCommands=[];
  let personalReceipt;
  const personalUrl='**/api/train/attempt';
  await page.route(personalUrl,async route=>{
    if(route.request().method()!=='POST')return route.continue();
    personalCommands.push(route.request().postDataJSON());
    if(personalCommands.length===1){
      const response=await route.fetch();assert.equal(response.status(),200);
      personalReceipt=await response.json();
      await route.abort('failed');
    }else await route.continue();
  });
  const recoveryBoard=page.locator('cg-container').first();
  await recoveryBoard.waitFor({state:'visible'});
  // This second puzzle has the now-populated stats/history header. A raw
  // mouse click does not auto-scroll, and the board can be partly below
  // the viewport. Exercise the visible board, not an offscreen coordinate.
  await recoveryBoard.scrollIntoViewIfNeeded();
  for(const sq of ['e2','e4']){
    const file='abcdefgh'.indexOf(sq[0]),rank=8-Number(sq[1]);
    const point=await recoveryBoard.evaluate((el,{file,rank})=>{
      const r=el.getBoundingClientRect();
      const x=r.left+r.width*(file+.5)/8,y=r.top+r.height*(rank+.5)/8;
      return {x,y,hit:el.contains(document.elementFromPoint(x,y)),visible:y>=0&&y<innerHeight&&x>=0&&x<innerWidth};
    },{file,rank});
    assert(point.visible&&point.hit,'personal recovery pointer must hit the actual board: '+sq);
    await page.mouse.click(point.x,point.y);
    await delay(150);
  }
  await page.getByRole('button',{name:'Retry saving',exact:true}).waitFor();
  assert.equal(personalCommands.length,1);
  assert.equal(personalCommands[0].game_id,recoveryId);
  assert.equal(personalReceipt.verification,'canonical_line');
  assert.equal(personalReceipt.counted,true);
  const personalRows=()=>db.prepare('SELECT * FROM personal_practice_events WHERE user_id=? AND game_id=?').all(user.id,recoveryId);
  const personalBefore=personalRows();assert.equal(personalBefore.length,1);
  page.once('dialog',dialog=>dialog.accept());
  await page.reload();
  const personalRetry=page.getByRole('region',{name:'Previous personal practice save'}).getByRole('button',{name:'Retry previous save'});
  await personalRetry.waitFor();
  assert.equal(personalCommands.length,1);
  assert((await personalRetry.boundingBox()).height>=44);
  const personalReplay=page.waitForResponse(r=>r.url().endsWith('/api/train/attempt')&&r.status()===200);
  await personalRetry.focus();await personalRetry.press('Enter');
  assert.deepEqual(await (await personalReplay).json(),personalReceipt);
  await page.getByText('Previous practice save confirmed. Retrying the identical operation does not create a second result.',{exact:true}).waitFor();
  assert.deepEqual(personalCommands,[personalCommands[0],personalCommands[0]]);
  assert.deepEqual(personalRows(),personalBefore);
  await page.unroute(personalUrl);
  observe('personal-reload-receipt',{actualSession:true,actualBoard:true,actualLostAck:true,documentReload:true,noAutomaticResubmit:true,exactReplay:true,immutableReceipt:true,keyboardRetry:true});
  await page.goto(base+'/train?tab=puzzles&daily=1');
  await page.getByRole('button',{name:'Hint',exact:true}).waitFor({state:'visible'});
  const dailyCommands=[];
  let dailyReceipt;
  const attemptUrl='**/api/tactics/attempt';
  // A real committed response is lost before reaching the browser. Reload
  // the same document and explicitly recover the retained original operation.
  await page.route(attemptUrl,async route=>{
    if(route.request().method()!=='POST')return route.continue();
    dailyCommands.push(route.request().postDataJSON());
    if(dailyCommands.length===1){
      const response=await route.fetch();assert.equal(response.status(),200);
      dailyReceipt=await response.json();
      await route.abort('failed');
    }else await route.continue();
  });
  await page.getByRole('button',{name:'Hint',exact:true}).click();
  await page.getByRole('button',{name:'Retry saving',exact:true}).waitFor();
  assert.equal(dailyReceipt.daily_counted,true);
  assert.equal(dailyReceipt.rated,true);
  const pinned=db.prepare('SELECT timezone FROM tactics_study_calendar WHERE user_id=?').get(user.id);
  assert(pinned.timezone);
  const savedDaily=db.prepare('SELECT day,solved FROM tactics_daily_completions WHERE user_id=?').get(user.id);
  assert.deepEqual(savedDaily,{day:dailyReceipt.day,solved:0});
  const receipts=()=>db.prepare('SELECT * FROM tactics_practice_receipts WHERE user_id=?').all(user.id);
  const before=receipts();assert.equal(before.length,1);
  page.once('dialog',dialog=>dialog.accept());
  await page.reload();
  const recovery=page.getByRole('region',{name:'Previous tactic save'});
  const retry=recovery.getByRole('button',{name:'Retry previous save'});
  await retry.waitFor();
  assert.equal(dailyCommands.length,1);
  assert((await retry.boundingBox()).height>=44);
  const replay=page.waitForResponse(r=>r.url().endsWith('/api/tactics/attempt')&&r.status()===200);
  await retry.focus();await retry.press('Enter');
  assert.deepEqual(await (await replay).json(),dailyReceipt);
  await page.getByText('Previous save confirmed. An identical retry does not create a second result.',{exact:true}).waitFor();
  assert.deepEqual(dailyCommands,[dailyCommands[0],dailyCommands[0]]);
  assert.deepEqual(receipts(),before);
  assert.deepEqual(db.prepare('SELECT day,solved FROM tactics_daily_completions WHERE user_id=?').get(user.id),savedDaily);
  await page.unroute(attemptUrl);
  observe('daily-practice-receipt',{actualSession:true,actualHint:true,retainedDaily:true,separateRated:true,timezone:pinned.timezone,actualLostAck:true,documentReload:true,noAutomaticResubmit:true,exactReplay:true,immutableReceipt:true,keyboardRetry:true});
  // Explicitly selected weekly goal, real Plan handler and exact Train link.
  const focusSeed=db.prepare("INSERT INTO games(user_id,source,pgn,result,user_color,white,black,end_time) VALUES(?,'imported','1. f3 e5 2. g4 0-1','loss','white','Focus fixture','Opponent','2026-12-01')");
  for(let i=0;i<3;i++){
    const id=Number(focusSeed.run(user.id).lastInsertRowid);
    saveFixtureAnalysis(db,id,{scores:[0,-500,0,-700],best:{1:'e4',3:'e4'}});
  }
  await page.goto(base+'/plan');
  await page.getByRole('button',{name:'Find a focused objective',exact:true}).press('Enter');
  const addFocus=page.getByRole('button',{name:'Add weekly objective',exact:true});
  await addFocus.waitFor();
  const focusResponse=page.waitForResponse(r=>r.url().endsWith('/api/plan/focus')&&r.request().method()==='POST');
  await addFocus.press('Enter');
  const focusAccepted=await focusResponse;assert.equal(focusAccepted.status(),200);
  const focusReceipt=await focusAccepted.json();
  const focusGoal=db.prepare('SELECT metadata FROM goals WHERE id=? AND user_id=?').get(focusReceipt.goal_id,user.id);
  const focusMeta=JSON.parse(focusGoal.metadata);
  assert.equal(focusMeta.focus_version,1);assert(focusMeta.affected_games>=3);
  await page.getByRole('link',{name:'Practice position 1',exact:true}).press('Enter');
  await page.getByText('Specific position selected from Review',{exact:true}).waitFor();
  for(const key of ['game_id','ply','source_revision','analysis_generation','analysis_epoch']){
    assert.equal(new URL(page.url()).searchParams.get(key),String(focusMeta.positions[0][key]));
  }
  observe('selected-weekly-objective',{realPlan:true,explicitAccept:true,exactSourceBoundPractice:true,affectedGames:focusMeta.affected_games});
  // No enrollment until an actual owner click. The worker can run only on
  // this disposable DB; a separate real-native test exercises completion.
  const queuedGame=Number(db.prepare("INSERT INTO games(user_id,source,pgn,white,black) VALUES(?,'imported','1. e4 e5 *','Neutral fixture','Opponent')").run(user.id).lastInsertRowid);
  await page.goto(base+'/review/'+queuedGame);
  const queue=page.getByRole('button',{name:'Queue local analysis',exact:true});
  await queue.waitFor();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM requested_analysis_jobs WHERE game_id=?').get(queuedGame).n,0);
  const queuedResponse=page.waitForResponse(r=>r.url().endsWith('/api/analyze/background/'+queuedGame)&&r.request().method()==='POST');
  await queue.press('Enter');const queued=await queuedResponse;assert.equal(queued.status(),200);
  const queueReceipt=await queued.json();
  assert.equal(db.prepare('SELECT operation_id FROM requested_analysis_jobs WHERE game_id=?').get(queuedGame).operation_id,queueReceipt.operation_id);
  observe('explicit-import-analysis',{realReview:true,explicitConsent:true,committedIntent:true});
  // The same explicitly committed request is visible on every study surface.
  // No job starts from navigation or a status read, and no credit is awarded.
  const beforeJobs=db.prepare('SELECT count(*) n FROM requested_analysis_jobs').get().n;
  for(const route of ['/train','/plan','/learn']){
    await page.goto(base+route);
    const panel=page.getByRole('region',{name:'Requested game analyses',exact:true});
    const row=panel.getByRole('listitem').filter({hasText:'Saved game #'+queuedGame});
    await row.waitFor({state:'visible'});
    assert.equal(await row.getByRole('link',{name:'Open in Review'}).getAttribute('href'),'/review/'+queuedGame);
    assert.equal(db.prepare('SELECT count(*) n FROM requested_analysis_jobs').get().n,beforeJobs);
  }
  // Explicitly execute the existing authorized intent on the disposable DB.
  // No historical scan/consent fabrication; actual worker and local engine.
  const {kickFinishedAnalysis}=await import('../server/src/finishedAnalysisWorker.ts');
  await kickFinishedAnalysis();
  const panel=page.getByRole('region',{name:'Requested game analyses',exact:true});
  await panel.getByRole('button',{name:'Refresh requested analyses'}).press('Enter');
  const completed=panel.getByRole('listitem').filter({hasText:'Saved game #'+queuedGame});
  await completed.getByText('Analysis saved',{exact:true}).waitFor();
  assert.equal(db.prepare('SELECT count(*) n FROM analyses WHERE game_id=?').get(queuedGame).n,1);
  assert.equal(db.prepare('SELECT operation_id FROM requested_analysis_jobs WHERE game_id=?').get(queuedGame).operation_id,queueReceipt.operation_id);
  observe('background-analysis-cross-study',{training:true,plan:true,learning:true,explicitIntent:true,actualWorker:true,complete:true,noExtraEnrollment:true});
  // Bounded real-REST check of the production router across the library's
  // 200-card window boundary. These are unfinished synthetic imports only.
  const insertLibrary=db.prepare("INSERT INTO games(user_id,source,pgn,white,black,user_color,end_time) VALUES(?,'imported','1. e4 e5 *',?,'Fixture','white',?)");
  const existing=Number(db.prepare('SELECT count(*) AS n FROM games WHERE user_id=?').get(user.id).n);
  assert(existing<240);
  db.transaction(()=>{for(let i=existing;i<240;i++)insertLibrary.run(user.id,'Window fixture '+i,new Date(Date.UTC(2025,0,1)+i*1000).toISOString());})();
  const expectedLibrary=db.prepare('SELECT id FROM games WHERE user_id=? ORDER BY COALESCE(end_time,created_at) DESC,id DESC').all(user.id).map(r=>r.id);
  const listResponse=r=>new URL(r.url()).pathname==='/api/games'&&new URL(r.url()).searchParams.get('limit')==='40';
  const initialLibrary=page.waitForResponse(listResponse);
  const loadedIds=[];
  const acceptLibrary=async r=>{assert.equal(r.status(),200);const json=await r.json();assert.equal(json.total,240);loadedIds.push(...json.games.map(g=>g.id));};
  await page.goto(base+'/review');await acceptLibrary(await initialLibrary);
  await page.getByText('40 of 240 games',{exact:true}).waitFor();
  for(let n=80;n<=240;n+=40){const response=page.waitForResponse(listResponse);await page.getByRole('button',{name:'Load more games',exact:true}).click();await acceptLibrary(await response);await page.getByText(n+' of 240 games',{exact:true}).waitFor();}
  assert.equal(new Set(loadedIds).size,240);
  assert.deepEqual(loadedIds.slice().sort((a,b)=>a-b),expectedLibrary.slice().sort((a,b)=>a-b));
  const groups=page.getByRole('group',{name:'Loaded game groups',exact:true});
  const cards=()=>page.locator('main a[href^="/review/"]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('href')).filter(h=>/^\/review\/\d+$/.test(h)).map(h=>Number(h.split('/').at(-1))));
  await groups.getByText('Showing loaded games 201–240',{exact:true}).waitFor();assert.deepEqual(await cards(),loadedIds.slice(200));
  let extra=0;const countLibrary=r=>{if(new URL(r.url()).pathname==='/api/games')extra++;};page.on('request',countLibrary);
  await groups.getByRole('button',{name:'Previous loaded games',exact:true}).press('Enter');
  await groups.getByText('Showing loaded games 1–200',{exact:true}).waitFor();assert.deepEqual(await cards(),loadedIds.slice(0,200));
  await page.waitForFunction(id=>document.activeElement?.getAttribute('href')==='/review/'+id,loadedIds[0]);
  await groups.getByRole('button',{name:'Next loaded games',exact:true}).press('Enter');
  await groups.getByText('Showing loaded games 201–240',{exact:true}).waitFor();assert.deepEqual(await cards(),loadedIds.slice(200));
  await page.waitForFunction(id=>document.activeElement?.getAttribute('href')==='/review/'+id,loadedIds[200]);
  page.off('request',countLibrary);assert.equal(extra,0);
  observe('library-real-transition',{actualSession:true,actualRest:true,loaded:240,groups:[200,40],uniqueIds:true,keyboardFocus:true,extraRequests:0});
  console.log(JSON.stringify({status:'COMPLETE',observations,scope:'selected keyboard/ARIA contracts only; no assistive-technology or WCAG certification'}));
}catch(e){console.error(e);exit=1;}
finally{await browser?.close();rmSync(dir,{recursive:true,force:true});process.exit(exit);}
