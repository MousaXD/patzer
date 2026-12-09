#!/usr/bin/env node
// Diagnostic, not a performance acceptance gate. Complete legal synthetic
// trajectories and synthetic scores; no engine/provider calls or user data.
// Run from repository root: node --import tsx scripts/marathon-insights-evidence-budget.mjs
// Optional read-only route diagnostic over independently checked source data:
//   node --import tsx scripts/marathon-insights-evidence-budget.mjs 300 80 --nonneutral --bench-only --bench-samples=20
// --bench-only does not replace the default signed/legacy/corruption matrix;
// 2k/10k full-ply runs should be scheduled alone, not with other heavy gates.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { Chess } from 'chess.js';

const secret='synthetic-evidence-budget';
// Independent numerical oracle: no imports from application scoring,
// aggregation, phase or puzzle helpers. Scores are synthetic, not engine truth.
const phases=['opening','middlegame','endgame'];
const round=x=>Math.round(10*x)/10;
const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:0;
const win=cp=>100/(1+Math.exp(-0.00368208*cp));
const qualityKeys=['brilliant','great','best','excellent','good','book','forced','inaccuracy','mistake','blunder','miss'];
const taxKeys=['hung_pieces','back_rank','missed_mate','opening_pitfalls','endgame_drift','one_move_blunders','promising_to_losing'];
const zeros=keys=>Object.fromEntries(keys.map(k=>[k,0]));
function accuracy(records,actor){
  const rows=records.filter(m=>m.actor===actor&&m.kind!=='book'&&m.kind!=='forced');
  if(!rows.length)return null;
  const width=Math.min(8,Math.max(2,Math.ceil(rows.length/10)));
  let total=0,weights=0,inverse=0;
  for(let i=0;i<rows.length;i++){
    const start=Math.max(0,i-Math.floor(width/2));
    const window=rows.slice(start,start+width).map(r=>r.afterWin);
    const average=mean(window);
    const volatility=Math.sqrt(mean(window.map(x=>(x-average)**2)));
    const loss=Math.max(0,rows[i].beforeWin-rows[i].afterWin);
    const weight=Math.min(4,Math.max(.5,volatility,loss/2));
    const value=Math.min(100,Math.max(0,103.1668*Math.exp(-.04354*loss)-3.1669));
    total+=weight*value;weights+=weight;inverse+=1/Math.max(10,value);
  }
  return round((total/weights+rows.length/inverse)/2);
}
function independentGame(board,color,scores,book,split,best){
  const records=[],quality=zeros(qualityKeys),taxonomy=zeros(taxKeys);
  const owner=color==='white'?'w':color==='black'?'b':null;
  let hasPuzzle=false;
  for(const [i,m] of board.history({verbose:true}).entries()){
    const ply=i+1,sign=m.color==='w'?1:-1;
    const before=sign*scores[i],after=sign*scores[i+1],beforeWin=win(before),afterWin=win(after);
    const loss=Math.min(1000,Math.max(0,before-after)),drop=Math.max(0,beforeWin-afterWin);
    const legal=new Chess(m.before).moves({verbose:true});
    let kind=drop<2&&loss<50?'excellent':drop<5&&loss<100?'good':drop<10?'inaccuracy':drop<20?'mistake':'blunder';
    if(legal.length===1)kind='forced';
    else if(book.includes(ply)&&kind!=='mistake'&&kind!=='blunder')kind='book';
    else if(['inaccuracy','mistake','blunder'].includes(kind)&&before>=150&&after<50)kind='miss';
    const phase=split?phases.find(p=>split[p]&&ply>=split[p].from_ply&&ply<=split[p].to_ply)??'middlegame':ply<=14?'opening':ply<=40?'middlegame':'endgame';
    records.push({actor:m.color,kind,beforeWin,afterWin,ply});
    if(owner!==m.color)continue;
    quality[kind]++;
    if(['blunder','mistake','miss'].includes(kind)&&best[ply])hasPuzzle=true;
    if(kind==='blunder'||kind==='mistake'){
      if(loss>=200)taxonomy.hung_pieces++;
      const back=new Chess(m.after).board()[owner==='w'?7:0].filter(p=>p?.color===owner);
      if(kind==='blunder'&&back.length===1&&back[0].type==='k')taxonomy.back_rank++;
      if(phase==='opening')taxonomy.opening_pitfalls++;
      if(phase==='endgame')taxonomy.endgame_drift++;
      if(kind==='blunder'&&loss>=300&&Math.abs(scores[i])<200)taxonomy.one_move_blunders++;
    }
    if(kind==='miss')taxonomy.missed_mate++;
    if(before>=150&&after<=50)taxonomy.promising_to_losing++;
  }
  const white=accuracy(records,'w'),black=accuracy(records,'b');
  const phaseAccuracy={};
  if(split&&owner)for(const p of phases){
    const part=split[p];if(!part)continue;
    const v=accuracy(records.filter(r=>r.ply>=part.from_ply&&r.ply<=part.to_ply),owner);
    if(v!==null)phaseAccuracy[p]=v;
  }
  return {quality,taxonomy,hasPuzzle,phaseAccuracy,white,black,personal:owner==='w'?white:owner==='b'?black:null};
}

