#!/usr/bin/env node
// Supplemental diagnostic: public historical move scores, actual local Stockfish
// evaluation, independent actor count and API/persistence cross-check.
// Selected by the implementer, not a blinded expert-labelled classifier corpus.
// No provider, private games, existing database, or synthetic engine scores.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Chess } from 'chess.js';

const stockfish=resolve(process.env.PATZER_TEST_STOCKFISH ?? 'bin/stockfish');
assert.equal(createHash('sha256').update(readFileSync(stockfish)).digest('hex'),
  '4c22bce76bb3b08b20d761e5c268b802df2d52bdbbd98494d558e880bd6beceb');
const corpus=[
  {
    name:'Morphy consultation game, Paris 1858', plies:33,
    source:'https://chessmotion.com/explore/famous-chess-games/opera-game-1858',
    pgn:'1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0',
    anchors:[[31,'Qb8+'],[33,'Rd8#']], mate:true,
  },
  {
    name:'Reti–Tartakower, Vienna 1910', plies:19,
    source:'https://chesshistory.com/winter/extra/retitartakower.html',
    // The contemporary published score ends with 10.Bg5+ and resignation.
    // Do not include the illustrative mate continuation as played moves.
    pgn:'1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Nf6 5. Qd3 e5 6. dxe5 Qa5+ 7. Bd2 Qxe5 8. O-O-O Nxe4 9. Qd8+ Kxd8 10. Bg5+ 1-0',
    anchors:[[17,'Qd8+'],[19,'Bg5+']], mate:false,
  },
  {
    name:'Capablanca–Tartakower, New York 1924', plies:103,
    source:'https://historicchessgames.com/games/new-york-1924-capablanca-tartakower-89/',
    annotation:'https://en.chessbase.com/post/new-york-1924-round-6-lasker-and-lasker-play-remarkable-draw',
    pgn:'1. d4 e6 2. Nf3 f5 3. c4 Nf6 4. Bg5 Be7 5. Nc3 O-O 6. e3 b6 7. Bd3 Bb7 8. O-O Qe8 9. Qe2 Ne4 10. Bxe7 Nxc3 11. bxc3 Qxe7 12. a4 Bxf3 13. Qxf3 Nc6 14. Rfb1 Rae8 15. Qh3 Rf6 16. f4 Na5 17. Qf3 d6 18. Re1 Qd7 19. e4 fxe4 20. Qxe4 g6 21. g3 Kf8 22. Kg2 Rf7 23. h4 d5 24. cxd5 exd5 25. Qxe8+ Qxe8 26. Rxe8+ Kxe8 27. h5 Rf6 28. hxg6 hxg6 29. Rh1 Kf8 30. Rh7 Rc6 31. g4 Nc4 32. g5 Ne3+ 33. Kf3 Nf5 34. Bxf5 gxf5 35. Kg3 Rxc3+ 36. Kh4 Rf3 37. g6 Rxf4+ 38. Kg5 Re4 39. Kf6 Kg8 40. Rg7+ Kh8 41. Rxc7 Re8 42. Kxf5 Re4 43. Kf6 Rf4+ 44. Ke5 Rg4 45. g7+ Kg8 46. Rxa7 Rg1 47. Kxd5 Rc1 48. Kd6 Rc2 49. d5 Rc1 50. Rc7 Ra1 51. Kc6 Rxa4 52. d6 1-0',
    anchors:[[67,'Bxf5'],[69,'Kg3'],[103,'d6']], mate:false,
  },
];

const scratch=mkdtempSync(join(tmpdir(),'patzer-real-history-'));
Object.assign(process.env,{DB_PATH:join(scratch,'scratch.db'),SESSION_SECRET:'public-history-diagnostic',
  ENGINE_BACKEND:'local',STOCKFISH_PATH:stockfish,STOCKFISH_THREADS:'1',STOCKFISH_HASH:'16',
  OIDC_ISSUER:'',OIDC_CLIENT_ID:''});
