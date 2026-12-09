import {applicationDrain} from '../applicationDrain.js';
import { checkedSearchHistory, type SearchHistory } from './searchHistory.js';
import { acquireEngineProcess, type EngineProcessLease } from './engineProcessBudget.js';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync,accessSync,constants,statSync } from 'node:fs';
import { resolve } from 'node:path';
import { Chess } from 'chess.js';
import { config } from '../config.js';
import { getSetting } from '../db.js';
import type { LocalEngineIdentity, UciSpinOption } from '../types.js';
import { digestFile, explicitNetworkPaths, fileStamp, localFingerprint, safeNetworkName, type LocalFingerprint } from './localEngineIdentity.js';
import { nativeEngineLaunch, verifyNativeAddressSpace } from './nativeEngineLimits.js';
import { requiredNativeCgroup,verifyNativeCgroup,type NativeCgroupBoundary } from './nativeCgroupBoundary.js';

function discoverStockfishPath(): string | null {
  // Only well-known absolute paths and the explicit user hint are accepted.
  // We deliberately do NOT fall back to a bare "stockfish" PATH lookup — on a
  // host where someone has put a malicious `stockfish` earlier in $PATH, that
  // would silently launch attacker code with the server's privileges. If the
  // binary isn't in one of these locations, the operator must set
  // STOCKFISH_PATH (env) or stockfish_path (Admin → System).
  const candidates = [
    config.stockfishPathHint,
    getSetting('stockfish_path') || undefined,
    resolve(config.projectRoot, 'bin', process.platform === 'win32' ? 'stockfish.exe' : 'stockfish'),
    '/usr/games/stockfish',
    '/usr/bin/stockfish',
    '/usr/local/bin/stockfish',
    '/opt/homebrew/bin/stockfish',
  ].filter((p): p is string => Boolean(p));

  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

/** Non-spawning readiness observation; not a UCI handshake guarantee. */
export function configuredLocalEngineAvailable():boolean {
  try {const path=discoverStockfishPath();if(!path||!statSync(path).isFile())return false;
    accessSync(path,constants.X_OK);return true;}catch{return false;}
}

/** Current configured executable and explicitly selected network files. */
export function configuredLocalFingerprint(): LocalFingerprint | null {
  const path = discoverStockfishPath();
  return path ? localFingerprint(path) : null;
}

// UCI commands are line-delimited. Any FEN or move string that smuggles a
// newline could inject arbitrary commands at the engine. chess.js never
// produces these today, but we assert at the boundary so a future caller
// can't regress us into the bug.
function assertNoNewline(s: string, label: string): void {
  if (/[\r\n]/.test(s)) throw new Error(`stockfish: ${label} contains newline`);
}

const UCI_MOVE_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

// Engine PVs are advisory until legally replayed. A truncated UCI iteration
// can contain an impossible continuation, and an illegal rank-two first move
// must never be mistaken for evidence that rank one is uniquely good.
function legalPvPrefix(fen: string, pv: readonly string[]): string[] {
  const board = new Chess(fen);
  const accepted: string[] = [];
  for (const uci of pv) {
    if (!UCI_MOVE_RE.test(uci)) break;
    try {
      const move = board.move({
        from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4],
      });
      if (!move || (move.promotion ?? '') !== (uci[4] ?? '')) break;
      accepted.push(uci);
    } catch { break; }
  }
  return accepted;
}

export interface EngineEval {
  cp: number | null; // centipawns from side-to-move's perspective
  mate: number | null; // moves to mate (positive = side-to-move mates)
  bestMoveUci: string | null;
  pv: string[]; // principal variation in UCI
  depth: number;
}

// One MultiPV candidate (line). cp/mate are from side-to-move's perspective —
// same convention as EngineEval — so callers can compare candidates directly.
export interface PvCandidate {
  cp: number | null;
  mate: number | null;
  pv: string[]; // UCI moves, first entry is the candidate move itself
  multipv: number; // 1-based rank
}

export interface EngineMultiEval extends EngineEval {
  candidates: PvCandidate[]; // sorted by multipv ascending; index 0 == best
  /** Present only when the actual UCI session produced this result. */
  local_identity?: LocalEngineIdentity;
  /** Only emitted by a completed native search with a validated prefix. */
  history_sha256?: string;
  rank_one_nodes?: number;
  search_limit?: {kind:'depth'|'nodes';value:number};
}

