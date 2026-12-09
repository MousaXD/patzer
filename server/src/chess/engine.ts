import {applicationDrain} from '../applicationDrain.js';
import {setTimeout as sleep} from 'node:timers/promises';
// Which engine Game Review runs on.
//
// Two backends, one contract:
//   - `local`    — the bundled Stockfish binary (the default).
//   - `chessapi` — chess-api.com, a hosted Stockfish 18 NNUE reached over HTTPS
//                  (opt-in via ENGINE_BACKEND=chessapi; the knob for a public
//                  try-it instance — DEMO_MODE, #27).
//
// The bundled binary is the default; chess-api.com is opt-in. Measured against
// the live service (2026-09):
//   - The free tier stops each search at 50–100 ms, so a request for depth 18
//     comes back at depth 11–13 — shallower than the local default of 16.
//   - The HTTP endpoint returns ONE line per position however many `variants`
//     you ask for. The classifier needs a second line for "Great" and for the
//     gap-aware "Brilliant" gate; with one line those rules simply don't fire
//     (see refineClassification — it degrades gracefully).
//   - Every analysed position leaves your network.
// What it buys: a box too weak to run Stockfish at depth 16 in reasonable time
// (a Pi Zero, a busy NAS) gets reviews in seconds without burning its CPU.
//
// Scope: analysis only — Game Review, the Lab / explorer lines, and the
// automatic post-game review. Bot play and the in-game blunder warning stay on
// the local engine: they need an answer in milliseconds, per move, and a
// network hop per move is the wrong trade.

import { Chess } from 'chess.js';
import { getSetting } from '../db.js';
import { StockfishEngine, type EngineMultiEval } from './stockfish.js';

export type EngineBackend = 'local' | 'chessapi';

export const CHESS_API_URL = 'https://chess-api.com/v1';
// chess-api.com's documented ceilings for the free tier.
const CHESS_API_MAX_DEPTH = 18;
const CHESS_API_MAX_THINK_MS = 100;
const CHESS_API_TIMEOUT_MS = 10_000;

/** The subset of StockfishEngine the analyzer uses. */
export interface AnalysisEngine {
  readonly kind: EngineBackend;
  start(): Promise<void>;
  setOption(name: string, value: string | number): Promise<void>;
  newGame(): Promise<void>;
  evaluateMulti(fen: string, depth: number, n: number, history?: import('./searchHistory.js').SearchHistory): Promise<EngineMultiEval>;
  quit(): Promise<void>;
}

export function engineBackend(): EngineBackend {
  // Env wins so a deployment can pin the backend regardless of the UI. The
  // default is the bundled local Stockfish; set ENGINE_BACKEND=chessapi (or
  // the `engine_backend` setting) to use the hosted engine — e.g. the public
  // try-it instance (DEMO_MODE, #27).
  const v = process.env.ENGINE_BACKEND ?? getSetting('engine_backend');
  return v === 'chessapi' ? 'chessapi' : 'local';
}

export function createAnalysisEngine(backend: EngineBackend = engineBackend()): AnalysisEngine {
  return backend === 'chessapi' ? new ChessApiEngine() : new StockfishEngine();
}

// ---- chess-api.com ----

type HostedResponse={ok:boolean;status:number;json():Promise<unknown>;body?:ReadableStream<Uint8Array>|null;bodyUsed?:boolean};
export type FetchLike = (url: string, init: RequestInit) => Promise<HostedResponse>;

const UCI_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

/**
 * chess-api.com response → Patzer's EngineMultiEval.
 *
 * chess-api reports `eval` / `centipawns` / `mate` from WHITE's point of view
 * ("negative = Black winning"); the local engine and everything downstream use
 * the side to move's. `centipawns` arrives as a string on some responses and a
 * number on others. Throws on anything that isn't a usable best move, so the
 * caller can fall back to the local engine.
 */
