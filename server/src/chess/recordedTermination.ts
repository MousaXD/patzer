import { Chess } from 'chess.js';

/** Automatic rules, unlike threefold/50-move claims. Repetition key uses
 * chess.js's canonical legal en-passant field, turn and castling rights.
 * History before a custom starting FEN is necessarily unknown. */
export type AutomaticDraw = 'insufficient_material'|'fivefold_repetition'|'seventy_five_moves';
export function automaticDrawAt(fen:string,occurrences:number):AutomaticDraw|null {
  const board=new Chess(fen);
  if(board.isInsufficientMaterial())return 'insufficient_material';
  const seventyFive=Number(fen.split(' ')[4])>=150;
  if((seventyFive||occurrences>=5)&&!board.isCheckmate())return seventyFive?'seventy_five_moves':'fivefold_repetition';
  return null;
}
export function recordedTermination(chess:Chess) {
  const history=chess.history({verbose:true});
  const counts=new Map<string,number>();
  const fens=[history[0]?.before??chess.fen(),...history.map(m=>m.after)];
  let automatic:AutomaticDraw|null=null;
  for(let i=0;i<fens.length;i++){
    const fen=fens[i]!,key=fen.split(' ').slice(0,4).join(' ');
    const n=(counts.get(key)??0)+1;counts.set(key,n);
    automatic=automaticDrawAt(fen,n);
    if(automatic&&i!==fens.length-1)return {valid:false,automatic,expected:'1/2-1/2'};
  }
  const expected=chess.isCheckmate()?(chess.turn()==='w'?'0-1':'1-0'):
    chess.isStalemate()||automatic?'1/2-1/2':null;
  const result=chess.getHeaders().Result;
  return {valid:!expected||!result||result==='*'||result===expected,automatic,expected};
}
