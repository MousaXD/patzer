import { createHash } from 'node:crypto';
import { Chess } from 'chess.js';

export interface SearchHistory {
  readonly startFen: string;
  readonly moves: readonly string[];
}

/** The digest describes exactly the legal prefix sent to a local UCI engine.
 * It is not an assertion about repetitions before a custom starting FEN. */
export function searchHistoryDigest(startFen: string, moves: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(['patzer-uci-history-v1',startFen,moves])).digest('hex');
}

// Snapshot the streaming SHA-256 state at each prefix. The framing is
// exactly JSON.stringify(['patzer-uci-history-v1', startFen, prefix]).
export function searchHistoryPrefixDigests(startFen:string,moves:readonly string[]):string[] {
  const hash=createHash('sha256').update('["patzer-uci-history-v1",'+JSON.stringify(startFen)+',[');
  const digests=[hash.copy().update(']]').digest('hex')];
  for(let i=0;i<moves.length;i++){
    if(i)hash.update(',');
    hash.update(JSON.stringify(moves[i]));
    digests.push(hash.copy().update(']]').digest('hex'));
  }
  return digests;
}

/** No externally supplied string reaches a UCI command unchecked. A complete
 * replay is bounded, canonical and must end at the requested exact FEN. */
export function checkedSearchHistory(fen: string, history: SearchHistory) {
  if(typeof history.startFen!=='string'||history.startFen.length>128||/[\r\n]/.test(history.startFen)
    ||!Array.isArray(history.moves)||history.moves.length>2048) throw Error('engine_invalid_history');
  try {
    const board=new Chess(history.startFen);
    const start=board.fen();
    const moves=[...history.moves];
    for(const uci of moves) {
      if(typeof uci!=='string'||!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)||board.move(uci).lan!==uci)
        throw Error('illegal history');
    }
    if(board.fen()!==new Chess(fen).fen()) throw Error('history mismatch');
    return { command:`position fen ${start}${moves.length?' moves '+moves.join(' '):''}`,
      digest:searchHistoryDigest(start,moves) };
  } catch { throw Error('engine_invalid_history'); }
}
