import {randomUUID} from 'node:crypto';
import { saveFixtureAnalysis } from './fixtures/admittedAnalysis.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Exercise Plan's real Hono handlers and chess activity against an isolated DB.
const scratch = mkdtempSync(join(tmpdir(), 'patzer-agent-d-plan-'));
process.env.DB_PATH = join(scratch, 'plan.db');

let db: typeof import('../src/db.js')['db'];
let plan: typeof import('../src/routes/plan.js')['default'];
let tactics: typeof import('../src/chess/tactics.js');
let cookie: (userId: number) => string;

async function goals(userId: number): Promise<{ goals: {
  id: number; kind: string; status: string; target: number; progress: number;
}[] }> {
  const response = await plan.request('/', { headers: { Cookie: cookie(userId) } });
  expect(response.status).toBe(200);
  return response.json() as Promise<{ goals: {
    id: number; kind: string; status: string; target: number; progress: number;
  }[] }>;
}

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  plan = (await import('../src/routes/plan.js')).default;
  tactics = await import('../src/chess/tactics.js');
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  cookie = (userId) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(userId))}`;
  db.prepare(`INSERT INTO users (id,username,password_hash,role) VALUES
    (1,'practice-player','x','user'), (2,'completed-player','x','user'),
    (3,'expired-player','x','user'), (4,'other-player','x','user'),
    (5,'late-activity','x','user'), (6,'late-completion','x','user'),
    (7,'streak-player','x','user'), (8,'unobserved-streak','x','user'),
    (9,'opening-player','x','user'), (10,'seed-source','x','user'),
    (11,'accuracy-source','x','user'), (12,'review-source','x','user')`).run();
  db.prepare(`INSERT INTO profiles (user_id,display_name) VALUES
    (1,'Practice Player'), (2,'Completed Player'),
    (3,'Expired Player'), (4,'Other Player'),
    (5,'Late Activity'), (6,'Late Completion'), (7,'Streak Player'),
    (8,'Unobserved Streak'), (9,'Opening Player'),
    (10,'Seed Source'), (11,'Accuracy Source'), (12,'Review Source')`).run();
});

afterAll(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(scratch, { recursive: true, force: true });
});

describe('weekly Plan uses real play and training progress', () => {
  it('offers only current distinct recurring evidence, persists explicit objectives and counts exact post-selection verified events',async()=>{
    const uid=115;
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(?,'focus-fixture','x','user')").run(uid);
    db.prepare("INSERT INTO profiles(user_id,display_name) VALUES(?,'Focus fixture')").run(uid);
    const created=(db.prepare('SELECT created_at FROM users WHERE id=?').get(uid) as {created_at:string}).created_at;
    const headers={Cookie:cookie(uid),'Content-Type':'application/json','X-Patzer-Account-Created-At':created};
    const preview=async()=>{const res=await plan.request('/focus',{headers});expect(res.status).toBe(200);return (await res.json() as {offer:{offer_hash:string;objective:{affected_games:number;positions:Array<{game_id:number;ply:number;source_revision:number;analysis_generation:number;analysis_epoch:number}>}}|null}).offer;};
    expect(await preview()).toBeNull();
    for(const id of [1151,1152,1153]){
      db.prepare("INSERT INTO games(id,user_id,source,pgn,user_color,result,end_time) VALUES(?,?,'imported','1. f3 e5 2. g4 0-1','white','loss','2026-12-01')").run(id,uid);
      saveFixtureAnalysis(db,id,{scores:[0,-500,0,-700],best:{1:'e4',3:'e4'}});
    }
    const offer=(await preview())!;expect(offer.objective.affected_games).toBe(3);expect(offer.objective.positions).toHaveLength(3);
    const event=db.prepare(`INSERT INTO personal_practice_events(user_id,game_id,ply,source_revision,analysis_generation,analysis_epoch,fen,solution_uci,study_day,reported_solved,verification,counted,done,operation_id,request_hash) VALUES(?,?,?,?,?,?,'fixture','e2e4','2026-12-01',1,?,0,1,?,'fixture')`);
    const record=(p:typeof offer.objective.positions[number],verification='canonical_line')=>event.run(uid,p.game_id,p.ply,p.source_revision,p.analysis_generation,p.analysis_epoch,verification,randomUUID());
    record(offer.objective.positions[0]!);
    const post=(command:unknown)=>plan.request('/focus',{method:'POST',headers,body:JSON.stringify(command)});
    const command={owner_id:uid,operation_id:randomUUID(),offer_hash:offer.offer_hash};
    expect((await post({...command,offer_hash:'0'.repeat(64)})).status).toBe(409);
    const accepted=await post(command);expect(accepted.status).toBe(200);const receipt=await accepted.json() as {goal_id:number};
    expect(await (await post(command)).json()).toEqual(receipt);
    expect((await post({...command,operation_id:randomUUID()})).status).toBe(409);
    const progress=async()=> (await goals(uid)).goals.find(g=>g.id===receipt.goal_id)?.progress;
    expect(await progress()).toBe(0);
    const p=offer.objective.positions[0]!;record(p,'self_reported');record({...p,analysis_epoch:p.analysis_epoch+1});expect(await progress()).toBe(0);
    record(p);record(p);expect(await progress()).toBe(1);
    db.prepare("UPDATE games SET pgn='1. e4 e5 *' WHERE id=?").run(p.game_id);
    expect(await progress()).toBe(1);
  });


  it('credits distinct daily successes within the goal window even after a rated failure', async () => {
    const {computeProgress}=await import('../src/chess/goals.js');
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(113,'daily-goal','x','user')").run();
    const insert=db.prepare('INSERT INTO tactics_attempts(user_id,puzzle_id,solved,rating_before,rating_after,created_at) VALUES(113,?,?,1200,1200,?)');
    insert.run('one',0,'2026-11-02');insert.run('two',1,'2026-11-03');
    const assignment=db.prepare("INSERT INTO tactics_daily_assignments(user_id,day,timezone,cutoff_utc,selection_rating,eligible_count) VALUES(113,?,'UTC',?,1200,1)");
    const complete=db.prepare("INSERT INTO tactics_daily_completions(user_id,day,puzzle_id,solved,verification,operation_id,completed_at) VALUES(113,?,?,1,'canonical_line',?,?)");
    for(const [day,id] of [['2026-11-04','one'],['2026-11-05','two'],['2026-11-08','outside']]){assignment.run(day,day);complete.run(day,id,id,day);}
    expect(computeProgress(db,113,{id:1,user_id:113,kind:'puzzles_solve',title:'',description:'',target:3,metadata:null,status:'active',created_at:'2026-11-01',completes_at:'2026-11-08',completed_at:null})).toBe(2);
  });

  it('maintenance reconciles overdue earned goals before expiring them', async () => {
    const { pruneStaleRows } = await import('../src/db.js');
    db.prepare(`INSERT INTO goals(user_id,kind,title,description,target,status,created_at,completes_at)
      VALUES(4,'win_streak','Maintenance goal','Past week',1,'active',datetime('now','-9 days'),datetime('now','-2 days'))`).run();
    db.prepare(`INSERT INTO games(id,user_id,source,pgn,white,black,result,end_time,user_color)
      VALUES(4401,4,'played','','Other Player','Bot','win',datetime('now','-4 days'),'white')`).run();
    pruneStaleRows();
    expect(db.prepare("SELECT status FROM goals WHERE title='Maintenance goal'").get()).toEqual({status:'completed'});
    pruneStaleRows();
    expect(db.prepare("SELECT status FROM goals WHERE title='Maintenance goal'").get()).toEqual({status:'completed'});
  });

  it('regenerate latches earned goals and rolls back closure when seeding fails', async () => {
    db.prepare(`INSERT INTO goals(user_id,kind,title,description,target,status,created_at,completes_at)
      VALUES(4,'win_streak','Earned before regenerate','Current week',1,'active',datetime('now','-1 day'),datetime('now','+6 days'))`).run();
    db.prepare(`INSERT INTO games(id,user_id,source,pgn,white,black,result,end_time,user_color)
      VALUES(4402,4,'played','','Other Player','Bot','win',datetime('now','-1 hour'),'white')`).run();
    db.exec("CREATE TRIGGER fail_goal_seed BEFORE INSERT ON goals WHEN NEW.user_id=4 BEGIN SELECT RAISE(ABORT,'injected seed failure'); END");
    try {
      const response=await plan.request('/regenerate',{method:'POST',headers:{Cookie:cookie(4)}});
      expect(response.status).toBe(500);
      expect(db.prepare("SELECT status FROM goals WHERE title='Earned before regenerate'").get()).toEqual({status:'active'});
    } finally { db.exec('DROP TRIGGER fail_goal_seed'); }
    const response=await plan.request('/regenerate',{method:'POST',headers:{Cookie:cookie(4)}});
    expect(response.status).toBe(200);
    expect(db.prepare("SELECT status FROM goals WHERE title='Earned before regenerate'").get()).toEqual({status:'completed'});
  });

  it('credits one solved Lichess tactic plus one solved personal puzzle without double counting', async () => {
    db.prepare(`INSERT INTO goals
      (user_id,kind,title,description,target,status,created_at,completes_at)
      VALUES (1,'puzzles_solve','Solve 2 puzzles','Training goal',2,'active',
        datetime('now','-1 day'), datetime('now','+6 days'))`).run();
    const puzzle = tactics.allPuzzles().find((p) => p.rating >= 1150 && p.rating <= 1250)!;
    const solved = tactics.recordAttempt(1, puzzle.id, true)!;
    expect(solved.rated).toBe(true);
    const other = tactics.recordAttempt(4, tactics.allPuzzles()[1]!.id, true)!;
    expect(other.rated).toBe(true);

    let planGoals = (await goals(1)).goals;
    expect(planGoals).toHaveLength(1);
    expect(planGoals[0]).toMatchObject({ kind: 'puzzles_solve', target: 2, progress: 1, status: 'active' });

    db.prepare("INSERT INTO games(id,user_id,source,pgn,white,black,result,user_color) VALUES (101,1,'played','','Practice Player','Bot','win','white')").run();
    db.prepare(`INSERT INTO puzzle_attempts
      (user_id,game_id,ply,fen,solution_uci,solved,last_day)
      VALUES (1,101,1,'8/8/8/8/8/8/8/8 w - - 0 1','e2e4',1,'2026-11-12')`).run();

    planGoals = (await goals(1)).goals;
    expect(planGoals).toHaveLength(1);
    expect(planGoals[0]).toMatchObject({ progress: 2, target: 2, status: 'completed' });
    expect(tactics.recordAttempt(1, puzzle.id, true)?.rated).toBe(false);
    expect((await goals(1)).goals).toHaveLength(1);
  });

  it('does not invent another set of goals after the current week is fully completed', async () => {
    db.prepare(`INSERT INTO goals
      (user_id,kind,title,description,target,status,created_at,completes_at,completed_at)
      VALUES (2,'review_games','Reviewed','Completed week',1,'completed',
        datetime('now','-1 day'),datetime('now','+6 days'),datetime('now'))`).run();
    const first = await goals(2);
    expect(first.goals).toHaveLength(1);
    expect(first.goals[0].status).toBe('completed');
    expect((await goals(2)).goals).toHaveLength(1);
  });

  it('expires an unfinished week and seeds the next, retaining the old goal as history', async () => {
    db.prepare(`INSERT INTO goals
      (user_id,kind,title,description,target,status,created_at,completes_at)
      VALUES (3,'puzzles_solve','Old goal','Last week',10,'active',
        datetime('now','-9 days'),datetime('now','-2 days'))`).run();
    const results = await goals(3);
    expect(results.goals.find((g) => g.kind === 'puzzles_solve' && g.status === 'expired')).toBeTruthy();
    expect(results.goals.filter((g) => g.status === 'active').length).toBeGreaterThanOrEqual(3);
    expect((await goals(3)).goals.length).toBe(results.goals.length);
  });

  it('does not credit activity that happened after the weekly deadline to an expired goal', async () => {
    db.prepare(`INSERT INTO goals
      (user_id,kind,title,description,target,status,created_at,completes_at)
      VALUES (5,'puzzles_solve','Old goal','Last week',1,'active',
        datetime('now','-9 days'), datetime('now','-2 days'))`).run();
    const puzzle = tactics.allPuzzles()[5]!;
    expect(tactics.recordAttempt(5, puzzle.id, true)?.rated).toBe(true);
    const outcome = (await goals(5)).goals;
    const old = outcome.find((g) => g.target === 1 && g.kind === 'puzzles_solve');
    expect(old).toMatchObject({ kind: 'puzzles_solve', status: 'expired', progress: 0 });
    expect(outcome.some((g) => g.status === 'active')).toBe(true);
  });

  it('recognizes an achieved deadline-bound goal even if Plan was not opened that week', async () => {
    db.prepare(`INSERT INTO goals
      (user_id,kind,title,description,target,status,created_at,completes_at)
      VALUES (6,'puzzles_solve','A week ago','Achieved offline',1,'active',
        datetime('now','-9 days'),datetime('now','-2 days'))`).run();
    const puzzle = tactics.allPuzzles()[6]!;
    expect(tactics.recordAttempt(6, puzzle.id, true)?.rated).toBe(true);
    // The record was genuinely created during the old window; only the page
    // was opened after the deadline. Backdate data in this disposable DB.
    db.prepare(`UPDATE tactics_attempts SET created_at=datetime('now','-5 days')
      WHERE user_id=6 AND puzzle_id=?`).run(puzzle.id);
    const outcome = (await goals(6)).goals;
    const achieved = outcome.find((g) => g.target === 1);
    expect(achieved).toMatchObject({ kind: 'puzzles_solve', status: 'completed', progress: 1 });
    expect(outcome.some((g) => g.status === 'active')).toBe(true);
    expect(db.prepare(`SELECT status,completed_at FROM goals WHERE user_id=6 AND target=1`).get())
      .toMatchObject({ status: 'completed' });
  });

  it('keeps an earned win-streak goal completed after later games break the ongoing streak', async () => {
    db.prepare(`INSERT INTO goals
      (user_id,kind,title,description,target,status,created_at,completes_at)
      VALUES (7,'win_streak','Win one game','Goal',1,'active',
        datetime('now','-1 day'),datetime('now','+6 days'))`).run();
    db.prepare(`INSERT INTO games
      (id,user_id,source,pgn,white,black,result,end_time,user_color)
      VALUES (701,7,'played','','Streak Player','Bot','win',datetime('now','-30 minutes'),'white')`).run();
    expect((await goals(7)).goals).toMatchObject([{ kind: 'win_streak',status: 'completed',progress: 1 }]);
    db.prepare(`INSERT INTO games
      (id,user_id,source,pgn,white,black,result,end_time,user_color)
      VALUES (702,7,'played','','Streak Player','Bot','loss',datetime('now','-10 minutes'),'white')`).run();
    expect((await goals(7)).goals).toMatchObject([{ kind: 'win_streak',status: 'completed',progress: 1 }]);
  });

  it('recognizes a best streak achieved this week even when Plan was not opened before the next loss', async () => {
    db.prepare(`INSERT INTO goals
      (user_id,kind,title,description,target,status,created_at,completes_at)
      VALUES (8,'win_streak','Win two games in a row','Goal',2,'active',
        datetime('now','-1 day'),datetime('now','+6 days'))`).run();
    const insert = db.prepare(`INSERT INTO games
      (id,user_id,source,pgn,white,black,result,end_time,user_color)
      VALUES (?,8,'played','','Unobserved Streak','Bot',?,datetime('now',?),'white')`);
    insert.run(801,'win','-3 hours');
    insert.run(802,'win','-2 hours');
    insert.run(803,'loss','-1 hour');
    expect((await goals(8)).goals).toMatchObject([{ kind: 'win_streak',status: 'completed',progress: 2 }]);
  });

  it('does not reward importing old games as fresh opening practice', async () => {
    db.prepare(`INSERT INTO goals
      (user_id,kind,title,description,target,metadata,status,created_at,completes_at)
      VALUES (9,'opening_play','Play the Italian Game','Practice the opening',2,
        '{"eco":"C50","color":"white"}','active',datetime('now','-1 day'),datetime('now','+6 days'))`).run();
    // Both rows are imported *during* this goal. Only the game actually
    // played in the goal's window should count toward "Play N games".
    db.prepare(`INSERT INTO games(id,user_id,source,pgn,white,black,result,user_color,eco,end_time)
      VALUES (901,9,'chesscom','','Opening Player','Bot','win','white','C50',datetime('now','-50 days'))`).run();
    expect((await goals(9)).goals).toMatchObject([{ kind: 'opening_play',progress: 0,status: 'active' }]);
    db.prepare(`INSERT INTO games(id,user_id,source,pgn,white,black,result,user_color,eco,end_time)
      VALUES (902,9,'played','','Opening Player','Bot','win','white','C50',datetime('now','-30 minutes'))`).run();
    expect((await goals(9)).goals).toMatchObject([{ kind: 'opening_play',progress: 1,status: 'active' }]);
    db.prepare(`INSERT INTO games(id,user_id,source,pgn,white,black,result,user_color,eco,end_time)
      VALUES (903,9,'lichess','','Opening Player','Bot','win','white','C50',datetime('now','+9 days'))`).run();
    expect((await goals(9)).goals).toMatchObject([{ kind: 'opening_play',progress: 1,status: 'active' }]);
  });

  it('does not suggest an accuracy goal until at least one analysis is current and attributable', async () => {
    const { SCORING_VERSION } = await import('../src/chess/classifier.js');
    db.prepare(`INSERT INTO games(id,user_id,source,pgn,white,black,result,user_color)
      VALUES (1001,10,'played','1. e4 e5','Seed Source','Bot','win','white')`).run();
    db.prepare(`INSERT INTO analyses(game_id,depth,moves_json,accuracy_white,scoring_version,created_at)
      VALUES (1001,14,'[]',92,?,datetime('now','-1 hour'))`).run(SCORING_VERSION);
    db.prepare(`INSERT INTO games(id,user_id,source,pgn,white,black,result,user_color)
      VALUES (1002,10,'played','1. d4 d5','Unknown Player','Bot','win',NULL)`).run();
    db.prepare(`INSERT INTO analyses(game_id,depth,moves_json,accuracy_white,scoring_version,
      source_hash,source_revision,analysis_generation,created_at)
      VALUES (1002,14,'[]',95,?,'valid-but-unattributed',0,1,datetime('now','-1 hour'))`).run(SCORING_VERSION);

    const initial = (await goals(10)).goals;
    expect(initial.some((g) => g.kind === 'accuracy')).toBe(false);

    // A current stamp alone cannot make an empty analysis valid.
    db.prepare(`UPDATE analyses SET source_hash='fresh-fixture',source_revision=0,analysis_generation=1 WHERE game_id=1001`).run();
    const invalid = await plan.request('/regenerate',{method:'POST',headers:{Cookie:cookie(10)}});
    expect((await invalid.json() as {goals:{kind:string;status:string}[]}).goals.some(g=>g.kind==='accuracy'&&g.status==='active')).toBe(false);
    saveFixtureAnalysis(db,1001);
    db.prepare("UPDATE analyses SET created_at=datetime('now','-1 minute') WHERE game_id=1001").run();
    const regenerate = await plan.request('/regenerate', { method: 'POST', headers: { Cookie: cookie(10) } });
    expect(regenerate.status).toBe(200);
    const result = await regenerate.json() as { goals: { kind: string; status: string; progress: number }[] };
    expect(result.goals.some((g) => g.kind === 'accuracy' && g.status === 'active' && g.progress === 0)).toBe(true);
  });

  it('does not award high-accuracy progress from an obsolete analysis after a PGN edit', async () => {
    const { SCORING_VERSION } = await import('../src/chess/classifier.js');
    db.prepare(`INSERT INTO goals
      (user_id,kind,title,description,target,metadata,status,created_at,completes_at)
      VALUES (11,'accuracy','Earn a high accuracy','Current game analysis',1,
        '{"min_accuracy":75}','active',datetime('now','-1 day'),datetime('now','+6 days'))`).run();
    db.prepare(`INSERT INTO games(id,user_id,source,pgn,white,black,result,user_color)
      VALUES (1101,11,'played','1. e4 e5','Accuracy Source','Bot','win','white')`).run();
    db.prepare(`INSERT INTO analyses(game_id,depth,moves_json,accuracy_white,scoring_version,
      source_hash,source_revision,analysis_generation)
      VALUES (1101,14,'[]',91,?,'old-fixture',0,1)`).run(SCORING_VERSION);
    db.prepare(`UPDATE games SET pgn='1. d4 d5' WHERE id=1101`).run();

    expect((await goals(11)).goals).toMatchObject([{ kind: 'accuracy',status: 'active',progress: 0 }]);
    saveFixtureAnalysis(db,1101);
    // A corrupt scalar with an otherwise valid stamp must not earn a latch.
    db.prepare('UPDATE analyses SET accuracy_white=91 WHERE game_id=1101').run();
    expect((await goals(11)).goals).toMatchObject([{kind:'accuracy',status:'active',progress:0}]);
    saveFixtureAnalysis(db,1101);
    expect((await goals(11)).goals).toMatchObject([{ kind: 'accuracy',status: 'completed',progress: 1 }]);
  });

  it('does not count legacy or source-obsolete analyses as completed review work', async () => {
    const { SCORING_VERSION } = await import('../src/chess/classifier.js');
    db.prepare(`INSERT INTO goals
      (user_id,kind,title,description,target,status,created_at,completes_at)
      VALUES (12,'review_games','Analyze two games','Current engine analysis',2,'active',
        datetime('now','-1 day'),datetime('now','+6 days'))`).run();
    const addGame = db.prepare(`INSERT INTO games
      (id,user_id,source,pgn,white,black,result,user_color)
      VALUES (?,12,'played',?,'Review Source','Bot','win','white')`);
    addGame.run(1201,'1. e4 e5');
    addGame.run(1202,'1. d4 d5');
    const addAnalysis = db.prepare(`INSERT INTO analyses
      (game_id,depth,moves_json,scoring_version,source_hash,source_revision,analysis_generation)
      VALUES (?,14,'[]',?,?,0,?)`);
    addAnalysis.run(1201,SCORING_VERSION,null,0);  // Legacy/unverified
    saveFixtureAnalysis(db,1202);

    expect((await goals(12)).goals).toMatchObject([{
      kind: 'review_games', progress: 1, status: 'active',
    }]);
    db.prepare(`UPDATE games SET pgn = '1. Nf3 d5' WHERE id=1202`).run();
    expect((await goals(12)).goals).toMatchObject([{
      kind: 'review_games', progress: 0, status: 'active',
    }]);

    saveFixtureAnalysis(db,1202);
    expect((await goals(12)).goals).toMatchObject([{
      kind: 'review_games', progress: 1, status: 'active',
    }]);

    saveFixtureAnalysis(db,1201);
    expect((await goals(12)).goals).toMatchObject([{
      kind: 'review_games', progress: 2, status: 'completed',
    }]);
  });
});

describe('owner-scoped plan regeneration receipts', () => {
  it('rolls back closure and seeds on receipt failure, deduplicates retries, and preserves later plans', async () => {
    const userId = 13;
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(13,'receipt-player','x','user')").run();
    db.prepare("INSERT INTO profiles(user_id,display_name) VALUES(13,'Receipt Player')").run();
    const post = (operation_id: string, owner_id = userId) => plan.request('/regenerate', {
      method:'POST', headers:{Cookie:cookie(userId),'Content-Type':'application/json'}, body:JSON.stringify({operation_id,owner_id}),
    });
    const first = '00000000-0000-4000-8000-000000000001';
    const second = '00000000-0000-4000-8000-000000000002';
    const old = await goals(userId);
    db.exec("CREATE TRIGGER fail_regeneration_receipt BEFORE INSERT ON plan_regeneration_receipts WHEN NEW.user_id=13 BEGIN SELECT RAISE(ABORT,'injected receipt failure'); END");
    try {
      expect((await post(first)).status).toBe(500);
      expect((await goals(userId)).goals).toEqual(old.goals);
    } finally { db.exec('DROP TRIGGER fail_regeneration_receipt'); }
    expect((await post(first, 12)).status).toBe(409);
    const replies = await Promise.all([post(first),post(first)]);
    expect(replies.map(r=>r.status)).toEqual([200,200]);
    const [a,b] = await Promise.all(replies.map(r=>r.json())) as {regeneration:{goal_ids:number[]}}[];
    expect(a.regeneration).toEqual(b.regeneration);
    const count = (db.prepare('SELECT COUNT(*) n FROM goals WHERE user_id=13').get() as {n:number}).n;
    expect(count).toBe(old.goals.length+a.regeneration.goal_ids.length);
    expect(db.prepare("SELECT COUNT(DISTINCT created_at || ':' || completes_at) n FROM goals WHERE user_id=13 AND status='active'").get()).toEqual({n:1});
    expect((await post(second)).status).toBe(200);
    const later = await goals(userId);
    const replay = await post(first);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({regeneration:a.regeneration,goals:later.goals});
    expect((await goals(userId)).goals).toEqual(later.goals);
  });
});
