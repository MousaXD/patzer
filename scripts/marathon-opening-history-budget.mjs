// Deterministic mixed import / historical workload. Synthetic games and
// scores only. No external fetch, Stockfish or production DB. All expensive
// reads are serial; separate real reader processes exercise restart and
// cross-connection source/analysis invalidation.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {fork} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {Chess} from 'chess.js';
import {Hono} from 'hono';

const secret='synthetic-opening-history-v1',self=fileURLToPath(import.meta.url);
const filtered='source=chesscom&opponent=RIVAL&from_utc=2026-01-01&until_utc=2026-03-01&player_color=white';
const groups=rows=>{
  const map=new Map();
  for(const r of rows.filter(r=>r.legal&&r.color&&r.eco)){
    const key=r.eco+':'+r.color;
    let g=map.get(key);
    if(!g){g={eco:r.eco,color:r.color,played:0,wins:0,draws:0,losses:0,analyzed_games:0,accuracy_games:0};map.set(key,g);}
    g.played++;
    if(r.result==='win')g.wins++;if(r.result==='draw')g.draws++;if(r.result==='loss')g.losses++;
    if(r.admitted)g.analyzed_games++;
    if(r.measured)g.accuracy_games++;
  }
  return [...map.values()].sort((a,b)=>b.played-a.played||a.eco.localeCompare(b.eco)||a.color.localeCompare(b.color)).slice(0,10).map(g=>{
    const known=g.wins+g.draws+g.losses;
    return {...g,results_known:known,other_results:g.played-known,score_pct_known_results:known?Math.round(1000*(g.wins+g.draws/2)/known)/10:null,avg_accuracy:g.accuracy_games?100:null};
  });
};
function expected(rows){
  const legal=rows.filter(r=>r.legal),eligible=rows.filter(r=>!r.custom),known=legal.filter(r=>r.result);
  const measured=legal.filter(r=>r.measured),admitted=legal.filter(r=>r.admitted);
  return {population:{scope:'legal_standard_start_main_line',legal_replay:legal.length,excluded_no_custom_start:eligible.length-legal.length,known_side:legal.filter(r=>r.color).length,stored_eco:legal.filter(r=>r.eco).length,grouped:legal.filter(r=>r.eco&&r.color).length,known_result:known.length},
    root:{played:legal.length,wins:known.filter(r=>r.result==='win').length,draws:known.filter(r=>r.result==='draw').length,losses:known.filter(r=>r.result==='loss').length,results_known:known.length,other_results:legal.length-known.length,analyzed_games:admitted.length,accuracy_games:measured.length,unknown_side:legal.filter(r=>!r.color).length,avg_accuracy:measured.length?100:null},
    groups:groups(rows)};
}
function selection(rows){return rows.filter(r=>r.source==='chesscom'&&r.color==='white'&&r.time>='2026-01-01'&&r.time<'2026-03-01');}
const withoutNames=rows=>rows.map(({name,...r})=>r);
function checkLife(data,rows){
  const e=expected(rows);
  assert.deepEqual(data.opening_population,e.population);
  assert.deepEqual(withoutNames(data.opening_repertoire),e.groups);
  assert.equal(data.games_total,rows.length);
  assert.equal(data.games_eligible,rows.filter(r=>!r.custom).length);
}
function checkTree(data,rows){
  const e=expected(rows);
  assert.equal(data.total_games,e.root.played);
  let visited=0;
  const check=(node,pool,ply)=>{
    visited++;
    const counts=expected(pool).root;
    for(const [k,v] of Object.entries(counts))assert.equal(node[k],v,'tree ply '+ply+' '+node.san+' '+k);
    assert.equal(node.ply,ply);
    if(ply)assert.equal(node.fen,pool[0].prefix[ply-1].fen);
    const branches=new Map();
    for(const r of pool){const m=r.prefix[ply];if(!m)continue;
      if(!branches.has(m.san))branches.set(m.san,[]);branches.get(m.san).push(r);
    }
    const sorted=[...branches.entries()].sort((a,b)=>b[1].length-a[1].length||(a[0]<b[0]?-1:1));
    assert.equal(node.hidden_branches,Math.max(0,sorted.length-8));
    assert.deepEqual(node.children.map(c=>[c.san,c.played]),sorted.slice(0,8).map(([san,matching])=>[san,matching.length]));
    node.children.forEach((child,i)=>check(child,sorted[i][1],ply+1));
  };
  check(data.root,rows.filter(r=>r.legal),0);
  return visited;
}
function branchesAt(rows,sans){
  const pool=rows.filter(r=>r.legal&&sans.every((san,i)=>r.prefix[i]?.san===san));
  const branches=new Map();
  for(const r of pool){
    const m=r.prefix[sans.length];if(!m)continue;
    if(!branches.has(m.san))branches.set(m.san,[]);
    branches.get(m.san).push(r);
  }
  return {pool,sorted:[...branches].sort((a,b)=>b[1].length-a[1].length||(a[0]<b[0]?-1:1))};
}
function checkBranchPage(data,rows,sans,page){
  const {pool,sorted}=branchesAt(rows,sans),visible=sorted.slice(page*8,page*8+8);
  assert.equal(data.total_games,rows.filter(r=>r.legal).length);
  assert.deepEqual({...data.branch,snapshot:null},{moves:sans,page,page_size:8,total_branches:sorted.length,snapshot:null});
  assert.match(data.branch.snapshot,/^[a-f0-9]{64}$/);
  const compare=(node,matching,path,childCount)=>{
    for(const [k,v] of Object.entries(expected(matching).root))assert.equal(node[k],v,'branch '+path.join(' ')+' '+k);
    assert.equal(node.ply,path.length);assert.equal(node.san,path.at(-1)??'');
    if(path.length)assert.equal(node.fen,matching[0].prefix[path.length-1].fen);
    assert.equal(node.branch_count,childCount);
  };
  compare(data.root,pool,sans,sorted.length);
  assert.equal(data.root.hidden_branches,sorted.length-visible.length);
  assert.deepEqual(data.root.children.map(n=>n.san),visible.map(([san])=>san));
  for(const [i,node] of data.root.children.entries()){
    const [san,matching]=visible[i],path=[...sans,san],childCount=branchesAt(matching,path).sorted.length;
    compare(node,matching,path,childCount);
    assert.equal(node.hidden_branches,childCount);assert.deepEqual(node.children,[]);
  }
}
const branchUrl=(sans=[],page=0,snapshot=null,scope='')=>'/api/openings/tree?'+new URLSearchParams({
  view:'branch',...(sans.length?{moves:sans.join(' ')}:{}),...(page?{page:String(page)}:{}),...(snapshot?{snapshot}:{})
})+(scope?'&'+scope:'');
async function reader(){
  const dir=dirname(process.env.DB_PATH??'');
  assert(dir.startsWith(join(tmpdir(),'patzer-opening-history-')));
  const {db}=await import('../server/src/db.ts');
  const {createSession,SESSION_COOKIE_NAME}=await import('../server/src/auth/sessions.ts');
  const {grantRouteBoundary}=await import('../server/src/auth/middleware.ts');
  const {legacyMcpBoundary}=await import('../server/src/mcp/legacyPolicy.ts');
  const app=new Hono();app.use('*',grantRouteBoundary);app.use('*',legacyMcpBoundary);
  for(const [path,mod] of [['/api/insights/v2','insightsV2'],['/api/openings','openings'],['/api/mcp-read','mcpReads'],['/api/mcp-grants','mcpGrants']])
    app.route(path,(await import('../server/src/routes/'+mod+'.ts')).default);
  const headers={Cookie:SESSION_COOKIE_NAME+'='+createSession(1)};
  const other={Cookie:SESSION_COOKIE_NAME+'='+createSession(2)};
  const base='http://127.0.0.1:8800';
  const env={incoming:{socket:{remoteAddress:'127.0.0.1',remoteFamily:'IPv4'}}};
  const issued=await app.request(base+'/api/mcp-grants',{method:'POST',headers:{...headers,Host:'127.0.0.1:8800','X-Requested-With':'patzer','Content-Type':'application/json'},body:JSON.stringify({expires_in:3600,include_learning:true})},env);
  assert.equal(issued.status,201);const grant=await issued.json();
  const auth={Authorization:'Bearer '+grant.grant};
  const read=async(path,h=headers)=>{
    const start=performance.now(),turn=new Promise(resolve=>setImmediate(()=>resolve(Math.round(performance.now()-start))));
    const r=await app.request(base+path,{headers:{...h,Host:'127.0.0.1:8800','X-Requested-With':'patzer'}},env);
    assert.equal(r.status,200,path);const raw=await r.text(),data=JSON.parse(raw);
    return {data,ms:Math.round(performance.now()-start),event_loop_ms:await turn,bytes:Buffer.byteLength(raw)};
  };
  process.on('message',async msg=>{
    if(msg.type==='close'){db.close();process.exit(0);return;}
    try{
      const all=JSON.parse(readFileSync(join(dir,'oracle.json'),'utf8')),own=all.filter(r=>r.owner===1),others=all.filter(r=>r.owner===2),selected=selection(own);
      const before=db.prepare('SELECT total_changes() n').get().n;
      const obs={pid:process.pid};
      const measure=async(key,path,check,h)=>{const {data,...metrics}=await read(path,h);check(data);obs[key]=metrics;return data;};
      // Keep original first-read comparisons: the additional dedicated branch
      // reader measures a cold page without warming lifetime or recursive reads.
      if(msg.treeFirst)await measure('tree_cold','/api/openings/tree',d=>{obs.tree_nodes=checkTree(d,own);});
      if(!msg.branchOnly)await measure('life_first','/api/insights/v2',d=>checkLife(d,own));
      if(msg.full&&!msg.branchOnly)await measure('life_warm','/api/insights/v2',d=>checkLife(d,own));
      if(msg.crossPage){
        const {sans,page,snapshot}=msg.crossPage;
        const data=await measure('cross_worker_page',branchUrl(sans,page,snapshot),d=>checkBranchPage(d,own,sans,page));
        assert.equal(data.branch.snapshot,snapshot);
        assert.equal(db.prepare('SELECT total_changes() n').get().n,before);
        process.send({ok:true,...obs,snapshot,children:data.root.children.map(n=>n.san)});
        return;
      }
      const rootPage=await measure('branch_root',branchUrl(),d=>checkBranchPage(d,own,[],0));
      obs.branch_snapshot=rootPage.branch.snapshot;
      assert(obs.branch_root.bytes<16000);
      if(msg.priorSnapshot){
        const r=await app.request(base+branchUrl([],0,msg.priorSnapshot),{headers:{...headers,Host:'127.0.0.1:8800','X-Requested-With':'patzer'}},env);
        assert.equal(r.status,msg.stale?409:200);
        if(msg.stale)assert.deepEqual(await r.json(),{error:'opening_branch_changed'});
        else checkBranchPage(await r.json(),own,[],0);
      }
      if(msg.full||msg.branchOnly){
        await measure('branch_root_warm',branchUrl(),d=>checkBranchPage(d,own,[],0));
        const prefix=['e4','e5'],oracle=branchesAt(own,prefix);
        assert(oracle.sorted.length>8,'must exercise branches omitted by recursive top-eight view');
        const first=await measure('branch_deep',branchUrl(prefix),d=>checkBranchPage(d,own,prefix,0));
        obs.deep_snapshot=first.branch.snapshot;
        const discovered=first.root.children.map(n=>n.san);
        for(let page=1;page*8<oracle.sorted.length;page++){
          const part=await measure('branch_page_'+page,branchUrl(prefix,page,first.branch.snapshot),d=>checkBranchPage(d,own,prefix,page));
          discovered.push(...part.root.children.map(n=>n.san));
          assert(obs['branch_page_'+page].bytes<16000);
        }
        assert.deepEqual(discovered,oracle.sorted.map(([san])=>san));
        obs.discovered_continuations=discovered.length;
        // Traverse into a formerly hidden branch and check its own subtree.
        const rare=[...prefix,discovered.at(-1)];
        await measure('branch_rare',branchUrl(rare),d=>checkBranchPage(d,own,rare,0));
        await measure('branch_filtered',branchUrl([],0,null,filtered),d=>checkBranchPage(d,selected,[],0));
        await measure('branch_other_owner',branchUrl(),d=>checkBranchPage(d,others,[],0),other);
      }
      if(msg.full&&!msg.branchOnly){
        await measure('tree_first','/api/openings/tree',d=>{obs.tree_nodes=checkTree(d,own);});
        await measure('tree_warm','/api/openings/tree',d=>checkTree(d,own));
        const cohort=await measure('cohort','/api/insights/v2/cohort?'+filtered,d=>{
          assert.deepEqual(d.opening_population,expected(selected).population);assert.deepEqual(d.opening_repertoire,groups(selected));
        });
        await measure('filtered_tree','/api/openings/tree?'+filtered,d=>checkTree(d,selected));
        await measure('trainer','/api/openings/trainer/repertoire?moves=e4&'+filtered,d=>{
          for(const side of ['white','black']){
            const matches=selected.filter(r=>r.legal&&r.color===side&&r.first==='e4');
            assert.equal(d[side].exposure_games,matches.length);assert.equal(d[side].games,matches.filter(r=>r.admitted).length);
          }
        });
        await measure('mcp_cohort','/api/mcp-read/learning?cohort=1&'+filtered,d=>assert.deepEqual({...d,as_of_utc:null},{...cohort,as_of_utc:null}),auth);
        await measure('mcp_life','/api/mcp-read/learning',d=>{
          assert.deepEqual(d.insights.opening_population,expected(own).population);assert.deepEqual(d.insights.opening_repertoire,groups(own));
          assert(!JSON.stringify(d).includes('Synthetic private label'));
        },auth);
        await measure('other_owner','/api/openings/tree',d=>checkTree(d,others),other);
      }else if(!msg.treeFirst&&!msg.branchOnly)await measure('tree_first','/api/openings/tree',d=>{obs.tree_nodes=checkTree(d,own);});
      assert.equal(db.prepare('SELECT total_changes() n').get().n,before,'read must not write derived evidence or learning state');
      process.send({ok:true,...obs,max_rss_kib:process.resourceUsage().maxRSS,oracle:'PASS'});
    }catch(e){process.send({ok:false,error:e.stack??String(e)});}
  });
  process.send({ready:true});
}
if(process.argv[2]==='--reader'){await reader();}
else{
  const scratch=mkdtempSync(join(tmpdir(),'patzer-opening-history-'));
  Object.assign(process.env,{DB_PATH:join(scratch,'test.db'),SESSION_SECRET:secret,ENGINE_BACKEND:'local',HOST:'127.0.0.1',TRUST_PROXY:'false',PUBLIC_BASE_URL:'',PATZER_LOCAL_MCP_GRANTS:'true',CHESSCOM_SYNC_MINUTES:'0',UPDATE_CHECK:'0'});
  const children=new Set();let db;
  const save=rows=>writeFileSync(join(scratch,'oracle.json'),JSON.stringify(rows));
  const wait=(child)=>new Promise((resolve,reject)=>{
    const onMessage=m=>{clean();resolve(m);},onExit=(code,signal)=>{clean();reject(Error('reader exited '+code+' '+signal));};
    const timer=setTimeout(()=>{clean();reject(Error('reader IPC deadline exceeded'));},120000);
    const clean=()=>{clearTimeout(timer);child.off('message',onMessage);child.off('exit',onExit);};
    child.once('message',onMessage);child.once('exit',onExit);
  });
  const startReader=async()=>{const child=fork(self,['--reader'],{execArgv:['--import','tsx'],stdio:['ignore','inherit','inherit','ipc']});children.add(child);assert.equal((await wait(child)).ready,true);return child;};
  const measure=async(child,full=true,treeFirst=false,priorSnapshot=null,stale=false,branchOnly=false)=>{const result=wait(child);child.send({type:'read',full,treeFirst,priorSnapshot,stale,branchOnly});const r=await result;assert.equal(r.ok,true,r.error);return r;};
  const close=async child=>{const done=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('reader exit deadline exceeded')),10000);child.once('exit',(code,signal)=>{clearTimeout(timer);resolve({code,signal});});});child.send({type:'close'});const result=await done;children.delete(child);assert.deepEqual(result,{code:0,signal:null});};
  try{
    ({db}=await import('../server/src/db.ts'));
    const {importChessComHistory}=await import('../server/src/chess/chesscomHistory.ts');
    const {storeLichessGames}=await import('../server/src/chess/lichessImport.ts');
    const {materializeOpeningPrefixBatch}=await import('../server/src/chess/openingExposure.ts');
    const {saveFixtureAnalysis}=await import('../server/test/fixtures/admittedAnalysis.ts');
    db.exec("INSERT INTO users(id,username,password_hash,role) VALUES(1,'fixtureuser','unused','user'),(2,'otherfixture','unused','user'); INSERT INTO profiles(user_id,display_name,chesscom_username,lichess_username) VALUES(1,'Synthetic private label','fixtureuser','fixtureuser'),(2,'Other',NULL,NULL)");
    const oracle=[],chesscom=[],lichess=[],legacy=[];
    const startFen=new Chess().fen();
    let seed=925147,plies=0;
    const starts=[['e4','e5','C20'],['d4','d5','D00'],['e4','c5','B20'],['Nf3','d5','A06']];
    for(let i=1;i<=1020;i++){
      const owner=i<=1000?1:2,source=i<=400?'chesscom':i<=800?'lichess':'imported';
      const [first,second,eco]=starts[i%4],board=new Chess();
      board.move(first);board.move(second);
      // A small explicit short-opening control has no non-book choices;
      // the remainder are longer histories. Book claims never exceed 20.
      const target=i<=800&&i%80===1?12:64+(i%3)*16,choices=[true,true];
      for(let j=2;j<target&&!board.isGameOver();j++){
        const moves=board.moves();seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        board.move(moves[seed%moves.length]);if(board.isGameOver()){board.undo();break;}
        choices.push(moves.length>1);
      }
      const moves=board.history({verbose:true}),n=moves.length;plies+=n;
      let color=Math.floor(i/4)%2===0?'white':'black',result=['win','draw','loss'][i%3];
      const winner=result==='draw'?null:result==='win'?color:color==='white'?'black':'white';
      const marker=winner==='white'?'1-0':winner==='black'?'0-1':'1/2-1/2';
      const white=color==='white'?'fixtureuser':'rival',black=color==='black'?'fixtureuser':'rival';
      const time=new Date(Date.UTC(2026,Math.floor((i-1)%400/100),1)+(i%100)*3600000).toISOString();
      board.setHeader('Event','Synthetic private label '+i);board.setHeader('White',white);board.setHeader('Black',black);board.setHeader('ECO',eco);board.setHeader('Result',marker);
      const originalPgn=board.pgn(),external=source==='chesscom'?'https://www.chess.com/game/live/'+i:'fixture-'+i;
      const custom=source==='imported'&&owner===1&&i%20===1,hidden=source==='imported'&&owner===1&&i%20===2,invalid=source==='imported'&&owner===1&&i%10===0;
      const pgn=invalid?'1. e4 e5 2. e5 *':hidden?'[FEN "'+startFen+'"]\n'+originalPgn:originalPgn;
      if(source==='imported'&&i%7===0)color=null;if(source==='imported'&&i%9===0)result=null;
      const row={owner,source,external,color,result,time,eco,first,legal:!custom&&!hidden&&!invalid,custom,admitted:false,measured:false,plies:n,choices,prefix:moves.slice(0,20).map(m=>({san:m.san,fen:m.after}))};
      oracle.push(row);
      if(source==='chesscom'){
        const outcome=side=>result==='draw'?'agreed':winner===side?'win':'resigned';
        chesscom.push({url:external,pgn,time_control:'600',end_time:Date.parse(time)/1000,rated:true,time_class:'rapid',rules:'chess',white:{username:white,rating:1000,result:outcome('white')},black:{username:black,rating:1000,result:outcome('black')}});
      }else if(source==='lichess'){
        lichess.push({id:external,pgn:' '+pgn+' ',rated:true,variant:'standard',speed:'rapid',createdAt:Date.parse(time)-600000,lastMoveAt:Date.parse(time),status:result==='draw'?'draw':'resign',players:{white:{user:{name:white,id:white}},black:{user:{name:black,id:black}}},...(winner?{winner}:{}),clock:{initial:600,increment:0}});
      }else legacy.push({row,pgn,white,black});
    }
    const archives=[1,2,3,4].map(m=>'https://api.chess.com/pub/player/fixtureuser/games/2026/0'+m);
    const begin=performance.now();
    const history=await importChessComHistory(db,1,'fixtureuser',{archives:async()=>archives,month:async url=>chesscom.slice(archives.indexOf(url)*100,(archives.indexOf(url)+1)*100),delay:async()=>{}});
    assert.equal(history.imported,400);assert.equal(history.completed,4);
    for(let i=0;i<lichess.length;i+=100)assert.equal(storeLichessGames(1,'fixtureuser',lichess.slice(i,i+100)).imported,100);
    const import_ms=Math.round(performance.now()-begin);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM opening_source_prefixes').get().n,800);
    assert.equal(storeLichessGames(1,'fixtureuser',lichess.slice(0,5)).duplicates,5);
    const ins=db.prepare('INSERT INTO games(user_id,source,external_id,pgn,white,black,result,end_time,user_color,eco,time_class,start_fen) VALUES(?,?,?,?,?,?,?,?,?,?,\'rapid\',?)');
    db.transaction(()=>{for(const {row,pgn,white,black} of legacy)ins.run(row.owner,row.source,row.external,pgn,white,black,row.result,row.time,row.color,row.eco,row.custom?startFen:null);})();
    const lookup=db.prepare('SELECT id,user_color,result,eco FROM games WHERE user_id=? AND source=? AND external_id=?');
    for(const row of oracle){const found=lookup.get(row.owner,row.source,row.external);assert(found);assert.equal(found.user_color,row.color);assert.equal(found.result,row.result);assert.equal(found.eco,row.eco);row.id=found.id;}
    const analysisRows=oracle.filter(r=>r.owner===1&&r.legal&&r.color).filter((_,i)=>i%8===0).slice(0,120);
    for(const [i,row] of analysisRows.entries()){
      const book=i%10===0?Array.from({length:Math.min(20,row.plies)},(_,k)=>k+1):[];
      try{saveFixtureAnalysis(db,row.id,{book});}catch(e){throw Error('analysis fixture '+row.id+' plies '+row.plies+' book '+book.length,{cause:e});}
      row.admitted=true;row.measured=row.choices.some((choice,k)=>choice&&k>=book.length&&(k%2===0?'white':'black')===row.color);
    }
    save(oracle);
    const imported=await startReader(),imported_restart=await measure(imported);await close(imported);
    db.prepare('DELETE FROM opening_source_prefixes').run(); // disposable legacy control only
    const legacyReader=await startReader(),legacy_restart=await measure(legacyReader);
    let after=0,written=0,skipped=0,checked=0;const backfillStart=performance.now();
    for(;;){const b=materializeOpeningPrefixBatch(db,after,100);written+=b.written;checked+=b.checked;skipped+=b.skipped;after=b.last_id;if(!b.has_more)break;}
    const backfill_ms=Math.round(performance.now()-backfillStart);
    assert.equal(written,oracle.filter(r=>r.legal).length);
    const materializedBytes=db.prepare('SELECT SUM(length(prefix_json)+length(source_digest)+length(signature)) n FROM opening_source_prefixes').get().n;
    const signedReader=await startReader(),materialized_restart=await measure(signedReader,true,false,legacy_restart.branch_snapshot);
    const treeReader=await startReader(),tree_first_restart=await measure(treeReader,false,true,materialized_restart.branch_snapshot);await close(treeReader);
    const branchReader=await startReader(),branch_first_restart=await measure(branchReader,false,false,materialized_restart.branch_snapshot,false,true);await close(branchReader);
    // Two already-warm independent workers read separate pages at once.
    // The originating stamp is from the signed reader; the legacy reader
    // must accept it without sharing any process-local page state.
    const crossPage=async(child,page)=>{
      const result=wait(child);child.send({type:'read',crossPage:{sans:['e4','e5'],page,snapshot:materialized_restart.deep_snapshot}});
      const r=await result;assert.equal(r.ok,true,r.error);return r;
    };
    const concurrent_pages=await Promise.all([crossPage(legacyReader,1),crossPage(signedReader,2)]);
    assert.notEqual(concurrent_pages[0].pid,concurrent_pages[1].pid);
    assert.equal(concurrent_pages[0].snapshot,concurrent_pages[1].snapshot);
    const expectedBranches=branchesAt(oracle.filter(r=>r.owner===1),['e4','e5']).sorted.map(([san])=>san);
    assert.deepEqual(concurrent_pages.flatMap(r=>r.children),expectedBranches.slice(8,24));
    const stale=oracle.find(r=>r.owner===1&&r.legal&&!r.admitted&&r.source==='imported');
    const oldPgn=db.prepare('SELECT pgn FROM games WHERE id=?').get(stale.id).pgn;
    const oldProof=db.prepare('SELECT source_digest FROM opening_source_prefixes WHERE game_id=?').get(stale.id).source_digest;
    const analysis=analysisRows.find(r=>r.measured);
    db.prepare("UPDATE games SET pgn='1. e4 e5 2. e5 *' WHERE id=?").run(stale.id);stale.legal=false;
    db.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=?").run(analysis.id);analysis.admitted=false;analysis.measured=false;
    save(oracle);
    const changed_worker=await measure(legacyReader,false,false,legacy_restart.branch_snapshot,true),changed_signed_worker=await measure(signedReader,false,false,materialized_restart.branch_snapshot,true);
    db.prepare('UPDATE games SET pgn=? WHERE id=?').run(oldPgn,stale.id);stale.legal=true;
    saveFixtureAnalysis(db,analysis.id);analysis.admitted=true;analysis.measured=true;
    save(oracle);
    assert.equal(db.prepare('SELECT source_digest FROM opening_source_prefixes WHERE game_id=?').get(stale.id).source_digest,oldProof);
    const aba_worker=await measure(legacyReader,false,false,legacy_restart.branch_snapshot,true),aba_signed_worker=await measure(signedReader,false,false,changed_signed_worker.branch_snapshot,true);
    await close(legacyReader);await close(signedReader);
    const restart=await startReader(),aba_restart=await measure(restart,false,false,aba_signed_worker.branch_snapshot);await close(restart);
    console.log(JSON.stringify({status:'PASS',owner_games:1000,other_games:20,generated_plies:plies,analysis_rows:analysisRows.length,source_counts:{chesscom:400,lichess:400,legacy:200},import_ms,imported_prefixes:800,backfill:{checked,written,skipped,ms:backfill_ms,materialized_bytes:materializedBytes},database_bytes:statSync(db.name).size,expected:expected(oracle.filter(r=>r.owner===1)).population,imported_restart,legacy_restart,materialized_restart,tree_first_restart,branch_first_restart,concurrent_pages,changed_worker,changed_signed_worker,aba_worker,aba_signed_worker,aba_restart,oracle:'PASS',scope:'synthetic neutral scores and all legal main-line exposure; not production latency or independent audit acceptance'},null,2));
  }finally{
    for(const child of children){if(child.exitCode===null)child.kill();await new Promise(resolve=>{if(child.exitCode!==null||child.signalCode!==null)resolve();else child.once('exit',resolve);});}
    db?.close();rmSync(scratch,{recursive:true,force:true});
  }
}
