import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { Chess } from 'chess.js';
import Database from 'better-sqlite3';
import { SCORING_VERSION } from '../src/chess/classifier.js';
import { recalculateAnalysisFromMoves } from '../src/chess/accuracyBackfill.js';
import { analysisSourceHash, loadAnalysisGameSource } from '../src/chess/analysisSource.js';
import type { AnalyzedMove } from '../src/types.js';

const scratch = mkdtempSync(join(tmpdir(), 'patzer-mcp-grants-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.HOST = '127.0.0.1';
process.env.TRUST_PROXY = 'false';
process.env.PUBLIC_BASE_URL = '';
process.env.PATZER_LOCAL_MCP_GRANTS = 'true';
let db: typeof import('../src/db.js')['db'];
let sessions: typeof import('../src/auth/sessions.js');
let app: Hono;
let ownerCookie: string;
let otherCookie: string;
let effects = 0;
const base = 'http://127.0.0.1:8800';
const local = { incoming: { socket: { remoteAddress: '127.0.0.1', remoteFamily: 'IPv4' } } };

async function req(path: string, method = 'GET', headers: Record<string, string> = {}, body?: unknown, env: unknown = local) {
  return app.request(base + path, {
    method,
    headers: { Host: '127.0.0.1:8800', 'X-Requested-With': 'patzer', ...headers,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, env);
}

type Grant = { id: number; grant: string; owner_id: number; expires_at: string; scope: 'cached_game_reads' | 'local_analysis' };
async function issue(cookie = ownerCookie): Promise<Grant> {
  const response = await req('/api/mcp-grants', 'POST', { Cookie: cookie }, { expires_in: 3600 });
  expect(response.status).toBe(201);
  expect(response.headers.get('cache-control')).toBe('no-store');
  return await response.json() as Grant;
}
const bearer = (grant: Grant) => ({ Authorization: 'Bearer ' + grant.grant });

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  sessions = await import('../src/auth/sessions.js');
  const { grantRouteBoundary, requireAdmin, requireAuth } = await import('../src/auth/middleware.js');
  const grantRoutes = (await import('../src/routes/mcpGrants.js')).default;
  const games = (await import('../src/routes/games.js')).default;
  const reviews = (await import('../src/routes/review.js')).default;
  app = new Hono();
  app.use('*', grantRouteBoundary);
  app.use('*', (await import('../src/mcp/legacyPolicy.js')).legacyMcpBoundary);
  app.route('/api/mcp-grants', grantRoutes);
  app.route('/api/games', games);
  app.route('/api/games', reviews);
  app.route('/api/mcp-read', (await import('../src/routes/mcpReads.js')).default);
  app.route('/api/insights/v2',(await import('../src/routes/insightsV2.js')).default);
  app.route('/api/openings',(await import('../src/routes/openings.js')).default);
  app.route('/api/train',(await import('../src/routes/train.js')).default);
  // Negative controls for routes that otherwise bypass requireAuth or use
  // admin-cookie authentication. Any execution is a test failure.
  app.post('/api/analyze', requireAuth, async (c) => { effects++; return c.json({ ok: true, owner: c.get('user').id, body: await c.req.json() }); });
  app.post('/api/analyze/position', requireAuth, (c) => { effects++; return c.json({ ok: true, owner: c.get('user').id }); });
  app.post('/api/auth/logout', (c) => { effects++; return c.json({ ok: true }); });
  app.get('/api/admin/test', requireAdmin, (c) => { effects++; return c.json({ ok: true }); });
  app.get('/ws/play', (c) => { effects++; return c.json({ ok: true }); });

  db.prepare("INSERT INTO users (id,username,password_hash,role) VALUES (1,'owner','x','admin'),(2,'other','x','user')").run();
  db.prepare("INSERT INTO profiles (user_id,display_name) VALUES (1,'Owner'),(2,'Other')").run();
  db.prepare(`INSERT INTO games (id,user_id,source,pgn,white,black,result,user_color)
    VALUES (11,1,'imported','1. e4 e5 1-0','Owner','Opponent','win','white'),
           (22,2,'imported','1. d4 d5 1-0','Other','Opponent','win','white')`).run();
  ownerCookie = sessions.SESSION_COOKIE_NAME + '=' + sessions.createSession(1);
  otherCookie = sessions.SESSION_COOKIE_NAME + '=' + sessions.createSession(2);
});

describe('explicit learning aggregates',()=>{
  it('exposes only counted first-failure totals with learning consent and REST parity',async()=>{
    const {saveFixtureAnalysis}=await import('./fixtures/admittedAnalysis.js');
    const {randomUUID}=await import('node:crypto');
    const insert=db.prepare("INSERT INTO games(id,user_id,source,pgn,result,user_color) VALUES(?,?,'imported','1. d4 d5 2. e3 *','loss','white')");
    const ids=[171,172,173,174,175];
    for(const id of ids){
      insert.run(id,id===175?2:1);
      saveFixtureAnalysis(db,id,{scores:[0,0,0,-700],best:{3:'c4'},pv:{3:['c4','e5','dxe5']}});
    }
    const ordinary=await issue(),grant=await (await req('/api/mcp-grants','POST',{Cookie:ownerCookie},{include_learning:true})).json() as Grant;
    try{
      const before=await req('/api/mcp-read/learning','GET',bearer(grant));
      expect(before.status).toBe(200);
      const totals=(await before.json() as any).personal_practice.practice_events.first_failures as Record<string,number>;
      for(const [id,kind] of [[171,'move'],[172,'hint'],[173,'reveal'],[174,undefined],[175,'hint']] as const){
        const owner=id===175?2:1,cookie=owner===1?ownerCookie:otherCookie;
        const offer=await req('/api/train/next?game_id='+id+'&ply=3','GET',{Cookie:cookie});
        const {puzzle}=await offer.json() as {puzzle:Record<string,unknown>};
        const {game_id,ply,source_revision,analysis_generation,analysis_epoch,evidence_digest,study_day,study_offer}=puzzle;
        const body={owner_id:owner,game_id,ply,source_revision,analysis_generation,analysis_epoch,evidence_digest,study_day,study_offer,
          operation_id:randomUUID(),solved:false,attempted_uci:kind==='move'?'g1f3':undefined,
          first_failure:kind?{kind,step:2,prefix:['c2c4','e7e5']}:undefined};
        const res=await req('/api/train/attempt','POST',{Cookie:cookie},body);
        expect(res.status).toBe(200);expect(await res.json()).toMatchObject({counted:true,done:false});
        expect(await (await req('/api/train/attempt','POST',{Cookie:cookie},{...body,operation_id:randomUUID()})).json()).toMatchObject({counted:false});
      }
      const expected=Object.fromEntries(['move','hint','reveal','unknown'].map(k=>[k,totals[k]!+1]));
      const snapshot=db.prepare('SELECT * FROM personal_practice_events ORDER BY id').all();
      const rest=await req('/api/train/stats','GET',{Cookie:ownerCookie});
      expect(rest.status).toBe(200);expect(await rest.json()).toMatchObject({practice_events:{first_failures:expected}});
      const insights=await req('/api/insights/v2','GET',{Cookie:ownerCookie});
      expect(insights.status).toBe(200);const lifetime=await insights.json() as {retention:{activity:unknown}};expect(lifetime).toMatchObject({retention:{personal:{first_failures:expected}}});
      const result=await req('/api/mcp-read/learning','GET',bearer(grant));expect(result.status).toBe(200);
      const data=await result.json() as {retention:{activity:{days:{personal:number}[]}}};
      expect(data).toMatchObject({retention:{personal:{first_failures:expected},activity:lifetime.retention.activity},personal_practice:{practice_events:{first_failures:expected}}});
      expect(data.retention.activity.days.some((day:{personal:number})=>day.personal>=4)).toBe(true);
      expect(JSON.stringify(data)).not.toContain('g1f3');
      expect(JSON.stringify(data)).not.toContain('first_failure_json');
      expect(JSON.stringify(data)).not.toContain('attempted_uci');
      expect((await req('/api/mcp-read/learning','GET',bearer(ordinary))).status).toBe(401);
      expect((await req('/api/train/stats','GET',bearer(grant))).status).toBe(403);
      expect(db.prepare('SELECT * FROM personal_practice_events ORDER BY id').all()).toEqual(snapshot);
    }finally{
      db.prepare('DELETE FROM games WHERE id IN (171,172,173,174,175)').run();
      for(const g of [ordinary,grant])await req('/api/mcp-grants/'+g.id,'DELETE',{Cookie:ownerCookie});
    }
  });
  it('reconciles legal opening exposure, stored ECO grouping and admitted accuracy across authenticated REST and MCP',async()=>{
    const {saveFixtureAnalysis}=await import('./fixtures/admittedAnalysis.js');
    const fen=new Chess().fen();
    const insert=db.prepare(`INSERT INTO games(id,user_id,source,pgn,eco,user_color,result,start_fen) VALUES(?,?,'imported',?,?,?,?,?)`);
    const add=(id:number,pgn:string,side:string|null='white',result:string|null='win',eco='C20',start:string|null=null,owner=1)=>insert.run(id,owner,pgn,eco,side,result,start);
    add(101,'1. e4 e5 *');add(102,'1. e4 e5 *','white','draw');
    add(103,'1. e4 {Example [FEN "not a header"]} e5 *','white',null);
    add(104,'1. e4 e5 2. e5 *');add(105,'*');
    add(106,`[SetUp "1"]\n[FEN "${fen}"]\n\n1. e4 *`);
    add(107,`[Event "Fixture"] [ fen "${fen}" ]\n\n1. e4 *`);
    add(108,'1. e4 *','white','win','C20',fen);
    add(109,'1. d4 d5 *',null,'loss');add(110,'1. d4 d5 *','white','win','X00');
    add(111,'1. e4 *');db.prepare("UPDATE games SET pgn=CAST(? AS TEXT) WHERE id=111").run(Buffer.from([0x31,0x2e,0x20,0x65,0x34,0x20,0x7b,0xff,0x7d,0x20,0x2a]));
    add(112,'1. e4 e5 *','black','loss');add(113,'1. e4 {'+'x'.repeat(256000)+'} *');
    add(114,'1. e4 *','white','win','C20',null,2);
    saveFixtureAnalysis(db,101);saveFixtureAnalysis(db,106);saveFixtureAnalysis(db,112);
    db.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=112").run();
    const grant=await (await req('/api/mcp-grants','POST',{Cookie:ownerCookie},{include_learning:true})).json() as Grant;
    const writer=new Database(db.name);
    const browser={Cookie:ownerCookie};
    const read=async(path:string,headers:Record<string,string>=browser)=>{const res=await req(path,'GET',headers);expect(res.status).toBe(200);return await res.json();};
    try{
      const before=db.prepare('SELECT id,source_revision,pgn FROM games ORDER BY id').all();
      const life=await read('/api/insights/v2') as {opening_repertoire:Record<string,unknown>[]};
      const population={scope:'legal_standard_start_main_line',legal_replay:7,excluded_no_custom_start:6,known_side:6,stored_eco:5,grouped:4,known_result:6};
      expect(life).toMatchObject({games_total:14,games_eligible:13,opening_population:population,opening_repertoire:[
        {eco:'C20',color:'white',played:3,wins:1,draws:1,losses:0,results_known:2,other_results:1,score_pct_known_results:75,analyzed_games:1,accuracy_games:1,avg_accuracy:100},
        {eco:'C20',color:'black',played:1,wins:0,losses:1,analyzed_games:0,accuracy_games:0,avg_accuracy:null}
      ]});
      expect(await read('/api/openings/tree')).toMatchObject({total_games:7,root:{unknown_side:1,results_known:6}});
      expect(await read('/api/openings/tree?eco=C20&color=white')).toMatchObject({total_games:3,root:{wins:1,draws:1,other_results:1,accuracy_games:1,avg_accuracy:100}});
      expect(await read('/api/openings/trainer/repertoire')).toMatchObject({white:{exposure_games:5},black:{exposure_games:1}});
      expect(await read('/api/insights/v2/cohort')).toMatchObject({opening_population:population});
      expect(await read('/api/insights/v2/cohort?eco=C20&player_color=white')).toMatchObject({opening_population:{legal_replay:3,grouped:3,excluded_no_custom_start:6}});
      const query='source=imported&eco=C20&player_color=white';
      const cohort=await read('/api/insights/v2/cohort?'+query) as {opening_repertoire:unknown[]};
      expect(cohort.opening_repertoire).toEqual(life.opening_repertoire.filter(r=>r.eco==='C20'&&r.color==='white').map(({name,...row})=>row));
      expect(await read('/api/openings/tree?'+query)).toMatchObject({total_games:3,filters:{source:'imported',eco:'C20',player_color:'white'}});
      expect(await read('/api/openings/tree?view=branch&'+query)).toMatchObject({
        total_games:3,filters:{source:'imported',eco:'C20',player_color:'white'},
        root:{played:3,wins:1,draws:1,other_results:1,accuracy_games:1,avg_accuracy:100,children:[{san:'e4',played:3,children:[]}]}
      });
      expect((await req('/api/openings/tree?view=branch&'+query,'GET',bearer(grant))).status).toBe(403);
      expect(await read('/api/openings/trainer/repertoire?moves=e4&'+query)).toMatchObject({white:{exposure_games:3,games:1},black:{exposure_games:0,games:0}});
      const filtered=await req('/api/mcp-read/learning?cohort=1&'+query,'GET',bearer(grant));expect(filtered.status).toBe(200);
      expect(await filtered.json()).toMatchObject({opening_repertoire:cohort.opening_repertoire});
      for(const path of ['/api/openings/tree','/api/openings/trainer/repertoire'])for(const bad of ['source=imported&source=lichess','color=white&player_color=black','owner_id=1&owner_id=2','source=imported&opponent=Same','extra=1'])
        expect((await req(path+'?'+bad,'GET',browser)).status).toBe(400);
      const mcp=await req('/api/mcp-read/learning','GET',bearer(grant));expect(mcp.status).toBe(200);
      expect(await mcp.json()).toMatchObject({insights:{opening_population:population,opening_repertoire:life.opening_repertoire.map(({name:_,...row}:Record<string,unknown>)=>row)}});
      expect(await read('/api/openings/tree?eco=C20',{Cookie:otherCookie})).toMatchObject({total_games:1});
      expect(db.prepare('SELECT id,source_revision,pgn FROM games ORDER BY id').all()).toEqual(before);
      // Change source bytes and then return to the same legal moves; cache
      // must not retain prior positive/negative exposure across revisions.
      writer.prepare("UPDATE games SET pgn='1. illegal *' WHERE id=102").run();
      expect(await read('/api/openings/tree?eco=C20&color=white')).toMatchObject({total_games:2});
      expect(await read('/api/insights/v2')).toMatchObject({opening_population:{legal_replay:6,excluded_no_custom_start:7}});
      writer.prepare("UPDATE games SET pgn='1. e4 e5 *' WHERE id=102").run();
      expect(await read('/api/insights/v2')).toMatchObject({opening_population:population});
      writer.prepare("UPDATE games SET eco='B00' WHERE id=102").run();
      expect(await read('/api/openings/tree?eco=C20&color=white')).toMatchObject({total_games:2});
      expect(await read('/api/insights/v2')).toMatchObject({opening_population:population,opening_repertoire:[{eco:'C20',played:2},{eco:'B00',played:1},{eco:'C20',played:1}]});
    }finally{writer.close();db.prepare('DELETE FROM games WHERE id BETWEEN 101 AND 114').run();await req('/api/mcp-grants/'+grant.id,'DELETE',{Cookie:ownerCookie});}
  });
  it('exposes the exact REST cohort under existing consent, without accepting other owner or mixed-mode selectors',async()=>{
    const ordinary=await issue(),grant=await (await req('/api/mcp-grants','POST',{Cookie:ownerCookie},{include_learning:true})).json() as Grant;
    const path='/api/mcp-read/learning?cohort=1&source=imported&player_color=white';
    try{
      expect((await req(path,'GET',bearer(ordinary))).status).toBe(401);
      expect((await req(path,'GET',{Cookie:ownerCookie})).status).toBe(401);
      const res=await req(path,'GET',bearer(grant));expect(res.status).toBe(200);
      const actual=await res.json() as Record<string,unknown>;
      const expected=await (await req('/api/insights/v2/cohort?source=imported&player_color=white','GET',{Cookie:ownerCookie})).json() as Record<string,unknown>;
      expect({...actual,as_of_utc:null}).toEqual({...expected,as_of_utc:null});
      expect(actual).toMatchObject({coverage:{saved_total:1,wins:1},score_pct_known_results:100});
      expect(JSON.stringify(actual)).not.toContain('Opponent');
      for(const q of ['&owner_id=2','&cohort=1','&source=lichess','&practice_game_id=11','&opponent=Opponent'])expect((await req(path+q,'GET',bearer(grant))).status).toBe(400);
      expect((await req('/api/insights/v2/cohort','GET',bearer(grant))).status).toBe(403);
    }finally{for(const g of [ordinary,grant])await req('/api/mcp-grants/'+g.id,'DELETE',{Cookie:ownerCookie});}
  });
  it('reports existing owner goal progress without creating or completing goals',async()=>{
    const insert=db.prepare("INSERT INTO goals(user_id,kind,title,description,target,status,created_at,completes_at) VALUES(?,'win_streak','Private title','Private description',1,'active',datetime('now','-1 day'),datetime('now','+1 day'))");
    const own=Number(insert.run(1).lastInsertRowid),other=Number(insert.run(2).lastInsertRowid);
    db.prepare("UPDATE games SET end_time=datetime('now') WHERE id=11").run();
    const response=await req('/api/mcp-grants','POST',{Cookie:ownerCookie},{include_learning:true});
    const grant=await response.json() as Grant;
    try{
      const result=await req('/api/mcp-read/learning','GET',bearer(grant));
      expect(result.status).toBe(200);
      const body=await result.json() as {plan:unknown};
      expect(body.plan).toMatchObject({scope:'existing_active_objectives',goals:[{id:own,progress:1,target:1,recorded_status:'active'}]});
      expect(JSON.stringify(body)).not.toContain('Private title');
      expect(db.prepare('SELECT status FROM goals WHERE id=?').get(own)).toEqual({status:'active'});
      expect(db.prepare('SELECT COUNT(*) AS n FROM goals').get()).toEqual({n:2});
      db.prepare('UPDATE goals SET metadata=? WHERE id=?').run('x'.repeat(4097),own);
      expect((await req('/api/mcp-read/learning','GET',bearer(grant))).status).toBe(413);
    }finally{db.prepare('DELETE FROM goals WHERE id IN (?,?)').run(own,other);db.prepare('UPDATE games SET end_time=NULL WHERE id=11').run();await req('/api/mcp-grants/'+grant.id,'DELETE',{Cookie:ownerCookie});}
  });

  it('offers only an exact current blind owned exercise under learning consent',async()=>{
    const {saveFixtureAnalysis}=await import('./fixtures/admittedAnalysis.js');
    db.prepare("INSERT INTO games(id,user_id,source,pgn,result,user_color) VALUES(61,1,'imported','1. f3 e5 2. g4 0-1','loss','white'),(62,2,'imported','1. f3 e5 2. g4 0-1','loss','white')").run();
    saveFixtureAnalysis(db,61,{scores:[0,0,0,-700],best:{3:'e4'}});
    saveFixtureAnalysis(db,62,{scores:[0,0,0,-700],best:{3:'e4'}});
    const stamp=db.prepare('SELECT g.source_revision,a.analysis_generation,g.analysis_epoch FROM games g JOIN analyses a ON a.game_id=g.id WHERE g.id=61').get() as Record<string,number>;
    const path=(id:number,ply=3)=>'/api/mcp-read/learning?'+new URLSearchParams({practice_game_id:String(id),practice_ply:String(ply),...Object.fromEntries(Object.entries(stamp).map(([k,v])=>[k,String(v)]))});
    const ordinary=await issue(),grant=await (await req('/api/mcp-grants','POST',{Cookie:ownerCookie},{include_learning:true})).json() as Grant;
    try{
      expect((await req(path(61),'GET',bearer(ordinary))).status).toBe(401);
      const before=db.prepare('SELECT COUNT(*) n FROM personal_practice_events').get();
      const response=await req(path(61),'GET',bearer(grant));
      expect(response.status).toBe(200);
      const prompt=await response.json() as Record<string,unknown>;
      expect(prompt).toMatchObject({scope:'blind_saved_position',game_id:61,ply:3,side_to_move:'white',...stamp});
      expect(Object.keys(prompt).sort()).toEqual(['analysis_epoch','analysis_generation','exercise_ref','fen','game_id','ply','schema_version','scope','side_to_move','source_revision','study_day','task'].sort());
      expect((await req(path(62),'GET',bearer(grant))).status).toBe(404);
      expect((await req(path(61,2),'GET',bearer(grant))).status).toBe(404);
      expect((await req(path(61)+'&practice_ply=4','GET',bearer(grant))).status).toBe(400);
      const reveal=(id=61,answer='e2e4',ref=String(prompt.exercise_ref))=>path(id)+'&practice_reveal=1&exercise_ref='+ref+'&answer_uci='+answer;
      expect((await req(reveal(),'GET',bearer(ordinary))).status).toBe(401);
      expect((await req(reveal(62),'GET',bearer(grant))).status).toBe(404);
      expect((await req(reveal(61,'e2e4','a'.repeat(64)),'GET',bearer(grant))).status).toBe(409);
      expect((await req(path(61)+'&exercise_ref='+prompt.exercise_ref,'GET',bearer(grant))).status).toBe(400);
      expect((await req(reveal()+'&answer_uci=d2d4','GET',bearer(grant))).status).toBe(400);
      const exact=await req(reveal(),'GET',bearer(grant));expect(exact.status).toBe(200);
      expect(await exact.json()).toMatchObject({scope:'saved_practice_reveal',saved_line:{uci:['e2e4'],san:['e4']},comparison:'matches_saved_root',practice_credit:'none',verification_scope:'saved_root_comparison_not_unaided_recall',...stamp});
      expect(await (await req(reveal(61,'d2d4'),'GET',bearer(grant))).json()).toMatchObject({comparison:'legal_different_move_unverified',practice_credit:'none'});
      expect(await (await req(reveal(61,'e2e5'),'GET',bearer(grant))).json()).toMatchObject({comparison:'illegal_move',practice_credit:'none'});
      const summary=await (await req('/api/mcp-read/learning','GET',bearer(grant))).json() as {insights:{pattern_evidence:{categories:Record<string,{examples:Record<string,unknown>[]}>}}};
      const examples=summary.insights.pattern_evidence.categories.hung_pieces!.examples;
      expect(examples).toHaveLength(1);expect(examples[0]).toMatchObject({game_id:61,ply:3});expect(examples[0]).not.toHaveProperty('san');
      const {lifetimeInsights}=await import('../src/routes/insightsV2.js');
      const phase=lifetimeInsights(1).pattern_evidence.categories.opening_pitfalls;
      expect(summary.insights.pattern_evidence.categories.opening_pitfalls).toMatchObject({opportunity_games:phase.opportunity_games,opportunity_moves:phase.opportunity_moves});
      saveFixtureAnalysis(db,61,{scores:[0,0,0,-700],best:{3:'d4'}});
      expect((await req(path(61),'GET',bearer(grant))).status).toBe(409);
      expect((await req(reveal(),'GET',bearer(grant))).status).toBe(409);
      expect(db.prepare('SELECT COUNT(*) n FROM personal_practice_events').get()).toEqual(before);
    }finally{
      db.prepare('DELETE FROM games WHERE id IN (61,62)').run();
      for(const g of [ordinary,grant])await req('/api/mcp-grants/'+g.id,'DELETE',{Cookie:ownerCookie});
    }
  });

  it('does not widen existing grants and returns only consented owner aggregates without assigning puzzles',async()=>{
    const ordinary=await issue();
    expect((await req('/api/mcp-read/learning','GET',bearer(ordinary))).status).toBe(401);
    expect((await req('/api/mcp-read/learning','GET',{Cookie:ownerCookie})).status).toBe(401);
    const response=await req('/api/mcp-grants','POST',{Cookie:ownerCookie},{include_learning:true});
    expect(response.status).toBe(201);
    const grant=await response.json() as Grant;
    expect(grant).toMatchObject({learning_reads:true,owner_id:1});
    const before=db.prepare('SELECT COUNT(*) AS n FROM tactics_daily_assignments').get();
    const actual=await req('/api/mcp-read/learning','GET',bearer(grant));
    expect(actual.status).toBe(200);
    const result=await actual.json();
    expect(result).toMatchObject({scope:'owner_learning_aggregates',insights:{games_total:1},tactics:{played:0,solved:0},personal_practice:{current_total:0}});
    const {lifetimeInsights}=await import('../src/routes/insightsV2.js');
    expect(result).toMatchObject({insights:{time_class_stats:lifetimeInsights(1).time_class_stats,phase_measurements:lifetimeInsights(1).phase_measurements}});
    expect(JSON.stringify(result)).not.toContain('Opponent');
    expect(db.prepare('SELECT COUNT(*) AS n FROM tactics_daily_assignments').get()).toEqual(before);
    expect((await req('/api/mcp-read/learning?owner_id=2','GET',bearer(grant))).status).toBe(400);
    expect((await req('/api/mcp-read/learning','POST',bearer(grant),{})).status).toBe(403);
    expect((await req('/api/mcp-grants/'+grant.id,'DELETE',{Cookie:ownerCookie})).status).toBe(200);
    expect((await req('/api/mcp-read/learning','GET',bearer(grant))).status).toBe(401);
  });
});

describe('exclusive local analysis grant', () => {
  it('requires explicit issuance, confines scope, rechecks owner, revocation and local engine', async () => {
    const oldFlag = process.env.PATZER_LOCAL_MCP_COMPUTE;
    const oldBackend = process.env.ENGINE_BACKEND;
    const create = () => req('/api/mcp-grants', 'POST', { Cookie: ownerCookie }, { scope: 'local_analysis' });
    const start = effects;
    try {
      delete process.env.PATZER_LOCAL_MCP_COMPUTE;
      expect((await create()).status).toBe(403);
      process.env.PATZER_LOCAL_MCP_COMPUTE = 'true';
      process.env.ENGINE_BACKEND = 'chessapi';
      expect((await create()).status).toBe(403);
      process.env.ENGINE_BACKEND = 'local';
      const issued = await create();
      expect(issued.status).toBe(201);
      const grant = await issued.json() as Grant;
      expect(grant.scope).toBe('local_analysis');
      const headers = { ...bearer(grant), 'Content-Length': '100' };
      const post = (path: string, body: unknown, extra: Record<string,string> = {}) => req(path, 'POST', { ...headers, ...extra }, body);
      expect(await (await req('/api/mcp-grants/identity', 'GET', headers)).json()).toEqual({ user: { id: 1, username: 'owner', created_at: (db.prepare('SELECT created_at FROM users WHERE id=1').get() as {created_at:string}).created_at }, scope: 'local_analysis' });
      expect((await req('/api/mcp-read/games', 'GET', headers)).status).toBe(401);
      for (const path of ['/api/games/import/chesscom','/api/games/11/review','/api/analyze/variation-move','/api/auth/logout','/api/mcp-grants']) {
        expect((await post(path, {})).status).toBe(403);
      }
      expect((await post('/api/analyze', { game_id: 22 }, { Cookie: otherCookie })).status).toBe(404);
      expect((await post('/api/analyze', { game_id: 11, force: true })).status).toBe(400);
      expect((await post('/api/analyze', { game_id: 11, user_id: 2 })).status).toBe(400);
      expect((await post('/api/analyze', { game_id: 11 }, { Authorization: 'Bearer invalid', Cookie: ownerCookie })).status).toBe(403);
      expect((await post('/api/analyze', { game_id: 11 }, { 'X-Forwarded-For': '127.0.0.1' })).status).toBe(403);
      expect((await post('/api/analyze', { game_id: 11 }, { 'Content-Length': '4097' })).status).toBe(403);
      const readGrant = await issue();
      expect((await post('/api/analyze', { game_id: 11 }, { ...bearer(readGrant), Cookie: ownerCookie })).status).toBe(403);
      expect(effects).toBe(start);
      const allowed = await post('/api/analyze', { game_id: 11 }, { Cookie: otherCookie });
      expect(allowed.status).toBe(200);
      expect(await allowed.json()).toMatchObject({ owner: 1, body: { game_id: 11 } });
      const fen = new Chess().fen();
      expect((await post('/api/analyze/position', { fen })).status).toBe(400);
      expect((await post('/api/analyze/position', { fen, purpose: 'live' })).status).toBe(400);
      expect((await post('/api/analyze/position', { fen, purpose: 'study' })).status).toBe(200);
      expect(effects).toBe(start + 2);
      db.prepare("INSERT INTO games(id,user_id,source,pgn,result,user_color,rated) VALUES(51,1,'pvp','1. e4 *',NULL,'white',1)").run();
      expect((await post('/api/analyze/position', { fen, purpose: 'study' })).status).toBe(403);
      expect((await post('/api/analyze', { game_id: 11 })).status).toBe(403);
      db.prepare('UPDATE games SET rated=0 WHERE id=51').run();
      expect((await post('/api/analyze', { game_id: 51 })).status).toBe(404);
      process.env.ENGINE_BACKEND = 'chessapi';
      expect((await post('/api/analyze/position', { fen, purpose: 'study' })).status).toBe(403);
      process.env.ENGINE_BACKEND = 'local';
      expect((await req('/api/mcp-grants/' + grant.id, 'DELETE', { Cookie: otherCookie })).status).toBe(404);
      expect((await req('/api/mcp-grants/' + grant.id, 'DELETE', { Cookie: ownerCookie })).status).toBe(200);
      expect((await post('/api/analyze', { game_id: 11 }, { Cookie: ownerCookie })).status).toBe(403);
      expect(effects).toBe(start + 2);
    } finally {
      db.prepare('DELETE FROM games WHERE id=51').run();
      if (oldFlag === undefined) delete process.env.PATZER_LOCAL_MCP_COMPUTE; else process.env.PATZER_LOCAL_MCP_COMPUTE = oldFlag;
      if (oldBackend === undefined) delete process.env.ENGINE_BACKEND; else process.env.ENGINE_BACKEND = oldBackend;
      effects = start;
    }
  });
});

afterAll(() => {
  db?.close();
  rmSync(scratch, { recursive: true, force: true });
});

describe('local revocable MCP read grant', () => {
  it('issues once to the cookie owner, stores only a hash, and exposes minimal identity', async () => {
    const grant = await issue();
    expect(grant.owner_id).toBe(1);
    expect(grant.grant).toMatch(/^patzer_mcp_[0-9a-f]{64}$/);
    const row = db.prepare('SELECT token_hash,owner_id FROM mcp_read_grants WHERE id=?').get(grant.id);
    expect(row).toMatchObject({ owner_id: 1, token_hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(JSON.stringify(row)).not.toContain(grant.grant);
    const identity = await req('/api/mcp-grants/identity', 'GET', bearer(grant));
    expect(identity.status).toBe(200);
    expect(await identity.json()).toEqual({ user: { id: 1, username: 'owner', created_at: (db.prepare('SELECT created_at FROM users WHERE id=1').get() as {created_at:string}).created_at }, scope: 'cached_game_reads' });
    expect((await req('/api/mcp-grants/identity', 'GET', { Cookie: ownerCookie })).status).toBe(401);
    expect((await req('/api/mcp-grants', 'POST', { Cookie: ownerCookie }, { owner_id: 2 })).status).toBe(400);
  });

  it('uses actual game and review routes and cannot cross accounts', async () => {
    const grant = await issue();
    const headers = bearer(grant);
    const list = await req('/api/mcp-read/games?limit=10', 'GET', headers);
    expect(list.status).toBe(200);
    const listed = await list.json() as { games: { id: number }[] };
    expect(listed.games.map(g => g.id)).toEqual([11]);
    expect((await req('/api/mcp-read/games/11', 'GET', headers)).status).toBe(200);
    expect((await req('/api/mcp-read/games/11/review', 'GET', headers)).status).toBe(200);
    expect((await req('/api/mcp-read/games/22', 'GET', headers)).status).toBe(404);
    expect((await req('/api/mcp-read/games/22/review', 'GET', headers)).status).toBe(404);
    expect((await req('/api/mcp-read/games/22', 'GET', { ...headers, Cookie: otherCookie })).status).toBe(404);
    const other = await issue(otherCookie);
    expect((await req('/api/mcp-read/games/11', 'GET', bearer(other))).status).toBe(404);
    expect((await req('/api/mcp-read/games/22', 'GET', bearer(other))).status).toBe(200);
  });

  it('denies mutations, compute, other GET routes and cookie fallback', async () => {
    const grant = await issue();
    const headers = { ...bearer(grant), Cookie: ownerCookie };
    const before = db.prepare('SELECT COUNT(*) AS n FROM games').get();
    for (const [method, path] of [
      ['POST', '/api/games'], ['DELETE', '/api/games/11'], ['POST', '/api/games/11/review'],
      ['POST', '/api/analyze'], ['POST', '/api/analyze/position'], ['POST', '/api/auth/logout'],
      ['POST', '/api/mcp-grants'], ['DELETE', '/api/mcp-grants/' + grant.id],
      ['GET', '/api/games'], ['GET', '/api/games/11'], ['GET', '/api/games/11/review'], ['GET', '/api/games/live'], ['GET', '/api/admin/test'], ['GET', '/api/auth/me'],
      ['GET', '/ws/play'], ['HEAD', '/api/games/11'],
    ]) {
      expect((await req(path!, method!, headers)).status, method + ' ' + path).toBe(403);
    }
    expect(effects).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM games').get()).toEqual(before);
    expect((await req('/api/mcp-read/games/11', 'GET', { Cookie: ownerCookie, Authorization: 'Bearer invalid' })).status).toBe(401);
  });

  it('expires, revokes only for the owner, and dies on originating session logout/reset', async () => {
    const grant = await issue();
    expect((await req('/api/mcp-grants/' + grant.id, 'DELETE', { Cookie: otherCookie })).status).toBe(404);
    expect((await req('/api/mcp-read/games/11', 'GET', bearer(grant))).status).toBe(200);
    expect((await req('/api/mcp-grants/' + grant.id, 'DELETE', { Cookie: ownerCookie })).status).toBe(200);
    expect((await req('/api/mcp-read/games/11', 'GET', bearer(grant))).status).toBe(401);
    const expired = await issue();
    db.prepare("UPDATE mcp_read_grants SET expires_at=datetime('now','-1 minute') WHERE id=?").run(expired.id);
    expect((await req('/api/mcp-read/games/11', 'GET', bearer(expired))).status).toBe(401);

    const signed = sessions.createSession(1);
    const temporary = await issue(sessions.SESSION_COOKIE_NAME + '=' + signed);
    sessions.destroySession(signed);
    expect(db.prepare('SELECT id FROM mcp_read_grants WHERE id=?').get(temporary.id)).toBeUndefined();
    expect((await req('/api/mcp-read/games/11', 'GET', bearer(temporary))).status).toBe(401);

    const reset = await issue();
    db.prepare('DELETE FROM sessions WHERE user_id=1').run();
    expect((await req('/api/mcp-read/games/11', 'GET', bearer(reset))).status).toBe(401);
    ownerCookie = sessions.SESSION_COOKIE_NAME + '=' + sessions.createSession(1);
  });

  it('fails closed without local socket, behind forwarded headers, or when disabled', async () => {
    const grant = await issue();
    for (const [headers, env] of [
      [{ Host: 'example.test' }, local],
      [{ 'X-Forwarded-For': '127.0.0.1' }, local],
      [{}, { incoming: { socket: { remoteAddress: '192.0.2.1' } } }],
      [{}, {}],
    ] as const) {
      expect((await req('/api/mcp-read/games/11', 'GET', { ...bearer(grant), ...headers }, undefined, env)).status).toBe(401);
    }
    expect((await req('/api/mcp-grants', 'POST', { Cookie: ownerCookie, Origin: 'http://evil.test' }, {})).status).toBe(403);
    process.env.PATZER_LOCAL_MCP_GRANTS = 'false';
    try {
      expect((await req('/api/mcp-read/games/11', 'GET', bearer(grant))).status).toBe(401);
      expect((await req('/api/mcp-grants', 'POST', { Cookie: ownerCookie }, {})).status).toBe(403);
    } finally { process.env.PATZER_LOCAL_MCP_GRANTS = 'true'; }
  });

  it('does not keep the browser session alive and honors browser idle expiration', async () => {
    const signed = sessions.createSession(1);
    const grant = await issue(sessions.SESSION_COOKIE_NAME + '=' + signed);
    const token = signed.split('.')[0]!;
    db.prepare("UPDATE sessions SET last_active_at=datetime('now','-2 days') WHERE token=?").run(token);
    const before = db.prepare('SELECT last_active_at FROM sessions WHERE token=?').get(token);
    expect((await req('/api/mcp-read/games/11', 'GET', bearer(grant))).status).toBe(200);
    expect(db.prepare('SELECT last_active_at FROM sessions WHERE token=?').get(token)).toEqual(before);
    db.prepare("UPDATE sessions SET last_active_at=datetime('now','-8 days') WHERE token=?").run(token);
    expect((await req('/api/mcp-read/games/11', 'GET', bearer(grant))).status).toBe(401);
  });

  it('caps grant expiry at the original session and rechecks absolute expiry', async () => {
    const signed = sessions.createSession(1);
    const token = signed.split('.')[0]!;
    const expires = new Date(Date.now() + 120_000).toISOString();
    db.prepare('UPDATE sessions SET expires_at=? WHERE token=?').run(expires, token);
    const grant = await issue(sessions.SESSION_COOKIE_NAME + '=' + signed);
    expect(Date.parse(grant.expires_at)).toBeLessThanOrEqual(Date.parse(expires));
    expect((await req('/api/mcp-read/games/11', 'GET', bearer(grant))).status).toBe(200);
    db.prepare("UPDATE sessions SET expires_at=datetime('now','-1 second') WHERE token=?").run(token);
    expect((await req('/api/mcp-read/games/11', 'GET', bearer(grant))).status).toBe(401);
  });

  it('paginates filtered completed games through invalid windows with owner-bound cursors and no writes',async()=>{
    const ins=db.prepare("INSERT INTO games(id,user_id,source,pgn,white,black,result,user_color,end_time,time_class) VALUES(?,?,?,?,?,?,?,?,?,?)");
    const add=(id:number,owner=1,pgn='1. e4 e5 1-0',source='chesscom',end='2026-11-05T12:00:00Z',result='win')=>
      ins.run(id,owner,source,pgn,'Private owner','Opponent',result,'white',end,'blitz');
    add(101);add(102,1,'1. e4 *');add(103,1,'broken pgn');add(104);
    add(105,2);add(106,1,'1. e4 e5 1-0','lichess');
    add(107,1,'1. e4 e5 1-0','chesscom','2026-12-01T00:00:00Z');
    add(108,1,'1. e4 e5 1-0','chesscom','2026-11-05T12:00:00Z','loss');
    const grant=await issue(),other=await issue(otherCookie);
    const filter='source=chesscom&opponent=OPPONENT&time_class=blitz&player_color=white&from_utc=2026-11-01&until_utc=2026-12-01&result=win';
    const path='/api/mcp-read/games?'+filter+'&limit=1';
    try{
      const before=db.prepare('SELECT * FROM games ORDER BY id').all();
      const first=await (await req(path,'GET',bearer(grant))).json() as {games:{id:number}[];next_cursor:string;has_more:boolean};
      expect(first).toMatchObject({games:[{id:104}],has_more:true,omitted_in_window:0});
      expect(first.next_cursor).toMatch(/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/);
      expect(await (await req(path,'GET',{Cookie:ownerCookie})).json()).toEqual(first);
      expect(db.prepare('SELECT * FROM games ORDER BY id').all()).toEqual(before);
      for(const headers of [bearer(grant),{Cookie:ownerCookie}]){
        expect((await req(path+'&cursor='+first.next_cursor.slice(0,-1)+(first.next_cursor.endsWith('a')?'b':'a'),'GET',headers)).status).toBe(400);
        expect((await req(path.replace('result=win','result=draw')+'&cursor='+first.next_cursor,'GET',headers)).status).toBe(400);
        for(const bad of ['&limit=2','&owner_id=2','&source=lichess','&cursor=bad','&extra=1'])expect((await req(path+bad,'GET',headers)).status).toBe(400);
      }
      expect((await req(path+'&cursor='+first.next_cursor,'GET',bearer(other))).status).toBe(400);
      expect((await req(path+'&cursor='+first.next_cursor,'GET',{Cookie:otherCookie})).status).toBe(400);
      add(109); // newer insertion must not appear in an existing descending walk
      const empty=await (await req(path.replace('limit=1','limit=2')+'&cursor='+first.next_cursor,'GET',bearer(grant))).json() as {games:unknown[];next_cursor:string;has_more:boolean};
      expect(empty).toMatchObject({games:[],has_more:true,omitted_in_window:2});
      const last=await (await req(path+'&cursor='+empty.next_cursor,'GET',bearer(grant))).json();
      expect(last).toMatchObject({games:[{id:101}],has_more:false,next_cursor:null,omitted_in_window:0});
      expect(JSON.stringify([first,empty,last])).not.toContain('Private owner');
      expect(JSON.stringify([first,empty,last])).not.toContain('Opponent');
      const fresh=await (await req(path,'GET',bearer(grant))).json();
      expect(fresh).toMatchObject({games:[{id:109}]});
    }finally{
      db.prepare('DELETE FROM games WHERE id BETWEEN 101 AND 109').run();
      for(const [g,cookie] of [[grant,ownerCookie],[other,otherCookie]] as const)await req('/api/mcp-grants/'+g.id,'DELETE',{Cookie:cookie});
    }
  });

  it('walks a 1000-candidate synthetic library in bounded windows without dropping older valid games',async()=>{
    const insert=db.prepare("INSERT INTO games(id,user_id,source,pgn,result,user_color) VALUES(?,?, 'lichess',?,'win','white')");
    db.transaction(()=>{
      for(let i=0;i<1000;i++)insert.run(10000+i,1,i>=400&&i<500?'1. e4 *':'1. e4 e5 1-0');
      for(let i=0;i<20;i++)insert.run(11000+i,2,'1. e4 e5 1-0');
    })();
    const grant=await issue();
    try{
      let cursor:string|null=null;const ids:number[]=[];let pages=0,omitted=0;
      const before=db.prepare('SELECT COUNT(*) AS n FROM games').get();
      do{
        const r=await req('/api/mcp-read/games?source=lichess&limit=100'+(cursor?'&cursor='+cursor:''),'GET',bearer(grant));
        expect(r.status).toBe(200);
        const page=await r.json() as {games:{id:number}[];omitted_in_window:number;next_cursor:string|null;has_more:boolean};
        expect(page.games.length+page.omitted_in_window).toBe(100);
        expect(page.has_more).toBe(page.next_cursor!==null);
        ids.push(...page.games.map(g=>g.id));omitted+=page.omitted_in_window;
        cursor=page.next_cursor;pages++;
        expect(pages).toBeLessThanOrEqual(10);
      }while(cursor);
      expect(pages).toBe(10);expect(omitted).toBe(100);
      expect(ids).toEqual(Array.from({length:1000},(_,i)=>10999-i).filter(id=>id<10400||id>=10500));
      expect(db.prepare('SELECT COUNT(*) AS n FROM games').get()).toEqual(before);
    }finally{
      db.prepare('DELETE FROM games WHERE id BETWEEN 10000 AND 11019').run();
      await req('/api/mcp-grants/'+grant.id,'DELETE',{Cookie:ownerCookie});
    }
  });

  it('projects only completed owner games, omits hostile strings and admits current evidence only', async () => {
    const pgn = '[Event "HOSTILE_HEADER"]\n[Result "1-0"]\n\n1. e4 {HOSTILE_COMMENT} e5 1-0';
    db.prepare(`INSERT INTO games (id,user_id,source,pgn,white,black,result,user_color,notes)
      VALUES (31,1,'imported',?,'HOSTILE_NAME','Opponent','win','white','HOSTILE_NOTE'),
             (32,1,'imported','1. e4 *','Owner','Opponent',NULL,'white',NULL),
             (33,1,'imported','1. e4 *','Owner','Opponent','win','white',NULL),
             (34,1,'imported','broken pgn','Owner','Opponent','win','white',NULL)`).run(pgn);
    const source = loadAnalysisGameSource(db, 31)!;
    const chess = new Chess();
    chess.loadPgn(pgn);
    const moves: AnalyzedMove[] = chess.history({ verbose: true }).map((m, i) => ({
      ply: i + 1, san: m.san, uci: m.lan, fen_before: m.before, fen_after: m.after,
      eval_before_cp: 0, eval_after_cp: 0, mate_before: null, mate_after: null,
      best_move_uci: null, best_move_san: null, best_pv: [], centipawn_loss: 0,
      classification: 'excellent',
    }));
    const summary = recalculateAnalysisFromMoves(moves, {
      userColor: source.user_color, result: source.result, opponentRating: source.opponent_rating_before,
    }, null);
    db.prepare(`INSERT INTO analyses (game_id,depth,moves_json,key_moments_json,scoring_version,
      accuracy_white,accuracy_black,source_hash,source_revision,analysis_generation,prose_json)
      VALUES (31,8,?,'[]',?,?,?,?,?,1,'HOSTILE_PROSE')`)
      .run(JSON.stringify(moves), SCORING_VERSION, summary.accuracyWhite, summary.accuracyBlack,
        analysisSourceHash(source), source.source_revision);
    try {
      const grant = await issue();
      const headers = bearer(grant);
      for (const auth of [headers, { Cookie: ownerCookie }]) {
        const listed = await req('/api/mcp-read/games?limit=10', 'GET', auth);
        expect(await listed.json()).toMatchObject({ schema_version: 1, games: [{ id: 31 }, { id: 11 }], omitted_in_window: 2 });
        for (const id of [32,33,34,22]) {
          expect((await req('/api/mcp-read/games/' + id, 'GET', auth)).status).toBe(404);
        }
        const detail = await req('/api/mcp-read/games/31/review', 'GET', auth);
        const body = await detail.text();
        expect(body).not.toContain('HOSTILE');
        expect(JSON.parse(body)).toMatchObject({
          score_perspective: 'white', evidence_status: 'current', review: null, prose_status: 'not_exposed',
          game: { moves: ['e2e4','e7e5'], total_plies: 2 },
          analysis: { engine_provenance: null, evaluated_plies: 2, accuracy_pct:{white:summary.accuracyWhite,black:summary.accuracyBlack} },
        });
      }
      const descriptor = { version: 1, configured_backend: 'local', actual_backend: 'local',
        local: { uci_name: 'Stockfish test', binary_sha256: 'a'.repeat(64), options_sent: { threads: 1, hash_mb: 16, skill_level: 20 } },
        score_perspective: 'white', requested_depth: 8, requested_multipv: 3,
        positions: Array.from({length:3}, () => ({depth:8,candidate_count:3,kind:'search'})) };
      db.prepare('UPDATE analyses SET engine_provenance_json=? WHERE game_id=31').run(JSON.stringify(descriptor));
      const observed = await (await req('/api/mcp-read/games/31', 'GET', headers)).json();
      expect(observed).toMatchObject({evidence_status:'current',analysis:{engine_provenance:{
        actual_backend:'local', local:descriptor.local, coverage:{positions:3,searched:3,min_search_depth:8,reached_requested_depth:3},
      }}});
      db.prepare("UPDATE analyses SET engine_provenance_json='null' WHERE game_id=31").run();
      expect(await (await req('/api/mcp-read/games/31', 'GET', headers)).json()).toMatchObject({evidence_status:'invalid',analysis:null});
      db.prepare('UPDATE analyses SET engine_provenance_json=? WHERE game_id=31').run(' '.repeat(256001));
      expect(await (await req('/api/mcp-read/games/31', 'GET', headers)).json()).toMatchObject({evidence_status:'invalid',analysis:null});
      db.prepare('UPDATE analyses SET engine_provenance_json=NULL WHERE game_id=31').run();
      db.prepare("UPDATE analyses SET moves_json='null' WHERE game_id=31").run();
      expect(await (await req('/api/mcp-read/games/31', 'GET', headers)).json())
        .toMatchObject({ evidence_status: 'invalid', analysis: null });
      db.prepare("UPDATE analyses SET moves_json=? WHERE game_id=31").run(' '.repeat(4_000_001));
      expect(await (await req('/api/mcp-read/games/31', 'GET', headers)).json())
        .toMatchObject({ evidence_status: 'invalid', analysis: null });
      db.prepare("UPDATE analyses SET moves_json=? WHERE game_id=31").run(JSON.stringify(moves));
      db.prepare("UPDATE games SET pgn='1. d4 d5 1-0' WHERE id=31").run();
      expect(await (await req('/api/mcp-read/games/31', 'GET', headers)).json())
        .toMatchObject({ evidence_status: 'stale', analysis: null });
    } finally {
      db.prepare('DELETE FROM games WHERE id BETWEEN 31 AND 34').run();
    }
  });
});

describe('legacy MCP server boundary', () => {
  it('requires separate opt-in, pinned local backend, direct peer and authenticated owner, then admits completed game only', async () => {
    const oldFlag = process.env.PATZER_LOCAL_MCP_LEGACY;
    const oldBackend = process.env.ENGINE_BACKEND;
    const headers = { Cookie: ownerCookie, 'X-Patzer-MCP': 'legacy-v1', 'Content-Length': '14' };
    const game = (id: number, h = headers, env: unknown = local) =>
      req('/api/analyze', 'POST', h, { game_id: id }, env);
    const before = effects;
    try {
      delete process.env.PATZER_LOCAL_MCP_LEGACY;
      expect((await game(11)).status).toBe(403);
      process.env.PATZER_LOCAL_MCP_LEGACY = 'true';
      process.env.ENGINE_BACKEND = 'chessapi';
      expect((await game(11)).status).toBe(403);
      process.env.ENGINE_BACKEND = 'local';
      expect((await game(11, headers, { incoming: { socket: { remoteAddress: '192.0.2.1' } } })).status).toBe(403);
      expect((await game(11, { ...headers, 'X-Forwarded-For': '127.0.0.1' } as typeof headers)).status).toBe(403);
      expect((await game(11, { ...headers, Cookie: '' })).status).toBe(401);
      const grant = await issue();
      expect((await game(11, { ...headers, ...bearer(grant) })).status).toBe(403);
      expect((await game(22)).status).toBe(404);
      expect((await req('/api/auth/logout', 'POST', headers, {})).status).toBe(403);
      expect((await req('/api/games/11/review', 'POST', headers, {})).status).toBe(403);
      expect(effects).toBe(before);
      expect((await req('/api/analyze', 'POST', headers, { game_id: 11, force: true })).status).toBe(400);
      expect((await req('/api/analyze', 'POST', headers, { game_id: 11, force: true, confirm_force: true })).status).toBe(200);
      expect(effects).toBe(before + 1);
      // Browser requests remain ordinary cookie requests, without the marker.
      delete process.env.PATZER_LOCAL_MCP_LEGACY;
      expect((await req('/api/analyze', 'POST', { Cookie: ownerCookie }, { game_id: 11 })).status).toBe(200);
      expect(effects).toBe(before + 2);
    } finally {
      if (oldFlag === undefined) delete process.env.PATZER_LOCAL_MCP_LEGACY; else process.env.PATZER_LOCAL_MCP_LEGACY = oldFlag;
      if (oldBackend === undefined) delete process.env.ENGINE_BACKEND; else process.env.ENGINE_BACKEND = oldBackend;
    }
  });
  it('blocks compute during an unfinished rated PvP game and never forwards unfinished game analysis', async () => {
    const oldFlag = process.env.PATZER_LOCAL_MCP_LEGACY;
    const oldBackend = process.env.ENGINE_BACKEND;
    process.env.PATZER_LOCAL_MCP_LEGACY = 'true';
    process.env.ENGINE_BACKEND = 'local';
    const headers = { Cookie: ownerCookie, 'X-Patzer-MCP': 'legacy-v1', 'Content-Length': '14' };
    const before = effects;
    db.prepare("INSERT INTO games(id,user_id,source,pgn,result,user_color,rated) VALUES(41,1,'pvp','1. e4 *',NULL,'white',1)").run();
    try {
      expect((await req('/api/analyze/position', 'POST', headers, { fen: new Chess().fen(), purpose: 'post_game' })).status).toBe(403);
      expect((await req('/api/analyze', 'POST', headers, { game_id: 11 })).status).toBe(403);
      db.prepare('UPDATE games SET rated=0 WHERE id=41').run();
      expect((await req('/api/analyze', 'POST', headers, { game_id: 41 })).status).toBe(404);
      expect((await req('/api/mcp-read/games/41', 'GET', { Cookie: ownerCookie })).status).toBe(404);
      expect(effects).toBe(before);
      expect((await req('/api/analyze/position', 'POST', headers, { fen: new Chess().fen() })).status).toBe(400);
      expect((await req('/api/analyze/position', 'POST', headers, { fen: new Chess().fen(), purpose: 'live' })).status).toBe(400);
      expect((await req('/api/analyze/position', 'POST', headers, { fen: new Chess().fen(), purpose: 'post_game' })).status).toBe(200);
      expect(effects).toBe(before + 1);
    } finally {
      db.prepare('DELETE FROM games WHERE id=41').run();
      if (oldFlag === undefined) delete process.env.PATZER_LOCAL_MCP_LEGACY; else process.env.PATZER_LOCAL_MCP_LEGACY = oldFlag;
      if (oldBackend === undefined) delete process.env.ENGINE_BACKEND; else process.env.ENGINE_BACKEND = oldBackend;
    }
  });
});
