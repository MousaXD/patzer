import {afterAll,beforeAll,beforeEach,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

const temp=mkdtempSync(join(tmpdir(),'patzer-opening-reconcile-'));
process.env.DB_PATH=join(temp,'openings.db');
let db:typeof import('../src/db.js')['db'];
let openings:typeof import('../src/routes/openings.js')['default'];
let cookie:string,otherCookie:string,otherDevice:string,incarnation:string,otherIncarnation:string;
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const path=(owner=1,created=incarnation,extra:Record<string,string>={})=>'/trainer/receipts?'+
  new URLSearchParams({owner_id:String(owner),account_created_at:created,...extra});
const read=(url:string,session=cookie)=>openings.request(url,{headers:{Cookie:session}});
const post=(url:string,body:unknown,session=cookie)=>openings.request(url,{
  method:'POST',headers:{Cookie:session,'Content-Type':'application/json'},body:JSON.stringify(body),
});
const misses=()=>db.prepare('SELECT id,revision,streak,due_on FROM opening_misses WHERE user_id=1').all();
const snapshot=()=>({
  ledger:db.prepare('SELECT * FROM opening_save_receipts ORDER BY operation_id').all(),
  events:db.prepare('SELECT * FROM opening_practice_events ORDER BY id').all(),
  misses:misses(),
});
// The trainer admits the browser day only within one UTC day of the server.
// Keep the historical-day fixture valid whenever these tests are rerun.
const originalDay=new Date(Date.now()-86_400_000).toISOString().slice(0,10);
const miss=(today=originalDay)=>({today,color:'white' as const,owner_id:1,
  moves:['e4'],line_name:'PRIVATE opening line',operation_id:randomUUID()});
const canonicalMiss=(body:ReturnType<typeof miss>)=>['miss',{
  operation_id:body.operation_id,owner_id:body.owner_id,moves:body.moves,color:body.color,
  line_name:body.line_name,today:body.today,
}];
const canonicalReview=(id:number,body:Record<string,unknown>)=>['review',id,{
  operation_id:body.operation_id,owner_id:body.owner_id,revision:body.revision,
  study_day:body.study_day,study_offer:body.study_offer,uci:body.uci,first:body.first,today:body.today,
}];

beforeAll(async()=>{
  ({db}=await import('../src/db.js'));
  openings=(await import('../src/routes/openings.js')).default;
  const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
  db.exec("INSERT INTO users(id,username,password_hash,role,created_at) VALUES(1,'opening-owner','x','user','2026-12-01 09:00:00'),(2,'opening-other','x','user','2026-12-01 10:00:00'); INSERT INTO profiles(user_id,display_name) VALUES(1,'Owner'),(2,'Other')");
  incarnation=(db.prepare('SELECT created_at FROM users WHERE id=1').get() as {created_at:string}).created_at;
  otherIncarnation=(db.prepare('SELECT created_at FROM users WHERE id=2').get() as {created_at:string}).created_at;
  const session=(owner:number)=>SESSION_COOKIE_NAME+'='+createSession(owner);
  cookie=session(1);otherCookie=session(2);otherDevice=session(1);
});
beforeEach(()=>db.exec('DELETE FROM opening_save_receipts; DELETE FROM opening_practice_events; DELETE FROM opening_misses;'));
afterAll(()=>{db?.close();rmSync(temp,{recursive:true,force:true});});

describe('read-only committed opening receipts',()=>{
  it('does not turn legacy practice events, unknown UUIDs, or other accounts into a receipt',async()=>{
    const {recordMiss}=await import('../src/chess/openingTrainer.js');
    expect(recordMiss(1,{moves:['e4'],color:'white'},originalDay)).toBe('ok');
    const before=snapshot(),unknown=randomUUID();
    const missing=await read(path(1,incarnation,{operation_id:unknown,request_hash:'a'.repeat(64)}));
    expect(missing.status).toBe(404);expect(await missing.json()).toEqual({state:'not_found'});
    expect(missing.headers.get('cache-control')).toBe('private, no-store');
    expect(await (await read(path())).json()).toEqual({receipts:[],limit:20,unavailable_count:0});
    expect((await read(path(1,incarnation),otherCookie)).status).toBe(409);
    expect((await read(path(2,otherIncarnation))).status).toBe(409);
    expect((await read(path(1,'other-incarnation'))).status).toBe(409);
    expect((await read(path(1,incarnation),'' )).status).toBe(401);
    expect((await read(path(1,incarnation,{operation_id:unknown}))).status).toBe(400);
    expect((await read(path(1,incarnation,{request_hash:'a'.repeat(64)}))).status).toBe(400);
    expect((await read(path(1,incarnation,{operation_id:'wrong',request_hash:'a'.repeat(64)}))).status).toBe(400);
    expect((await read(path(1,incarnation,{operation_id:unknown,request_hash:'wrong'}))).status).toBe(400);
    expect((await read(path()+'&owner_id=2')).status).toBe(400);
    expect(snapshot()).toEqual(before);
  });

  it('confirms the exact saved drill miss and preserves its original study day after queue removal',async()=>{
    const body=miss();
    const first=await post('/trainer/miss',body);expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ok:true});
    const before=snapshot();
    const exact=await read(path(1,incarnation,{operation_id:body.operation_id,request_hash:hash(canonicalMiss(body))}),otherDevice);
    expect(exact.status).toBe(200);
    const summary={operation_id:body.operation_id,kind:'drill_miss',result:'queued',study_day:originalDay,counted:false};
    expect(await exact.json()).toMatchObject({state:'confirmed',receipt:summary});
    const bad=await read(path(1,incarnation,{operation_id:body.operation_id,request_hash:hash(canonicalMiss({...body,moves:['d4']}))}));
    expect(bad.status).toBe(409);expect(await bad.json()).toEqual({state:'payload_mismatch'});
    const history=await read(path(),otherDevice);expect(history.status).toBe(200);
    const listed=await history.json();
    expect(listed).toMatchObject({limit:20,receipts:[summary],unavailable_count:0});
    for(const privateValue of ['response_json','request_hash','expected_uci','expected_san','moves','line_name','PRIVATE opening line','e2e4'])
      expect(JSON.stringify(listed)).not.toContain(privateValue);
    expect(snapshot()).toEqual(before);
    db.prepare('DELETE FROM opening_misses WHERE user_id=1').run();
    expect(await (await read(path())).json()).toMatchObject({receipts:[summary]});
    expect((await read(path(1,'recycled-owner',{operation_id:body.operation_id,request_hash:hash(canonicalMiss(body))}))).status).toBe(409);
  });

  it('records first wrong review and assisted answer once, without changing the original day on inspection',async()=>{
    const firstMiss=miss();
    expect((await post('/trainer/miss',firstMiss)).status).toBe(200);
    const card=misses()[0] as {id:number;revision:number};
    const wrong={today:originalDay,owner_id:1,revision:card.revision,first:true,uci:'d2d4',operation_id:randomUUID()};
    const endpoint='/trainer/review/'+card.id;
    expect(await (await post(endpoint,wrong)).json()).toEqual({correct:false,retry:true});
    const wrongHash=hash(canonicalReview(card.id,wrong));
    const oldWrong=await read(path(1,incarnation,{operation_id:wrong.operation_id,request_hash:wrongHash}));
    expect(await oldWrong.json()).toMatchObject({state:'confirmed',receipt:{kind:'review_first_try',result:'wrong_first_try',
      study_day:originalDay,card_id:card.id,counted:false}});
    // A second wrong check today has a distinct immutable receipt but no
    // second first-miss event and therefore cannot invent a study day.
    const duplicate={...wrong,operation_id:randomUUID()};
    expect((await post(endpoint,duplicate)).status).toBe(200);
    expect(await (await read(path(1,incarnation,{operation_id:duplicate.operation_id,request_hash:hash(canonicalReview(card.id,duplicate))}))).json())
      .toMatchObject({state:'confirmed',receipt:{kind:'review_first_try',study_day:null,card_id:null,counted:false}});
    const answer={today:originalDay,owner_id:1,revision:card.revision,first:false,uci:'e2e4',operation_id:randomUUID()};
    const final=await post(endpoint,answer);expect(final.status).toBe(200);
    expect(await final.json()).toMatchObject({correct:true,assisted:true});
    const before=snapshot();
    const summary={operation_id:answer.operation_id,kind:'review_answer',result:'correct',card_id:card.id,study_day:originalDay,counted:true};
    const confirmed=await read(path(1,incarnation,{operation_id:answer.operation_id,request_hash:hash(canonicalReview(card.id,answer))}),otherDevice);
    expect(await confirmed.json()).toMatchObject({state:'confirmed',receipt:summary});
    const history=await (await read(path())).json() as {receipts:unknown[]};
    expect(history.receipts).toHaveLength(4);
    expect(history.receipts[0]).toMatchObject(summary);
    expect(JSON.stringify(history)).not.toContain('expected_san');
    expect(JSON.stringify(history)).not.toContain('expected_uci');
    expect(JSON.stringify(history)).not.toContain('PRIVATE opening line');
    expect(snapshot()).toEqual(before);
  });

  it('does not expose malformed ledger responses or classify them as saved achievements',async()=>{
    const body=miss();
    expect((await post('/trainer/miss',body)).status).toBe(200);
    db.prepare('UPDATE opening_save_receipts SET response_json=? WHERE user_id=1 AND operation_id=?')
      .run(JSON.stringify({ok:true,expected_uci:'e2e4'}),body.operation_id);
    const before=snapshot();
    const exact=await read(path(1,incarnation,{operation_id:body.operation_id,request_hash:hash(canonicalMiss(body))}));
    expect(exact.status).toBe(422);expect(await exact.json()).toEqual({state:'unavailable'});
    const replay=await post('/trainer/miss',body);expect(replay.status).toBe(422);expect(await replay.json()).toEqual({error:'invalid_receipt'});
    expect(await (await read(path())).json()).toEqual({receipts:[],limit:20,unavailable_count:1});
    expect(snapshot()).toEqual(before);
    // Bound the selected blob before parsing it in JS. Oversized or invalid
    // timestamps stay visibly unavailable; they cannot invent success.
    db.prepare('UPDATE opening_save_receipts SET response_json=? WHERE user_id=1 AND operation_id=?')
      .run('x'.repeat(5000),body.operation_id);
    expect(await (await read(path())).json()).toEqual({receipts:[],limit:20,unavailable_count:1});
    db.prepare('UPDATE opening_save_receipts SET response_json=?,created_at=? WHERE user_id=1 AND operation_id=?')
      .run('{"ok":true}','2026-02-31 09:00:00',body.operation_id);
    expect((await read(path(1,incarnation,{operation_id:body.operation_id,request_hash:hash(canonicalMiss(body))}))).status).toBe(422);
    expect(await (await read(path())).json()).toEqual({receipts:[],limit:20,unavailable_count:1});
  });

  it('rejects a stale browser incarnation before a new opening command or replay',async()=>{
    const command=miss();
    const send=(created:string)=>openings.request('/trainer/miss',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json','X-Patzer-Account-Created-At':created},body:JSON.stringify(command)});
    const before=snapshot();
    expect((await send('obsolete')).status).toBe(409);expect(snapshot()).toEqual(before);
    expect((await send(incarnation)).status).toBe(200);
    const committed=snapshot();
    expect((await send('obsolete')).status).toBe(409);expect(snapshot()).toEqual(committed);
    expect(await (await send(incarnation)).json()).toEqual({ok:true});
    expect(snapshot()).toEqual(committed);
  });
  it('uses indexed newest-first history at 10k stored synthetic receipt envelopes with tied times',async()=>{
    const ids=Array.from({length:10000},()=>randomUUID());
    const insert=db.prepare("INSERT INTO opening_save_receipts(user_id,operation_id,request_hash,response_json,created_at) VALUES(?,?,?,'{\"ok\":true}','2026-12-08 12:00:00')");
    db.transaction(()=>{
      for(const id of ids)insert.run(1,id,'a'.repeat(64));
      for(let i=0;i<20;i++)insert.run(2,randomUUID(),'b'.repeat(64));
    })();
    const plan=db.prepare("EXPLAIN QUERY PLAN SELECT r.operation_id,r.response_json,e.card_id FROM opening_save_receipts r LEFT JOIN opening_practice_events e ON e.user_id=r.user_id AND e.operation_id=r.operation_id WHERE r.user_id=? ORDER BY r.created_at DESC,r.rowid DESC LIMIT 20").all(1) as {detail:string}[];
    expect(plan.some(r=>r.detail.includes('idx_opening_receipts_recent'))).toBe(true);
    expect(plan.some(r=>r.detail.includes('TEMP B-TREE'))).toBe(false);
    const samples:number[]=[];
    for(let i=0;i<20;i++){
      const start=performance.now(),response=await read(path());
      expect(response.status).toBe(200);
      const data=await response.json() as {receipts:{operation_id:string}[];unavailable_count:number};
      expect(data.receipts.map(r=>r.operation_id)).toEqual(ids.slice(-20).reverse());
      expect(data.unavailable_count).toBe(0);samples.push(performance.now()-start);
    }
    console.log(JSON.stringify({synthetic_opening_receipts:10000,samples:samples.length,p95_ms:Number(samples.sort((a,b)=>a-b)[18]!.toFixed(2)),rss_kib:process.resourceUsage().maxRSS}));
  });
  it('bounds history to the 20 latest immutable receipts even if the queue reuses the same card',async()=>{
    const ids:string[]=[];
    for(let i=0;i<22;i++){
      const body=miss();ids.push(body.operation_id);
      expect((await post('/trainer/miss',body)).status).toBe(200);
    }
    const before=snapshot();
    const history=await (await read(path())).json() as {receipts:{operation_id:string}[];unavailable_count:number;limit:number};
    expect(history.limit).toBe(20);
    expect(history.receipts.map(row=>row.operation_id)).toEqual(ids.slice(-20).reverse());
    expect(history.unavailable_count).toBe(0);
    expect(snapshot()).toEqual(before);
  });
});
