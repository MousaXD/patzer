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
  observe('invalid-credentials-alert',await alert.getAttribute('aria-live'));
  await password.fill('fixture-password-1');await password.press('Enter');
  await page.waitForURL(url=>url.pathname!=='/login');
  const skip=page.getByRole('link',{name:/skip to main content/i});
  await skip.focus();await skip.press('Enter');
  observe('skip-link-focus-target',await page.evaluate(()=>document.activeElement?.id??null));
  for(const route of ['/train','/openings']){
    await page.goto(base+route);
    const tabs=page.getByRole('tab');
    await tabs.first().waitFor({state:'visible'});
    const snapshot=await tabs.evaluateAll(nodes=>nodes.map(el=>({
      name:el.textContent?.trim(),selected:el.getAttribute('aria-selected'),controls:el.getAttribute('aria-controls'),
      tabindex:el.tabIndex,
    })));
    await tabs.first().focus();await page.keyboard.press('ArrowRight');
    const arrowMoves=await tabs.nth(1).evaluate(el=>document.activeElement===el);
    const panels=await page.getByRole('tabpanel').count();
    observe(route+'-tab-contract',{tabs:snapshot,arrowMoves,panels,
      gap:!arrowMoves||panels===0||snapshot.some(t=>!t.controls)});
  }
  console.log(JSON.stringify({status:'COMPLETE',observations,scope:'selected keyboard/ARIA contracts only; no assistive-technology or WCAG certification'}));
}catch(e){console.error(e);exit=1;}
finally{await browser?.close();rmSync(dir,{recursive:true,force:true});process.exit(exit);}
