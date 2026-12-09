import { bindSocketSession, socketAuthorized, closeOwnedWebSockets } from './sessionGuard.js';
import {applicationDrain} from '../applicationDrain.js';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Server } from 'node:http';
import { lookupUser, SESSION_COOKIE_NAME } from '../auth/sessions.js';
import { isAllowedWsOrigin, parseCookies } from './cookies.js';
import type { AuthedUser } from '../types.js';

// In-memory presence: user_id → set of connected lobby WebSockets.
const presence = new Map<number, Set<WebSocket>>();

export function isOnline(userId: number): boolean {
  const set = presence.get(userId);
  return !!set && Array.from(set).some(ws => socketAuthorized(ws));
}

export function onlineUserIds(): number[] {
  return Array.from(presence.keys()).filter((id) => isOnline(id));
}

export function notifyUser(userId: number, payload: Record<string, unknown>): boolean {
  const set = presence.get(userId);
  if (!set || set.size === 0) return false;
  const msg = JSON.stringify(payload);
  let delivered = false;
  for (const ws of set) {
    if (socketAuthorized(ws)) { ws.send(msg); delivered = true; }
  }
  return delivered;
}

export function broadcastPresence() {
  const ids = onlineUserIds();
  const payload = JSON.stringify({ type: 'presence_update', online: ids });
  for (const set of presence.values()) {
    for (const ws of set) {
      if (socketAuthorized(ws)) ws.send(payload);
    }
  }
}

export function attachLobbyWebSocket(server: Server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    if (!req.url?.startsWith('/ws/lobby')) return;
    if(applicationDrain.draining){
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();return;
    }
    if (req.headers.authorization !== undefined) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    if (!isAllowedWsOrigin(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    let user: AuthedUser | null = null;
    const signed = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME];
    try {
      user = lookupUser(signed);
    } catch {
      user = null;
    }
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      bindSocketSession(ws, signed!, user.id);
      handleConnection(ws, user);
    });
  });
  return ()=>closeOwnedWebSockets(wss);
}

function handleConnection(ws: WebSocket, user: AuthedUser) {
  let set = presence.get(user.id);
  if (!set) { set = new Set(); presence.set(user.id, set); }
  set.add(ws);

  ws.on('close', () => {
    set!.delete(ws);
    if (set!.size === 0) presence.delete(user.id);
    broadcastPresence();
  });

  ws.on('message', () => { socketAuthorized(ws); });
  ws.on('error', () => { /* ignore */ });

  if (!socketAuthorized(ws)) return;
  ws.send(JSON.stringify({ type: 'lobby_hello', user_id: user.id }));
  ws.send(JSON.stringify({ type: 'presence_update', online: onlineUserIds() }));
  broadcastPresence();
}
