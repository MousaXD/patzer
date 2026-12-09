import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import Database from 'better-sqlite3';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {afterRecallTry,recallDue,type RecallState} from '../src/chess/gamePuzzles.js';
import {saveFixtureAnalysis} from './fixtures/admittedAnalysis.js';
const scratch=mkdtempSync(join(tmpdir(),'patzer-calendar-recall-'));
process.env.DB_PATH=join(scratch,'recall.db');
const {db}=await import('../src/db.js');
const calendar=await import('../src/chess/studyCalendar.js');
const tactics=await import('../src/chess/tactics.js');
const opening=await import('../src/chess/openingTrainer.js');
const tr=(await import('../src/routes/tactics.js')).default;
const train=(await import('../src/routes/train.js')).default;
const openings=(await import('../src/routes/openings.js')).default;
const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
let cookies:string[];
beforeAll(()=>{
  for(let i=1;i<=8;i++)db.exec(`INSERT INTO users(id,username,password_hash,role) VALUES(${i},'study-${i}','x','user'); INSERT INTO profiles(user_id,display_name) VALUES(${i},'Study');`);
  cookies=[1,1,2,3,4,5,6,6,7,8].map(id=>SESSION_COOKIE_NAME+'='+createSession(id));
});
afterAll(()=>{db.close();rmSync(scratch,{recursive:true,force:true});});
const instant=(s:string)=>new Date(s);
const cmd=(owner_id:number,timezone:string,revision=0,recall_enabled=true)=>({owner_id,timezone,revision,recall_enabled,operation_id:randomUUID()});
const post=(router:typeof tr,path:string,body:unknown,session=0)=>router.request(path,{method:'POST',headers:{Cookie:cookies[session]!, 'Content-Type':'application/json'},body:JSON.stringify(body)});
const get=(router:typeof tr,path:string,session=0)=>router.request(path,{headers:{Cookie:cookies[session]!}});
describe('study calendar and durable opt-in recall',()=>{
  it('schedules westbound cutover after both midnights, preserves old assignment, CAS and exact receipt',()=>{
    const start=instant('2026-12-09T12:00:00Z');
    expect(calendar.changeStudyCalendar(1,cmd(1,'Asia/Dubai'),start).status).toBe(200);
    const original=tactics.dailyPuzzle(1,'2026-12-09','Asia/Dubai');
    const change=cmd(1,'America/Los_Angeles',1);
    const result=calendar.changeStudyCalendar(1,change,start);
    expect(result).toMatchObject({status:200,body:{calendar:{timezone:'Asia/Dubai',day:'2026-12-09',revision:2,pending:{timezone:'America/Los_Angeles',first_day:'2026-12-10',effective_at:'2026-12-10 08:00:00'}}}});
    expect(calendar.changeStudyCalendar(1,cmd(1,'UTC',1),start).status).toBe(409);
    expect(calendar.studyCalendar(1,instant('2026-12-10T07:59:59Z'))).toMatchObject({day:'2026-12-09',timezone:'Asia/Dubai'});
    expect(calendar.studyCalendar(1,instant('2026-12-10T08:00:00Z'))).toMatchObject({day:'2026-12-10',timezone:'America/Los_Angeles',cutoff_utc:'2026-12-10 08:00:00',pending:null});
    expect(calendar.changeStudyCalendar(1,change,instant('2026-12-11T08:00:00Z'))).toEqual(result);
    expect(tactics.dailyPuzzle(1,'2026-12-09','America/Los_Angeles')).toEqual(original);
    expect(calendar.previousStudyDay(1,'2026-12-10')).toBe('2026-12-09');
    expect(calendar.studyCutoff('2026-03-09','America/Los_Angeles')).toBe('2026-03-09 07:00:00');
    expect(calendar.studyCutoff('2026-11-02','America/Los_Angeles')).toBe('2026-11-02 08:00:00');
  });
  it('handles eastbound date skips without fabricating a completion',()=>{
    const now=instant('2026-12-09T12:00:00Z');
    calendar.changeStudyCalendar(2,cmd(2,'Pacific/Honolulu'),now);
    calendar.changeStudyCalendar(2,cmd(2,'Pacific/Kiritimati',1),now);
    const cut=calendar.studyCalendar(2,instant('2026-12-10T10:00:00Z'));
    expect(cut).toMatchObject({day:'2026-12-11',timezone:'Pacific/Kiritimati'});
    expect(calendar.previousStudyDay(2,'2026-12-11')).toBe('2026-12-09');
    expect(tactics.dailyStreak(2,'2026-12-11')).toBe(0);
  });
  it('allows exactly one concurrent calendar revision and rolls back the setting with a failed receipt',async()=>{
    const a=cmd(3,'Asia/Dubai'),b=cmd(3,'UTC');
    const responses=await Promise.all([post(tr,'/calendar',a,3),post(tr,'/calendar',b,3)]);
    expect(responses.map(r=>r.status).sort()).toEqual([200,409]);
    const winning=responses[0]!.status===200?a:b;
    expect(await (await post(tr,'/calendar',winning,3)).json()).toEqual(await responses.find(r=>r.status===200)!.json());
    expect((await post(tr,'/calendar',winning,2)).status).toBe(409);
    const before=calendar.studyCalendar(3);
    db.exec("CREATE TRIGGER fail_calendar_receipt BEFORE INSERT ON study_calendar_receipts BEGIN SELECT RAISE(ABORT,'injected'); END");
    try{expect((await post(tr,'/calendar',cmd(3,before!.timezone,1,false),3)).status).toBe(500);}
    finally{db.exec('DROP TRIGGER fail_calendar_receipt');}
    expect(calendar.studyCalendar(3)).toEqual(before);
  });
  it('returns one coherent calendar snapshot when another connection commits between row and transition reads',async()=>{
    const owner=9;
    db.exec("INSERT INTO users(id,username,password_hash,role) VALUES(9,'study-snapshot','x','user'); INSERT INTO profiles(user_id,display_name) VALUES(9,'Study')");
    const cookie=SESSION_COOKIE_NAME+'='+createSession(owner);
    const request=()=>tr.request('/calendar?owner_id=9',{headers:{Cookie:cookie}});
    const now=new Date();
    calendar.changeStudyCalendar(owner,cmd(owner,'UTC',0,false),now);
    const old=calendar.studyCalendar(owner,now)!;
    const next=calendar.shiftDay(old.day,1),zone='America/Los_Angeles';
    const effective=calendar.studyCutoff(next,zone);
    const writer=new Database(db.name);
    let injected=false;
    const prepare=db.prepare.bind(db);
    // Inject a real second-connection commit immediately after the first
    // SELECT. Both reads still use SQLite; no SQL result is fabricated.
    const spy=vi.spyOn(db,'prepare').mockImplementation(((sql:string)=>{
      const statement=prepare(sql);
      if(sql.startsWith('SELECT timezone,revision,recall_enabled FROM tactics_study_calendar')){
        const read=statement.get.bind(statement);
        vi.spyOn(statement,'get').mockImplementation((...args:unknown[])=>{
          const row=read(...args);
          if(!injected){
            injected=true;
            writer.transaction(()=>{
              writer.prepare('UPDATE tactics_study_calendar SET revision=2,recall_enabled=1 WHERE user_id=?').run(owner);
              writer.prepare('INSERT INTO study_timezone_transitions(user_id,revision,previous_day,first_day,timezone,effective_at) VALUES(?,?,?,?,?,?)').run(owner,2,old.day,next,zone,effective);
            }).immediate();
          }
          return row;
        });
      }
      return statement;
    }) as typeof db.prepare);
    try{
      const result=await request();expect(result.status).toBe(200);expect(injected).toBe(true);
      expect(await result.json()).toEqual({calendar:old});
    }finally{spy.mockRestore();writer.close();}
    expect(await (await request()).json()).toMatchObject({calendar:{revision:2,recall_enabled:true,pending:{revision:2,timezone:zone,first_day:next,effective_at:effective}}});
  });
  it('widens recall intervals, ignores premature and duplicate attempts, resets on relapse',()=>{
    let state:RecallState|null=null,day='2026-01-01';
    for(const [i,interval] of [1,3,7,14,30,30].entries()){
      const next=afterRecallTry(state,true,true,day,true);
      expect(next).toMatchObject({counts:true,recall_stage:Math.min(i+1,5),due_on:calendar.shiftDay(day,interval)});
      expect(afterRecallTry(next,false,false,day,true).counts).toBe(false);
      expect(recallDue(next,calendar.shiftDay(day,interval),true)).toBe(true);
      state=next;day=next.due_on!;
    }
    expect(afterRecallTry(state,false,false,day,true)).toMatchObject({counts:true,recall_stage:0,solved:0,due_on:calendar.shiftDay(day,1)});
    expect(afterRecallTry(null,true,false,day,true)).toMatchObject({recall_stage:0,due_on:calendar.shiftDay(day,1)});
  });
  it('replays an earlier tactics miss unrated across midnight and preserves the first rated result',()=>{
    const now=instant('2026-12-09T19:59:00Z');
    calendar.changeStudyCalendar(4,cmd(4,'Asia/Dubai'),now);
    const p=tactics.allPuzzles()[0]!;
    tactics.recordAttempt(4,p.id,false);
    db.prepare("UPDATE tactics_attempts SET created_at='2026-12-08 10:00:00' WHERE user_id=4").run();
    const offered=tactics.nextRecallPuzzle(4,null,new Set(),now);
    expect(offered.puzzle?.id).toBe(p.id);
    const command={id:p.id,owner_id:4,operation_id:randomUUID(),solved:true,played_line:p.moves,recall:offered.recall!};
    const rating=db.prepare('SELECT * FROM tactics_ratings WHERE user_id=4').get();
    const saved=tactics.recordTacticsCommand(4,command,instant('2026-12-09T20:01:00Z'));
    expect(saved).toMatchObject({status:200,body:{rated:false,recall_counted:true,recall_day:'2026-12-09',recall_stage:1,due_on:'2026-12-10'}});
    expect(tactics.recordTacticsCommand(4,command,instant('2026-12-14T00:00:00Z'))).toEqual(saved);
    expect(tactics.recordTacticsCommand(4,{...command,operation_id:randomUUID()},instant('2026-12-09T20:01:00Z'))).toMatchObject({status:200,body:{recall_counted:false}});
    expect(db.prepare('SELECT * FROM tactics_ratings WHERE user_id=4').get()).toEqual(rating);
    expect(db.prepare('SELECT solved FROM tactics_attempts WHERE user_id=4').get()).toEqual({solved:0});
    expect(tactics.tacticsRecallSummary(4,instant('2026-12-10T08:00:00Z'))).toMatchObject({scheduled:1,due:1,events:{counted:1,verified_solves:1}});
  });
  it('retains a first miss and assisted opening recall, then advances on an independent later answer',async()=>{
    calendar.changeStudyCalendar(5,cmd(5,'UTC'));
    const day=calendar.studyCalendar(5)!.day;
    const miss={owner_id:5,operation_id:randomUUID(),moves:['e4'],color:'white'};
    expect((await post(openings,'/trainer/miss',miss,5)).status).toBe(200);
    const list=await (await get(openings,'/trainer/review?owner_id=5',5)).json() as {items:import('../src/chess/openingTrainer.js').ReviewItem[]};
    const item=list.items[0]!;
    const body={owner_id:5,revision:item.revision,study_day:item.study_day,study_offer:item.study_offer,first:true,operation_id:randomUUID(),uci:'d2d4'};
    const path='/trainer/review/'+item.id;
    expect(await (await post(openings,path,body,5)).json()).toEqual({correct:false,retry:true});
    const final={...body,operation_id:randomUUID(),uci:'e2e4',first:false};
    const answer=await (await post(openings,path,final,5)).json();
    expect(answer).toMatchObject({correct:true,assisted:true,streak:0,due_on:calendar.shiftDay(day,1)});
    expect(await (await post(openings,path,final,5)).json()).toEqual(answer);
    expect((await post(openings,path,{...final,operation_id:randomUUID()},5)).status).toBe(409);
    const next=opening.answerReview(5,item.id,'e2e4',calendar.shiftDay(day,1));
    expect(next).toMatchObject({correct:true,assisted:false,streak:1,due_on:calendar.shiftDay(day,2)});
    expect(opening.openingPracticeSummary(5)).toMatchObject({scheduled:1,events:{counted:2,first_answer_correct:1,corrected_after_retry:1}});
    expect(opening.openingPracticeSummary(2)).toMatchObject({scheduled:0,events:{counted:0}});
  });
  it('persists exact personal recall evidence and replays the committed result after reanalysis',async()=>{
    db.exec("INSERT INTO games(id,user_id,source,pgn,result,user_color) VALUES(1,5,'imported','1. f3 e5 2. g4 0-1','loss','white')");
    saveFixtureAnalysis(db,1,{scores:[0,0,0,-700],best:{3:'e4'}});
    const data=await (await get(train,'/next?owner_id=5&game_id=1&ply=3',5)).json() as {puzzle:Record<string,unknown>};
    const {game_id,ply,source_revision,analysis_generation,analysis_epoch,evidence_digest,study_day,study_offer}=data.puzzle;
    const body={game_id,ply,source_revision,analysis_generation,analysis_epoch,evidence_digest,study_day,study_offer,owner_id:5,operation_id:randomUUID(),solved:true,attempted_uci:'e2e4',played_line:['e2e4']};
    const saved=await post(train,'/attempt',body,5);
    expect(saved.status).toBe(200);const receipt=await saved.json();
    expect(receipt).toMatchObject({counted:true,verification:'canonical_line',due_on:calendar.shiftDay(String(study_day),1)});
    expect(db.prepare('SELECT recall_stage,expected_line_json,evidence_digest FROM personal_practice_events WHERE operation_id=?').get(body.operation_id)).toEqual({recall_stage:1,expected_line_json:'["e2e4"]',evidence_digest});
    saveFixtureAnalysis(db,1,{scores:[0,0,0,-700],best:{3:'d4'}});
    expect(await (await post(train,'/attempt',body,5)).json()).toEqual(receipt);
    expect((await post(train,'/attempt',{...body,operation_id:randomUUID()},5)).status).toBe(409);
  });
  it('fences personal offers across calendar creation and same-day revision changes, but replays committed receipts',async()=>{
    db.exec("INSERT INTO games(id,user_id,source,pgn,result,user_color) VALUES(60,6,'imported','1. f3 e5 2. g4 0-1','loss','white')");
    saveFixtureAnalysis(db,60,{scores:[0,0,0,-700],best:{3:'e4'}});
    const offer=async()=>{
      const {puzzle}=await (await get(train,'/next?owner_id=6&game_id=60&ply=3',6)).json() as {puzzle:Record<string,unknown>};
      const {game_id,ply,source_revision,analysis_generation,analysis_epoch,evidence_digest,study_day,study_offer}=puzzle;
      return {game_id,ply,source_revision,analysis_generation,analysis_epoch,evidence_digest,study_day,study_offer,owner_id:6,operation_id:randomUUID(),solved:true,attempted_uci:'e2e4',played_line:['e2e4']};
    };
    const legacy=await offer();expect(legacy.study_day).toBeUndefined();
    expect((await post(tr,'/calendar',cmd(6,'UTC'),7)).status).toBe(200);
    expect((await post(train,'/attempt',legacy,6)).status).toBe(409);
    const current=await offer(),saved=await post(train,'/attempt',current,6);
    expect(saved.status).toBe(200);const receipt=await saved.json();
    expect((await post(tr,'/calendar',cmd(6,'UTC',1,false),7)).status).toBe(200);
    expect(await (await post(train,'/attempt',current,6)).json()).toEqual(receipt);
    expect((await post(train,'/attempt',{...current,operation_id:randomUUID()},6)).status).toBe(409);
    expect((await post(train,'/attempt',{...current,operation_id:randomUUID(),study_day:undefined,study_offer:undefined},6)).status).toBe(409);
    expect(db.prepare('SELECT study_calendar_revision,counted FROM personal_practice_events WHERE user_id=6').all()).toEqual([{study_calendar_revision:1,counted:1}]);
    const fresh=await offer();expect(fresh.study_day).toBe(current.study_day);expect(fresh.study_offer).not.toBe(current.study_offer);
    expect(await (await post(train,'/attempt',fresh,7)).json()).toMatchObject({counted:false});
    expect(db.prepare('SELECT study_calendar_revision,counted FROM personal_practice_events WHERE user_id=6 ORDER BY id').all()).toEqual([{study_calendar_revision:1,counted:1},{study_calendar_revision:2,counted:0}]);
  });
  it('rejects a tactics recall offer after opt-out/opt-in ABA, preserving rated history and exact receipt provenance',()=>{
    const now=instant('2026-12-09T12:00:00Z'),owner=7;
    calendar.changeStudyCalendar(owner,cmd(owner,'UTC'),now);
    const p=tactics.allPuzzles()[0]!;tactics.recordAttempt(owner,p.id,false);
    db.prepare("UPDATE tactics_attempts SET created_at='2026-12-08 00:00:00' WHERE user_id=?").run(owner);
    const old=tactics.nextRecallPuzzle(owner,null,new Set(),now).recall!;
    expect(old).toBeTruthy();
    calendar.changeStudyCalendar(owner,cmd(owner,'UTC',1,false),now);
    calendar.changeStudyCalendar(owner,cmd(owner,'UTC',2,true),now);
    const body={id:p.id,owner_id:owner,operation_id:randomUUID(),solved:true,played_line:p.moves,recall:old};
    expect(tactics.recordTacticsCommand(owner,body,now)).toEqual({status:409,body:{error:'recall_stale'}});
    const next=tactics.nextRecallPuzzle(owner,null,new Set(),now).recall!;
    expect(next.day).toBe(old.day);expect(next.offer).not.toBe(old.offer);
    const valid={...body,recall:next,operation_id:randomUUID()};
    const saved=tactics.recordTacticsCommand(owner,valid,now);
    expect(saved).toMatchObject({status:200,body:{rated:false,recall_counted:true}});
    calendar.changeStudyCalendar(owner,cmd(owner,'UTC',3,false),now);
    expect(tactics.recordTacticsCommand(owner,valid,now)).toEqual(saved);
    expect(db.prepare('SELECT study_calendar_revision,recall_counted FROM tactics_practice_receipts WHERE user_id=?').all(owner)).toEqual([{study_calendar_revision:3,recall_counted:1}]);
    expect(db.prepare('SELECT solved FROM tactics_attempts WHERE user_id=?').get(owner)).toEqual({solved:0});
  });
  it('retains same-day first misses through calendar changes without misattributing a prior-day miss to a later review',async()=>{
    const owner=8;calendar.changeStudyCalendar(owner,cmd(owner,'UTC'));
    const day=calendar.studyCalendar(owner)!.day;
    const drill={owner_id:owner,operation_id:randomUUID(),moves:['e4'],color:'white'};
    expect((await post(openings,'/trainer/miss',drill,9)).status).toBe(200);
    const getItem=async()=>((await (await get(openings,'/trainer/review?owner_id=8',9)).json()) as {items:import('../src/chess/openingTrainer.js').ReviewItem[]}).items[0]!;
    const old=await getItem(),path='/trainer/review/'+old.id;
    const first={owner_id:owner,revision:old.revision,study_day:old.study_day,study_offer:old.study_offer,operation_id:randomUUID(),first:true,uci:'d2d4'};
    expect(await (await post(openings,path,first,9)).json()).toEqual({correct:false,retry:true});
    // Repeated first-answer claims cannot manufacture more first misses.
    const duplicate={...first,operation_id:randomUUID(),uci:'g1f3'};
    expect(await (await post(openings,path,duplicate,9)).json()).toEqual({correct:false,retry:true});
    expect(db.prepare("SELECT COUNT(*) n FROM opening_practice_events WHERE user_id=? AND card_id=? AND verdict='first_miss'").get(owner,old.id)).toEqual({n:1});
    calendar.changeStudyCalendar(owner,cmd(owner,'UTC',1));
    expect((await post(openings,'/trainer/miss',drill,9)).status).toBe(200);
    expect(db.prepare('SELECT study_day,study_calendar_revision FROM opening_practice_events WHERE user_id=? AND operation_id=?').get(owner,drill.operation_id)).toEqual({study_day:day,study_calendar_revision:1});
    expect(await (await post(openings,path,first,9)).json()).toEqual({correct:false,retry:true});
    expect((await post(openings,path,{...first,operation_id:randomUUID(),uci:'e2e4'},9)).status).toBe(409);
    // Another drill refreshes the same position/card while the original
    // wrong-answer event remains immutable, including its old revision.
    expect((await post(openings,'/trainer/miss',{owner_id:owner,operation_id:randomUUID(),moves:['e4'],color:'white'},9)).status).toBe(200);
    const fresh=await getItem();expect(fresh.study_offer).not.toBe(old.study_offer);expect(fresh.revision).toBe(old.revision+1);
    const answer={...first,revision:fresh.revision,study_day:fresh.study_day,study_offer:fresh.study_offer,operation_id:randomUUID(),uci:'e2e4'};
    expect(await (await post(openings,path,answer,9)).json()).toMatchObject({correct:true,assisted:true,streak:0});
    expect(db.prepare("SELECT verdict,study_calendar_revision,counted FROM opening_practice_events WHERE user_id=? AND operation_id IN (?,?) ORDER BY id").all(owner,first.operation_id,answer.operation_id)).toEqual([{verdict:'first_miss',study_calendar_revision:1,counted:0},{verdict:'assisted_recall',study_calendar_revision:2,counted:1}]);
    expect(await (await post(openings,path,duplicate,9)).json()).toEqual({correct:false,retry:true});
    opening.recordMiss(owner,{moves:['d4'],color:'white'},day);
    const card=opening.dueReviews(owner,day).find(r=>r.moves.length===0)!;
    const row=opening.reviewRow(owner,card.id,day)!;
    opening.recordFirstOpeningMiss(owner,row,'e2e4',day,randomUUID(),2);
    expect(opening.answerReview(owner,card.id,'d2d4',calendar.shiftDay(day,1))).toMatchObject({correct:true,assisted:false,streak:1});
  });
});
