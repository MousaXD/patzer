import { afterAll, describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EngineEval } from '../src/chess/stockfish.js';

const fixture = mkdtempSync(join(tmpdir(), 'patzer-live-score-'));
process.env.DB_PATH = join(fixture, 'fixture.db');
const { quickClassify } = await import('../src/ws/play.js');
const { db } = await import('../src/db.js');
afterAll(() => { db.close(); rmSync(fixture, {recursive:true, force:true}); });

const score = (cp:number|null, mate:number|null): EngineEval => ({ cp, mate, bestMoveUci:'e2e4', pv:['e2e4'], depth:10 });
const before = new Chess();
const after = new Chess(); after.move('e4');
function classify(pre:EngineEval, post:EngineEval, fenBefore=before.fen(), fenAfter=after.fen(), moveUci='e2e4') {
  return quickClassify({engine:{evaluate:vi.fn().mockResolvedValueOnce(pre).mockResolvedValueOnce(post)},fenBefore,fenAfter,moveUci});
}

describe('live classification requires usable score evidence', () => {
  it.each([
    score(null,null),score(NaN,null),score(null,1.5),score(null,0),score(10,2),
    score(1.5,null),score(100001,null),score(null,1000),
  ])('abstains for invalid pre or post score %j',async invalid => {
    await expect(classify(invalid,score(0,null))).rejects.toThrow('engine_invalid_score');
    await expect(classify(score(0,null),invalid)).rejects.toThrow('engine_invalid_score');
  });
  it('preserves real equality',async () => {
    expect(await classify(score(0,null),score(0,null))).toMatchObject({cp_loss:0,eval_after_cp:0});
  });
  it('does not praise a root match that drops a non-mated mover into an observed mate',async()=>{
    const board=new Chess();
    board.loadPgn('1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Nf6 5. Qd3 e5 6. dxe5 Qa5+ 7. Bd2 Qxe5 8. O-O-O *');
    const pre=board.fen();board.move('Nxe4');
    const result=await classify({...score(-55,null),bestMoveUci:'f6e4'},score(null,3),pre,board.fen(),'f6e4');
    expect(result).toMatchObject({classification:'blunder',cp_loss:1000,eval_after_cp:9970});
  });
  it('accepts actual terminal mate zero with the correct winner',async () => {
    const board=new Chess(); for(const m of ['f3','e5','g4']) board.move(m);
    const pre=board.fen(); board.move('Qh4#');
    const result=await classify({...score(null,1),bestMoveUci:'d8h4'},score(null,0),pre,board.fen(),'d8h4');
    expect(result.eval_after_cp).toBe(-10000);
  });
});
