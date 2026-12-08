import { afterAll, describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fixture = mkdtempSync(join(tmpdir(), 'patzer-coach-perspective-'));
process.env.DB_PATH = join(fixture, 'fixture.db');
const { evaluateMulti } = vi.hoisted(() => ({ evaluateMulti: vi.fn() }));
vi.mock('../src/chess/engine.js', () => ({
  createAnalysisEngine: () => ({
    start: async () => {}, setOption: async () => {},
    evaluateMulti, quit: async () => {},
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
});