export function parseChessApiResponse(body: unknown, fen: string): EngineMultiEval {
  if (!body || typeof body !== 'object') throw new Error('chessapi: empty response');
  const j = body as Record<string, unknown>;
  if (j.type === 'error') throw new Error(`chessapi: ${String(j.text ?? 'error')}`);
  const move = typeof j.move === 'string' ? j.move : '';
  if (!UCI_RE.test(move)) throw new Error('chessapi: no best move');
  const position = new Chess(fen);
  try {
    const applied = position.move({ from: move.slice(0, 2), to: move.slice(2, 4), promotion: move[4] });
    // chess.js ignores an extraneous `promotion` property on an ordinary
    // move, but `e2e4q` is not valid UCI. Verify what was actually played.
    if ((applied.promotion ?? '') !== (move[4] ?? '')) throw new Error('invalid promotion suffix');
  } catch {
    throw new Error('chessapi: illegal best move');
  }

  const sign = fen.split(' ')[1] === 'b' ? -1 : 1;
  const numeric=(value:unknown):number=>typeof value==='number'?value:
    typeof value==='string'&&/^[+-]?\d+$/.test(value.trim())?Number(value):NaN;
  const rawMate = j.mate == null ? null : numeric(j.mate);
  // A zero-distance mate can only be a terminal checkmate, already handled by
  // terminalEval (which returns no best move). Fractional mate lengths are
  // likewise invalid; neither can be promoted into a winning score.
  const mate = rawMate !== null && Number.isSafeInteger(rawMate) && rawMate !== 0 && Math.abs(rawMate) <= 999 ? rawMate * sign : null;
  if(rawMate!==null&&mate===null)throw new Error('chessapi: no score (invalid mate)');
  const rawCp = j.centipawns == null ? null : numeric(j.centipawns);
  const cp = mate === null && rawCp !== null && Number.isSafeInteger(rawCp) && Math.abs(rawCp)<=100_000 ? rawCp * sign : null;
  if (cp === null && mate === null) throw new Error('chessapi: no score');

  const pv = [move];
  if (Array.isArray(j.continuationArr)) {
    for (const u of j.continuationArr.slice(0, 64)) {
      if (typeof u !== 'string' || !UCI_RE.test(u)) break;
      try {
        const applied = position.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
        if ((applied.promotion ?? '') !== (u[4] ?? '')) break;
      } catch {
        break; // Never expose a fabricated or inconsistent continuation.
      }
      pv.push(u);
    }
  }
  const depth = j.depth == null ? 0 : numeric(j.depth);
  if (!Number.isSafeInteger(depth) || depth < 0) throw new Error('chessapi: invalid depth');
  return { cp, mate, bestMoveUci: move, pv, depth, candidates: [{ cp, mate, pv, multipv: 1 }] };
}

/**
 * A position with no legal moves never goes over the wire — the answer is
 * known, and the API has nothing sensible to return for it. Mirrors what the
 * local engine reports: `mate 0` for checkmate, `cp 0` for stalemate.
 */
function terminalEval(fen: string): EngineMultiEval | null {
  let pos: Chess;
  try { pos = new Chess(fen); } catch { return null; }
  // A dead material draw (e.g. K vs K or K+B vs K) still has legal moves.
  // It cannot turn into a win, so never replace that known result with a
  // non-zero or otherwise inconsistent score from the hosted provider.
  if (!pos.isCheckmate() && (pos.isInsufficientMaterial() || Number(pos.fen().split(' ')[4])>=150)) {
    return { cp: 0, mate: null, bestMoveUci: null, pv: [], depth: 0,
      candidates: [{ cp: 0, mate: null, pv: [], multipv: 1 }] };
  }
  if (pos.moves().length > 0) return null;
  const mate = pos.isCheckmate() ? 0 : null;
  const cp = mate === null ? 0 : null;
  return { cp, mate, bestMoveUci: null, pv: [], depth: 0, candidates: [{ cp, mate, pv: [], multipv: 1 }] };
}

// chess-api.com parses FEN strictly: it requires all six fields and rejects
// any en-passant square — even a legal one. chess.js emits a legal en-passant
// square right after a double pawn push, and some callers send a 4/5-field FEN,
// so normalize both before the request. Callers MUST use local Stockfish when
// an en-passant capture is legal: dropping it changes the legal move set.
export function strictFen(fen: string): string {
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 4) return fen;
  parts[3] = '-';
  if (parts.length < 5) parts[4] = '0';
  if (parts.length < 6) parts[5] = '1';
  return parts.slice(0, 6).join(' ');
}

