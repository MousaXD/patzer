import {createHash} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {Chess} from 'chess.js';
import {searchHistoryDigest,searchHistoryPrefixDigests} from '../src/chess/searchHistory.js';
describe('incremental exact UCI prefix digest',()=>{
  it('matches the original JSON SHA-256 contract for every prefix, including the maximum bound',()=>{
    const start=new Chess('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 3').fen();
    const moves=Array.from({length:2048},(_,i)=>['g8f6','g1f3','f6g8','f3g1'][i%4]!);
    const hashes=searchHistoryPrefixDigests(start,moves);
    expect(hashes).toHaveLength(moves.length+1);
    for(let i=0;i<=moves.length;i++){
      const original=createHash('sha256').update(JSON.stringify(['patzer-uci-history-v1',start,moves.slice(0,i)])).digest('hex');
      expect(hashes[i]).toBe(original);
      expect(hashes[i]).toBe(searchHistoryDigest(start,moves.slice(0,i)));
    }
  });
  it('preserves JSON escaping and Unicode byte encoding exactly',()=>{
    const start='quotes'+String.fromCharCode(34,92,10)+'🧩';
    const moves=['a7a8q',String.fromCharCode(34),String.fromCharCode(92),String.fromCharCode(10),'🧩'];
    expect(searchHistoryPrefixDigests(start,moves)).toEqual(moves.map((_,i)=>searchHistoryDigest(start,moves.slice(0,i))).concat(searchHistoryDigest(start,moves)));
  });
});
