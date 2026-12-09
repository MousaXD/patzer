// Lichess Opening Explorer client — master-game statistics for a position.
//
// The public API (https://lichess.org/api#tag/Opening-Explorer) is proxied
// server-side so the browser never talks to Lichess directly (no CORS, one
// place to rate-limit and cache). Master-game stats for a given position are
// effectively immutable, so the cache is a simple bounded LRU keyed by the
// position (FEN without the move counters). Failures are cached briefly too,
// so a dead upstream is asked once a minute, not once per ply.
//
// Upstream is configurable (LICHESS_EXPLORER_URL) so a self-hosted
// lila-openingexplorer works as a drop-in.

import { Chess } from 'chess.js';

export interface ExplorerMove {
  uci: string;
  san: string;
  white: number;
  draws: number;
  black: number;
  averageRating: number | null;
}

export interface ExplorerStats {
  white: number;
  draws: number;
  black: number;
  total: number;
  moves: ExplorerMove[];
  opening: { eco: string; name: string } | null;
}

export type ExplorerResult =
  | { ok: true; stats: ExplorerStats; cached: boolean }
  | { ok: false; reason: 'unavailable' | 'invalid_fen'; cached: boolean };

const DEFAULT_BASE = 'https://explorer.lichess.ovh';
const MAX_ENTRIES = 2000;
const NEGATIVE_TTL_MS = 60_000;
const TIMEOUT_MS = 6000;
const MAX_MOVES = 6;
const MAX_FLIGHTS=4;
const MAX_WAITERS=32;
const MAX_BODY_BYTES=256*1024;

type Entry = { stats: ExplorerStats } | { failedAt: number };
const cache = new Map<string, Entry>();
type Flight={controller:AbortController;promise:Promise<ExplorerResult>;waiters:number;abandoned:boolean};
const flights=new Map<string,Flight>();
const unavailable=():ExplorerResult=>({ok:false,reason:'unavailable',cached:false});

function baseUrl(): string {
  return (process.env.LICHESS_EXPLORER_URL || DEFAULT_BASE).replace(/\/+$/, '');
}

/** Position key: FEN minus halfmove/fullmove counters (they never change the stats). */
export function positionKey(fen: string): string | null {
  let chess: Chess;
  try { chess = new Chess(fen); } catch { return null; }
  return chess.fen().split(' ').slice(0, 4).join(' ');
}

function remember(key: string, entry: Entry) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, entry);
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

function touch(key: string): Entry | undefined {
  const e = cache.get(key);
  if (!e) return undefined;
  cache.delete(key);
  cache.set(key, e);
  return e;
}

interface LichessResponse {
  white?: number;
  draws?: number;
  black?: number;
  moves?: Array<{ uci?: string; san?: string; white?: number; draws?: number; black?: number; averageRating?: number | null }>;
  opening?: { eco?: string; name?: string } | null;
}

export function parseLichess(body: unknown): ExplorerStats | null {
  if (!body || typeof body !== 'object') return null;
  const r = body as LichessResponse;
  const white = Number(r.white ?? 0), draws = Number(r.draws ?? 0), black = Number(r.black ?? 0);
  if (![white,draws,black,white+draws+black].every(v=>Number.isSafeInteger(v)&&v>=0)) return null;
  const moves: ExplorerMove[] = (Array.isArray(r.moves) ? r.moves : [])
    .filter((m) => typeof m?.uci === 'string' && m.uci.length<=5 && typeof m?.san === 'string' && m.san.length<=32)
    .slice(0, MAX_MOVES)
    .map((m) => ({
      uci: m.uci!,
      san: m.san!,
      white: Number(m.white ?? 0),
      draws: Number(m.draws ?? 0),
      black: Number(m.black ?? 0),
      averageRating: typeof m.averageRating === 'number' ? m.averageRating : null,
    }));
  if(moves.some(m=>![m.white,m.draws,m.black].every(v=>Number.isSafeInteger(v)&&v>=0)||m.averageRating!==null&&(!Number.isFinite(m.averageRating)||m.averageRating<0)))return null;
  const opening = r.opening && typeof r.opening.eco === 'string' && typeof r.opening.name === 'string' && r.opening.name.length<=256 && r.opening.eco.length<=3
    ? { eco: r.opening.eco, name: r.opening.name }
    : null;
  return { white, draws, black, total: white + draws + black, moves, opening };
}

