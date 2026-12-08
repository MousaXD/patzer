import { describe,it,expect } from 'vitest';
import { Chess } from 'chess.js';
import { recordedTermination } from '../src/chess/recordedTermination.js';

describe('automatic draw history vs claimable draws',()=>{
  const shuffle='Nf3 Nf6 Ng1 Ng8'.split(' ');
  it('does not invent a claim on the third occurrence, proves the fifth, and refuses continuation',()=>{
    const board=new Chess();
    for(let i=0;i<2;i++)for(const m of shuffle)board.move(m);
    expect(board.isThreefoldRepetition()).toBe(true);
    expect(recordedTermination(board)).toMatchObject({valid:true,automatic:null,expected:null});
    for(let i=0;i<2;i++)for(const m of shuffle)board.move(m);
    expect(recordedTermination(board)).toMatchObject({valid:true,automatic:'fivefold_repetition',expected:'1/2-1/2'});
    board.move('e4');
    expect(recordedTermination(board)).toMatchObject({valid:false,automatic:'fivefold_repetition'});
  });
  it('uses halfmove counter and gives checkmate precedence at 150',()=>{
    const board=new Chess('4k2r/8/8/8/8/8/8/R3K3 w - - 149 80');
    expect(recordedTermination(board).automatic).toBeNull();
    board.move('Ra2');
    expect(recordedTermination(board)).toMatchObject({valid:true,automatic:'seventy_five_moves',expected:'1/2-1/2'});
    const mate=new Chess('7k/8/5KQ1/8/8/8/8/8 w - - 149 80');
    mate.move('Qg7#');
    expect(recordedTermination(mate)).toMatchObject({valid:true,automatic:null,expected:'1-0'});
  });
});
