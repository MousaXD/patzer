import {expect,it,vi} from 'vitest';
import {Chess} from 'chess.js';
vi.mock('../src/db.js',()=>({getSetting:()=>null}));
const {ChessApiEngine}=await import('../src/chess/engine.js');
const {applicationDrain,observeApplicationDrain}=await import('../src/applicationDrain.js');

it('does not acknowledge a hosted evaluation or unread response before local I/O settles',async()=>{
  let settle!:(response:Response)=>void,signal!:AbortSignal;
  let cancelled=false;
  const engine=new ChessApiEngine(async(_url,init)=>{
    signal=init.signal!;
    return new Promise<Response>(resolve=>{settle=resolve;});
  });
  const work=engine.evaluateMulti(new Chess().fen(),8,1);
  const rejected=expect(work).rejects.toThrow('engine_terminated');
  expect(applicationDrain.active).toBe(2);
  applicationDrain.begin();
  expect(signal.aborted).toBe(true);
  let quitDone=false;
  const quit=engine.quit().then(()=>{quitDone=true;});
  expect(await observeApplicationDrain(applicationDrain,[Promise.resolve()],()=>true,40)).toBe('deadline');
  expect(quitDone).toBe(false);expect(applicationDrain.active).toBe(2);
  settle(new Response(new ReadableStream({cancel(){cancelled=true;}})));
  await rejected;await quit;
  expect(cancelled).toBe(true);expect(quitDone).toBe(true);
  expect(applicationDrain.active).toBe(0);
  expect(await observeApplicationDrain(applicationDrain,[Promise.resolve()],()=>true,200)).toBe('drained');
});
