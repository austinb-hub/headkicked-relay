/**
 * HEADKICKED relay. Two browsers that cannot reach each other directly both reach this. It passes on what one says to the
 * other and knows nothing about the game: a room is a hash of its code, a message is bytes with a number in front.
 *
 * Browser -> relay  [to, kind, ...bytes]      relay -> browser  [from, kind, ...bytes]
 * Relay -> browser as text: {"k":"in","id":2,"with":[1]}  {"k":"join","id":3}  {"k":"left","id":1}
 */
import { DurableObject } from 'cloudflare:workers';

const PEOPLE = 4, BIGGEST = 262144, PER_SECOND = 400, HOME = /^https:\/\/((www\.)?headkicked\.com|austinb-hub\.github\.io)$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url), room = /^\/r\/([0-9a-f]{32})$/.exec(url.pathname);
    if (!room) return new Response('HEADKICKED relay', { status: url.pathname === '/' ? 200 : 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('websocket only', { status: 426 });
    if (!HOME.test(request.headers.get('Origin') ?? '')) return new Response('not from here', { status: 403 });
    return env.ROOM.get(env.ROOM.idFromName(room[1])).fetch(request);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.spoke = new Map(); ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('p', 'p')); }
  id(ws) { return ws.deserializeAttachment()?.id ?? 0; }
  open() { return this.ctx.getWebSockets().filter((w) => w.readyState === WebSocket.READY_STATE_OPEN || w.readyState === 1); }
  async fetch() {
    const here = this.open(), used = new Set(here.map((w) => this.id(w))); if (here.length >= PEOPLE) return new Response('full', { status: 409 });
    let id = 1; while (used.has(id)) id++;
    const [client, server] = Object.values(new WebSocketPair()); this.ctx.acceptWebSocket(server); server.serializeAttachment({ id });
    server.send(JSON.stringify({ k: 'in', id, with: [...used] })); for (const w of here) this.pass(w, JSON.stringify({ k: 'join', id }));
    return new Response(null, { status: 101, webSocket: client });
  }
  pass(w, m) { try { w.send(m); } catch { /* it is on its way out */ } }
  webSocketMessage(ws, m) {
    if (typeof m === 'string' || m.byteLength < 2) return; if (m.byteLength > BIGGEST) { ws.close(1009, 'too big'); return; }
    // Nobody playing says this much. Somebody who does is not playing.
    const now = Math.floor(Date.now() / 1000), s = this.spoke.get(ws); if (!s || s.at !== now) this.spoke.set(ws, { at: now, n: 1 }); else if (++s.n > PER_SECOND) return;
    const b = new Uint8Array(m), to = b[0]; b[0] = this.id(ws); for (const w of this.open()) if (w !== ws && this.id(w) === to) this.pass(w, b);
  }
  gone(ws) { const id = this.id(ws); this.spoke.delete(ws); for (const w of this.open()) if (w !== ws) this.pass(w, JSON.stringify({ k: 'left', id })); }
  webSocketClose(ws) { this.gone(ws); try { ws.close(); } catch { /* closed already */ } }
  webSocketError(ws) { this.gone(ws); }
}
