import type { WebSocket, WebSocketServer, RawData } from 'ws';
import { sessionBelongsTo } from '../auth/sessions.js';
import {applicationDrain} from '../applicationDrain.js';

const identities = new WeakMap<WebSocket, { signed: string; userId: number }>();

export function bindSocketSession(ws: WebSocket, signed: string, userId: number): void {
  identities.set(ws,{signed,userId});
}

// Recheck at action and delivery boundaries. A closed socket cannot resume work.
export function socketAuthorized(ws: WebSocket, touch = false): boolean {
  if (ws.readyState !== ws.OPEN) return false;
  if(applicationDrain.draining){ws.close(1012,'server_restarting');return false;}
  const binding = identities.get(ws);
  try {
    if (binding && sessionBelongsTo(binding.signed,binding.userId,touch)) return true;
  } catch { /* fail closed, including during shutdown */ }
  ws.close(4001,'session_expired');
  return false;
}

// A socket close and an asynchronous message handler settling are distinct.
// Track only owned handlers, without changing their ordering or admission.
export function onPlayMessage(ws:WebSocket,handler:(raw:RawData)=>Promise<void>){
  ws.on('message',raw=>{
    const release=applicationDrain.enter();
    if(!release)return;
    void handler(raw).catch(()=>console.warn('[play] message_failed')).finally(release);
  });
}

export function closeOwnedWebSockets(wss:WebSocketServer):Promise<void>{
  for(const ws of wss.clients)ws.close(1012,'server_restarting');
  return new Promise((resolve,reject)=>wss.close(error=>error?reject(error):resolve()));
}