export class StockfishEngine {
  readonly kind = 'local' as const;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private closing: Promise<void> | null = null;
  private terminating = false;
  private exited: Promise<void> | null = null;
  private lease: EngineProcessLease | null = null;
  private cgroupBoundary:NativeCgroupBoundary|null=null;
  private buffer = '';
  private waiters: ((line: string) => void)[] = [];
  // Reject callbacks for in-flight evaluate()/bestMove() promises. quit() walks
  // this set so callers never deadlock when the engine dies mid-search.
  private deathHandlers = new Set<(err: Error) => void>();
  private readonly path: string;
  private uciName: string | null = null;
  private binarySha256: string | null = null;
  private binaryStamp: string | null = null;
  private optionsSent: LocalEngineIdentity['options_sent'] = { threads: null, hash_mb: null, skill_level: null };
  private observations = this.emptyObservations();
  private selectedNetworks: Record<'eval_file' | 'eval_file_small', { path: string; stamp: string; digest: string } | null> = { eval_file: null, eval_file_small: null };
  private reportedNetworks = new Set<string>();
  private conflictingThreads = false;
  private emptyObservations(): NonNullable<LocalEngineIdentity['uci_observations']> {
    return {
      spin_options: { threads: null, hash_mb: null, skill_level: null, multipv: null },
      threads_reported: null, limit_strength_default: null, other_options_sent: false,
      eval_file: { advertised_name: null, reported_name: null, explicit_file_sha256: null },
      eval_file_small: { advertised_name: null, reported_name: null, explicit_file_sha256: null },
    };
  }

  private observeHandshake(line: string): void {
    const spin = /^option name (Threads|Hash|Skill Level|MultiPV) type spin default (-?\d+) min (-?\d+) max (-?\d+)$/.exec(line);
    if (spin) {
      const key = spin[1] === 'Threads' ? 'threads' : spin[1] === 'Hash' ? 'hash_mb' : spin[1] === 'Skill Level' ? 'skill_level' : 'multipv';
      const option: UciSpinOption = { default: Number(spin[2]), min: Number(spin[3]), max: Number(spin[4]) };
      if (Object.values(option).every(Number.isSafeInteger) && option.min <= option.default && option.default <= option.max)
        this.observations.spin_options[key] = option;
    }
    const network = /^option name (EvalFile|EvalFileSmall) type string default (.+)$/.exec(line);
    if (network) this.observations[network[1] === 'EvalFile' ? 'eval_file' : 'eval_file_small'].advertised_name = safeNetworkName(network[2]!);
    const strength = /^option name UCI_LimitStrength type check default (true|false)$/.exec(line);
    if (strength) this.observations.limit_strength_default = strength[1] === 'true';
  }

  private observeSearch(line: string): void {
    const threads = /^info string Using (\d+) threads?$/.exec(line);
    if (threads) {
      const count = Number(threads[1]);
      if (this.lease && count > this.lease.allocation.threads)
        throw new Error('engine_unreserved_threads');
      const previous = this.observations.threads_reported;
      if (!Number.isSafeInteger(count) || count < 1 || count > 1024
        || (previous !== null && count !== previous)) this.conflictingThreads = true;
      this.observations.threads_reported = this.conflictingThreads ? null : count;
    }
    const network = /^info string NNUE evaluation using (.+?) \(/.exec(line);
    if (!network) return;
    const reported = network[1]!;
    // Only two distinct network reports can corroborate a two-network
    // session. Keep one additional entry as evidence of contradiction, even
    // if an unexpected report is followed by both expected paths.
    if (this.reportedNetworks.size < 3) this.reportedNetworks.add(reported);
    // Explicit paths are only attested when the engine reports the exact
    // selected absolute path; a default/basename report proves no origin.
    for (const key of ['eval_file', 'eval_file_small'] as const) {
      const selected = this.selectedNetworks[key];
      const obs = this.observations[key];
      if (selected?.path === reported || (!selected && obs.advertised_name === safeNetworkName(reported))) {
        obs.reported_name = safeNetworkName(reported);
        obs.explicit_file_sha256 = selected && selected.path === reported && fileStamp(selected.path) === selected.stamp
          ? selected.digest : null;
      }
    }
  }

  private finalizeNetworkObservations(): void {
    const big = this.selectedNetworks.eval_file;
    const small = this.selectedNetworks.eval_file_small;
    if (!big || !small || big.path === small.path || big.digest === small.digest
      || this.reportedNetworks.size !== 2 || !this.reportedNetworks.has(big.path)
      || !this.reportedNetworks.has(small.path)) {
      this.observations.eval_file.explicit_file_sha256 = null;
      this.observations.eval_file_small.explicit_file_sha256 = null;
    }
  }

  private checkFiles(): void {
    if (fileStamp(this.path) !== this.binaryStamp) this.binarySha256 = null;
    for (const key of ['eval_file', 'eval_file_small'] as const) {
      const selected = this.selectedNetworks[key];
      if (selected && fileStamp(selected.path) !== selected.stamp) {
        this.selectedNetworks[key] = null;
        this.observations[key].explicit_file_sha256 = null;
      }
    }
  }
  private ready = false;
  // One UCI process has a single stdin/stdout command stream. Overlapping
  // searches would consume the same bestmove and corrupt both results.
  private searchActive = false;
  // Command/ready handshakes must also be exclusive. A search started while
  // ucinewgame/isready or setoption is awaiting its write would otherwise
  // interleave UCI commands even though the search guard itself is held.
  private controlActive = false;
  private static readonly SEARCH_TIMEOUT_MS = 120_000;
  private static readonly HANDSHAKE_TIMEOUT_MS = 10_000;

  constructor(path?: string, private readonly priority: 'analysis' | 'play' = 'analysis') {
    const p = path ?? discoverStockfishPath();
    if (!p) throw new Error('Stockfish binary not found. Run setup.ps1 or set STOCKFISH_PATH.');
    this.path = p;
  }

  static async test(path?: string): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
    let e: StockfishEngine | null = null;
    try {
      e = new StockfishEngine(path);
      await e.start();
      const name = await e.name();
      return { ok: true, name };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      if (e) await e.quit();
    }
  }

