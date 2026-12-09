import {applicationDrain} from '../applicationDrain.js';
/**
 * Process-wide, fail-fast admission control for CPU-heavy chess analysis.
 * No waiting queue: rapid board navigation must not accumulate stale searches.
 */
export class AnalysisAdmission {
  private active = 0;

  constructor(readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError('analysis slot limit must be positive');
  }

  tryAcquire(): (() => void) | null {
    if (this.active >= this.limit) return null;
    this.active++;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.active--;
      }
    };
  }

  get inUse(): number { return this.active; }
}

/** Application-level admission shared by Review, Training, coach and durable
 * analysis. Counts work, not native processes or OS memory; the existing
 * engine budgets remain the authority for those. No queued closures. */
export class OwnerAnalysisAdmission {
  private readonly slots:AnalysisAdmission;
  private readonly owners=new Set<number>();
  private background=0;
  private readonly counts={interactive:{admitted:0,settled:0,rejected:0},background:{admitted:0,settled:0,rejected:0}};
  snapshot(){return {limit:this.slots.limit,active:{interactive:this.inUse-this.background,background:this.background},
    interactive:{...this.counts.interactive},background:{...this.counts.background}};}
  constructor(limit=2,private readonly accepting=()=>true){this.slots=new AnalysisAdmission(limit);}
  hasOwner(owner:number){return this.owners.has(owner);}
  tryAcquire(owner:number|readonly number[],lane:'interactive'|'background'='interactive'){
    const counts=this.counts[lane];
    const reject=()=>{counts.rejected++;return null;};
    if(!this.accepting())return reject();
    const ids=typeof owner==='number'?[owner]:[...owner];
    if(ids.length<1||ids.length>2||ids.some(id=>!Number.isSafeInteger(id)||id<1)||new Set(ids).size!==ids.length)throw Error('engine_invalid_owner');
    if(ids.some(id=>this.owners.has(id))||lane==='background'&&this.background>=1)return reject();
    const releaseSlot=this.slots.tryAcquire();if(!releaseSlot)return reject();
    counts.admitted++;
    for(const id of ids)this.owners.add(id);
    if(lane==='background')this.background++;
    let released=false;
    return ()=>{if(released)return;released=true;counts.settled++;for(const id of ids)this.owners.delete(id);if(lane==='background')this.background--;releaseSlot();};
  }
  get inUse(){return this.slots.inUse;}
}
export const ownerAnalysisAdmission=new OwnerAnalysisAdmission(2,()=>!applicationDrain.draining);

/** Short-lived, bounded successful-result cache. Rejected searches are never cached. */
export class AnalysisResultCache<V> {
  private readonly entries = new Map<string, { value: V; expiresAt: number }>();

  constructor(
    private readonly maxEntries = 128,
    private readonly ttlMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1 || !Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new RangeError('invalid analysis cache bounds');
    }
  }

  get(key: string): V | undefined {
    const found = this.entries.get(key);
    if (!found) return undefined;
    if (found.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, found); // refresh LRU, not TTL
    return found.value;
  }

  set(key: string, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: this.now() + this.ttlMs });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  get size(): number { return this.entries.size; }
}

/**
 * Shut down an engine when its owning HTTP request disappears.
 * Returns an idempotent listener cleanup, also safe when the request
 * was already aborted before engine allocation.
 */
export function stopEngineOnAbort(
  signal: AbortSignal,
  engine: { quit(): Promise<void> },
): () => void {
  const stop = () => { void engine.quit().catch(() => undefined); };
  if (signal.aborted) stop();
  else signal.addEventListener('abort', stop, { once: true });
  return () => signal.removeEventListener('abort', stop);
}

/**
 * FIFO admission for an exclusive live analysis engine. Count the running
 * request as well as queued requests; excess work is rejected rather than
 * retaining a closure for every obsolete board position. A seal permits
 * already-admitted work to drain but prevents any new work during cleanup.
 */
export class BoundedAnalysisQueue {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private sealed = false;
  private cancelled = false;
  private readonly cancellation=new AbortController();

  constructor(readonly limit = 3) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('invalid analysis queue bound');
  }

  tryRun<T>(work: () => Promise<T>): Promise<T> | null {
    if (this.sealed || this.pending >= this.limit) return null;
    this.pending++;
    const next = this.tail.then(() => {
      if (this.cancelled) throw new Error('engine_terminated');
      return work();
    });
    this.tail = next.then(
      () => { this.pending--; },
      () => { this.pending--; },
    );
    return next;
  }

  seal(): Promise<void> {
    this.sealed = true;
    return this.tail;
  }

  cancel(): Promise<void> {
    this.cancelled = true;
    this.cancellation.abort();
    return this.seal();
  }

  get isCancelled(): boolean { return this.cancelled; }
  get signal():AbortSignal{return this.cancellation.signal;}
  get inUse(): number { return this.pending; }
}

/**
 * Used only by independent live-position requests, never by a full-game
 * scoring session (which must fail rather than mix engine generations).
 * Publish the starting child to the holder before awaiting so disconnect
 * cleanup can stop it during the handshake. A failed request is not replayed.
 */
export async function ensureLiveAnalysisEngine<E extends {
  isReady(): boolean; start(): Promise<void>; quit(): Promise<void>;
}>(holder: { analysisEngine: E | null }, create: () => E, configure: (engine: E) => Promise<void>,
  current: () => boolean = () => true): Promise<E> {
  if (!current()) throw new Error('engine_terminated');
  const previous = holder.analysisEngine;
  if (previous?.isReady()) return previous;
  if (previous) await previous.quit();
  if (!current()) throw new Error('engine_terminated');
  const engine = create();
  holder.analysisEngine = engine;
  try {
    await engine.start();
    await configure(engine);
    if (!engine.isReady() || !current()) throw new Error('engine_not_ready');
    return engine;
  } catch (error) {
    await engine.quit();
    // On failure to prove exit keep the reference for future cleanup.
    if (holder.analysisEngine === engine) holder.analysisEngine = null;
    throw error;
  }
}
