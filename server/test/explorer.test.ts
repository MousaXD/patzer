import { describe, it, expect, beforeEach,vi } from 'vitest';
import { Chess } from 'chess.js';
import { masterStats, parseLichess, positionKey, clearExplorerCache, type FetchLike } from '../src/chess/explorer.js';

const E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';

// Shape as documented at https://lichess.org/api#tag/Opening-Explorer
const LICHESS_BODY = {
  white: 1000, draws: 800, black: 500,
  moves: [
    { uci: 'e7e5', san: 'e5', averageRating: 2420, white: 500, draws: 400, black: 200, game: null },
    { uci: 'c7c5', san: 'c5', averageRating: 2450, white: 400, draws: 300, black: 250, game: null },
    { uci: 'e7e6', san: 'e6', averageRating: 2400, white: 100, draws: 100, black: 50, game: null },
  ],
  topGames: [],
  opening: { eco: 'B00', name: "King's Pawn Game" },
};

function fakeFetch(handler: (url: string) => { status: number; body?: unknown } | Error): { fetch: FetchLike; calls: string[] } {
  const calls: string[] = [];
  const fetch: FetchLike = async (url) => {
    calls.push(url);
    const r = handler(url);
    if (r instanceof Error) throw r;
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
  };
  return { fetch, calls };
}

beforeEach(() => clearExplorerCache());

describe('positionKey', () => {
  it('drops the move counters and normalises through chess.js', () => {
    // chess.js drops an en-passant square no pawn can actually use → more cache hits
    expect(positionKey(E4)).toBe('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -');
    expect(positionKey('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 5 9')).toBe(positionKey(E4));
    expect(positionKey('garbage')).toBeNull();
  });
});

describe('parseLichess', () => {
  it('maps the documented response and caps the move list', () => {
    const s = parseLichess({ ...LICHESS_BODY, moves: Array.from({ length: 12 }, (_, i) => ({ uci: `a${i}`, san: `m${i}`, white: 1, draws: 1, black: 1 })) })!;
    expect(s.total).toBe(2300);
    expect(s.moves).toHaveLength(6);
    expect(s.opening).toEqual({ eco: 'B00', name: "King's Pawn Game" });
  });
  it('tolerates missing fields and rejects garbage', () => {
    expect(parseLichess({ white: 1, draws: 0, black: 0 })!.moves).toEqual([]);
    expect(parseLichess({ white: 1, draws: 0, black: 0, opening: null })!.opening).toBeNull();
    expect(parseLichess(null)).toBeNull();
    expect(parseLichess('nope')).toBeNull();
    expect(parseLichess({ white: 'x' })).toBeNull();
    expect(parseLichess({white:-1})).toBeNull();
    expect(parseLichess({...LICHESS_BODY,moves:[{...LICHESS_BODY.moves[0],white:Infinity}]})).toBeNull();
  });
});