  async start(): Promise<void> {
    this.assertIdle();
    if (this.proc || this.closing) throw new Error('stockfish: already started');
    this.uciName = null;
    this.reportedNetworks.clear();
    this.conflictingThreads = false;
    this.buffer = '';
    this.optionsSent = { threads: null, hash_mb: null, skill_level: null };
    this.observations = this.emptyObservations();
    this.selectedNetworks = { eval_file: null, eval_file_small: null };
    const launch = nativeEngineLaunch(this.path);
    this.cgroupBoundary=requiredNativeCgroup();
    this.binaryStamp = fileStamp(this.path);
    this.binarySha256 = digestFile(this.path);
    const lease = acquireEngineProcess(this.priority,this.cgroupBoundary);
    if (!lease) throw new Error('engine_busy');
    let proc: ChildProcessWithoutNullStreams;
    try { proc = spawn(launch.command, launch.args, { stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (error) { lease.release(); throw error; }
    this.proc = proc;
    this.terminating = false;
    this.lease = lease;
    this.controlActive = true;
    // One exit proof for both accounting and quit(). A successful kill()
    // merely dispatched a signal and is not evidence of process termination.
    const onDrain=()=>{void this.quit().catch(()=>undefined);};
    this.exited = new Promise<void>((resolveExit) => {
      const gone = () => {
        applicationDrain.signal.removeEventListener('abort',onDrain);
        lease.release();
        if (this.proc === proc) {
          this.proc = null;
          this.lease = null;
          this.failWaiters(new Error('engine_terminated'));
        }
        resolveExit();
      };
      proc.once('exit', gone);
      proc.once('close', gone);
      proc.once('error', () => { if (!proc.pid) gone(); });
    });
    applicationDrain.signal.addEventListener('abort',onDrain,{once:true});
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      if (this.proc === proc && !this.terminating) this.onData(chunk);
    });
    proc.stderr.resume(); // Never block an engine that writes diagnostics.
    const transportError = (err: Error) => {
      if (this.proc !== proc) return;
      this.failWaiters(new Error(`stockfish: ${err.message}`));
      void this.quit().catch(() => undefined);
    };
    proc.stdin.on('error', transportError);
    proc.on('error', transportError);
    try {
      lease.attach(proc.pid,proc);
      await this.sendAndWait('uci', (line) => {
        this.observeHandshake(line);
        if (line.startsWith('id name ')) {
          const name = line.slice(8).trim();
          // Keep bounded, printable engine identifiers; never expose paths.
          if (/^[a-zA-Z0-9 ._+()-]{1,128}$/.test(name)) this.uciName = name;
        }
        return line === 'uciok';
      }, StockfishEngine.HANDSHAKE_TIMEOUT_MS);
      verifyNativeAddressSpace(proc.pid, launch.addressSpaceBytes);
      verifyNativeCgroup(this.cgroupBoundary,proc.pid);
      this.checkFiles();
      // Stockfish's standard defaults are reserved before spawn. A custom
      // binary advertising a larger default cannot enter service under a
      // smaller reservation. Missing advertisements remain unverified.
      const defaults = this.observations.spin_options;
      if ((defaults.threads?.default ?? 1) > lease.allocation.threads
        || (defaults.hash_mb?.default ?? 16) > lease.allocation.hashMb)
        throw new Error('engine_unreserved_defaults');
      // Optional operator selection, not a new default. Both absent is the
      // ordinary engine behavior. Invalid explicit configuration fails loudly.
      const paths = explicitNetworkPaths();
      for (const [key, env, option] of [
        ['eval_file', 'STOCKFISH_EVAL_FILE', 'EvalFile'],
        ['eval_file_small', 'STOCKFISH_EVAL_FILE_SMALL', 'EvalFileSmall'],
      ] as const) {
        if (process.env[env] === undefined) continue;
        const path = paths[key];
        const stamp = path && fileStamp(path);
        const digest = path && digestFile(path);
        if (!path || !stamp || !digest || fileStamp(path) !== stamp || !this.observations[key].advertised_name)
          throw new Error('engine_invalid_network_configuration');
        await this.send(`setoption name ${option} value ${path}`);
        this.selectedNetworks[key] = { path, stamp, digest };
      }
      if (this.proc !== proc || this.closing) throw new Error('engine_terminated');
      verifyNativeCgroup(this.cgroupBoundary,proc.pid);
      lease.assertCurrent();
      this.ready = true;
    } catch (error) {
      await this.quit();
      throw error;
    } finally {
      this.controlActive = false;
    }
  }

  private failWaiters(error: Error): void {
    this.ready = false;
    const handlers = Array.from(this.deathHandlers);
    this.deathHandlers.clear();
    this.waiters = [];
    for (const reject of handlers) reject(error);
  }

  private onData(chunk: string): void {
    // Bound every individual line before concatenating or dispatching it.
    // Many short lines in a single chunk remain legal; a complete oversize
    // line is no safer than an unterminated one.
    let offset = 0;
    while (offset < chunk.length) {
      const idx = chunk.indexOf('\n', offset);
      const end = idx < 0 ? chunk.length : idx;
      if (this.buffer.length + end - offset > 65_536) {
        this.buffer = '';
        this.failWaiters(new Error('stockfish: oversized output line'));
        void this.quit().catch(() => undefined);
        return;
      }
      this.buffer += chunk.slice(offset, end);
      if (idx < 0) return;
      const line = this.buffer.replace(/\r$/, '');
      this.buffer = '';
      offset = idx + 1;
      const waiters = this.waiters;
      this.waiters = [];
      for (const w of waiters) w(line);
      if (this.terminating) return;
    }
  }

  private send(cmd: string): Promise<void> {
    return new Promise((resolveSend, rejectSend) => {
      const proc = this.proc;
      if (!proc || this.terminating || !proc.stdin.writable) return rejectSend(new Error('engine not started'));
      try{verifyNativeCgroup(this.cgroupBoundary,proc.pid);this.lease?.assertCurrent();}
      catch(error){void this.quit().then(()=>rejectSend(error),rejectSend);return;}
      proc.stdin.write(cmd + '\n', (err) => (err ? rejectSend(err) : resolveSend()));
    });
  }

  private waitFor(predicate: (line: string) => boolean, timeoutMs: number): Promise<string> {
    return new Promise((resolveLine, rejectLine) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        this.waiters = this.waiters.filter((w) => w !== handler);
        this.deathHandlers.delete(onDeath);
      };
      const onDeath = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        rejectLine(error);
      };
      const handler = (line: string) => {
        if (settled) return;
        if (predicate(line)) {
          settled = true;
          cleanup();
          resolveLine(line);
        } else {
          this.waiters.push(handler);
        }
      };
      const timer = setTimeout(() => onDeath(new Error('engine_timeout')), timeoutMs);
      this.deathHandlers.add(onDeath);
      this.waiters.push(handler);
    });
  }

  private async sendAndWait(
    cmd: string,
    predicate: (line: string) => boolean,
    timeoutMs = StockfishEngine.HANDSHAKE_TIMEOUT_MS,
  ): Promise<string> {
    // Register BEFORE writing: fast fake engines can reply inside write().
    const response = this.waitFor(predicate, timeoutMs);
    void response.catch(() => undefined); // handled if the write itself fails
    try {
      const [, line] = await Promise.all([this.send(cmd), response]);
      return line;
    } catch (error) {
      // A failed write makes the session unreliable. Remove the registered
      // waiter immediately rather than leaving it behind for ten seconds.
      await this.quit();
      throw error;
    }
  }

  private awaitBestmove(onInfo: (line: string) => void): Promise<string | null> {
    return new Promise((resolveMove, rejectMove) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        this.waiters = this.waiters.filter((w) => w !== handler);
        this.deathHandlers.delete(onDeath);
      };
      const finish = (error?: Error, move?: string | null) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) rejectMove(error);
        else resolveMove(move ?? null);
      };
      const onDeath = (error: Error) => finish(error);
      const handler = (line: string) => {
        if (settled) return;
        if (line.startsWith('bestmove')) {
          const move = /^bestmove\s+(\S+)(?:\s+ponder\s+\S+)?\s*$/.exec(line)?.[1];
          if (!move || (move !== '(none)' && move !== '0000' && !UCI_MOVE_RE.test(move))) {
            finish(new Error('engine_invalid_bestmove'));
            void this.quit().catch(() => undefined);
          } else finish(undefined, move === '(none)' || move === '0000' ? null : move);
          return;
        }
        try {
          if (line.startsWith('info ')) onInfo(line);
          this.waiters.push(handler);
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
          void this.quit().catch(() => undefined);
        }
      };
      const timer = setTimeout(() => {
        finish(new Error('engine_timeout'));
        void this.quit().catch(() => undefined);
      }, StockfishEngine.SEARCH_TIMEOUT_MS);
      this.deathHandlers.add(onDeath);
      this.waiters.push(handler);
    });
  }

  private async runSearch(cmd: string, onInfo: (line: string) => void): Promise<string | null> {
    const result = this.awaitBestmove(onInfo);
    void result.catch(() => undefined);
    try {
      const [, move] = await Promise.all([this.send(cmd), result]);
      return move;
    } catch (error) {
      await this.quit();
      throw error;
    }
  }

  private assertIdle(): void {
    if (this.searchActive || this.controlActive) throw new Error('engine_busy');
  }

  private async withControl<T>(work: () => Promise<T>): Promise<T> {
    this.assertIdle();
    if (!this.proc || !this.ready) throw new Error('engine_not_ready');
    const proc=this.proc,lease=this.lease!;
    this.controlActive = true;
    try {
      try{verifyNativeCgroup(this.cgroupBoundary,this.proc.pid);this.lease?.assertCurrent();}
      catch(error){await this.quit();throw error;}
      const result=await work();
      try{if(this.proc!==proc||this.terminating)throw Error('engine_terminated');verifyNativeCgroup(this.cgroupBoundary,proc.pid);lease.assertCurrent();}
      catch(error){await this.quit();throw error;}
      return result;
    } finally {
      this.controlActive = false;
    }
  }

  private async withSearch<T>(work: () => Promise<T>): Promise<T> {
    this.assertIdle();
    if (!this.proc || !this.ready) throw new Error('engine_not_ready');
    const proc=this.proc,lease=this.lease!;
    this.searchActive = true; // acquire synchronously, before any awaited write
    try {
      try{verifyNativeCgroup(this.cgroupBoundary,this.proc.pid);this.lease?.assertCurrent();}
      catch(error){await this.quit();throw error;}
      const result=await work();
      try{if(this.proc!==proc||this.terminating)throw Error('engine_terminated');verifyNativeCgroup(this.cgroupBoundary,proc.pid);lease.assertCurrent();}
      catch(error){await this.quit();throw error;}
      return result;
    } finally {
      this.searchActive = false;
    }
  }


  private async sendOption(name: string, value: string | number): Promise<void> {
    assertNoNewline(name, 'option name');
    assertNoNewline(String(value), 'option value');
    // Stockfish option names are case-insensitive. Normalize resource options
    // before admission so alternate casing/spacing cannot bypass accounting.
    const normalized = name.trim().replace(/\s+/g, ' ');
    if (!normalized || /(?:^| )value(?: |$)/i.test(normalized) || /[\0]/.test(normalized))
      throw new Error('engine_invalid_option');
    const canonical = { threads: 'Threads', hash: 'Hash', 'skill level': 'Skill Level', multipv: 'MultiPV' } as Record<string, string>;
    const lower = normalized.toLowerCase();
    name = Object.hasOwn(canonical, lower) ? canonical[lower]! : normalized;
    const key = name === 'Threads' ? 'threads' : name === 'Hash' ? 'hash_mb'
      : name === 'Skill Level' ? 'skill_level' : null;
    const n = Number(value);
    if (key === 'threads' || key === 'hash_mb') {
      const lease = this.lease;
      if (!lease) throw new Error('engine_not_ready');
      const advertised = this.observations.spin_options[key];
      const min = Math.max(1, advertised?.min ?? 1);
      const max = Math.min(key === 'threads' ? 16 : 4096, advertised?.max ?? Infinity);
      if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(n) || n < min || n > max)
        throw new Error('engine_invalid_option');
      const next = { ...lease.allocation, [key === 'threads' ? 'threads' : 'hashMb']: n };
      let reserved:boolean;
      try{reserved=lease.reserve(next);}catch(error){await this.quit();throw error;}
      if (!reserved) throw new Error('engine_busy');
      try {
        await this.sendAndWait(`setoption name ${name} value ${n}\nisready`, line => line === 'readyok');
        // Retain the old high-water reservation until this acknowledgement.
        lease.confirm(next);
      } catch (error) {
        await this.quit(); // a partly applied option is no longer trustworthy
        throw error;
      }
    } else {
      try { await this.send(`setoption name ${name} value ${value}`); }
      catch (error) { await this.quit(); throw error; }
    }
    if (key) this.optionsSent[key] = Number.isSafeInteger(n) ? n : null;
    else if (name !== 'MultiPV') this.observations.other_options_sent = true;
  }

  async setOption(name: string, value: string | number): Promise<void> {
    return this.withControl(() => this.sendOption(name, value));
  }

  async newGame(): Promise<void> {
    return this.withControl(async () => {
      try {
        await this.sendAndWait('ucinewgame\nisready', (l) => l === 'readyok');
      } catch (error) { await this.quit(); throw error; }
    });
  }

  async name(): Promise<string> {
    // The startup handshake already completed. Do not issue a second uci
    // command and leave its trailing uciok in the command stream.
    return this.withControl(async () => this.uciName ?? 'Unknown UCI engine');
  }

  async evaluate(fen: string, depth: number): Promise<EngineEval> {
    assertNoNewline(fen, 'fen');
    if (!Number.isSafeInteger(depth) || depth < 1 || depth > 256) throw new Error('engine_invalid_depth');
    return this.withSearch(async () => {
      const root = new Chess(fen);
      const terminal = root.isCheckmate() ? 'mate' : root.isStalemate() ? 'draw' : null;
      await this.send(`position fen ${fen}`);

      let lastInfo: { cp: number | null; mate: number | null; pv: string[]; depth: number; seldepth: number } = {
        cp: null, mate: null, pv: [], depth: 0, seldepth: 0,
      };
      const bestMove = await this.runSearch(`go depth ${depth}`, (line) => {
        this.observeSearch(line);
        const parsed = parseInfoLine(line, terminal);
        if (parsed && parsed.multipv === 1
            && (parsed.cp !== null || parsed.mate !== null)
            && !parsed.bound
            && (parsed.depth > lastInfo.depth
                || (parsed.depth === lastInfo.depth && parsed.seldepth >= lastInfo.seldepth))) {
          lastInfo = parsed;
        }
      });
      const legalPv = legalPvPrefix(fen, lastInfo.pv);
      // A scored nonterminal root must describe the move ultimately chosen
      // by the engine. Otherwise the cached score is from a different (or
      // illegal) PV and can misclassify a played move in live analysis.
      if ((lastInfo.cp !== null || lastInfo.mate !== null)
          && !terminal
          && legalPv[0] !== bestMove) {
        throw new Error('engine_inconsistent_pv');
      }
      if (terminal ? bestMove !== null : bestMove === null || legalPvPrefix(fen, [bestMove])[0] !== bestMove)
        throw new Error('engine_illegal_bestmove');
      return {
        cp: lastInfo.cp, mate: lastInfo.mate, bestMoveUci: bestMove,
        pv: legalPv[0] === bestMove ? legalPv : [], depth: lastInfo.depth,
      };
    });
  }

  // MultiPV evaluation: returns the engine's top-N candidate moves at the
  // requested depth. Required for "Great" (only-good-move detection) and for
  // gap-aware Brilliant gating. Tracks per-multipv lastInfo so a deeper line
  // for rank 2 doesn't overwrite a shallower line for rank 1.
  async evaluateMulti(fen: string, depth: number, n: number, history?: SearchHistory, nodeLimit?:number): Promise<EngineMultiEval> {
    assertNoNewline(fen, 'fen');
    if (!Number.isSafeInteger(depth) || depth < 1 || depth > 256 || !Number.isSafeInteger(n))
      throw new Error('engine_invalid_depth');
    if(nodeLimit!==undefined&&(!Number.isSafeInteger(nodeLimit)||nodeLimit<1||nodeLimit>10_000_000))throw Error('engine_invalid_nodes');
    const search_limit={kind:nodeLimit===undefined?'depth' as const:'nodes' as const,value:nodeLimit??depth};
    const prefix=history?checkedSearchHistory(fen,history):null;
    return this.withSearch(async () => {
      const root = new Chess(fen);
      const terminal = root.isCheckmate() ? 'mate' : root.isStalemate() ? 'draw' : null;
      const numLines = Math.max(1, Math.min(8, n));
      this.checkFiles();
      this.observations.threads_reported = null;
      this.conflictingThreads = false;
      this.reportedNetworks.clear();
      for (const key of ['eval_file', 'eval_file_small'] as const) {
        this.observations[key].reported_name = null;
        this.observations[key].explicit_file_sha256 = null;
      }
      await this.sendOption('MultiPV', numLines);
      try {
        // Drain earlier option diagnostics before observing this search.
        // UCI reports emitted by a previous setoption are not search evidence.
        await this.sendAndWait('isready', (line) => line === 'readyok');
        await this.send(prefix?.command??`position fen ${fen}`);
        const perRank = new Map<number, { cp: number | null; mate: number | null; pv: string[]; depth: number; seldepth: number; nodes:number|null }>();
        const bestMove = await this.runSearch(`go ${search_limit.kind} ${search_limit.value}`, (line) => {
          this.observeSearch(line);
          const parsed = parseInfoLine(line, terminal);
          if (!parsed || (parsed.cp === null && parsed.mate === null) || parsed.bound) return;
          const rank = parsed.multipv;
          if (rank < 1 || rank > numLines) return;
          const prev = perRank.get(rank);
          if (!prev || parsed.depth > prev.depth
              || (parsed.depth === prev.depth && parsed.seldepth >= prev.seldepth)) {
            perRank.set(rank, parsed);
          }
        });

        // Only compare candidates at the same completed iteration as rank one.
        // Mixed-depth rankings can manufacture a false "only good move" verdict.
        const top = perRank.get(1);
        const topPv = top ? legalPvPrefix(fen, top.pv) : [];
        // A final bestmove that contradicts the scored rank-one PV means
        // neither its score nor its candidate gaps can be trusted. Failing
        // closed protects the entire game's accuracy from a stale root score.
        // Terminal checkmates/stalemates legitimately have no legal bestmove.
        if (top && (top.cp !== null || top.mate !== null)
            && !terminal
            && topPv[0] !== bestMove) {
          throw new Error('engine_inconsistent_pv');
        }
        if (terminal ? bestMove !== null : bestMove === null || legalPvPrefix(fen, [bestMove])[0] !== bestMove)
          throw new Error('engine_illegal_bestmove');
        const candidates: PvCandidate[] = [];
        if (bestMove !== null && topPv[0] === bestMove) {
          const seenMoves = new Set<string>();
          let expectedRank = 1;
          for (const [rank, info] of [...perRank.entries()].sort(([a], [b]) => a - b)) {
            // Rank 3 cannot stand in for an absent or invalid rank 2. The
            // classifier consumes these as ordered alternatives for a gap.
            if (rank !== expectedRank || (rank !== 1 && info.depth !== top!.depth)) break;
            const pv = rank === 1 ? topPv : legalPvPrefix(fen, info.pv);
            if (!pv[0] || seenMoves.has(pv[0])) break;
            seenMoves.add(pv[0]);
            candidates.push({ cp: info.cp, mate: info.mate, pv, multipv: rank });
            expectedRank++;
          }
        }
        this.checkFiles();
        this.finalizeNetworkObservations();
        return {
          cp: top?.cp ?? null,
          mate: top?.mate ?? null,
          bestMoveUci: bestMove,
          pv: candidates[0]?.pv ?? [],
          depth: top?.depth ?? 0,
          candidates,
          ...(prefix?{history_sha256:prefix.digest}:{}),
          ...(top?.nodes!=null?{rank_one_nodes:top.nodes}:{}),search_limit,
          local_identity: {
            uci_name: this.uciName, binary_sha256: this.binarySha256,
            options_sent: { ...this.optionsSent },
            uci_observations: structuredClone(this.observations),
          },
        };
      } finally {
        if (this.ready) await this.sendOption('MultiPV', 1);
      }
    });
  }

  async bestMove(fen: string, opts: { depth?: number; movetimeMs?: number; skill?: number }): Promise<string | null> {
    assertNoNewline(fen, 'fen');
    const limit = opts.movetimeMs ?? opts.depth ?? 12;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > (opts.movetimeMs === undefined ? 256 : StockfishEngine.SEARCH_TIMEOUT_MS))
      throw new Error('engine_invalid_search_limit');
    return this.withSearch(async () => {
      if (opts.skill !== undefined) await this.sendOption('Skill Level', opts.skill);
      await this.send(`position fen ${fen}`);
      const best = await this.runSearch(
        opts.movetimeMs !== undefined ? `go movetime ${opts.movetimeMs}` : `go depth ${opts.depth ?? 12}`,
        (line) => this.observeSearch(line),
      );
      // Bot moves and live hints bypass scored PV validation. Do not allow an
      // engine protocol error to escape that boundary as a playable move.
      if (best === null ? new Chess(fen).moves().length > 0 : legalPvPrefix(fen, [best])[0] !== best) {
        throw new Error('engine_illegal_bestmove');
      }
      return best;
    });
  }

  // Async, idempotent shutdown. Reject waiters immediately, ask the child to
  // stop and quit, then force-kill after a bounded grace period.
  async quit(): Promise<void> {
    if (this.closing) return this.closing;
    const proc = this.proc;
    if (!proc) {
      this.failWaiters(new Error('engine_terminated'));
      return;
    }
    this.terminating = true;
    this.failWaiters(new Error('engine_terminated'));
    const exited = this.exited!;
    try { proc.stdin.write('stop\nquit\n'); } catch { /* ignore */ }
    let killer: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const closing = (async () => {
      try {
        await Promise.race([
          exited,
          new Promise<never>((_resolve, reject) => {
            killer = setTimeout(() => {
              if (proc.exitCode === null && proc.signalCode === null) {
                try { proc.kill('SIGKILL'); } catch { /* still wait for exit proof */ }
              }
              // Never report a successful shutdown or release capacity on
              // a signal alone. If the OS cannot reap it, quarantine this
              // child and reject the caller within a bounded deadline.
              deadline = setTimeout(() => reject(new Error('engine_exit_timeout')), 2_000);
            }, 500);
          }),
        ]);
      } finally {
        if (killer) clearTimeout(killer);
        if (deadline) clearTimeout(deadline);
        this.buffer = '';
      }
    })();
    this.closing = closing;
    try { await closing; } finally { if (this.closing === closing) this.closing = null; }
  }

  isReady(): boolean { return this.ready; }
}