export class ChessApiEngine implements AnalysisEngine {
  readonly kind = 'chessapi' as const;
  // A game must never compare positions scored by different engines. Local
  // fallback is safe only BEFORE any hosted evaluation was accepted. A later
  // provider outage (or a legal en-passant that the API cannot represent)
  // must fail the review rather than silently switch halfway through.
  private fallback: StockfishEngine | null = null;
  private startingFallback: StockfishEngine | null = null;
  private closing: Promise<void> | null = null;
  private options: [string, string | number][] = [];
  private remoteUsed = false;
  private searchActive = false;
  private closed = false;
  private readonly requests = new Set<AbortController>();
  private readonly lifetime=new AbortController();
  private evaluationSettled:Promise<void>|null=null;

  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  static async test(fetchImpl: FetchLike = fetch): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
    const e = new ChessApiEngine(fetchImpl);
    try {
      const r = await e.query(new Chess().fen(), CHESS_API_MAX_DEPTH);
      return { ok: true, name: `chess-api.com (depth ${r.depth}, best ${r.bestMoveUci})` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async start(): Promise<void> {
    if (this.closed) throw new Error('engine_not_ready');
  }

  async setOption(name: string, value: string | number): Promise<void> {
    if (this.searchActive) throw new Error('engine_busy');
    if (this.closed) throw new Error('engine_not_ready');
    // Remembered for the fallback engine; meaningless to the API.
    if (this.fallback) await this.fallback.setOption(name, value);
    this.options.push([name, value]);
  }

  async newGame(): Promise<void> {
    if (this.searchActive) throw new Error('engine_busy');
    if (this.closed) throw new Error('engine_not_ready');
    if (this.fallback) await this.fallback.newGame();
    else this.remoteUsed = false;
  }

  async evaluateMulti(fen: string, depth: number, n: number): Promise<EngineMultiEval> {
    if (this.searchActive) throw new Error('engine_busy');
    if (this.closed) throw new Error('engine_not_ready');
    const release=applicationDrain.enter();
    if(!release)throw Error('application_draining');
    this.searchActive = true;
    let settle!:()=>void;
    this.evaluationSettled=new Promise<void>(resolve=>{settle=resolve;});
    const onDrain=()=>{void this.quit().catch(()=>undefined);};
    applicationDrain.signal.addEventListener('abort',onDrain,{once:true});
    try {
      const terminal = terminalEval(fen);
      if (terminal) return terminal;
      // The hosted API rejects every en-passant target. Never analyze a
      // different position or mix prior hosted scores with local ones.
      if (!this.fallback && hasLegalEnPassant(fen)) {
        if (this.remoteUsed) throw new Error('chessapi_source_change');
        await this.startFallback();
      }
      if (!this.fallback) {
        try {
          const result = await this.query(fen, depth, n);
          this.remoteUsed = true;
          return result;
        } catch (err) {
          if (this.closed) throw new Error('engine_terminated');
          // One retry covers a dropped connection or a momentary 429/5xx.
          try{await sleep(1000,undefined,{signal:this.lifetime.signal});}
          catch{throw Error('engine_terminated');}
          if (this.closed) throw new Error('engine_terminated');
          try {
            const result = await this.query(fen, depth, n);
            this.remoteUsed = true;
            return result;
          } catch {
            if (this.closed) throw new Error('engine_terminated');
            if (this.remoteUsed) throw new Error('chessapi_source_change');
            console.warn('[chess-api] unavailable at start, falling back to local Stockfish:', err instanceof Error ? err.message : err);
            await this.startFallback();
          }
        }
      }
      // Await inside the try/finally: returning a bare pending promise would
      // release searchActive while local Stockfish is still analyzing.
      return await this.fallback!.evaluateMulti(fen, depth, n);
    } finally {
      this.searchActive = false;
      applicationDrain.signal.removeEventListener('abort',onDrain);
      this.evaluationSettled=null;settle();release();
    }
  }

  async quit(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.lifetime.abort();
    for (const controller of this.requests) controller.abort();
    // A fallback can be blocked in the initial UCI handshake before it is
    // ready to publish. Cancel and reap that child too, not just the published
    // engine. Do not release the closing promise on a signal alone.
    const f = this.fallback ?? this.startingFallback;
    // A provider may ignore AbortSignal until its own I/O settles. Do not
    // acknowledge quit while that evaluation is still in flight.
    this.closing = (async()=>{
      const results=await Promise.allSettled([f?.quit(),this.evaluationSettled]);
      const failure=results.find(r=>r.status==='rejected');
      if(failure?.status==='rejected')throw failure.reason;
    })();
    return this.closing;
  }

  private async query(fen: string, depth: number, n = 1): Promise<EngineMultiEval> {
    if (this.closed) throw new Error('engine_terminated');
    const release=applicationDrain.enter();
    if(!release)throw Error('application_draining');
    const controller = new AbortController();
    this.requests.add(controller);
    let res:HostedResponse|undefined;
    try {
      res = await this.fetchImpl(CHESS_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'patzer (+https://github.com/SikamikanikoBG/patzer)' },
        body: JSON.stringify({
          fen: strictFen(fen),
          depth: Math.min(depth, CHESS_API_MAX_DEPTH),
          variants: Math.max(1, Math.min(5, n)),
          maxThinkingTime: CHESS_API_MAX_THINK_MS,
        }),
        signal: AbortSignal.any([controller.signal,applicationDrain.signal,AbortSignal.timeout(CHESS_API_TIMEOUT_MS)]),
      });
      applicationDrain.signal.throwIfAborted();
      if (this.closed) throw new Error('engine_terminated');
      if (!res.ok) throw new Error(`chessapi_${res.status}`);
      const response = await res.json();
      applicationDrain.signal.throwIfAborted();
      if (this.closed) throw new Error('engine_terminated');
      return parseChessApiResponse(response, fen);
    } finally {
      try{if(res?.body&&!res.bodyUsed)await res.body.cancel();}
      finally{this.requests.delete(controller);release();}
    }
  }

  private async startFallback(): Promise<void> {
    // Throws "Stockfish binary not found" when there is no local engine at
    // all — the analysis then fails loudly instead of silently half-finishing.
    if (this.closed) throw new Error('engine_terminated');
    const e = new StockfishEngine();
    this.startingFallback = e;
    try {
      await e.start();
      for (const [k, v] of this.options) await e.setOption(k, v);
      await e.newGame();
      if (this.closed) throw new Error('engine_terminated');
      this.fallback = e;
    } catch (error) {
      await e.quit();
      throw error;
    } finally {
      if (this.startingFallback === e) this.startingFallback = null;
    }
  }
}

export function hasLegalEnPassant(fen: string): boolean {
  const parts = fen.trim().split(/\s+/);
  if (parts[3] === '-' || !parts[3]) return false;
  return new Chess(fen).moves({ verbose: true }).some((move) => move.flags.includes('e'));
}
