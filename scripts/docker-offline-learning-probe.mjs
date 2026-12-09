// Bounded, ordinary completed REST requests in an isolated AMD64 image.
// A neutral PGN import is followed by explicit fixture identity metadata;
// never infer the owner's color from a name. No provider or model network.
import assert from 'node:assert/strict';
import {Chess} from 'chess.js';
import Database from 'better-sqlite3';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {performance} from 'node:perf_hooks';
assert.equal(process.env.DB_PATH,'/app/data/offline.db');
assert.equal(process.env.ENGINE_BACKEND,'local');
assert.equal(process.env.UPDATE_CHECK,'0');
assert.equal(process.env.CHESSCOM_SYNC_MINUTES,'0');
assert(process.getuid()>0,'fixture must run as non-root');
assert(['x64','arm64'].includes(process.env.PATZER_EXPECTED_ARCH));
assert.equal(process.arch,process.env.PATZER_EXPECTED_ARCH);
const today=new Date().toISOString().slice(0,10);
const base='http://127.0.0.1:8800';
const username='offline-'+randomUUID().slice(0,8);
const headers={'Content-Type':'application/json','X-Requested-With':'patzer'};
let cookie;
const call=async(path,method='GET',body)=>{
  const t=performance.now();
  const r=await fetch(base+path,{method,headers:{...headers,...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(60000)});
  const raw=await r.text();
  let value;try{value=JSON.parse(raw);}catch{value=raw;}
  return {status:r.status,value,headers:r.headers,ms:Math.round(performance.now()-t)};
};
let ready=false;
for(let i=0;i<60;i++){try{const r=await call('/api/health');if(r.status===200&&r.value.ok){ready=true;break;}}catch{}await delay(250);}
assert(ready);
const setup=await call('/api/setup/init','POST',{username,password:'synthetic-offline-password',display_name:'Offline fixture',language:'en'});
assert.equal(setup.status,200);
cookie=setup.headers.getSetCookie().find(s=>s.startsWith('chess_session=')).split(';')[0];
const me=(await call('/api/auth/me')).value.user;assert(me?.id);
assert.deepEqual((await call('/api/coach/status')).value,{configured:false,deterministic_saved:true});
const pgn='[Event "Synthetic offline journey"]\n[White "Fixture White"]\n[Black "Fixture Black"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1';
const imported=await call('/api/games/import/pgn','POST',{pgn});
assert.equal(imported.status,200);assert.equal(imported.value.imported,1);
const replayImport=await call('/api/games/import/pgn','POST',{pgn});
assert.equal(replayImport.status,200);assert.equal(replayImport.value.duplicates,1);
const library=(await call('/api/games')).value;assert.equal(library.total,1);
const game=library.games[0],id=game.id;
const detail=await call('/api/games/'+id);assert.equal(detail.status,200);
assert.equal(detail.value.game.user_color,null);
assert.equal(detail.value.game.result,null);
const missingAnalysis=await call('/api/games/'+id+'/review','POST');
assert.equal(missingAnalysis.status,409);assert.equal(missingAnalysis.value.error,'analysis_required');
const neutralAnalysis=await call('/api/analyze','POST',{game_id:id,depth:8,force:false});
assert.equal(neutralAnalysis.status,200);
assert.equal(neutralAnalysis.value.analysis.engine_provenance.actual_backend,'local');
const neutralModel=await call('/api/games/'+id+'/review?mode=model','POST');
assert.equal(neutralModel.status,409);assert.equal(neutralModel.value.error,'player_color_unknown');
const neutralReport=await call('/api/games/'+id+'/review?mode=local','POST');
assert.equal(neutralReport.status,200);assert.match(neutralReport.value,/event: done/);
assert(!neutralReport.value.includes('event: error'));
const neutralSaved=await call('/api/games/'+id+'/review');
assert.equal(neutralSaved.status,200);
assert.equal(neutralSaved.value.review.perspective,'neutral');
assert.equal(neutralSaved.value.review.generation_mode,'local');
assert(neutralSaved.value.review.source_integrity);
assert(neutralSaved.value.review.key_moments.every(m=>m.by_user===null));
assert.deepEqual(neutralSaved.value.review.phases,{opening:null,middlegame:null,endgame:null});
assert.match(neutralSaved.value.review.summary,/White:/);assert.match(neutralSaved.value.review.summary,/Black:/);
const neutralDetail=await call('/api/games/'+id);
assert.equal(neutralDetail.value.game.user_color,null);
assert.equal(neutralDetail.value.game.result,null);
const db=new Database(process.env.DB_PATH);
try{
  // Synthetic known-color case only: current PGN import intentionally leaves
  // identity/result unknown. Explicit fixture metadata is not a product UI.
  assert.equal(db.prepare("UPDATE games SET user_color='white',result='loss' WHERE id=? AND user_id=? AND source='imported'").run(id,me.id).changes,1);
  const previousNeutral=await call('/api/games/'+id+'/review');
  assert.equal(previousNeutral.status,200);assert.equal(previousNeutral.value.review,null);
  const analysis=await call('/api/analyze','POST',{game_id:id,depth:8,force:false});
  if(analysis.status!==200){console.log(JSON.stringify({stage:'analysis',status:analysis.status,code:analysis.value?.error}));throw Error('actual analysis failed');}
  const a=analysis.value.analysis;
  assert.equal(a.engine_provenance.actual_backend,'local');
  assert.equal(a.score_perspective,'white');assert.equal(a.moves.length,4);
  const board=new Chess();
  for(const m of a.moves){
    assert.equal(m.fen_before,board.fen());
    assert.equal(board.move(m.san).san,m.san);assert.equal(m.fen_after,board.fen());
    assert(Number.isFinite(m.eval_before_cp)&&Number.isFinite(m.eval_after_cp));
  }
  assert(board.isCheckmate());
  const persisted=await call('/api/games/'+id);
  assert.equal(persisted.value.analysis_status,'valid');
  assert.equal(persisted.value.analysis.score_perspective,'white');
  const source={source_revision:a.source_revision,analysis_generation:a.analysis_generation,analysis_epoch:a.analysis_epoch};
  for(const val of Object.values(source))assert(Number.isSafeInteger(val));
  const moves=a.moves.map(m=>({ply:m.ply,san:m.san,classification:m.classification,before:m.eval_before_cp,after:m.eval_after_cp}));
  console.log(JSON.stringify({stage:'real-analysis',status:'PASS',plies:4,ms:analysis.ms,engine:a.engine_provenance.local.uci_name,source,whitePerspective:true,legalReplay:true,moves}));
  const unavailable=await call('/api/games/'+id+'/review?mode=model','POST');
  assert.equal(unavailable.status,409);assert.equal(unavailable.value.error,'model_unavailable');
  const explain=await call('/api/coach/saved-explain','POST',{game_id:id,ply:3,owner_id:me.id,...source});
  assert.equal(explain.status,200);assert.match(explain.headers.get('content-type'),/text\/event-stream/);assert.match(explain.value,/event: done/);
  assert(!explain.value.includes('event: error'));
  const report=await call('/api/games/'+id+'/review?mode=local','POST');
  if(report.status!==200){console.log(JSON.stringify({stage:'report',status:report.status,code:report.value?.error}));throw Error('local report failed');}
  assert.match(report.value,/event: done/);assert(!report.value.includes('event: error'));
  const saved=await call('/api/games/'+id+'/review');
  assert.equal(saved.status,200);assert.equal(saved.value.review.generation_mode,'local');
  assert(saved.value.review.source_integrity);
  const selected=await call('/api/train/next?game_id='+id+'&ply=3&today='+today);
  assert.equal(selected.status,200);
  const p=selected.value.puzzle;
  if(!p){console.log(JSON.stringify({stage:'practice',target_status:selected.value.target_status,move:moves[2]}));throw Error('expected eligible personal puzzle absent');}
  const replay=new Chess(p.fen);
  for(const u of p.line)assert(replay.move({from:u.slice(0,2),to:u.slice(2,4),promotion:u[4]}));
  const command={game_id:id,ply:p.ply,owner_id:me.id,operation_id:randomUUID(),solved:true,played_line:p.line,
    source_revision:p.source_revision,analysis_generation:p.analysis_generation,analysis_epoch:p.analysis_epoch,
    evidence_digest:p.evidence_digest,today,...(p.study_day?{study_day:p.study_day,study_offer:p.study_offer}:{})};
  const attempt=await call('/api/train/attempt','POST',command);assert.equal(attempt.status,200);
  assert.equal(attempt.value.verification,'canonical_line');assert.equal(attempt.value.counted,true);
  const repeat=await call('/api/train/attempt','POST',command);assert.equal(repeat.status,200);assert.deepEqual(repeat.value,attempt.value);
  assert.equal(db.prepare('SELECT count(*) n FROM personal_practice_events WHERE user_id=? AND game_id=?').get(me.id,id).n,1);
  const insights=await call('/api/insights');assert.equal(insights.status,200);assert.equal(insights.value.games_analyzed,1);
  assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
  console.log(JSON.stringify({status:'PASS',scope:'offline REST with synthetic owner metadata, not full browser/independent certification',neutralImport:true,neutralLocalReport:true,neutralModelDenied:true,neutralReportInvalidated:true,duplicateImport:true,actualAnalysis:true,modelUnavailable:true,deterministicExplain:true,localReport:true,canonicalPractice:true,exactReceiptReplay:true,insightsAnalyzed:1,analysisMs:analysis.ms,reportMs:report.ms,explainMs:explain.ms,dbIntegrity:true}));
}finally{db.close();}