if (process.argv[2] === '--read') {
  const file=process.argv[3];
  assert(file.startsWith(join(tmpdir(),'patzer-insights-evidence-budget-')) && file.endsWith('/test.db'));
  Object.assign(process.env,{DB_PATH:file,SESSION_SECRET:process.argv[7]==='rotated'?secret+'-rotated':secret,ENGINE_BACKEND:'local',OIDC_ISSUER:'',OIDC_CLIENT_ID:''});
  const count=Number(process.argv[4]), corrupt=Number(process.argv[5]), order=process.argv[6];
  const benchmarkSamples=Number(process.argv[8]??0);
  assert(Number.isSafeInteger(benchmarkSamples)&&benchmarkSamples>=0&&benchmarkSamples<=200);
  const oracle=JSON.parse(readFileSync(join(file,'..','oracle.json'),'utf8'));
  const own=oracle.filter(x=>x.owner===1), stored=own.filter(x=>x.analyzed!==false),valid=stored.filter(x=>x.id!==corrupt), measured=valid.filter(x=>x.personal!==null);
  assert.equal(own.length,count);
  const expectedRatings=own.flatMap(x=>Array.from({length:3},(_,j)=>{const k=(x.id-1)*3+j;return k===0?500:k===1?2700:1000+k%200;}));
  const expectedQuality={brilliant:0,great:0,best:0,excellent:0,good:0,book:0,forced:0,inaccuracy:0,mistake:0,blunder:0,miss:0};
  for(const x of valid)for(const [k,n] of Object.entries(x.quality))expectedQuality[k]+=n;
  const expectedTax=zeros(taxKeys);
  for(const x of valid)for(const k of taxKeys)expectedTax[k]+=x.taxonomy[k];
  const phaseValues=Object.fromEntries(phases.map(p=>[p,valid.flatMap(x=>x.phaseAccuracy[p]===undefined?[]:[x.phaseAccuracy[p]])]));
  const {db}=await import('../server/src/db.ts');
  try {
    const {createSession,SESSION_COOKIE_NAME}=await import('../server/src/auth/sessions.ts');
    const route=(await import('../server/src/routes/insightsV2.ts')).default;
    const headers={Cookie:SESSION_COOKIE_NAME+'='+createSession(1)};
    const gamesRoute=(await import('../server/src/routes/games.ts')).default;
    const times=[],library=[],stall=[],insightStall=[];
    let insightBytes=0,libraryBytes=0;
    async function insights() {
      const start=performance.now();
      const timer=new Promise(resolve=>setImmediate(()=>resolve(Math.round(performance.now()-start))));
      const response=await route.request('/',{headers});
      assert.equal(response.status,200);
      const raw=await response.text();
      insightBytes=Buffer.byteLength(raw);
      // Handler + JSON serialization, not the independent oracle assertions.
      const elapsed=performance.now()-start;
      const data=JSON.parse(raw);
      times.push(Math.round(elapsed));insightStall.push(await timer);
      assert.equal(data.games_total,count);
      assert.equal(data.games_eligible,count);
      assert.equal(data.games_analyzed,valid.length);
      assert.deepEqual(data.opening_population,{scope:'legal_standard_start_main_line',legal_replay:count,excluded_no_custom_start:0,known_side:own.filter(x=>x.color!==null).length,stored_eco:0,grouped:0,known_result:count});
      assert.deepEqual(data.coverage,{saved_total:count,no_recorded_custom_start:count,known_result:count,player_color_known:own.filter(x=>x.color!==null).length,eco_recognized:0,identified_opponent:0,wins:count,draws:0,losses:0,stored_analysis:stored.length,current_analysis:valid.length,measured_player_accuracy:measured.length,evaluated_actor_moves:Object.values(expectedQuality).reduce((a,b)=>a+b,0),unknown_result:0,unverified_analysis:stored.length-valid.length,missing_analysis:count-stored.length});
      assert.equal(data.avg_accuracy,measured.length?round(mean(measured.map(x=>x.personal))):null);
      assert.equal(data.score_pct_known_results,100);
      assert.deepEqual(data.move_quality.counts,expectedQuality);
      assert.deepEqual(data.move_quality.brilliant,[]);
      assert.deepEqual(data.mistake_taxonomy,expectedTax);
      // Distinct-game recurrence oracle from the independently calculated
      // per-game classifications, never derived from the aggregate response.
      const eligible=valid.filter(x=>Object.values(x.quality).some(n=>n>0));
      for(const k of taxKeys){
        const pattern=data.pattern_evidence.categories[k],affected=eligible.filter(x=>x.taxonomy[k]>0);
        assert.equal(pattern.affected_games,affected.length);
        assert.equal(pattern.eligible_games,eligible.length);
        assert.equal(pattern.tagged_moves,expectedTax[k]);
        assert.equal(pattern.eligible_user_moves,Object.values(expectedQuality).reduce((a,b)=>a+b,0));
        assert(pattern.examples.length<=10);
        assert.equal(new Set(pattern.examples.map(e=>e.game_id)).size,pattern.examples.length);
        for(const e of pattern.examples)assert(affected.some(x=>x.id===e.game_id));
        if(pattern.practice_example)assert(affected.some(x=>x.id===pattern.practice_example.game_id&&x.hasPuzzle));
      }
      assert.deepEqual(data.phase_samples,Object.fromEntries(phases.map(p=>[p,phaseValues[p].length])));
      assert.deepEqual(data.phase_accuracy,Object.fromEntries(phases.map(p=>[p,round(mean(phaseValues[p]))])));
      assert.equal(data.personal_puzzle_positions,valid.some(x=>x.hasPuzzle));
      assert.deepEqual(data.time_class_stats.other,{games:count,results_known:count,other_results:0,analyzed_games:valid.length,accuracy_games:measured.length,wins:count,draws:0,losses:0,avg_accuracy:measured.length?round(mean(measured.map(x=>x.personal))):null});
      assert.deepEqual(data.accuracy_trend,measured.slice(-50).map(x=>({t:x.time,acc:x.personal,result:'win'})));
      assert.equal(data.rating_trajectory_counts.rapid,expectedRatings.length);
      const ratings=data.rating_trajectory.rapid;
      assert(ratings.length<=320);
      assert.equal(ratings[0].r,expectedRatings[0]);assert.equal(ratings.at(-1).r,expectedRatings.at(-1));
      assert.equal(Math.min(...ratings.map(x=>x.r)),Math.min(...expectedRatings));assert.equal(Math.max(...ratings.map(x=>x.r)),Math.max(...expectedRatings));
    }
    async function lib() {
      const begin=performance.now();
      const timer=new Promise(resolve=>setImmediate(()=>resolve(Math.round(performance.now()-begin))));
      const page=await gamesRoute.request('/?limit=40',{headers});
      assert.equal(page.status,200);
      const pageRaw=await page.text();
      libraryBytes=Buffer.byteLength(pageRaw);
      const result=JSON.parse(pageRaw);
      library.push(Math.round(performance.now()-begin));stall.push(await timer);
      assert.equal(result.total,count);
      const expected=own.slice(-40).reverse();
      assert.deepEqual(result.games.map(g=>g.id),expected.map(x=>x.id));
      for(let i=0;i<expected.length;i++){
        const g=result.games[i], x=expected[i], bad=x.id===corrupt||x.analyzed===false;
        assert.equal(g.analyzed,bad?0:1);
        assert.equal(g.accuracy_white,bad?null:x.white);
        assert.equal(g.accuracy_black,bad?null:x.black);
        assert.equal(g.user_color,x.color);
      }
    }
    for(let i=0;i<3;i++) {
      if(order==='library-first'){await lib();await insights();}
      else {await insights();await lib();}
    }
    // A separate filtered selection after the cold/warm measurements. This
    // oracle uses fixture membership and independent per-game values, not the
    // unfiltered response or application filtering helper.
    const selected=own.filter(x=>x.color==='black'),admitted=selected.filter(x=>x.id!==corrupt&&x.analyzed!==false),measuredSelected=admitted.filter(x=>x.personal!==null);
    const cohortStart=performance.now();
    const cohortTurn=new Promise(resolve=>setImmediate(()=>resolve(Math.round(performance.now()-cohortStart))));
    const cohortResponse=await route.request('/cohort?source=imported&player_color=black&from_utc=2023-11-14&until_utc=2023-11-16',{headers});
    assert.equal(cohortResponse.status,200);
    const cohortRaw=await cohortResponse.text(),cohort=JSON.parse(cohortRaw),cohort_ms=Math.round(performance.now()-cohortStart),cohort_turn_delay_ms=await cohortTurn;
    assert.equal(cohort.coverage.saved_total,selected.length);assert.equal(cohort.coverage.current_analysis,admitted.length);
    assert.deepEqual(cohort.opening_population,{scope:'legal_standard_start_main_line',legal_replay:selected.length,excluded_no_custom_start:0,known_side:selected.length,stored_eco:0,grouped:0,known_result:selected.length});
    assert.equal(cohort.coverage.known_result,selected.length);assert.equal(cohort.coverage.measured_player_accuracy,measuredSelected.length);
    assert.equal(cohort.coverage.unverified_analysis,selected.filter(x=>x.analyzed!==false).length-admitted.length);
    assert.equal(cohort.coverage.evaluated_actor_moves,admitted.reduce((sum,x)=>sum+Object.values(x.quality).reduce((a,b)=>a+b,0),0));
    assert.equal(cohort.avg_accuracy,measuredSelected.length?round(mean(measuredSelected.map(x=>x.personal))):null);
    assert.equal(cohort.score_pct_known_results,selected.length?100:null);
    for(const p of phases){const values=admitted.flatMap(x=>x.phaseAccuracy[p]===undefined?[]:[x.phaseAccuracy[p]]);assert.deepEqual(cohort.phase_accuracy[p],{samples:values.length,accuracy:values.length?round(mean(values)):null});}
    const otherHeaders={Cookie:SESSION_COOKIE_NAME+'='+createSession(2)};
    const other=await route.request('/',{headers:otherHeaders});
    const otherData=await other.json();
    assert.equal(otherData.games_total,1);assert.equal(otherData.games_analyzed,1);
    assert.equal(otherData.move_quality.counts.excellent,2);
    assert.equal(otherData.rating_trajectory_counts.rapid,0);
    let benchmark=null;
    if(benchmarkSamples>0){
      // The cold signed/legacy/read-order controls remain distinct; warm
      // repeated samples must not be combined with a cold-first measurement.
      for(let warmup=0;warmup<5;warmup++)await insights();
      const samples=[],turnDelay=[],rss=[];
      for(let i=0;i<benchmarkSamples;i++){
        const at=times.length;await insights();
        samples.push(times[at]);turnDelay.push(insightStall[at]);
        rss.push(process.memoryUsage().rss);
      }
      const percentile=(values,p)=>[...values].sort((a,b)=>a-b)[Math.ceil(p*values.length)-1];
      benchmark={samples:benchmarkSamples,warmups:5,scope:'in-process authenticated Hono read; no TCP or production load',
        route_p50_ms:percentile(samples,.5),route_p95_ms:percentile(samples,.95),route_p99_ms:percentile(samples,.99),route_max_ms:Math.max(...samples),
        event_loop_turn_p50_ms:percentile(turnDelay,.5),event_loop_turn_p95_ms:percentile(turnDelay,.95),
        sampled_rss_peak_bytes:Math.max(...rss),process_peak_rss_kib:process.resourceUsage().maxRSS,
        response_bytes:insightBytes,owner_isolation:'PASS',lifetime_numeric_oracle:'PASS',
        rating_trajectory_points_at_most:320,all_rating_counts_exact:true};
    }
    console.log(JSON.stringify({order,insights_ms:times.slice(0,3),insights_turn_delay_ms:insightStall.slice(0,3),
      library_ms:library,library_turn_delay_ms:stall,insights_bytes:insightBytes,library_bytes:libraryBytes,
      cohort_ms,cohort_turn_delay_ms,cohort_bytes:Buffer.byteLength(cohortRaw),cohort_oracle:'PASS',
      max_rss_kib:process.resourceUsage().maxRSS,oracle:'PASS',owner_isolation:'PASS',
      ...(benchmark?{benchmark}:{})}));
  } finally {db.close();}
  process.exit(0);
}

