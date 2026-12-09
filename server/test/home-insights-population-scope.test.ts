import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Chess} from 'chess.js';
import {saveFixtureAnalysis} from './fixtures/admittedAnalysis.js';

const scratch=mkdtempSync(join(tmpdir(),'patzer-home-insights-scope-'));
process.env.DB_PATH=join(scratch,'test.db');
const {db}=await import('../src/db.js');
const stats=(await import('../src/routes/stats.js')).default;
const insights=(await import('../src/routes/insightsV2.js')).default;
const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
let cookie:string;
beforeAll(()=>{
  db.exec("INSERT INTO users(id,username,password_hash,role) VALUES(1,'scope-owner','x','user'),(2,'scope-other','x','user'); INSERT INTO profiles(user_id,display_name) VALUES(1,'Scope Owner'),(2,'Other')");
  cookie=SESSION_COOKIE_NAME+'='+encodeURIComponent(createSession(1));
  const normal='1. e4 e5 *',start=new Chess().fen();
  const custom=`[SetUp "1"]\n[FEN "${start}"]\n\n1. e4 e5 *`;
  const add=db.prepare("INSERT INTO games(id,user_id,source,pgn,start_fen,user_color,result,eco) VALUES (?,?,'imported',?,?,'white',?,'C20')");
  add.run(1,1,normal,null,'win');
  // Recorded custom start is excluded from Insights' standard-start cohort,
  // even when it coincides with the ordinary chess starting position.
  add.run(2,1,custom,start,'loss');
  add.run(3,2,normal,null,'win');
  saveFixtureAnalysis(db,1);
  saveFixtureAnalysis(db,2);
  saveFixtureAnalysis(db,3);
});
afterAll(()=>{db.close();rmSync(scratch,{recursive:true,force:true});});

describe('PZ-034 Home versus Insights population contract',()=>{
  it('labels all-start Home evidence explicitly and preserves standard-start Insights denominators',async()=>{
    const home=await stats.request('/me',{headers:{Cookie:cookie}});
    const standard=await insights.request('/',{headers:{Cookie:cookie}});
    expect(home.status).toBe(200);
    expect(standard.status).toBe(200);
    expect(await home.json()).toMatchObject({saved_total:2,results_known:2,wins:1,losses:1,
      accuracy_games:2,avg_accuracy:100,
      measurement_scope:{saved:'all_saved_games',known_results:'all_saved_known_outcomes_including_custom_starts',
        accuracy:'current_admitted_player_side_all_saved_starts'}});
    expect(await standard.json()).toMatchObject({games_total:2,games_eligible:1,games_analyzed:1,
      coverage:{saved_total:2,no_recorded_custom_start:1,known_result:1,current_analysis:1,measured_player_accuracy:1},
      score_pct_known_results:100,avg_accuracy:100,
      opening_population:{legal_replay:1},opening_repertoire:[{eco:'C20',color:'white',played:1,results_known:1,accuracy_games:1}]});
  });
});
