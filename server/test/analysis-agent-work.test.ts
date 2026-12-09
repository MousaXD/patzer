import { describe, expect, it } from 'vitest';
import { OwnerAnalysisAdmission, AnalysisAdmission, AnalysisResultCache, BoundedAnalysisQueue, stopEngineOnAbort } from '../src/chess/analysisAgentWork.js';

describe('analysis-agent engine admission', () => {
  it('never exceeds the global slot count and releases exactly once', () => {
    const slots = new AnalysisAdmission(2);
    const first = slots.tryAcquire();
    const second = slots.tryAcquire();
    expect(first).toBeTypeOf('function');
    expect(second).toBeTypeOf('function');
    expect(slots.inUse).toBe(2);
    expect(slots.tryAcquire()).toBeNull();
    first!();
    first!(); // closing an aborted request twice cannot release another job
    expect(slots.inUse).toBe(1);
    const third = slots.tryAcquire();
    expect(third).not.toBeNull();
    second!();
    third!();
    expect(slots.inUse).toBe(0);
  });

  it('rejects invalid capacity configurations', () => {
    expect(() => new AnalysisAdmission(0)).toThrow(RangeError);
    expect(() => new AnalysisAdmission(1.5)).toThrow(RangeError);
  });
});

describe('analysis-agent result cache', () => {
  it('reuses exact keys, refreshes LRU, and evicts the least recent', () => {
    let now = 1000;
    const cache = new AnalysisResultCache<number>(2, 100, () => now);
    cache.set('fen|16|1', 1);
    cache.set('fen|16|3', 3);
    expect(cache.get('fen|16|1')).toBe(1);
    cache.set('fen|18|1', 18);
    expect(cache.get('fen|16|3')).toBeUndefined();
    expect(cache.get('fen|16|1')).toBe(1);
    expect(cache.get('fen|18|1')).toBe(18);
    now = 1100;
    expect(cache.get('fen|16|1')).toBeUndefined();
    expect(cache.get('fen|18|1')).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('does not extend TTL on reads, or allow unbounded entries', () => {
    let now = 0;
    const cache = new AnalysisResultCache<string>(3, 10, () => now);
    for (let i = 0; i < 100; i++) cache.set(String(i), String(i));
    expect(cache.size).toBe(3);
    now = 11;
    expect(cache.get('99')).toBeUndefined();
    expect(() => new AnalysisResultCache(0)).toThrow(RangeError);
  });
});

describe('analysis-agent cancellation cleanup', () => {
  it('stops abandoned engine exactly once and removes the listener', async () => {
    const controller = new AbortController();
    let stopped = 0;
    const detach = stopEngineOnAbort(controller.signal, {
      quit: async () => { stopped++; },
    });
    controller.abort();
    controller.abort();
    detach();
    await Promise.resolve();
    expect(stopped).toBe(1);
  });

  it('handles already-aborted requests and swallowed shutdown failures', async () => {
    const controller = new AbortController();
    controller.abort();
    let stopped = 0;
    const detach = stopEngineOnAbort(controller.signal, {
      quit: async () => { stopped++; throw new Error('forced shutdown failure'); },
    });
    await Promise.resolve();
    detach();
    expect(stopped).toBe(1);
  });

  it('does not shut down a completed engine after listener cleanup', () => {
    const controller = new AbortController();
    let stopped = 0;
    const detach = stopEngineOnAbort(controller.signal, {
      quit: async () => { stopped++; },
    });
    detach();
    controller.abort();
    expect(stopped).toBe(0);
  });
});

describe('live queue authority cancellation',()=>{
  it('sealing drains while cancellation aborts active ownership and rejects queued work',async()=>{
    const queue=new BoundedAnalysisQueue();
    let finish!:()=>void;
    const first=queue.tryRun(()=>new Promise<void>(resolve=>{finish=resolve;}))!;
    await Promise.resolve();
    const second=queue.tryRun(async()=>42)!;
    const cancelled=expect(second).rejects.toThrow('engine_terminated');
    const sealed=queue.seal();
    expect(queue.signal.aborted).toBe(false);
    queue.cancel();
    expect(queue.signal.aborted).toBe(true);
    finish();
    await first;await cancelled;await sealed;
    expect(queue.inUse).toBe(0);
    expect(queue.tryRun(async()=>1)).toBeNull();
  });
});

describe('cross-surface owner admission',()=>{
  it('reports only aggregate admission and actual settlement by lane',()=>{
    const slots=new OwnerAnalysisAdmission(2);
    const release=slots.tryAcquire(12345,'background')!;
    expect(slots.tryAcquire(12345)).toBeNull();
    const review=slots.tryAcquire(23456)!;
    expect(slots.tryAcquire(34567)).toBeNull();
    expect(slots.snapshot()).toEqual({limit:2,active:{interactive:1,background:1},interactive:{admitted:1,settled:0,rejected:2},background:{admitted:1,settled:0,rejected:0}});
    release();release();review();
    expect(slots.snapshot()).toMatchObject({active:{interactive:0,background:0},interactive:{settled:1},background:{settled:1}});
    expect(JSON.stringify(slots.snapshot())).not.toContain('12345');
  });
  it('reserves interactive capacity, fences both game owners and never queues stale work',()=>{
    const slots=new OwnerAnalysisAdmission(2);
    const durable=slots.tryAcquire([1,2],'background')!;expect(durable).toBeTypeOf('function');
    expect(slots.tryAcquire(2)).toBeNull();expect(slots.tryAcquire(3,'background')).toBeNull();
    const review=slots.tryAcquire(3)!;expect(review).toBeTypeOf('function');expect(slots.tryAcquire(4)).toBeNull();
    review();review();expect(slots.inUse).toBe(1);
    const train=slots.tryAcquire(4)!;expect(train).toBeTypeOf('function');
    durable();train();expect(slots.inUse).toBe(0);expect(slots.hasOwner(2)).toBe(false);
  });
});
