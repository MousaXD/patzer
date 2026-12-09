import type {Context} from 'hono';
import {sessionBelongsTo} from './sessions.js';
import {applicationDrain} from '../applicationDrain.js';

/** Keep async browser work bound to the credential authenticated by the
 * middleware, never a replacement cookie. Poll only during owned work. */
export function browserWorkGuard(c:Context,owner:number,extra?:AbortSignal){
  const cookie=c.get('authenticatedCookie');
  const controller=new AbortController();
  const signal=AbortSignal.any([controller.signal,c.req.raw.signal,applicationDrain.signal,...(extra?[extra]:[])]);
  let revoked=false;
  let timer:ReturnType<typeof setInterval>|undefined;
  let release:(()=>void)|null=null;
  const stopTimer=()=>{if(timer!==undefined)clearInterval(timer);timer=undefined;};
  const close=()=>{stopTimer();release?.();release=null;};
  const check=()=>{
    if(revoked)return false;
    try{if(cookie&&sessionBelongsTo(cookie,owner))return true;}catch{/* fail closed */}
    revoked=true;controller.abort();stopTimer();return false;
  };
  return {
    signal,check,close,
    start(){if(check()&&!signal.aborted&&timer===undefined){release??=applicationDrain.enter();if(!release)return;timer=setInterval(check,200);timer.unref();}},
    assert(){if(!check())throw Error('analysis_session_revoked');signal.throwIfAborted();},
  };
}
