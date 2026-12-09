import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import { savedExplanation } from '../src/coach/savedExplanation.js';
import type { AnalyzedMove } from '../src/types.js';

const scratch=mkdtempSync(join(tmpdir(),'patzer-saved-coach-'));
process.env.DB_PATH=join(scratch,'test.db');
let db:typeof import('../src/db.js')['db'];
let route:typeof import('../src/routes/coach.js')['default'];
let owner:string,other:string;
let stamp:{game_id:number;ply:number;owner_id:number;source_revision:number;analysis_generation:number;analysis_epoch:number};
const pgn='1. f3 e5 2. g4 *';
beforeAll(async()=>{
  ({db}=await import('../src/db.js'));
  route=(await import('../src/routes/coach.js')).default;
  const {createSession,SESSION_COOKIE_NAME}=await import('../src/auth/sessions.js');
  const {saveFixtureAnalysis}=await import('./fixtures/admittedAnalysis.js');
  for(const id of [1,2]){
    db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(?,?,?,'user')").run(id,'saved-coach-'+id,'unused');
    db.prepare('INSERT INTO profiles(user_id,display_name) VALUES(?,?)').run(id,'Fixture '+id);
  }
  owner=SESSION_COOKIE_NAME+'='+createSession(1);other=SESSION_COOKIE_NAME+'='+createSession(2);
  db.prepare("INSERT INTO games(id,user_id,source,pgn,user_color,notes) VALUES(1,1,'imported',?,'white','private note sentinel')").run(pgn);
  saveFixtureAnalysis(db,1,{scores:[0,0,0,-700],best:{3:'e4'},pv:{3:['e4']}});
  const versions=db.prepare('SELECT g.source_revision,g.analysis_epoch,a.analysis_generation FROM games g JOIN analyses a ON a.game_id=g.id WHERE g.id=1').get() as Pick<typeof stamp,'source_revision'|'analysis_epoch'|'analysis_generation'>;
  stamp={game_id:1,ply:3,owner_id:1,...versions};
});
afterAll(()=>{db?.close();rmSync(scratch,{recursive:true,force:true});});
function request(body:unknown=stamp,cookie=owner){return route.request('/saved-explain',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(body)});}
describe('saved coach evidence',()=>{
  it('serves only admitted saved facts, checks direct mate witness, and never reads private notes into prose',async()=>{
    const status=await route.request('/status',{headers:{Cookie:owner}});
    expect(await status.json()).toMatchObject({deterministic_saved:true});
    const response=await request();expect(response.status).toBe(200);
    const body=await response.text();
    expect(body).toContain('g4');expect(body).toContain('Qh4#');expect(body).toContain('immediate checkmate');
    expect(body).not.toContain('private note sentinel');expect(body).toContain('event: done');
    expect(db.prepare('SELECT prose_json FROM analyses WHERE game_id=1').get()).toEqual({prose_json:null});
    expect((await request({...stamp,classification:'brilliant'})).status).toBe(400);
    expect((await request({...stamp,owner_id:2},other)).status).toBe(404);
    expect((await request(stamp,other)).status).toBe(404);
    expect((await request(stamp,'')).status).toBe(401);
  });
  it('explains a saved move neutrally when account ownership of White/Black is unknown',async()=>{
    const {saveFixtureAnalysis}=await import('./fixtures/admittedAnalysis.js');
    db.prepare("INSERT INTO games(id,user_id,source,pgn,user_color,notes) VALUES(2,1,'imported',?,NULL,'another private sentinel')").run(pgn);
    saveFixtureAnalysis(db,2,{scores:[0,0,0,-700],best:{3:'e4'},pv:{3:['e4']}});
    const versions=db.prepare('SELECT g.source_revision,g.analysis_epoch,a.analysis_generation FROM games g JOIN analyses a ON a.game_id=g.id WHERE g.id=2')
      .get() as Pick<typeof stamp,'source_revision'|'analysis_epoch'|'analysis_generation'>;
    const response=await request({game_id:2,ply:3,owner_id:1,...versions});
    expect(response.status).toBe(200);
    const body=await response.text();
    expect(body).toContain('Played: White g4');
    expect(body).toContain('Player side is not identified');
    expect(body).not.toContain('another private sentinel');
    expect(body).not.toMatch(/\b(your move|opponent.s move)\b/i);
    expect((await request({game_id:2,ply:3,owner_id:2,...versions},other)).status).toBe(404);
  });
  it('rejects stale revisions and an exact-payload analysis ABA',async()=>{
    expect((await request({...stamp,analysis_epoch:stamp.analysis_epoch+1})).status).toBe(409);
    const row=db.prepare('SELECT moves_json FROM analyses WHERE game_id=1').get() as {moves_json:string};
    db.prepare('UPDATE analyses SET moves_json=? WHERE game_id=1').run('[]');
    db.prepare('UPDATE analyses SET moves_json=? WHERE game_id=1').run(row.moves_json);
    expect((await request()).status).toBe(409);
  });
  it('does not label a legal historical sacrifice as forced merely from the recorded line',()=>{
    const board=new Chess();board.loadPgn('1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Nf6 5. Qd3 e5 6. dxe5 Qa5+ 7. Bd2 Qxe5 8. O-O-O Nxe4 *');
    const m=board.history({verbose:true}).at(-1)!;
    const move={ply:16,san:m.san,uci:m.lan,fen_before:m.before,fen_after:m.after,best_move_san:m.san,best_move_uci:m.lan,best_pv:[m.san],classification:'blunder',eval_before_cp:16,eval_after_cp:9970,mate_before:null,mate_after:3,centipawn_loss:1000} as AnalyzedMove;
    const answer=savedExplanation(move,8,null,'en')!;
    expect(answer.actor).toBe('black');expect(answer.player_color).toBeNull();
    expect(answer.text).toContain('blunder');expect(answer.text).toContain('Player side is not identified');
    expect(answer.text).toContain('resulting-position evaluation disagrees');
    expect(answer.text).not.toContain('Legal example line');
    expect(answer.text).not.toContain('mate in three');
  });
});
