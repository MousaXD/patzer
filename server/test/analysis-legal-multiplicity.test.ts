import {describe,expect,it} from 'vitest';
import {Chess,type Square} from 'chess.js';
import {legalMultiplicity} from '../src/chess/analysisEvidence.js';

describe('bounded legal multiplicity agrees with exhaustive chess.js enumeration',()=>{
  it('checks varied opening, endgame, checked, castling, en passant, promotion and terminal positions',()=>{
    const cases=[
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1',
      '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1',
      '4k3/P7/8/8/8/8/8/4K3 w - - 0 1',
      '7k/6Q1/6K1/8/8/8/8/8 b - - 0 1',
      '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1',
      '8/8/8/8/8/5K2/6R1/7k b - - 0 1',
    ];
    let seed=17;
    for(let game=0;game<7;game++){
      const board=new Chess();
      for(let i=0;i<35;i++){
        const moves=board.moves({verbose:true});if(!moves.length)break;
        cases.push(board.fen());seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        board.move(moves[seed%moves.length]!.lan);
      }
    }
    for(const fen of cases){
      const board=new Chess(fen);const moves=board.moves({verbose:true});const expected=Math.min(2,moves.length);
      expect(legalMultiplicity(board),fen).toBe(expected);
      expect(legalMultiplicity(board,moves[0]?.from),fen).toBe(expected);
      expect(legalMultiplicity(board,'a1' as Square),fen).toBe(expected);
      expect(board.fen()).toBe(fen);
    }
  });
});
