import type {Context} from 'hono';
import {sessionBelongsTo} from './sessions.js';

/** Keep async browser work bound to the credential authenticated by the
 * middleware, never a replacement cookie. Poll only during owned work. */
export function browserWorkGuard(c:Context,owner:number,extra?:AbortSignal){
  const cookie=c.get('authenticatedCookie');
  const controller=new AbortController();
  const signal=AbortSignal.any([controller.signal,c.req.raw.signal,...(extra?[extra]:[])]);
  let revoked=false;
  let timer:ReturnType<typeof setInterval>|undefined;
  const close=()=>{if(timer!==undefined)clearInterval(timer);timer=undefined;};
  const check=()=>{
    if(revoked)return false;
    try{if(cookie&&sessionBelongsTo(cookie,owner))return true;}catch{/* fail closed */}
    revoked=true;controller.abort();close();return false;
  };
  return {
    signal,check,close,
    start(){if(check()&&!signal.aborted&&timer===undefined){timer=setInterval(check,200);timer.unref();}},
    assert(){if(!check())throw Error('analysis_session_revoked');signal.throwIfAborted();},
  };
}