function parseInfoLine(line: string, terminal: 'mate' | 'draw' | null): { cp: number | null; mate: number | null; pv: string[]; depth: number; seldepth: number; bound: boolean; multipv: number; nodes:number|null } | null {
  // `info string` is human-readable chatter — never carries a score we care about.
  if (line.startsWith('info string')) return null;
  const tokens = line.trim().split(/\s+/);
  let cp: number | null = null;
  let mate: number | null = null;
  let depth = 0;
  let seldepth = 0;
  let pv: string[] = [];
  let bound = false;
  let multipv = 1;
  let nodes:number|null=null;
  const seen = new Set<string>();
  const integer = (token: string | undefined) => token && /^-?\d+$/.test(token) ? Number(token) : NaN;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (['depth', 'seldepth', 'multipv', 'score','nodes'].includes(t)) {
      if (seen.has(t)) return null;
      seen.add(t);
    }
    if (t === 'depth') depth = integer(tokens[++i]);
    else if (t === 'seldepth') seldepth = integer(tokens[++i]);
    else if (t === 'multipv') multipv = integer(tokens[++i]);
    else if(t==='nodes')nodes=integer(tokens[++i]);
    else if (t === 'score') {
      const kind = tokens[++i];
      const raw = tokens[++i];
      if (!raw || !/^-?\d+$/.test(raw)) return null;
      const val = Number(raw);
      if (kind === 'cp') cp = val;
      else if (kind === 'mate') mate = val;
      else return null;
      // Stockfish appends `lowerbound` / `upperbound` after the value when the
      // score is fail-soft. Those snapshots aren't reliable evals.
      const next = tokens[i + 1];
      if (next === 'lowerbound' || next === 'upperbound') { bound = true; i++; }
    } else if (t === 'cp' || t === 'mate') return null;
    else if (t === 'pv') {
      pv = tokens.slice(i + 1);
      break;
    }
  }
  if (!seen.has('depth') || !Number.isSafeInteger(depth) || depth < 0 || depth > 256
      || !Number.isSafeInteger(seldepth) || seldepth < 0 || seldepth > 512
      || (nodes!==null&&(!Number.isSafeInteger(nodes)||nodes<0))
      || !Number.isInteger(multipv) || multipv < 1 || multipv > 8
      || (cp !== null && (!Number.isSafeInteger(cp) || Math.abs(cp) > 100_000))
      || (mate !== null && (!Number.isSafeInteger(mate) || Math.abs(mate) > 999 || (mate === 0 && terminal !== 'mate')))
      || (terminal === 'mate' && mate !== 0)
      || (terminal === 'draw' && cp !== 0)) return null;
  return { cp, mate, pv, depth, seldepth, bound, multipv,nodes };
}
