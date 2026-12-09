import {Hono} from 'hono';
import {describe,it,expect,vi} from 'vitest';
import {ApplicationDrain,observeApplicationDrain} from '../src/applicationDrain.js';
import {OwnedSse} from '../src/ownedSse.js';

describe('owned report streams',()=>{
  it('aborts a blocked writer on drain but retains admission until owned work settles',async()=>{
    const scope=new ApplicationDrain(),streams=new OwnedSse(scope,2,1);
    const app=new Hono();
    let entered=false,settle!:()=>void,signal!:AbortSignal;
    const held=new Promise<void>(resolve=>{settle=resolve;});
    app.get('/:owner',c=>streams.run(c,Number(c.req.param('owner')),async(stream,s)=>{
      signal=s;
      // Leave the response unread. The second write blocks on backpressure.
      await stream.writeSSE({data:'first'});
      entered=true;
      try{await stream.writeSSE({data:'second'});}
      finally{await held;}
    }));
    const response=await app.request('/1');
    await vi.waitFor(()=>expect(entered).toBe(true));
    expect(streams.inUse).toBe(1);
    expect((await app.request('/1')).status).toBe(429);
    expect(await observeApplicationDrain(scope,[Promise.resolve()],()=>true,50)).toBe('deadline');
    expect(signal.aborted).toBe(true);
    expect(streams.inUse).toBe(1);expect(scope.active).toBe(1);
    expect((await app.request('/2')).status).toBe(503);
    settle();
    await vi.waitFor(()=>expect(streams.inUse).toBe(0));
    expect(await observeApplicationDrain(scope,[Promise.resolve()],()=>true,200)).toBe('drained');
    await response.body?.cancel();
  });
  it('retires a stalled writer without admitting another operation early',async()=>{
    const scope=new ApplicationDrain(),streams=new OwnedSse(scope,1,1,30),app=new Hono();
    let cancelled=false;
    app.get('/',c=>streams.run(c,1,async(stream,signal)=>{
      try{await stream.writeSSE({data:'first'});await stream.writeSSE({data:'second'});}
      finally{cancelled=signal.aborted;}
    }));
    const response=await app.request('/');
    await vi.waitFor(()=>expect(cancelled).toBe(true));
    await vi.waitFor(()=>expect(streams.inUse).toBe(0));
    expect(scope.active).toBe(0);expect(scope.draining).toBe(false);
    await response.body?.cancel();
  });
  it('rejects total capacity independently of owner, then admits after normal settlement',async()=>{
    const scope=new ApplicationDrain(),streams=new OwnedSse(scope,2,1),app=new Hono();
    const finish=new Map<number,()=>void>();
    app.get('/:id',c=>{
      const id=Number(c.req.param('id'));
      return streams.run(c,id,async(stream)=>{
        await new Promise<void>(resolve=>finish.set(id,resolve));
        await stream.writeSSE({event:'done',data:'complete'});
      });
    });
    const a=await app.request('/1'),b=await app.request('/2');
    expect((await app.request('/3')).status).toBe(429);
    finish.get(1)!();expect(await a.text()).toContain('event: done');
    await vi.waitFor(()=>expect(streams.inUse).toBe(1));
    const c=await app.request('/3');expect(c.status).toBe(200);
    finish.get(2)!();finish.get(3)!();
    await Promise.all([b.text(),c.text()]);
    await vi.waitFor(()=>expect(scope.active).toBe(0));
  });
});
