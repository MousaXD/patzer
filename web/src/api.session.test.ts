import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {api,setUnauthorizedHandler} from './api';
import {useAuth,type User} from './state/auth';

const user=(id:number)=>({id,username:'fixture-'+id,created_at:'2026-12-09',role:'user',profile:{user_id:id}} as User);
let denied:ReturnType<typeof vi.fn<() => void>>;
beforeEach(()=>{
  useAuth.getState().setUser(user(1));
  denied=vi.fn(()=>useAuth.getState().setUser(null));
  setUnauthorizedHandler(denied,()=>useAuth.getState().sessionEpoch);
});
afterEach(()=>{setUnauthorizedHandler(null);useAuth.getState().setUser(null);vi.unstubAllGlobals();});
function deferred(){
  let complete!:(response:Response)=>void;
  vi.stubGlobal('fetch',vi.fn(()=>new Promise<Response>(resolve=>{complete=resolve;})));
  return (response:Response)=>complete(response);
}
describe('shared API authentication generation',()=>{
  it('does not let an old unauthorized response sign out a replacement account',async()=>{
    const respond=deferred();
    const pending=api.get('/api/train/stats').catch(e=>e);
    useAuth.getState().setUser(user(2));
    respond(Response.json({error:'unauthorized'},{status:401}));
    expect(await pending).toMatchObject({message:'account_changed'});
    expect(denied).not.toHaveBeenCalled();
    expect(useAuth.getState().user?.id).toBe(2);
  });
  it('refuses a late successful private response across A/B/A identity changes',async()=>{
    const respond=deferred();
    const pending=api.get('/api/learn?owner_id=1').catch(e=>e);
    useAuth.getState().setUser(user(2));useAuth.getState().setUser(user(1));
    respond(Response.json({lessons:[{lesson_id:'old-private'}]}));
    expect(await pending).toMatchObject({message:'account_changed'});
  });
  it('rechecks the generation after asynchronous response body parsing',async()=>{
    let reading!:()=>void,controller!:ReadableStreamDefaultController<Uint8Array>;
    const entered=new Promise<void>(resolve=>reading=resolve);
    const stream=new ReadableStream<Uint8Array>({start(c){controller=c;},pull(){reading();}},{highWaterMark:0});
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(stream,{status:200,headers:{'Content-Type':'application/json'}})));
    const pending=api.get('/api/learn?owner_id=1').catch(e=>e);
    await entered;
    useAuth.getState().setUser(user(2));
    controller.enqueue(new TextEncoder().encode(JSON.stringify({lessons:[]})));controller.close();
    expect(await pending).toMatchObject({message:'account_changed'});
    expect(denied).not.toHaveBeenCalled();
  });
  it('still reports a current-session 401 and invokes the logout handler exactly once',async()=>{
    const respond=deferred();
    const pending=api.get('/api/train/stats').catch(e=>e);
    respond(Response.json({error:'unauthorized'},{status:401}));
    expect(await pending).toMatchObject({message:'unauthorized',status:401});
    expect(denied).toHaveBeenCalledTimes(1);
    expect(useAuth.getState().user).toBeNull();
  });
});
