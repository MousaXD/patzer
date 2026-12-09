import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {saveFixtureAnalysis} from './fixtures/admittedAnalysis.js';
const dir=mkdtempSync(join(tmpdir(),'patzer-patterns-'));
process.env.DB_PATH=join(dir,'test.db');
const {db}=await import('../src/db.js');
const {lifetimeInsights}=await import('../src/routes/insightsV2.js');
const {blindPracticePrompt,revealBlindPractice}=await import('../src/routes/train.js');
const pgn='1. f3 e5 2. g4 0-1';
function add(id:number,owner:number,color:string|null,pgnText=pgn){
  db.prepare("INSERT INTO games(id,user_id,source,pgn,user_color,result,end_time) VALUES(?,?,'imported',?,?,'loss','2026-12-01 00:00:00')").run(id,owner,pgnText,color);
  saveFixtureAnalysis(db,id,{scores:[0,-500,0,-700],best:{1:'e4',3:'e4'}});
}
beforeAll(()=>{
  db.exec("INSERT INTO users(id,username,password_hash,role) VALUES(1,'patterns','x','user'),(2,'other','x','user')");
  add(1,1,'white');add(2,2,'white');add(3,1,null);
});
afterAll(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
describe('distinct game evidence and blind practice',()=>{
  it('does not turn two tagged moves in one game into two affected games',()=>{
    const x=lifetimeInsights(1),p=x.pattern_evidence.categories.hung_pieces;
    expect(p).toMatchObject({affected_games:1,eligible_games:1,tagged_moves:2,eligible_user_moves:2});
    expect(p.examples).toHaveLength(1);
    expect(p.practice_example).toMatchObject({game_id:1,ply:1,side:'white',practice_available:true});
    expect(p.tagged_moves).toBe(x.mistake_taxonomy.hung_pieces);
    expect(p.opportunity_games).toBeNull();
    expect(p.opportunity_moves).toBeNull();
    // Two White plies in one admitted standard-start game; other owner
    // and unknown actor contribute no measured phase opportunities.
    expect(x.pattern_evidence.categories.opening_pitfalls).toMatchObject({opportunity_games:1,opportunity_moves:2});
    expect(x.pattern_evidence.categories.endgame_drift).toMatchObject({opportunity_games:0,opportunity_moves:0});
  });
  it('counts independently admitted games once, removes stale or malformed evidence and binds example stamps',()=>{
    add(4,1,'white');add(5,1,'white');
    const first=lifetimeInsights(1).pattern_evidence.categories.hung_pieces;
    expect(first).toMatchObject({affected_games:3,eligible_games:3,tagged_moves:6,eligible_user_moves:6});
    expect(new Set(first.examples.map(x=>x.game_id)).size).toBe(3);
    expect(lifetimeInsights(1).pattern_evidence.categories.opening_pitfalls).toMatchObject({opportunity_games:3,opportunity_moves:6});
    db.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=4").run();
    db.prepare("UPDATE games SET pgn='1. e4 e5 0-1' WHERE id=5").run();
    expect(lifetimeInsights(1).pattern_evidence.categories.hung_pieces).toMatchObject({affected_games:1,eligible_games:1,tagged_moves:2});
    expect(lifetimeInsights(2).pattern_evidence.categories.hung_pieces.affected_games).toBe(1);
    expect(lifetimeInsights(1).pattern_evidence.categories.opening_pitfalls).toMatchObject({opportunity_games:1,opportunity_moves:2});
  });
  it('distinguishes a legal mating-line witness from other classifier misses',()=>{
    const uid=44;
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(?,'mate-witness','x','user')").run(uid);
    const pgn='1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qf3 *';
    db.prepare("INSERT INTO games(id,user_id,source,pgn,user_color,result) VALUES(441,?,'imported',?,'white',NULL)").run(uid,pgn);
    const result=saveFixtureAnalysis(db,441,{scores:[0,0,0,0,0,0,900,0],best:{7:'Qxf7#'}});
    expect(result.moves[6]?.classification).toBe('miss');
    const evidence=lifetimeInsights(uid).pattern_evidence;
    expect(evidence.missed_opportunities.mate_line).toEqual({tagged_moves:1,affected_games:1});
    expect(evidence.missed_opportunities.other.tagged_moves).toBe(0);
    saveFixtureAnalysis(db,441,{scores:[0,0,0,0,0,0,900,0],best:{7:'Qh3'}});
    expect(lifetimeInsights(uid).pattern_evidence.missed_opportunities).toMatchObject({mate_line:{tagged_moves:0,affected_games:0},other:{tagged_moves:1,affected_games:1}});
  });
  it('projects no answer, checks actor and owner, and rotates the reference after reanalysis without writing attempts',()=>{
    const before=db.prepare('SELECT COUNT(*) n FROM personal_practice_events').get();
    const prompt=blindPracticePrompt(1,1,3)!;
    expect(prompt).toMatchObject({scope:'blind_saved_position',side_to_move:'white',game_id:1,ply:3});
    expect(Object.keys(prompt).sort()).toEqual(['analysis_epoch','analysis_generation','exercise_ref','fen','game_id','ply','schema_version','scope','side_to_move','source_revision','study_day','task'].sort());
    expect(blindPracticePrompt(1,1,2)).toBeNull();
    expect(blindPracticePrompt(2,1,3)).toBeNull();
    saveFixtureAnalysis(db,1,{scores:[0,-500,0,-700],best:{1:'e4',3:'d4'}});
    expect(blindPracticePrompt(1,1,3)?.exercise_ref).not.toBe(prompt.exercise_ref);
    expect(db.prepare('SELECT COUNT(*) n FROM personal_practice_events').get()).toEqual(before);
  });
  it('invalidates reveal after a same-day calendar revision and does not write learning state',async()=>{
    const {changeStudyCalendar}=await import('../src/chess/studyCalendar.js');
    const {randomUUID}=await import('node:crypto');
    const old=blindPracticePrompt(1,1,3)!;
    const before=db.prepare('SELECT COUNT(*) n FROM personal_practice_events').get();
    expect(changeStudyCalendar(1,{owner_id:1,operation_id:randomUUID(),revision:0,timezone:'UTC',recall_enabled:true}).status).toBe(200);
    expect(revealBlindPractice(1,1,3,old.exercise_ref,'d2d4')).toBeNull();
    const prompt=blindPracticePrompt(1,1,3)!;
    expect(revealBlindPractice(1,1,3,prompt.exercise_ref,'d2d4')).toMatchObject({comparison:'matches_saved_root',practice_credit:'none'});
    expect(revealBlindPractice(2,2,3,prompt.exercise_ref)).toBeNull();
    expect(changeStudyCalendar(1,{owner_id:1,operation_id:randomUUID(),revision:1,timezone:'UTC',recall_enabled:false}).status).toBe(200);
    expect(revealBlindPractice(1,1,3,prompt.exercise_ref)).toBeNull();
    expect(db.prepare('SELECT COUNT(*) n FROM personal_practice_events').get()).toEqual(before);
  });
});
