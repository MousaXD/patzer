import { beforeAll,afterAll,describe,it,expect } from 'vitest';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveFixtureAnalysis } from './fixtures/admittedAnalysis.js';

const scratch=mkdtempSync(join(tmpdir(),'patzer-cohort-'));
process.env.DB_PATH=join(scratch,'test.db');
const {db}=await import('../src/db.js');
const route=(await import('../src/routes/insightsV2.js')).default;
const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
const {lifetimeInsights}=await import('../src/routes/insightsV2.js');
const {cohortInsights,parseCohort}=await import('../src/chess/insightsCohort.js');
let cookie:string,otherCookie:string;
beforeAll(()=>{
  db.exec("INSERT INTO users(id,username,password_hash,role) VALUES(1,'owner','x','user'),(2,'other','x','user'); INSERT INTO profiles(user_id,display_name) VALUES(1,'Owner'),(2,'Other');");
  cookie=SESSION_COOKIE_NAME+'='+encodeURIComponent(createSession(1));
  otherCookie=SESSION_COOKIE_NAME+'='+encodeURIComponent(createSession(2));
  const insert=db.prepare(`INSERT INTO games(id,user_id,source,pgn,white,black,result,end_time,user_color,time_class,eco,start_fen,opponent_user_id)
    VALUES(?,?,?,'1. e4 e5 *',?,?,?,?,?,?,?, ?,?)`);
  const add=(id:number,owner:number,source:string,result:string|null,date:string|null,color:string|null='white',custom:string|null=null,opponent:number|null=null,eco='C20',speed:string|null='rapid')=>
    insert.run(id,owner,source,color==='black'?'sAmE':'Me',color==='black'?'Me':'Same',result,date,color,speed,eco,custom,opponent);
  add(1,1,'chesscom','win','2026-01-01 00:00:00');
  add(2,1,'chesscom','draw','2026-01-01T23:59:59Z','black');
  add(3,1,'chesscom','unknown','2026-01-01T12:00:00Z',null);
  add(4,1,'lichess','loss','2026-01-01T12:00:00Z');
  add(5,1,'chesscom','loss','2026-01-02T04:00:00+04:00');
  add(6,1,'chesscom',null,'2025-12-31T23:00:00-01:00','white','rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  add(7,1,'pvp','loss','2026-01-01T12:00:00Z','white',null,2,'C20',null);
  add(8,1,'imported','win',null,'white',null,null,'X00','other');
  add(9,2,'chesscom','win','2026-01-01T12:00:00Z');
  add(10,1,'chesscom',null,'2026-01-01T10:00:00Z');
  add(11,1,'chesscom','win','not-a-date');
  for(const id of [1,3,4,9])saveFixtureAnalysis(db,id);
  saveFixtureAnalysis(db,2,{book:[1,2]});
  db.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=4").run();
});
afterAll(()=>{db.close();rmSync(scratch,{recursive:true,force:true});});

const get=async(query:string,session=cookie)=>{
  const response=await route.request('/cohort?'+query,{headers:{Cookie:session}});
  expect(response.status).toBe(200);return await response.json();
};

describe('exact saved-game cohort coverage',()=>{
  it('uses one UTC and provider-qualified selection for all counts and measured averages',async()=>{
    const result=await get('source=chesscom&time_class=rapid&eco=C20&opponent=SAME&from_utc=2026-01-01&until_utc=2026-01-02');
    expect(result).toMatchObject({scope:'owner_game_cohort',filters:{source:'chesscom',opponent:'same'},truncated:false,
      coverage:{saved_total:4,no_recorded_custom_start:3,known_result:2,unknown_result:1,wins:1,draws:1,losses:0,player_color_known:3,eco_recognized:3,identified_opponent:3,stored_analysis:2,current_analysis:2,measured_player_accuracy:1,unverified_analysis:0,missing_analysis:1,evaluated_actor_moves:2},
      score_pct_known_results:75,avg_accuracy:100});
    const side=await get('source=chesscom&opponent=same&player_color=black');
    expect(side).toMatchObject({coverage:{saved_total:1,known_result:1,draws:1,current_analysis:1,measured_player_accuracy:0},score_pct_known_results:50,avg_accuracy:null});
    expect(await get('source=lichess&opponent=same')).toMatchObject({coverage:{saved_total:1,current_analysis:0,unverified_analysis:1,losses:1},avg_accuracy:null,score_pct_known_results:0});
    expect(await get('source=chesscom&opponent=same&from_utc=2026-01-01&until_utc=2026-01-02',otherCookie)).toMatchObject({coverage:{saved_total:1,wins:1,current_analysis:1},score_pct_known_results:100});
  });
  it('reconciles lifetime counts, distinguishes unknown actors and outcomes, and never mixes provider and local identity',async()=>{
    const life=lifetimeInsights(1),full=cohortInsights(1,{});
    expect(full.coverage).toEqual(life.coverage);
    expect(full).toMatchObject({coverage:{saved_total:10,no_recorded_custom_start:9,known_result:7,unknown_result:2,player_color_known:8,eco_recognized:8,identified_opponent:7,stored_analysis:4,current_analysis:3,measured_player_accuracy:1,unverified_analysis:1,missing_analysis:5},avg_accuracy:100});
    expect(full.score_pct_known_results).toBe(life.score_pct_known_results);
    expect(full.avg_accuracy).toBe(life.avg_accuracy);
    expect(await get('source=pvp&opponent_user_id=2&time_class=other')).toMatchObject({coverage:{saved_total:1,identified_opponent:1,losses:1},score_pct_known_results:0});
    expect(await get('source=imported')).toMatchObject({coverage:{saved_total:1,identified_opponent:0,eco_recognized:0}});
    expect(await get('source=lichess&player_color=black')).toMatchObject({coverage:{saved_total:0,known_result:0,measured_player_accuracy:0},score_pct_known_results:null,avg_accuracy:null,phase_accuracy:{opening:{samples:0,accuracy:null},middlegame:{samples:0,accuracy:null},endgame:{samples:0,accuracy:null}}});
  });
  it('rejects invalid filters and never widens the caller selection',async()=>{
    for(const q of ['owner_id=2','source=chesscom&source=lichess','source=bogus','opponent=same','source=imported&opponent=same','source=lichess&opponent_user_id=2','source=pvp&opponent_user_id=0','from_utc=2026-02-30','from_utc=2026-01-02&until_utc=2026-01-02','from_utc=2026-01-02T00%3A00%3A00Z','eco=X00','player_color=unknown','time_class=unsupported']){
      expect(parseCohort(new URLSearchParams(q))).toBeNull();
      expect((await route.request('/cohort?'+q,{headers:{Cookie:cookie}})).status,q).toBe(400);
    }
    expect((await route.request('/cohort')).status).toBe(401);
  });
});
