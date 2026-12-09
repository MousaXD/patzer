import {afterAll,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const scratch=mkdtempSync(join(tmpdir(),'patzer-learning-days-'));
process.env.DB_PATH=join(scratch,'activity.db');
const {db}=await import('../src/db.js');
const {learningDayActivity}=await import('../src/chess/learningRetention.js');
afterAll(()=>{db.close();rmSync(scratch,{recursive:true,force:true});});

describe('counted study-day learning events',()=>{
  it('reports an owner-scoped, bounded calendar without inferring missing study days or mastery',()=>{
    db.exec("INSERT INTO users(id,username,password_hash,role) VALUES(1,'learner','x','user'),(2,'other','x','user')");
    db.exec("INSERT INTO games(id,user_id,source,pgn) VALUES(101,1,'played','1. e4 e5'),(102,2,'played','1. d4 d5')");
    const personal=db.prepare(`INSERT INTO personal_practice_events
      (user_id,game_id,ply,source_revision,analysis_generation,analysis_epoch,fen,solution_uci,study_day,reported_solved,verification,counted,done)
      VALUES (?,?,1,0,1,1,'fen','e2e4',?,1,'canonical_line',?,1)`);
    personal.run(1,101,'2026-11-12',1);
    personal.run(1,101,'2026-11-12',0); // not counted
    personal.run(1,101,'2026-10-15',1); // outside rolling window
    personal.run(2,102,'2026-11-12',1); // other owner
    const opening=db.prepare(`INSERT INTO opening_practice_events
      (user_id,card_id,card_revision,position,expected_uci,study_day,verdict,counted)
      VALUES (?,1,1,'epd','e2e4',?,'first_miss',?)`);
    opening.run(1,'2026-11-12',1);
    opening.run(1,'2026-11-11',1);
    opening.run(1,'2026-11-11',0);
    opening.run(2,'2026-11-12',1);
    db.prepare(`INSERT INTO tactics_daily_assignments(user_id,day,timezone,cutoff_utc,selection_rating,eligible_count)
      VALUES (1,'2026-11-12','UTC','2026-11-12 00:00:00',1200,1)`).run();
    db.prepare(`INSERT INTO tactics_daily_completions(user_id,day,puzzle_id,solved,verification,operation_id)
      VALUES (1,'2026-11-12','p1',0,'self_reported','daily-1')`).run();
    const recall=db.prepare(`INSERT INTO tactics_practice_receipts
      (user_id,operation_id,request_hash,puzzle_id,solved,verification,result_json,recall_day,recall_counted)
      VALUES (?,?, 'digest','p1',1,'canonical_line','{}',?,?)`);
    recall.run(1,'recall-1','2026-11-11',1);
    recall.run(1,'recall-2','2026-11-12',0);
    recall.run(2,'recall-3','2026-11-12',1);

    expect(learningDayActivity(1,'2026-11-12')).toEqual({
      scope:'counted_study_day_receipts',since:'2026-10-16',through:'2026-11-12',window_days:28,
      days:[
        {day:'2026-11-12',personal:1,openings:1,tactics_daily:1,tactics_recall:0},
        {day:'2026-11-11',personal:0,openings:1,tactics_daily:0,tactics_recall:1},
      ],
    });
    expect(learningDayActivity(2,'2026-11-12').days).toEqual([
      {day:'2026-11-12',personal:1,openings:1,tactics_daily:0,tactics_recall:1},
    ]);
  });
});
