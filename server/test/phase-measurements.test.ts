import { describe, expect, it } from 'vitest';
import { phaseMeasurements } from '../src/chess/phaseMeasurements.js';
describe('canonical phase measurements',()=>{
  it('distinguishes measured zero from no samples and rounds consistently',()=>{
    expect(phaseMeasurements({opening:{sum:0,n:1},middlegame:{sum:0,n:0},endgame:{sum:217.2,n:3}})).toEqual({version:1,unit:'percent',denominator:'games_with_measured_player_phase',phases:{opening:{samples:1,accuracy:0},middlegame:{samples:0,accuracy:null},endgame:{samples:3,accuracy:72.4}}});
  });
});
