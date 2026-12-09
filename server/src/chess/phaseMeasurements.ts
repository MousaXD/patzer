import type { GamePhase } from '../types.js';

export type PhaseTotals=Record<GamePhase,{sum:number;n:number}>;
/** Canonical nullable measurement. Zero is a measured score only when its
 * denominator is positive; legacy numeric projections remain compatible. */
export function phaseMeasurements(totals:PhaseTotals){
  const measurement=(phase:GamePhase)=>{
    const {n,sum}=totals[phase];
    return {samples:n,accuracy:n>0?Math.round(sum/n*10)/10:null};
  };
  return {version:1 as const,unit:'percent' as const,denominator:'games_with_measured_player_phase' as const,
    phases:{opening:measurement('opening'),middlegame:measurement('middlegame'),endgame:measurement('endgame')}};
}
