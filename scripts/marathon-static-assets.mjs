// Actual built-app static response contract, synthetic loopback instance.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
const dir=mkdtempSync(join(tmpdir(),'patzer-static-probe-'));
const port=Number(process.env.PATZER_STATIC_PORT??18897);
Object.assign(process.env,{PORT:String(port),HOST:'127.0.0.1',DB_PATH:join(dir,'test.db'),SESSION_SECRET:'synthetic-static-probe',UPDATE_CHECK:'0',CHESSCOM_SYNC_MINUTES:'0'});
const base='http://127.0.0.1:'+port;
let status=0;
try{
  const manifest=JSON.parse(readFileSync('web/dist/.vite/manifest.json','utf8'));
  const entry=manifest['index.html'];assert(entry&&entry.file);
  await import('../server/src/index.ts');
  await delay(600);
  async function fetchAsset(path,expected){
    const start=performance.now();
    const r=await fetch(base+path,{redirect:'error',signal:AbortSignal.timeout(3000)});
    assert.equal(r.status,200);
    assert.equal(r.headers.get('cache-control'),expected);
    const bytes=(await r.arrayBuffer()).byteLength;
    return {path,policy:expected,bytes,ms:Math.round(performance.now()-start)};
  }
  const fingerprint='/'+entry.file;
  const cold=await fetchAsset(fingerprint,'public, max-age=31536000, immutable');
  const warm=await fetchAsset(fingerprint,'public, max-age=31536000, immutable');
  assert.equal(cold.bytes,warm.bytes);
  const html=await fetchAsset('/','no-cache'),fallback=await fetchAsset('/assets/missing-abcdefgh.js','no-cache');
  assert.equal(html.bytes,fallback.bytes);
  const stable=await fetchAsset('/theme-init.js','no-cache');
  console.log(JSON.stringify({status:'PASS',cold,warm,html,fallback,stable,scope:'actual HTTP header contract; no browser cache-hit or SLA claim'}));
}catch(e){console.error(e);status=1;}
finally{rmSync(dir,{recursive:true,force:true});process.exit(status);}