// Real Fetch responses expose a byte stream. The JSON fallback is retained
// only for the small injected test adapter contract.
type ExplorerResponse={ok:boolean;status:number;json():Promise<unknown>;body?:ReadableStream<Uint8Array>|null};
export type FetchLike=(url:string,init:RequestInit)=>Promise<ExplorerResponse>;
async function readBody(response:ExplorerResponse,signal:AbortSignal):Promise<unknown>{
  if(response.body===undefined)return response.json();
  if(!response.body)throw Error('missing_body');
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
  let bytes=0,text='';
  try{
    for(;;){
      signal.throwIfAborted();
      const {done,value}=await reader.read();
      if(done)break;
      bytes+=value.byteLength;
      if(bytes>MAX_BODY_BYTES)throw Error('body_limit');
      text+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  }finally{
    // Never await a potentially stalled upstream cancellation to release
    // the reader lock. The fetch signal also terminates real network I/O.
    void reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}
function subscribe(flight:Flight,signal?:AbortSignal):Promise<ExplorerResult>{
  if(signal?.aborted||flight.controller.signal.aborted||flight.waiters>=MAX_WAITERS)return Promise.resolve(unavailable());
  flight.waiters++;
  return new Promise(resolve=>{
    let done=false;
    const finish=(result:ExplorerResult)=>{
      if(done)return;
      done=true;signal?.removeEventListener('abort',cancel);flight.controller.signal.removeEventListener('abort',timeout);
      flight.waiters--;resolve(result);
    };
    const cancel=()=>{
      finish(unavailable());
      if(!flight.waiters&&!flight.controller.signal.aborted){
        flight.abandoned=true;flight.controller.abort();
      }
    };
    const timeout=()=>finish(unavailable());
    signal?.addEventListener('abort',cancel,{once:true});
    flight.controller.signal.addEventListener('abort',timeout,{once:true});
    void flight.promise.then(finish,()=>finish(unavailable()));
  });
}

export async function masterStats(fen:string,fetchImpl:FetchLike=fetch,signal?:AbortSignal):Promise<ExplorerResult>{
  const position=positionKey(fen);
  if(!position)return {ok:false,reason:'invalid_fen',cached:false};
  if(signal?.aborted)return unavailable();
  const base=baseUrl(),key=JSON.stringify([base,position]);
  const hit=touch(key);
  if(hit){
    if('stats' in hit)return {ok:true,stats:hit.stats,cached:true};
    if(Date.now()-hit.failedAt<NEGATIVE_TTL_MS)return {ok:false,reason:'unavailable',cached:true};
    cache.delete(key);
  }
  const active=flights.get(key);
  if(active)return subscribe(active,signal);
  if(flights.size>=MAX_FLIGHTS)return unavailable();
  const controller=new AbortController();
  const flight:Flight={controller,promise:Promise.resolve(unavailable()),waiters:0,abandoned:false};
  flights.set(key,flight);
  const timer=setTimeout(()=>controller.abort(),TIMEOUT_MS);
  // Charge the slot until the actual upstream promise settles, even if an
  // injected adapter ignores abort. No replacement work behind a dead slot.
  flight.promise=(async():Promise<ExplorerResult>=>{
    try{
      const res=await fetchImpl(`${base}/masters?fen=${encodeURIComponent(position+' 0 1')}&moves=${MAX_MOVES}&topGames=0`,{
        headers:{Accept:'application/json','User-Agent':'patzer (+https://github.com/SikamikanikoBG/patzer)'},
        signal:controller.signal,
      });
      if(!res.ok)throw Error('upstream_status');
      const stats=parseLichess(await readBody(res,controller.signal));
      controller.signal.throwIfAborted();
      if(!stats)throw Error('unparseable');
      remember(key,{stats});
      return {ok:true,stats,cached:false};
    }catch{
      if(!flight.abandoned)remember(key,{failedAt:Date.now()});
      return unavailable();
    }finally{
      clearTimeout(timer);
      if(flights.get(key)===flight)flights.delete(key);
    }
  })();
  return subscribe(flight,signal);
}

/** Test hook: abort old work without silently freeing its charge. */
export function clearExplorerCache(){
  cache.clear();
  for(const flight of flights.values()){flight.abandoned=true;flight.controller.abort();}
}
