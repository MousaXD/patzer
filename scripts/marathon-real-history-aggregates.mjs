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
const depth=Number(process.argv[2]??8);
assert([8,12].includes(depth));
assert.equal(createHash('sha256').update(readFileSync(stockfish)).digest('hex'),
  '4c22bce76bb3b08b20d761e5c268b802df2d52bdbbd98494d558e880bd6beceb');
const corpus=[
  {
    name:'Morphy consultation game, Paris 1858', plies:33,
    source:'https://chessmotion.com/explore/famous-chess-games/opera-game-1858',
    pgn:'1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0',
    anchors:[[31,'Qb8+'],[33,'Rd8#']], mate:true,
    labels:[
      [15,'Nc3','positive','Löwenthal: preferred to the immediate material gain'],
      [19,'Nxb5','positive','Löwenthal: praises the combination starting at move ten'],
      [31,'Qb8+','positive','Löwenthal: artistic queen sacrifice completing the combination'],
    ],
    labelSource:'https://www.chessage.com/books/morphys-games-of-chess/morphy-vs-duke-of-brunswick-and-count-isouard',
  },
  {
    name:'Reti–Tartakower, Vienna 1910', plies:19,
    source:'https://chesshistory.com/winter/extra/retitartakower.html',
    // The contemporary published score ends with 10.Bg5+ and resignation.
    // Do not include the illustrative mate continuation as played moves.
    pgn:'1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Nf6 5. Qd3 e5 6. dxe5 Qa5+ 7. Bd2 Qxe5 8. O-O-O Nxe4 9. Qd8+ Kxd8 10. Bg5+ 1-0',
    anchors:[[17,'Qd8+'],[19,'Bg5+']], mate:false,
    labels:[
      [10,'e5','negative','Edward Lasker: unsound loss of development tempi'],
      [15,'O-O-O','positive','Edward Lasker: prepares the mating combination'],
      [16,'Nxe4','negative','Zeitnot: permits mate in three','https://zeitnot-chess.com/en/musee/reti-tartakower-1910'],
    ],
    labelSource:'https://classicchess.com/annotated/edward-lasker-chess-strategy-1921/reti-richard-vs-tartakower-saviely-1910-2/',
  },
  {
    name:'Capablanca–Tartakower, New York 1924', plies:103,
    source:'https://historicchessgames.com/games/new-york-1924-capablanca-tartakower-89/',
    annotation:'https://en.chessbase.com/post/new-york-1924-round-6-lasker-and-lasker-play-remarkable-draw',
    pgn:'1. d4 e6 2. Nf3 f5 3. c4 Nf6 4. Bg5 Be7 5. Nc3 O-O 6. e3 b6 7. Bd3 Bb7 8. O-O Qe8 9. Qe2 Ne4 10. Bxe7 Nxc3 11. bxc3 Qxe7 12. a4 Bxf3 13. Qxf3 Nc6 14. Rfb1 Rae8 15. Qh3 Rf6 16. f4 Na5 17. Qf3 d6 18. Re1 Qd7 19. e4 fxe4 20. Qxe4 g6 21. g3 Kf8 22. Kg2 Rf7 23. h4 d5 24. cxd5 exd5 25. Qxe8+ Qxe8 26. Rxe8+ Kxe8 27. h5 Rf6 28. hxg6 hxg6 29. Rh1 Kf8 30. Rh7 Rc6 31. g4 Nc4 32. g5 Ne3+ 33. Kf3 Nf5 34. Bxf5 gxf5 35. Kg3 Rxc3+ 36. Kh4 Rf3 37. g6 Rxf4+ 38. Kg5 Re4 39. Kf6 Kg8 40. Rg7+ Kh8 41. Rxc7 Re8 42. Kxf5 Re4 43. Kf6 Rf4+ 44. Ke5 Rg4 45. g7+ Kg8 46. Rxa7 Rg1 47. Kxd5 Rc1 48. Kd6 Rc2 49. d5 Rc1 50. Rc7 Ra1 51. Kc6 Rxa4 52. d6 1-0',
    anchors:[[67,'Bxf5'],[69,'Kg3'],[103,'d6']], mate:false,
    labels:[
      [67,'Bxf5','positive','ChessBase: exclamation annotation'],
      [69,'Kg3','positive','ChessBase: exclamation annotation'],
    ],
    labelSource:'https://en.chessbase.com/post/new-york-1924-round-6-lasker-and-lasker-play-remarkable-draw',
  },
  {
    name:'Rotlewi–Rubinstein, Lodz 1907',plies:50,
    source:'https://classicchess.com/annotated/edward-lasker-chess-strategy-1921/rotlewi-georg-a-vs-rubinstein-akiba-19071226/',
    pgn:'1. d4 d5 2. Nf3 e6 3. e3 c5 4. c4 Nc6 5. Nc3 Nf6 6. dxc5 Bxc5 7. a3 a6 8. b4 Bd6 9. Bb2 O-O 10. Qd2 Qe7 11. Bd3 dxc4 12. Bxc4 b5 13. Bd3 Rd8 14. Qe2 Bb7 15. O-O Ne5 16. Nxe5 Bxe5 17. f4 Bc7 18. e4 Rac8 19. e5 Bb6+ 20. Kh1 Ng4 21. Be4 Qh4 22. g3 Rxc3 23. gxh4 Rd2 24. Qxd2 Bxe4+ 25. Qg2 Rh3 0-1',
    anchors:[[40,'Ng4'],[44,'Rxc3'],[46,'Rd2'],[50,'Rh3']],mate:false,
    labels:[
      [19,'Qd2','negative','Edward Lasker: premature attack on the queen pawn'],
      [21,'Bd3','negative','Edward Lasker: loses another tempo'],
      [30,'Ne5','positive','Edward Lasker: gains the opening initiative'],
      [33,'f4','negative','Edward Lasker: unsatisfactory weakening'],
      [40,'Ng4','positive','Edward Lasker: initiates the sacrifice combination'],
      [44,'Rxc3','positive','Zeitnot: rook sacrifice begins the decisive combination','https://zeitnot-chess.com/en/musee/rotlewi-rubinstein-1907'],
      [46,'Rd2','positive','Zeitnot: queen deflection by a second rook offer','https://zeitnot-chess.com/en/musee/rotlewi-rubinstein-1907'],
    ],
    labelSource:'https://classicchess.com/annotated/edward-lasker-chess-strategy-1921/rotlewi-georg-a-vs-rubinstein-akiba-19071226/',
  },
  {
    name:'Anderssen–Dufresne, Berlin 1852',plies:40,
    source:'https://zeitnot-chess.com/en/musee/anderssen-dufresne-1852',
    // The period score ends after 20...Nxe7, with mate announced.
    // Do not count the uncertain four-move continuation as played.
    pgn:'1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. b4 Bxb4 5. c3 Ba5 6. d4 exd4 7. O-O d3 8. Qb3 Qf6 9. e5 Qg6 10. Re1 Nge7 11. Ba3 b5 12. Qxb5 Rb8 13. Qa4 Bb6 14. Nbd2 Bb7 15. Ne4 Qf5 16. Bxd3 Qh5 17. Nf6+ gxf6 18. exf6 Rg8 19. Rad1 Qxf3 20. Rxe7+ Nxe7 1-0',
    anchors:[[33,'Nf6+'],[37,'Rad1'],[38,'Qxf3'],[39,'Rxe7+'],[40,'Nxe7']],mate:false,
    labels:[
      [22,'b5','negative','Published modern analysis prefers castling'],
      [33,'Nf6+','negative','Published modern analysis: loses much of the advantage'],
      [37,'Rad1','positive','Historical Steinitz praise; alternative Be4 rated higher'],
      [38,'Qxf3','negative','Allows the decisive combination'],
      [39,'Rxe7+','positive','Opens the file for the combination'],
      [40,'Nxe7','negative','Allows immediate forced mate'],
    ],
    labelSource:'https://www.chessage.com/famous-games/evergreen-game',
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
const assessments=[];
let db;
try {
  // Rule-level witness, independent of Stockfish and of the recorded
  // resignation. After 8...Nxe4, Qd8+ forces Kxd8; the double check Bg5+
  // has a mate in one against EVERY legal reply. Do not append these
  // counterfactual moves to the actual game corpus.
  const proof=new Chess();
  proof.loadPgn(corpus[1].pgn);
  for(let i=0;i<3;i++)proof.undo();
  assert.equal(proof.turn(),'w');
  proof.move('Qd8+');
  assert.deepEqual(proof.moves(),['Kxd8']);
  proof.move('Kxd8');proof.move('Bg5+');
  const defenses=proof.moves().map(reply=>{
    proof.move(reply);
    const mates=proof.moves().filter(san=>san.endsWith('#'));
    assert(mates.length>0);proof.undo();
    return {reply,mates};
  });
  assert(defenses.length>0);
  console.log(JSON.stringify({legal_mate_witness:{source:corpus[1].source,defenses}}));
  ({db}=await import('../server/src/db.ts'));
  const {analyzePgnFull}=await import('../server/src/routes/analyze.ts');
  const {SCORING_VERSION}=await import('../server/src/chess/classifier.ts');
  const {savedExplanation}=await import('../server/src/coach/savedExplanation.ts');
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
    const analysis=await analyzePgnFull(g.pgn,depth,{score:null,userColor:null,opponentRating:null,opponentRd:null});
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
    // Directional mapping declared before evaluating. Historical praise is
    // not equivalent to modern "brilliant"; positional criticism need not
    // cross today's centipawn thresholds. Preserve disagreements verbatim.
    for(const [ply,san,expectedDirection,note,url] of g.labels){
      const move=analysis.moves[ply-1];
      assert.equal(move.san,san);
      if(g.name.startsWith('Reti')&&ply===16){
        assert(['inaccuracy','mistake','blunder','miss'].includes(move.classification));
        assert.equal(move.mate_after,3);
        assert.equal(move.centipawn_loss,1000);
        console.log(JSON.stringify({contradiction:{depth,root:p.positions[ply-1],child:p.positions[ply],classification:move.classification}}));
      }
      const direction=['inaccuracy','mistake','blunder','miss'].includes(move.classification)?'negative':
        ['brilliant','great','best','excellent','good'].includes(move.classification)?'positive':'neutral';
      const item={game:g.name,ply,san,depth,expectedDirection,note,source:url??g.labelSource,
        actual:move.classification,direction,agreement:direction===expectedDirection,
        cp_before:move.eval_before_cp,cp_after:move.eval_after_cp,mate_before:move.mate_before,mate_after:move.mate_after,
        cp_loss:move.centipawn_loss,actor:history[ply-1].color,played_uci:move.uci,best_uci:move.best_move_uci,
        annotation_kind:g.name.startsWith('Anderssen')&&ply===37?'historical_praise_not_exclusive_best':'directional_interpretation'};
      if(!item.agreement || (g.name.startsWith('Reti')&&ply===16)){
        const explanation=savedExplanation(move,depth,null,'en');
        assert(explanation);
        item.coach=explanation.text;
        item.root=p.positions[ply-1];item.child=p.positions[ply];
        if(g.name.startsWith('Reti')&&ply===16&&move.best_move_uci===move.uci)assert(explanation.text.includes('evaluation disagrees'));
      }
      assessments.push(item);
      console.log(JSON.stringify({annotation_assessment:item}));
    }
    for(const owner of [1,2]){
      const id=i*2+owner;
      db.prepare("INSERT INTO games(id,user_id,source,pgn,result,user_color,end_time) VALUES(?,?,'imported',?,?,?,?)")
        .run(id,owner,g.pgn,(g.pgn.endsWith('0-1')?owner===2:owner===1)?'win':'loss',owner===1?'white':'black',new Date(1700000000000+i*1000).toISOString());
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
  console.log(JSON.stringify({status:'PASS',historical_games:corpus.length,played_plies:corpus.reduce((s,g)=>s+g.plies,0),owner_rows:rows.length,depth,score_source:'actual-local-stockfish',
    published_directional_labels:assessments.length,directional_agreements:assessments.filter(x=>x.agreement).length,
    label_quality:'published-annotations-implementer-selected-directional-mapping-not-blinded-expert-adjudication'}));
} finally {db?.close();rmSync(scratch,{recursive:true,force:true});}
