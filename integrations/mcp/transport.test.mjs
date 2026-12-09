import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {MAX_REQUEST_BYTES,MAX_UPSTREAM_BYTES,MAX_RESPONSE_BYTES,frames,decode,encode} from './transport.mjs';

const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const rpc=(id,method='ping',params)=>({jsonrpc:'2.0',id,method,...(params===undefined?{}:{params})});
const game=id=>rpc(id,'tools/call',{name:'get_game',arguments:{game_id:42}});
const line=msg=>JSON.stringify(msg)+'\n';
const auth='Bearer '+'t'.repeat(64);
const large=Buffer.alloc(MAX_UPSTREAM_BYTES+1,97);
let mode='normal',calls=[],arrived,closed;
const upstream=http.createServer((req,res)=>{
  calls.push(req.url);
  if(req.url==='/api/auth/login'){
    res.setHeader('set-cookie','patzer_session=fixture; HttpOnly');
    return res.end('{"user":{"id":7,"username":"fixture"}}');
  }
  if(req.url==='/api/auth/me')return res.end('{"user":{"id":7,"username":"fixture"}}');
  if(req.url==='/api/mcp-read/games/42'){
    arrived?.();arrived=undefined;
    if(mode==='hold'){
      res.on('close',()=>{closed?.();closed=undefined;});
      res.writeHead(200,{'content-type':'application/json'});res.write('{"partial":');
      return;
    }
    if(mode==='large'){res.writeHead(200);return res.end(large);}
    if(mode==='error'){res.writeHead(500);return res.end('SYNTHETIC_PRIVATE_MARKER');}
    if(mode==='badjson')return res.end('SYNTHETIC_PRIVATE_MARKER');
    if(mode==='badutf')return res.end(Buffer.from([0xff]));
    return res.end('{"id":42,"label":"棋♟"}');
  }
  res.writeHead(404);res.end();
});
await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
const env={PATH:process.env.PATH,HOME:process.env.HOME,PATZER_URL:'http://127.0.0.1:'+upstream.address().port,PATZER_USERNAME:'fixture',PATZER_PASSWORD:'synthetic',PATZER_OWNER_ID:'7',MCP_HOST:'127.0.0.1',MCP_API_KEY:'t'.repeat(64)};
function child(entry,extra={}){
  const c=spawn(process.execPath,[fileURLToPath(new URL(entry,import.meta.url))],{env:{...env,...extra},stdio:['pipe','pipe','pipe']});
  // Drain diagnostics; never display credentials or untrusted upstream text.
  c.stderr.resume();
  return c;
}
async function stdioRun(chunks){
  const c=child('./stdio.mjs');let out='';
  c.stdout.on('data',b=>out+=b);
  for(const chunk of chunks)c.stdin.write(chunk);
  c.stdin.end();
  assert.equal((await once(c,'exit'))[0],0);
  return out.trim().split('\n').filter(Boolean).map(JSON.parse);
}
function eventLatch(set){
  let timer;
  const promise=new Promise((resolve,reject)=>{
    timer=setTimeout(()=>reject(Error('Fixture observation deadline')),5000);
    set(()=>{clearTimeout(timer);resolve();});
  });
  return promise;
}
try{
  await test('bounded frames recover at next delimiter, reject incomplete EOF and preserve split UTF-8',async()=>{
    const unicode=Buffer.from(line(rpc('棋♟')));
    const chunks=[unicode.subarray(0,unicode.length-5),unicode.subarray(unicode.length-5),Buffer.alloc(MAX_REQUEST_BYTES+1,120),Buffer.from('\n'+line(rpc(2))+'incomplete')];
    const found=[];
    for await(const frame of frames(Readable.from(chunks)))found.push(frame===null?null:JSON.parse(decode(frame)).id);
    assert.deepEqual(found,['棋♟',null,2,null]);
    assert.equal(JSON.parse(encode({id:2,result:'x'.repeat(MAX_RESPONSE_BYTES)})).error.code,-32001);
  });
  await test('real stdio rejects bad frames and invalid IDs, then serves valid input',async()=>{
    const unicode=Buffer.from(line(rpc('棋')));
    const split=unicode.indexOf(Buffer.from('棋'))+1;
    const result=await stdioRun([Buffer.alloc(MAX_REQUEST_BYTES+1,120),Buffer.from('\n'),Buffer.from([255,10]),unicode.subarray(0,split),unicode.subarray(split),line(rpc({bad:1})),line(rpc(2)),line(rpc(3)).trimEnd()]);
    assert.deepEqual(result.map(r=>r.error?.code??r.id),[-32700,-32700,'棋',-32600,2,-32700]);
  });
  await test('real stdio applies bounded FIFO backpressure without dropping valid requests',async()=>{
    const result=await stdioRun([Array.from({length:80},(_,i)=>line(rpc(i))).join('')]);
    assert.deepEqual(result.map(r=>r.id),Array.from({length:80},(_,i)=>i));
  });
  await test('real stdio bounds upstream responses and does not expose error bodies',async()=>{
    for(const scenario of ['large','error','badjson','badutf']){
      mode=scenario;const result=await stdioRun([line(game(1))]);
      assert.equal(result[0].result.isError,true);
      assert.ok(!JSON.stringify(result).includes('SYNTHETIC_PRIVATE_MARKER'));
      assert.ok(JSON.stringify(result).length<1000);
    }
    mode='normal';
    const [result]=await stdioRun([line(game(2))]);
    assert.equal(JSON.parse(result.result.content[0].text).label,'棋♟');
  });
  await test('real stdio suppresses active duplicate ID and cancels queued and active work',async()=>{
    mode='hold';calls=[];
    const c=child('./stdio.mjs');
    const output=createInterface({input:c.stdout});
    const results=[];output.on('line',s=>results.push(JSON.parse(s)));
    const entered=eventLatch(fn=>arrived=fn);
    c.stdin.write(line(game(1)));await entered;
    const disconnected=eventLatch(fn=>closed=fn);
    c.stdin.write(line(game(1))+line(game(2))+line({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:2}})+line({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:1}})+line(rpc(3)));
    c.stdin.end();
    await disconnected;
    assert.equal((await once(c,'exit'))[0],0);
    assert.deepEqual(results.map(r=>r.id),[3]);
    assert.equal(calls.filter(p=>p==='/api/mcp-read/games/42').length,1);
    mode='normal';
  });
  // Reserve a loopback ephemeral port then release it before spawning.
  const probe=http.createServer();
  await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
  const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
  const c=child('./server.mjs',{MCP_PORT:String(port)});
  const exited=once(c,'exit');
  const url='http://127.0.0.1:'+port;
  const post=(msg,signal)=>fetch(url+'/mcp',{method:'POST',headers:{authorization:auth,'content-type':'application/json'},body:JSON.stringify(msg),signal});
  try{
    let ready=false;
    for(let i=0;i<100;i++){try{if((await fetch(url+'/healthz')).ok){ready=true;break;}}catch{}await delay(30);}
    assert.ok(ready);
    await test('real HTTP validates byte framing, request ceiling and ID shape',async()=>{
      const unicode=Buffer.from(JSON.stringify(rpc('棋')));
      const split=unicode.indexOf(Buffer.from('棋'))+1;
      const result=await new Promise((resolve,reject)=>{
        const req=http.request(url+'/mcp',{method:'POST',headers:{authorization:auth}},res=>{
          const chunks=[];res.on('data',d=>chunks.push(d));res.on('end',()=>resolve(JSON.parse(Buffer.concat(chunks))));
        });
        req.on('error',reject);req.write(unicode.subarray(0,split));setTimeout(()=>req.end(unicode.subarray(split)),10);
      });
      assert.equal(result.id,'棋');
      const oversized=await fetch(url+'/mcp',{method:'POST',headers:{authorization:auth},body:'x'.repeat(MAX_REQUEST_BYTES+1)});
      assert.equal(oversized.status,413);await oversized.text();
      const invalid=await post(rpc([]));assert.equal((await invalid.json()).error.code,-32600);
    });
    await test('real HTTP rejects overlap, aborts disconnected upstream, recovers admission',async()=>{
      mode='hold';calls=[];
      const controller=new AbortController();
      const entered=eventLatch(fn=>arrived=fn);
      const pending=post(game(1),controller.signal).catch(e=>e);
      await entered;
      const busy=await post(game(2));assert.equal(busy.status,503);await busy.text();
      const disconnected=eventLatch(fn=>closed=fn);
      controller.abort();await pending;await disconnected;
      mode='normal';
      let result;
      for(let i=0;i<100;i++){result=await post(rpc(3));if(result.status===200)break;await result.text();await delay(20);}
      assert.equal((await result.json()).id,3);
      assert.equal(calls.filter(p=>p==='/api/mcp-read/games/42').length,1);
    });
  }finally{c.kill('SIGTERM');await exited;}
}finally{upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));}
