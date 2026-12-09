// Fixed, locally authored holdout. Direct UCI driver shares no engine adapter
// parser, classifier or candidate extraction code. No provider or user data.
// Run: PATZER_TEST_STOCKFISH=/absolute/bin/stockfish node --import tsx scripts/marathon-history-holdout.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { Chess } from 'chess.js';
const binary=process.env.PATZER_TEST_STOCKFISH;
assert(binary&&isAbsolute(binary),'explicit local binary required');
const sha=createHash('sha256').update(readFileSync(binary)).digest('hex');
const scratch=mkdtempSync(join(tmpdir(),'patzer-history-holdout-'));
Object.assign(process.env,{DB_PATH:join(scratch,'test.db'),SESSION_SECRET:'synthetic-history-holdout',ENGINE_BACKEND:'local',STOCKFISH_PATH:binary});
delete process.env.STOCKFISH_EVAL_FILE;delete process.env.STOCKFISH_EVAL_FILE_SMALL;
const cases=[
  {name:'threefold knight shuffle',start:new Chess().fen(),moves:['g1f3','g8f6','f3g1','f6g8','g1f3','g8f6','f3g1','f6g8'],played:'e2e4'},
  {name:'black-first custom',start:'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 3',moves:['b8c6','g1f3'],played:'g8f6'},
  {name:'underpromotion',start:'4k3/P7/8/8/8/8/8/4K3 w - - 0 1',moves:[],played:'a7a8r'},
  {name:'fifty-move boundary',start:'4k3/8/8/8/8/8/R7/4K3 w - - 99 50',moves:[],played:'a2a3'},
  {name:'castling',start:'r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 9',moves:['e8g8'],played:'e1c1'},
];
cases.push(
  {name:'en passant',start:'4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 41',moves:[],played:'e5d6'},
  {name:'missed mate threat',start:new Chess().fen(),moves:['f2f3','e7e5','g2g4'],played:'d7d6'},
  {name:'mixed Ruy Lopez trajectory',start:new Chess().fen(),moves:['e2e4','e7e5','g1f3','b8c6','f1b5','a7a6','b5a4','g8f6','e1g1','f8e7','f1e1','b7b5','a4b3','d7d6','c2c3','e8g8','h2h3','c6b8','d2d4','b8d7','c3c4'],played:'c7c6'},
);
cases.push(
  {name:'white mate-in-one tactical root',start:new Chess().fen(),moves:['e2e4','e7e5','d1h5','b8c6','f1c4','g8f6'],played:'h5f3',expectedMate:'h5f7'},
  {name:'black custom-start queen capture',start:'3rk3/3Q4/8/8/8/8/8/4K3 b - - 0 80',moves:[],played:'d8d7'},
);
const depths=[8,12];
async function direct(command,depth,nodeLimit) {
  const child=spawn(binary,[],{stdio:['pipe','pipe','pipe']});
  child.stderr.resume();
  const lines=createInterface({input:child.stdout});
  const iterator=lines[Symbol.asyncIterator]();
  const exited=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
  let failure;
  child.on('error',error=>{failure=error;lines.close();});
  const timer=setTimeout(()=>child.kill('SIGKILL'),15000);
  const send=s=>child.stdin.write(s+'\n');
  const until=async predicate=>{
    for(;;){const next=await iterator.next();assert(!next.done,'UCI exited early');if(predicate(next.value))return next.value;}
  };
  try{
    send('uci');await until(l=>l==='uciok');
    send('setoption name Threads value 1');send('setoption name Hash value 16');
    send('setoption name Skill Level value 20');send('setoption name MultiPV value 3');
    send('ucinewgame');send('isready');await until(l=>l==='readyok');
    send(command);send(nodeLimit?'go nodes '+nodeLimit:'go depth '+depth);
    const ranks=new Map();
    const best=await until(l=>{
      const m=l.match(/^info depth (\d+) .*?multipv (\d+) score (cp|mate) (-?\d+)(.*?) pv (\S+)/);
      if(m&&!/lowerbound|upperbound/.test(m[5])){
        const entry={depth:Number(m[1]),kind:m[3],score:Number(m[4]),move:m[6],nodes:Number(l.match(/\bnodes (\d+)/)?.[1]),seldepth:Number(l.match(/\bseldepth (\d+)/)?.[1]??0)};
        const old=ranks.get(Number(m[2]));
        if(!old||entry.depth>old.depth||entry.depth===old.depth&&entry.seldepth>=old.seldepth)ranks.set(Number(m[2]),entry);
      }
      return l.startsWith('bestmove ');
    });
    send('quit');const exit=await exited;assert.equal(exit.code,0);if(failure)throw failure;
    const top=ranks.get(1);assert(top);if(!nodeLimit)assert.equal(top.depth,depth);
    assert.equal(top.move,best.split(' ')[1]);assert(top.nodes>0);
    const candidates=[];
    for(let rank=1;rank<=3;rank++){
      const v=ranks.get(rank);
      if(!v||v.depth!==top.depth||candidates.some(c=>c.move===v.move))break;
      const {nodes,seldepth,...candidate}=v;candidates.push(candidate);
    }
    return {nodes:top.nodes,candidates};
  }finally{clearTimeout(timer);lines.close();if(child.exitCode===null){child.kill('SIGKILL');await exited;}}
}
let db;
try{
  ({db}=await import('../server/src/db.ts'));
  const {StockfishEngine}=await import('../server/src/chess/stockfish.ts');
  const {checkedSearchHistory}=await import('../server/src/chess/searchHistory.ts');
  async function wrapped(board,start,moves,depth,nodeLimit){
    const engine=new StockfishEngine(binary);
    try {
      await engine.start();await engine.setOption('Threads',1);await engine.setOption('Hash',16);
      await engine.setOption('Skill Level',20);await engine.newGame();
      const value=await engine.evaluateMulti(board.fen(),depth,3,{startFen:start,moves},nodeLimit);
      assert.equal(value.history_sha256,createHash('sha256').update(JSON.stringify(['patzer-uci-history-v1',start,moves])).digest('hex'));
      assert.equal(value.local_identity.binary_sha256,sha);
      assert.deepEqual(value.search_limit,nodeLimit?{kind:'nodes',value:nodeLimit}:{kind:'depth',value:depth});
      return {nodes:value.rank_one_nodes,candidates:value.candidates.map(c=>({depth:value.depth,kind:c.mate===null?'cp':'mate',score:c.mate??c.cp,move:c.pv[0]}))};
    }finally{await engine.quit();}
  }
  const results=[];
  for(const c of cases) {
    const root=new Chess(c.start);const start=root.fen();for(const m of c.moves)assert.equal(root.move(m).lan,m);
    const child=new Chess(root.fen());assert.equal(child.move(c.played).lan,c.played);
    const cmd=moves=>'position fen '+start+(moves.length?' moves '+moves.join(' '):'');
    assert.throws(()=>checkedSearchHistory(root.fen(),{startFen:start,moves:[...c.moves,'a1a1']}));
    assert.throws(()=>checkedSearchHistory(root.fen(),{startFen:start+'\nquit',moves:c.moves}));
    assert.throws(()=>checkedSearchHistory(root.fen(),{startFen:start,moves:Array(2049).fill('g1f3')}));
    for(const [depth,nodeLimit] of [...depths.map(d=>[d,undefined]),[64,30000]]){
      const history=await direct(cmd(c.moves),depth,nodeLimit);
      const fenOnly=await direct('position fen '+root.fen(),depth,nodeLimit);
      const after=await direct(cmd([...c.moves,c.played]),depth,nodeLimit);
      if(c.expectedMate)assert.deepEqual({kind:history.candidates[0].kind,score:history.candidates[0].score,move:history.candidates[0].move},{kind:'mate',score:1,move:c.expectedMate},'independently specified mating candidate');

      assert.deepEqual(await wrapped(root,start,c.moves,depth,nodeLimit),history,c.name+' root');
      assert.deepEqual(await wrapped(child,start,[...c.moves,c.played],depth,nodeLimit),after,c.name+' child');
      for(const [board,{candidates:ranks}] of [[root,history],[root,fenOnly],[child,after]]){
        const legal=new Set(board.moves({verbose:true}).map(m=>m.lan));if(!nodeLimit)assert.equal(ranks.length,Math.min(3,legal.size));else assert(ranks.length>=1&&ranks.length<=Math.min(3,legal.size));
        assert.equal(new Set(ranks.map(r=>r.move)).size,ranks.length);assert(ranks.every(r=>legal.has(r.move)&&(nodeLimit||r.depth===depth)));
      }
      const result={name:c.name,limit:nodeLimit?{nodes:nodeLimit}:{depth},actor:root.turn(),claimable:root.isThreefoldRepetition()||root.isDrawByFiftyMoves(),played:c.played,history,fen_only:fenOnly,child:after};
      results.push(result);console.log(JSON.stringify(result));
    }
  }
  console.log(JSON.stringify({status:'PASS',binary_sha256:sha,threads:1,hash_mib:16,multipv:3,depths,node_limit:30000,cases:cases.length,root_child_comparisons:results.length*2,
    history_fen_top_differences:results.filter(x=>JSON.stringify(x.history.candidates[0])!==JSON.stringify(x.fen_only.candidates[0])).length}));
}finally{db?.close();rmSync(scratch,{recursive:true,force:true});}