const nonneutral=process.argv.includes('--nonneutral');
const benchOnly=process.argv.includes('--bench-only');
const sampleArg=process.argv.find(arg=>arg.startsWith('--bench-samples='));
const benchmarkSamples=sampleArg===undefined?0:Number(sampleArg.slice('--bench-samples='.length));
assert(Number.isSafeInteger(benchmarkSamples)&&benchmarkSamples>=0&&benchmarkSamples<=200);
assert(!benchOnly||benchmarkSamples>0,'--bench-only requires --bench-samples=1..200');
const count = Number(process.argv[2] ?? 30);
assert(Number.isSafeInteger(count) && count >= 1 && count <= 12000, 'game count must be 1..12000');
const populationArg=process.argv.find(arg=>arg.startsWith('--saved-total='));
const savedTotal=populationArg?Number(populationArg.split('=')[1]):count;
const templated=process.argv.includes('--mixed-lengths');
assert(Number.isSafeInteger(savedTotal)&&savedTotal>=count&&savedTotal<=20000);
assert((savedTotal===count&&!templated)||benchOnly,'mixed populations are benchmark-only');
const maxPlies=Number(process.argv[3]??40);
assert(Number.isSafeInteger(maxPlies)&&maxPlies>=1&&maxPlies<=200);
const scratch = mkdtempSync(join(tmpdir(), 'patzer-insights-evidence-budget-'));
Object.assign(process.env, { DB_PATH: join(scratch, 'test.db'), SESSION_SECRET: secret, ENGINE_BACKEND: 'local', OIDC_ISSUER: '', OIDC_CLIENT_ID: '' });
let db;
try {
  ({ db } = await import('../server/src/db.ts'));
  const { saveFixtureAnalysis,fixtureAnalysis } = await import('../server/test/fixtures/admittedAnalysis.ts');
  const {loadAnalysisGameSource,persistAnalysisIfFresh}=await import('../server/src/chess/analysisSource.ts');
  const {SCORING_VERSION}=await import('../server/src/chess/classifier.ts');
  const {materializePersonalSummaryBatch}=await import('../server/src/chess/personalAnalysisSummary.ts');
  db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(1,'synthetic','unused','user')").run();
  db.prepare("INSERT INTO profiles(user_id,display_name) VALUES(1,'Synthetic')").run();
  db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(2,'other-synthetic','unused','user')").run();
  db.prepare("INSERT INTO profiles(user_id,display_name) VALUES(2,'Other synthetic')").run();
  const insert = db.prepare("INSERT INTO games(id,user_id,source,pgn,result,user_color,end_time) VALUES(?,?,'imported',?,'win',?,?)");
  const rating=db.prepare("INSERT INTO rating_history(game_id,user_id,time_class,rating_before,rating_after,rd_before,rd_after,created_at) VALUES(?,1,'rapid',1000,?,100,100,?)");
  let seed = 3789532;
  let plies = 0;
  const oracle=[];
  const templates=new Map();
  const sizes={};
  const scoredIds=[];
  db.transaction(() => {
    for (let i = 1; i <= savedTotal; i++) {
      const analyzed=Math.floor(i*count/savedTotal)>Math.floor((i-1)*count/savedTotal);
      const color=i%7===0?null:i%(templated?3:2)===0?'black':'white';
      // Reuse bounded legal trajectories at 40/80/150 plies, with both
      // sides and unknown actors. Every scored row still passes production
      // source CAS, payload validation and signed summary materialization.
      const key=templated?String(Math.floor((i-1)/4)%24)+':'+color:String(i);
      let template=templates.get(key);
      if(!template){
      const board = new Chess();
      // Independent reference: directly count each actor's legal choices
      // before playing. All synthetic scores are neutral, so non-book,
      // non-forced choices have 100 accuracy and excellent quality.
      const book=[],best={};
      for (let j = 0; j < (templated?[40,80,150][Math.floor((i-1)/4)%3]:maxPlies) && !board.isGameOver(); j++) {
        const moves=board.moves({verbose:true});
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        const played=moves[seed%moves.length];
        board.move(played);
        if(board.isGameOver()){board.undo();break;}
        if(j===0&&i%3===0)book.push(j+1);
        if(nonneutral&&moves.length>1&&j%5===0)best[j+1]=moves.find(m=>m.lan!==played.lan).san;
      }
      const n=board.history().length;
      const values=[-540,-320,-140,-65,0,30,90,180,340,610,65,15];
      const scores=Array.from({length:n+1},(_,j)=>nonneutral?values[(i*7+j*5+Math.floor(j/4))%values.length]:0);
      const part=(from_ply,to_ply)=>({from_ply,to_ply,accuracy_white:0,accuracy_black:0,acpl_white:0,acpl_black:0});
      const split=nonneutral&&n>=32?{opening:part(1,12),middlegame:part(13,28),endgame:part(29,n)}:null;
      const options={book,best,scores,...(split?{phases:split}:{})};
      const pgn=board.pgn();
      template={pgn,expected:independentGame(board,color,scores,book,split,best),result:fixtureAnalysis(pgn,options),n};
      if(templated)templates.set(key,template);
      }
      const time=new Date(1700000000000+i*1000).toISOString();
      insert.run(i,1,template.pgn,color,time);
      oracle.push({owner:1,id:i,color,time,analyzed,...template.expected});
      if(analyzed){
        assert(persistAnalysisIfFresh(db,i,template.result,loadAnalysisGameSource(db,i),SCORING_VERSION));
        plies+=template.result.moves.length;scoredIds.push(i);
        sizes[template.n]=(sizes[template.n]??0)+1;
      }
      for(let j=0;j<3;j++){
        const k=(i-1)*3+j;
        rating.run(i,k===0?500:k===1?2700:1000+k%200,new Date(1700000000000+k*1000).toISOString());
      }
    }
    insert.run(savedTotal+1,2,'1. e4 e5 2. Nf3 Nc6 *','white','2023-11-14T22:13:20.000Z');
    saveFixtureAnalysis(db,savedTotal+1);
  })();
  writeFileSync(join(scratch,'oracle.json'),JSON.stringify(oracle));
  const fresh=(corrupt=0,order='insights-first',key='original',samples=0)=>JSON.parse(execFileSync(process.execPath,
    ['--import','tsx',fileURLToPath(import.meta.url),'--read',join(scratch,'test.db'),String(oracle.length),String(corrupt),order,key,String(samples)],
    {encoding:'utf8',timeout:900_000}).trim().split('\n').at(-1));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM analysis_personal_summaries').get().n,count+1);
  if(benchOnly){
    console.log(JSON.stringify({phase:'seeded',saved:savedTotal,analyzed:count,plies,length_counts:sizes,templates:templates.size,fixture_peak_rss_kib:process.resourceUsage().maxRSS}));
    const observed=fresh(0,'insights-first','original',benchmarkSamples);
    // A real source edit invalidates the signed personal summary, and the
    // independently recomputed lifetime totals must drop exactly that game.
    const target=scoredIds.at(-1);
    const game= db.prepare('SELECT pgn FROM games WHERE user_id=1 AND id=?').get(target);
    assert(game && game.pgn!=='1. e4 e5 *');
    db.prepare("UPDATE games SET pgn='1. e4 e5 *' WHERE user_id=1 AND id=?").run(target);
    const afterSourceEdit=fresh(target);
    // A replacement score for a different real legal trajectory must replace,
    // not add to, the old totals. Keep the same account and stable game ID.
    const replacement=new Chess();replacement.loadPgn('1. e4 e5 2. Nf3 Nc6 *');
    const scores=[0,180,0,-180,0],options={scores,best:{1:'d4',3:'Bc4'}};
    db.prepare('UPDATE games SET pgn=? WHERE id=?').run(replacement.pgn(),target);
    saveFixtureAnalysis(db,target,options);
    const at=oracle.findIndex(x=>x.id===target);
    oracle[at]={...oracle[at],...independentGame(replacement,oracle[at].color,scores,[],null,options.best)};
    writeFileSync(join(scratch,'oracle.json'),JSON.stringify(oracle));
    const afterRescore=fresh();
    // Delete a scored row other than the first/last/extreme rating rows.
    const deleted=scoredIds[Math.floor(scoredIds.length/2)];
    let afterDelete=null;
    if(templated&&count>=4&&deleted!==target&&deleted>1){
      db.prepare('DELETE FROM games WHERE id=?').run(deleted);
      oracle.splice(oracle.findIndex(x=>x.id===deleted),1);
      writeFileSync(join(scratch,'oracle.json'),JSON.stringify(oracle));
      afterDelete=fresh();
    }
    console.log(JSON.stringify({status:'PASS',games:savedTotal,analyzed:count,plies,max_plies:templated?150:maxPlies,nonneutral,length_counts:sizes,templates:templates.size,
      observed,source_edit_invalidated_summary:afterSourceEdit.oracle==='PASS',
      source_edit_owner_isolation:afterSourceEdit.owner_isolation,rescore_oracle:afterRescore.oracle,deletion_oracle:afterDelete?.oracle??'not_run',
      rating_counts_and_series_oracle:'PASS',
      scope:'disposable synthetic scores, legal full-move PGNs, no engine/provider calls or SLA'}));
  }else{
  const signed_restart=fresh();
  const signed_library_first_restart=fresh(0,'library-first');
  const rotated_restart=nonneutral?fresh(0,'library-first','rotated'):null;
  db.prepare('DELETE FROM analysis_personal_summaries').run();
  const legacy_restart=fresh();
  const legacy_library_first_restart=fresh(0,'library-first');
  const start=performance.now();
  let after=0,written=0;
  for (;;) {
    const batch=materializePersonalSummaryBatch(db,after,100);
    written+=batch.written;after=batch.last_id;
    if(!batch.has_more)break;
  }
  assert.equal(written,count+1);
  const backfill_ms=Math.round(performance.now()-start);
  const backfilled_restart=fresh();
  // Forge the numerical content and signature on the newest row, so the
  // independently cold library page must re-admit the exact source.
  const saved=db.prepare('SELECT * FROM analysis_personal_summaries WHERE game_id=?').get(count);
  const forged=JSON.parse(saved.summary_json);forged.library.accuracy_white=1;forged.quality.excellent=999999;
  db.prepare("UPDATE analysis_personal_summaries SET summary_json=?,signature=? WHERE game_id=?").run(JSON.stringify(forged),'0'.repeat(64),count);
  const tampered_summary_restart=fresh(0,'library-first');
  db.prepare("UPDATE analysis_personal_summaries SET summary_json=?,signature=? WHERE game_id=?").run(saved.summary_json,saved.signature,count);
  // Restore exact bytes across an evidence-write ABA; old HMAC must not
  // authorize the new epoch. The independent totals must remain unchanged.
  const before=db.prepare('SELECT moves_json FROM analyses WHERE game_id=?').get(count).moves_json;
  db.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=?").run(count);
  db.prepare("UPDATE analyses SET moves_json=? WHERE game_id=?").run(before,count);
  const aba_restart=fresh(0,'library-first');
  db.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=?").run(count);
  const corrupt_evidence_restart=fresh(count,'library-first');
  console.log(JSON.stringify({games:count,plies,max_plies:maxPlies,nonneutral,signed_restart,legacy_restart,rotated_restart,
    signed_library_first_restart,legacy_library_first_restart,backfill_ms,backfilled_restart,tampered_summary_restart,aba_restart,corrupt_evidence_restart,corruption_control:'PASS'},null,2));
  }
} finally { db?.close(); rmSync(scratch, { recursive: true, force: true }); }
