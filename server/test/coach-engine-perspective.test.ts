import { afterAll, describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fixture = mkdtempSync(join(tmpdir(), 'patzer-coach-perspective-'));
process.env.DB_PATH = join(fixture, 'fixture.db');
const { evaluateMulti,quit } = vi.hoisted(() => ({ evaluateMulti: vi.fn(),quit:vi.fn(async()=>{}) }));
vi.mock('../src/chess/engine.js', () => ({
  createAnalysisEngine: () => ({
    start: async () => {}, setOption: async () => {},
    evaluateMulti, quit,
  }),
}));
const { explainCoaching } = await import('../src/coach/coaching.js');
const { db } = await import('../src/db.js');
afterAll(() => { db.close(); rmSync(fixture, { recursive: true, force: true }); });

describe('production coach engine adapter score perspective', () => {
  it.each([
    ['white', 120, null, 120],
    ['black', 120, null, -120],
    ['white', null, 3, 10000],
    ['black', null, 3, -10000],
    ['black', null, -3, 10000],
    ['black', null, null, null],
    ['black', 0, null, 0],
  ] as const)('converts %s STM cp=%s mate=%s once', async (color, cp, mate, expected) => {
    const c = new Chess();
    if (color === 'black') c.move('e4');
    const san = color === 'black' ? 'e5' : 'e4';
    const fen = c.fen();
    evaluateMulti.mockReset();
    evaluateMulti.mockImplementation(async (position: string) => ({
      candidates: [{ cp: position === fen ? cp : 30, mate: position === fen ? mate : null, pv: [] }],
    }));
    const result = await explainCoaching({
      fen, played_san: san, best_san: san, classification: 'best',
      userId: 1, ownMove: false,
    }, 'en', 'beginner');
    expect(result.eval_before_cp).toBe(expected);
    expect(result.eval_after_cp).toBe(color === 'black' ? 30 : -30);
  });
  it('does not release a shared owner ticket between the two searches or before teardown',async()=>{
    const path=join(fixture,'owner-ledger.db');
    const previous=process.env.STOCKFISH_SHARED_BUDGET_DB;
    process.env.STOCKFISH_SHARED_BUDGET_DB=path;
    const {runOwnerAnalysis}=await import('../src/chess/engineProcessBudget.js');
    let finish!:()=>void;
    let entered!:()=>void;
    const closing=new Promise<void>(resolve=>{entered=resolve;});
    quit.mockReset();
    quit.mockImplementationOnce(()=>{entered();return new Promise<void>(resolve=>{finish=resolve;});});
    quit.mockResolvedValue(undefined);
    evaluateMulti.mockReset();
    evaluateMulti.mockResolvedValue({candidates:[{cp:25,mate:null,pv:[]}]});
    let pending:ReturnType<typeof explainCoaching>|undefined;
    try{
      pending=explainCoaching({fen:new Chess().fen(),played_san:'e4',best_san:'e4',
        classification:'best',userId:1,ownMove:false},'en','beginner');
      await closing;
      expect(evaluateMulti).toHaveBeenCalledTimes(1);
      const duplicate=vi.fn(async()=>42);
      await expect(runOwnerAnalysis(db.name,1,duplicate)).rejects.toThrow('engine_busy');
      expect(duplicate).not.toHaveBeenCalled();
      await expect(runOwnerAnalysis(db.name,2,async()=>42)).resolves.toBe(42);
      finish();
      expect(await pending).toMatchObject({eval_before_cp:25,eval_after_cp:-25});
      expect(evaluateMulti).toHaveBeenCalledTimes(2);
      expect(quit).toHaveBeenCalledTimes(2);
      await expect(runOwnerAnalysis(db.name,1,async()=>43)).resolves.toBe(43);
    }finally{
      finish?.();
      await pending?.catch(()=>undefined);
      if(previous===undefined)delete process.env.STOCKFISH_SHARED_BUDGET_DB;
      else process.env.STOCKFISH_SHARED_BUDGET_DB=previous;
    }
  });

});