const keys=['brilliant','great','best','excellent','good','book','forced','inaccuracy','mistake','blunder','miss'];
const counts=()=>Object.fromEntries(keys.map(k=>[k,0]));
const expected={1:counts(),2:counts()};
const rows=[];
let db;
try {
  ({db}=await import('../server/src/db.ts'));
  const {analyzePgnFull}=await import('../server/src/routes/analyze.ts');
  const {SCORING_VERSION}=await import('../server/src/chess/classifier.ts');
  const {loadAnalysisGameSource,persistAnalysisIfFresh,loadAnalysisSnapshot,admitStoredAnalysis}=await import('../server/src/chess/analysisSource.ts');
  const {createSession,SESSION_COOKIE_NAME}=await import('../server/src/auth/sessions.ts');
  const insights=(await import('../server/src/routes/insightsV2.ts')).default;
  const games=(await import('../server/src/routes/games.ts')).default;
  for(const owner of [1,2]){
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(?,?,?,'user')").run(owner,'public-fixture-'+owner,'unused');
    db.prepare("INSERT INTO profiles(user_id,display_name) VALUES(?,?)").run(owner,'Public fixture '+owner);
  }
  for(const [i,g] of corpus.entries()){
    const replay=new Chess();
    replay.loadPgn(g.pgn);
    const history=replay.history({verbose:true});
    assert.equal(history.length,g.plies);
    assert.equal(replay.isCheckmate(),g.mate);
    const started=performance.now();
    const analysis=await analyzePgnFull(g.pgn,8,{score:null,userColor:null,opponentRating:null,opponentRd:null});
    assert.equal(analysis.moves.length,history.length);
    const p=analysis.engine_provenance;
    assert.equal(p?.actual_backend,'local');
    assert.equal(p?.position_mode,'uci_history');
    assert.equal(p?.local?.binary_sha256,createHash('sha256').update(readFileSync(stockfish)).digest('hex'));
    assert.equal(p?.positions.length,history.length+1);
    for(const [j,m] of analysis.moves.entries()){
      assert.equal(m.san,history[j].san);
      assert.equal(m.fen_before,history[j].before);
      assert.equal(m.fen_after,history[j].after);
      assert(keys.includes(m.classification));
      expected[history[j].color==='w'?1:2][m.classification]++;
    }
    const anchors=g.anchors.map(([ply,san])=>{
      const m=analysis.moves[ply-1];
      assert.equal(m.san,san);
      return {ply,san,label:m.classification,cp_loss:m.centipawn_loss,mate_before:m.mate_before,mate_after:m.mate_after};
    });
    for(const owner of [1,2]){
      const id=i*2+owner;
      db.prepare("INSERT INTO games(id,user_id,source,pgn,result,user_color,end_time) VALUES(?,?,'imported',?,?,?,?)")
        .run(id,owner,g.pgn,owner===1?'win':'loss',owner===1?'white':'black',new Date(1700000000000+i*1000).toISOString());
      assert(persistAnalysisIfFresh(db,id,analysis,loadAnalysisGameSource(db,id),SCORING_VERSION));
      const snapshot=loadAnalysisSnapshot(db,id,owner);
      assert.equal(admitStoredAnalysis(snapshot.game,snapshot.analysis).status,'valid');
      rows.push({id,owner,white:analysis.accuracy_white,black:analysis.accuracy_black});
    }
    console.log(JSON.stringify({game:g.name,plies:g.plies,ms:Math.round(performance.now()-started),source:g.source,annotation:g.annotation,anchors,accuracy:[analysis.accuracy_white,analysis.accuracy_black]}));
  }
  const verify=async(mode)=>{
    for(const owner of [1,2]){
      const headers={Cookie:SESSION_COOKIE_NAME+'='+createSession(owner)};
      const response=await insights.request('/',{headers});
      assert.equal(response.status,200);
      const data=await response.json();
      assert.equal(data.games_total,corpus.length);
      assert.equal(data.games_analyzed,corpus.length);
      assert.deepEqual(data.move_quality.counts,expected[owner]);
      const library=await games.request('/?limit=40',{headers});
      assert.equal(library.status,200);
      const lib=await library.json();
      assert.equal(lib.total,corpus.length);
      const own=rows.filter(r=>r.owner===owner);
      assert.deepEqual(lib.games.map(g=>g.id).sort((a,b)=>a-b),own.map(r=>r.id));
      for(const g of lib.games){
        const row=own.find(r=>r.id===g.id);
        assert.equal(g.analyzed,1);
        assert.equal(g.accuracy_white,row.white);
        assert.equal(g.accuracy_black,row.black);
      }
      console.log(JSON.stringify({mode,owner,quality:expected[owner],games:lib.total,actor_isolation:'PASS'}));
    }
  };
  await verify('canonical');
  // A distinct score corpus is supplemental to the fresh-process synthetic
  // signed/unsigned/rotated-key corruption matrix, not a replacement for it.
  console.log(JSON.stringify({status:'PASS',historical_games:corpus.length,played_plies:corpus.reduce((s,g)=>s+g.plies,0),owner_rows:rows.length,depth:8,score_source:'actual-local-stockfish',label_quality:'not-independently-adjudicated'}));
} finally {db?.close();rmSync(scratch,{recursive:true,force:true});}
