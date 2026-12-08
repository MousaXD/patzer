import { Chess } from 'chess.js';
export interface ImportPermit {signal:AbortSignal;assert():void}

// Scoped imports may send only the confirmed linked public handle to the
// public provider. Bound the response before parsing and refuse redirects.
export async function boundedPublicBody(response:Response,permit:ImportPermit,max=16*1024*1024):Promise<string> {
  permit.assert();
  const length=response.headers.get('content-length');
  if(length&&Number(length)>max) {await response.body?.cancel();throw new Error('mcp_import_response_too_large');}
  if(!response.body) throw new Error('mcp_import_invalid_response');
  const reader=response.body.getReader();
  // A stalled stream must wake on the permit's abort even if a test adapter
  // or intermediary does not propagate fetch cancellation to its body.
  const abort=()=>{void reader.cancel().catch(()=>undefined);};
  permit.signal.addEventListener('abort',abort,{once:true});
  if(permit.signal.aborted)abort();
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let bytes=0,result='';
  try {
    for(;;) {
      permit.assert();
      const {done,value}=await reader.read();
      if(done) break;
      bytes+=value.byteLength;
      if(bytes>max) throw new Error('mcp_import_response_too_large');
      result+=decoder.decode(value,{stream:true});
    }
    permit.assert();
    return result+decoder.decode();
  } finally { permit.signal.removeEventListener('abort',abort);await reader.cancel().catch(()=>undefined);reader.releaseLock(); }
}
export function completedPublicPgn(pgn:string,color:'white'|'black'|null,result:string|null):boolean {
  if(!color||!['win','loss','draw'].includes(result??'')||Buffer.byteLength(pgn)>256000) return false;
  try {
    const board=new Chess();board.loadPgn(pgn);
    const marker=board.getHeaders().Result;
    const expected=result==='draw'?'1/2-1/2':(result==='win')===(color==='white')?'1-0':'0-1';
    if(marker!==expected || board.history().length>2048) return false;
    // Resignation/time forfeiture can finish a nonterminal board. But
    // an already terminal board cannot establish a contradictory result.
    if(board.isCheckmate()) return expected===(board.turn()==='w'?'0-1':'1-0');
    if(board.isStalemate()||board.isInsufficientMaterial()) return expected==='1/2-1/2';
    return true;
  } catch {return false;}
}
