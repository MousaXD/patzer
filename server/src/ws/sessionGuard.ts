import type { WebSocket } from 'ws';
import { sessionBelongsTo } from '../auth/sessions.js';

const identities = new WeakMap<WebSocket, { signed: string; userId: number }>();

export function bindSocketSession(ws: WebSocket, signed: string, userId: number): void {
  identities.set(ws,{signed,userId});
}

// Recheck at action and delivery boundaries. A closed socket cannot resume work.
export function socketAuthorized(ws: WebSocket, touch = false): boolean {
  if (ws.readyState !== ws.OPEN) return false;
  const binding = identities.get(ws);
  try {
    if (binding && sessionBelongsTo(binding.signed,binding.userId,touch)) return true;
  } catch { /* fail closed, including during shutdown */ }
  ws.close(4001,'session_expired');
  return false;
}