describe('masterStats', () => {
  it('fetches once per position and serves the cache afterwards', async () => {
    const f = fakeFetch(() => ({ status: 200, body: LICHESS_BODY }));
    const a = await masterStats(E4, f.fetch);
    const b = await masterStats(E4.replace(' 0 1', ' 3 7'), f.fetch); // same position, different counters
    expect(a).toMatchObject({ ok: true, cached: false });
    expect(b).toMatchObject({ ok: true, cached: true });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toContain('/masters?fen=');
    expect(decodeURIComponent(f.calls[0]!)).toContain('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1');
    if (a.ok) {
      expect(a.stats.total).toBe(2300);
      expect(a.stats.moves[0]).toMatchObject({ san: 'e5', white: 500, draws: 400, black: 200, averageRating: 2420 });
    }
  });

  it('degrades to unavailable on HTTP errors, and negative-caches for a while', async () => {
    const f = fakeFetch(() => ({ status: 401 }));
    expect(await masterStats(E4, f.fetch)).toEqual({ ok: false, reason: 'unavailable', cached: false });
    expect(await masterStats(E4, f.fetch)).toEqual({ ok: false, reason: 'unavailable', cached: true });
    expect(f.calls).toHaveLength(1);
  });

  it('degrades on network errors / timeouts and on unparseable bodies', async () => {
    const boom = fakeFetch(() => new Error('ECONNRESET'));
    expect(await masterStats(E4, boom.fetch)).toMatchObject({ ok: false, reason: 'unavailable' });
    clearExplorerCache();
    const junk = fakeFetch(() => ({ status: 200, body: '<html>' }));
    expect(await masterStats(E4, junk.fetch)).toMatchObject({ ok: false, reason: 'unavailable' });
  });

  it('rejects an invalid FEN without touching the network', async () => {
    const f = fakeFetch(() => ({ status: 200, body: LICHESS_BODY }));
    expect(await masterStats('not a fen', f.fetch)).toEqual({ ok: false, reason: 'invalid_fen', cached: false });
    expect(f.calls).toHaveLength(0);
  });

  it('coalesces ten simultaneous equivalent positions and retains only one result',async()=>{
    let resolve!:()=>void;
    const gate=new Promise<void>(r=>{resolve=r;});
    const fetcher=vi.fn<FetchLike>(async()=>{await gate;return {ok:true,status:200,json:async()=>LICHESS_BODY};});
    const calls=Array.from({length:10},(_,i)=>masterStats(E4.replace(' 0 1',' '+i+' 10'),fetcher));
    expect(fetcher).toHaveBeenCalledTimes(1);resolve();
    const results=await Promise.all(calls);
    expect(results.every(r=>r.ok)).toBe(true);
    expect(await masterStats(E4,fetcher)).toMatchObject({ok:true,cached:true});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('keeps per-provider concurrent flights independent for the same position',async()=>{
    const original=process.env.LICHESS_EXPLORER_URL;
    let release!:()=>void;
    const gate=new Promise<void>(r=>{release=r;});
    const fetcher=vi.fn<FetchLike>(async()=>{await gate;return {ok:true,status:200,json:async()=>LICHESS_BODY};});
    try{
      process.env.LICHESS_EXPLORER_URL='http://first.invalid';
      const first=masterStats(E4,fetcher);
      process.env.LICHESS_EXPLORER_URL='http://second.invalid';
      const second=masterStats(E4,fetcher);
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(fetcher.mock.calls.map(c=>new URL(c[0]).host)).toEqual(['first.invalid','second.invalid']);
      release();
      expect((await Promise.all([first,second])).every(r=>r.ok)).toBe(true);
      expect(await masterStats(E4,fetcher)).toMatchObject({ok:true,cached:true});
      process.env.LICHESS_EXPLORER_URL='http://first.invalid';
      expect(await masterStats(E4,fetcher)).toMatchObject({ok:true,cached:true});
      expect(fetcher).toHaveBeenCalledTimes(2);
    }finally{
      release();
      if(original===undefined)delete process.env.LICHESS_EXPLORER_URL;
      else process.env.LICHESS_EXPLORER_URL=original;
    }
  });
  it('isolates subscriber abort from same-key remaining subscribers and preserves a successful cache',async()=>{
    const departing=new AbortController();
    let release!:()=>void;
    const gate=new Promise<void>(r=>{release=r;});
    const fetcher=vi.fn<FetchLike>(async()=>{await gate;return {ok:true,status:200,json:async()=>LICHESS_BODY};});
    const first=masterStats(E4,fetcher,departing.signal);
    const others=Array.from({length:9},()=>masterStats(E4,fetcher));
    departing.abort();
    expect(await first).toEqual({ok:false,reason:'unavailable',cached:false});
    expect(fetcher).toHaveBeenCalledTimes(1);
    release();
    expect((await Promise.all(others)).every(r=>r.ok)).toBe(true);
    expect(await masterStats(E4,fetcher)).toMatchObject({ok:true,cached:true});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('does not negative-cache the fully abandoned flight when it eventually rejects',async()=>{
    const departed=new AbortController();
    let reject!: (error:Error)=>void;
    const gate=new Promise<never>((_,fail)=>{reject=fail;});
    const fetcher=vi.fn<FetchLike>(async()=>gate);
    const first=masterStats(E4,fetcher,departed.signal);
    departed.abort();
    expect(await first).toMatchObject({ok:false,cached:false});
    reject(Error('late disconnected upstream'));
    // Let the abandoned flight settle before testing the new cache miss.
    await new Promise(r=>setTimeout(r,0));
    const restored=vi.fn<FetchLike>(async()=>({ok:true,status:200,json:async()=>LICHESS_BODY}));
    expect(await masterStats(E4,restored)).toMatchObject({ok:true,cached:false});
    expect(restored).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('coalesces ten failed requests and expires the shared negative result at sixty seconds',async()=>{
    vi.useFakeTimers({toFake:['Date']});
    vi.setSystemTime(new Date('2026-12-09T00:00:00.000Z'));
    let release!:()=>void;
    const gate=new Promise<void>(r=>{release=r;});
    const fetcher=vi.fn<FetchLike>(async()=>{
      await gate;
      return {ok:false,status:503,json:async()=>null};
    });
    try{
      const pending=Array.from({length:10},()=>masterStats(E4,fetcher));
      expect(fetcher).toHaveBeenCalledTimes(1);
      release();
      expect((await Promise.all(pending)).every(r=>!r.ok&&!r.cached)).toBe(true);
      vi.setSystemTime(new Date('2026-12-09T00:00:59.999Z'));
      expect(await masterStats(E4,fetcher)).toEqual({ok:false,reason:'unavailable',cached:true});
      expect(fetcher).toHaveBeenCalledTimes(1);
      vi.setSystemTime(new Date('2026-12-09T00:01:00.000Z'));
      expect(await masterStats(E4,fetcher)).toEqual({ok:false,reason:'unavailable',cached:false});
      expect(fetcher).toHaveBeenCalledTimes(2);
    }finally{release();vi.useRealTimers();}
  });
  it('cancels only the departing waiter and preserves another caller',async()=>{
    const a=new AbortController();
    let resolve!:()=>void,upstream!:AbortSignal;
    const gate=new Promise<void>(r=>{resolve=r;});
    const fetcher:FetchLike=async(_,init)=>{upstream=init.signal!;await gate;return {ok:true,status:200,json:async()=>LICHESS_BODY};};
    const first=masterStats(E4,fetcher,a.signal),second=masterStats(E4,fetcher);
    a.abort();expect(await first).toMatchObject({ok:false,cached:false});expect(upstream.aborted).toBe(false);
    resolve();expect(await second).toMatchObject({ok:true});
  });
  it('abandoned flights remain charged until settlement and do not poison cache',async()=>{
    const a=new AbortController();
    let resolve!:()=>void,upstream!:AbortSignal;
    const gate=new Promise<void>(r=>{resolve=r;});
    const fetcher=vi.fn<FetchLike>(async(_,init)=>{upstream=init.signal!;await gate;return {ok:true,status:200,json:async()=>LICHESS_BODY};});
    const first=masterStats(E4,fetcher,a.signal);a.abort();
    expect(await first).toMatchObject({ok:false,cached:false});expect(upstream.aborted).toBe(true);
    expect(await masterStats(E4,fetcher)).toMatchObject({ok:false,cached:false});
    expect(fetcher).toHaveBeenCalledTimes(1);resolve();
    await new Promise(r=>setTimeout(r,0));
    expect(await masterStats(E4,fetcher)).toMatchObject({ok:true,cached:false});
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('bounds distinct inflight keys and waiter count without negative caching admission refusals',async()=>{
    let resolve!:()=>void;const gate=new Promise<void>(r=>{resolve=r;});
    const fetcher=vi.fn<FetchLike>(async()=>{await gate;return {ok:true,status:200,json:async()=>LICHESS_BODY};});
    const positions=['e4','d4','c4','Nf3','a3'].map(san=>{const b=new Chess();b.move(san);return b.fen();});
    const calls=positions.slice(0,4).map(f=>masterStats(f,fetcher));
    const joined=Array.from({length:31},()=>masterStats(positions[0]!,fetcher));
    expect(await masterStats(positions[0]!,fetcher)).toMatchObject({ok:false,cached:false});
    expect(await masterStats(positions[4]!,fetcher)).toMatchObject({ok:false,cached:false});
    expect(fetcher).toHaveBeenCalledTimes(4);
    resolve();await Promise.all([...calls,...joined]);
    expect(await masterStats(positions[4]!,fetcher)).toMatchObject({ok:true,cached:false});
  });
  it('times out waiters but retains the unresolved upstream charge',async()=>{
    vi.useFakeTimers();
    let resolve!:()=>void;
    const gate=new Promise<void>(r=>{resolve=r;});
    const fetcher=vi.fn<FetchLike>(async()=>{await gate;return {ok:true,status:200,json:async()=>LICHESS_BODY};});
    try{
      const first=masterStats(E4,fetcher);
      await vi.advanceTimersByTimeAsync(6001);
      expect(await first).toMatchObject({ok:false,cached:false});
      expect(await masterStats(E4,fetcher)).toMatchObject({ok:false,cached:false});
      expect(fetcher).toHaveBeenCalledTimes(1);
      resolve();await vi.advanceTimersByTimeAsync(1);
      expect(await masterStats(E4,fetcher)).toMatchObject({ok:false,cached:true});
    }finally{resolve();vi.useRealTimers();}
  });
  it('bounds actual streamed responses and keeps caches scoped by provider',async()=>{
    const huge=vi.fn<FetchLike>(async()=>new Response('x'.repeat(257*1024)));
    expect(await masterStats(E4,huge)).toMatchObject({ok:false,cached:false});
    expect(await masterStats(E4,huge)).toMatchObject({ok:false,cached:true});
    const before=process.env.LICHESS_EXPLORER_URL;
    process.env.LICHESS_EXPLORER_URL='http://fixture.invalid';
    try{
      const valid=vi.fn<FetchLike>(async()=>new Response(JSON.stringify(LICHESS_BODY)));
      expect(await masterStats(E4,valid)).toMatchObject({ok:true,cached:false});
      expect(valid).toHaveBeenCalledTimes(1);
    }finally{if(before===undefined)delete process.env.LICHESS_EXPLORER_URL;else process.env.LICHESS_EXPLORER_URL=before;}
  });

  it('honours LICHESS_EXPLORER_URL for a self-hosted explorer', async () => {
    process.env.LICHESS_EXPLORER_URL = 'http://explorer.local:9002/';
    try {
      const f = fakeFetch(() => ({ status: 200, body: LICHESS_BODY }));
      await masterStats(E4, f.fetch);
      expect(f.calls[0]!.startsWith('http://explorer.local:9002/masters?')).toBe(true);
    } finally {
      delete process.env.LICHESS_EXPLORER_URL;
    }
  });
});
