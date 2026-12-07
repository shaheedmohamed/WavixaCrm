/**
 * Minimal Laravel Reverb (Pusher-protocol) client for the mobile app.
 *
 * The CRM backend broadcasts `crm.event` on private channel `crm.{ownerId}`
 * through Reverb (nginx /reverb/app → 127.0.0.1:8090). We only need
 * subscribe + dispatch, so a hand-rolled client avoids pulling in pusher-js.
 *
 * Channel auth: POST /api/crm/broadcasting/auth {socket_id, channel_name}.
 */
import { apiClient } from './api';
import { Config } from '../constants/config';
import { User } from '../types/crm';

type RealtimeEvent = { type: string; data: any };
type Listener = (ev: RealtimeEvent) => void;
export type RealtimeStatus = 'idle' | 'connecting' | 'connected' | 'disconnected';
type StatusListener = (s: RealtimeStatus) => void;

const REVERB_KEY = 'ddaee3e38fe685f64ec6'; // same app key the SPA uses
const PROTOCOL_VERSION = '7';

function wsUrl(): string {
  const host = Config.API_BASE_URL.replace(/^https?:\/\//, '').replace(/\/api\/?$/, '');
  const scheme = Config.API_BASE_URL.startsWith('https') ? 'wss' : 'ws';
  return `${scheme}://${host}/reverb/app/${REVERB_KEY}?protocol=${PROTOCOL_VERSION}&client=js&version=8.4.0`;
}

export function ownerIdFor(user: User | null): number | null {
  if (!user) return null;
  return user.crm_role === 'agent' && user.crm_parent_id
    ? user.crm_parent_id
    : user.id;
}

class RealtimeClient {
  private ws: WebSocket | null = null;
  private socketId: string | null = null;
  private channel: string | null = null;
  private listeners = new Set<Listener>();
  private reconnectTimer: any = null;
  private heartbeatTimer: any = null;
  private pongTimer: any = null;
  private lastActivityAt = 0;
  private attempts = 0;
  private stopped = true;
  private status: RealtimeStatus = 'idle';
  private statusListeners = new Set<StatusListener>();

  on(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** UI-facing socket state — the offline banner subscribes here. */
  onStatus(fn: StatusListener): () => void {
    this.statusListeners.add(fn);
    fn(this.status);
    return () => this.statusListeners.delete(fn);
  }

  getStatus(): RealtimeStatus {
    return this.status;
  }

  private setStatus(s: RealtimeStatus) {
    if (this.status === s) return;
    this.status = s;
    this.statusListeners.forEach((fn) => { try { fn(s); } catch {} });
  }

  start(ownerId: number | null) {
    if (!ownerId) return;
    const channel = `private-crm.${ownerId}`;
    // Same-account re-starts (a refreshed user object, a foreground nudge)
    // must NOT tear down a live socket — that cycle is exactly the
    // "اتصال / مفيش اتصال" flap the banner keeps flashing.
    if (
      this.channel === channel &&
      !this.stopped &&
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) return;
    this.channel = channel;
    this.stopped = false;
    this.setStatus('connecting');
    this.open();
  }

  private clearHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private startHeartbeat(ws: WebSocket) {
    this.clearHeartbeat();
    this.lastActivityAt = Date.now();
    this.heartbeatTimer = setInterval(() => {
      if (this.ws !== ws || this.stopped) {
        this.clearHeartbeat();
        return;
      }
      if (ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - this.lastActivityAt < 25_000) return;
      try {
        ws.send(JSON.stringify({ event: 'pusher:ping', data: {} }));
      } catch {
        try { ws.close(); } catch {}
        return;
      }
      if (this.pongTimer) clearTimeout(this.pongTimer);
      this.pongTimer = setTimeout(() => {
        if (this.ws === ws && Date.now() - this.lastActivityAt >= 25_000) {
          try { ws.close(); } catch {}
        }
      }, 8_000);
    }, 10_000);
  }

  stop() {
    this.stopped = true;
    this.clearHeartbeat();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    try { this.ws?.close(); } catch {}
    this.ws = null;
    this.socketId = null;
    this.setStatus('idle');
  }

  /** Foreground-return nudge: if the socket died (or went silently half-open
   *  across a network switch), reconnect immediately; if fresh, send a quick
   *  ping probe if quiet >15s. */
  kick() {
    if (this.stopped || !this.channel) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      if (Date.now() - this.lastActivityAt > 15_000) {
        try {
          this.ws.send(JSON.stringify({ event: 'pusher:ping', data: {} }));
          if (this.pongTimer) clearTimeout(this.pongTimer);
          const curWs = this.ws;
          this.pongTimer = setTimeout(() => {
            if (this.ws === curWs && Date.now() - this.lastActivityAt > 15_000) {
              try { curWs.close(); } catch {}
            }
          }, 5_000);
        } catch {
          try { this.ws.close(); } catch {}
        }
      }
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.CONNECTING) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.attempts = 0;
    this.open();
  }

  private open() {
    if (this.stopped || !this.channel) return;
    // Never stack sockets — a kick()/timer firing while one is alive would
    // orphan the old socket, and its delayed close then flips the banner.
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) return;
    this.setStatus('connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl());
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws === ws) {
        this.attempts = 0;
        this.startHeartbeat(ws);
      }
    };

    ws.onmessage = async (ev) => {
      if (this.ws !== ws) return; // superseded socket — ignore entirely
      this.lastActivityAt = Date.now();
      if (this.pongTimer) {
        clearTimeout(this.pongTimer);
        this.pongTimer = null;
      }
      let m: any;
      try { m = JSON.parse(ev.data as string); } catch { return; }

      if (m.event === 'pusher:connection_established') {
        try {
          const data = typeof m.data === 'string' ? JSON.parse(m.data) : m.data;
          this.socketId = data?.socket_id;
          await this.subscribe();
        } catch {
          try { ws.close(); } catch {}
        }
        return;
      }
      if (m.event === 'pusher:pong') {
        return;
      }
      if (m.event === 'pusher:ping') {
        try { ws.send(JSON.stringify({ event: 'pusher:pong' })); } catch {}
        return;
      }
      if (m.event === 'pusher_internal:subscription_succeeded') {
        this.setStatus('connected');
        return;
      }
      if (m.event === 'pusher:error' || m.event === 'pusher:subscription_error') {
        try { ws.close(); } catch {}
        return;
      }
      // crm.event — payload: {type, data}
      if (m.event === 'crm.event') {
        let payload: any;
        try { payload = typeof m.data === 'string' ? JSON.parse(m.data) : m.data; } catch { return; }
        const ev2: RealtimeEvent = { type: payload?.type, data: payload?.data };
        this.listeners.forEach((fn) => { try { fn(ev2); } catch {} });
      }
    };

    ws.onerror = () => {};
    ws.onclose = () => {
      // A close from an OLD socket (stop/start or reconnect already spawned
      // its replacement) must not clear the new socket's slot or flap the
      // status — only the live socket's death counts.
      if (this.ws !== ws) return;
      this.clearHeartbeat();
      this.ws = null;
      this.socketId = null;
      if (!this.stopped) this.setStatus('disconnected');
      this.scheduleReconnect();
    };
  }

  private async subscribe() {
    if (!this.ws || !this.socketId || !this.channel) return;
    const targetWs = this.ws;
    try {
      const res = await apiClient.post('/crm/broadcasting/auth', {
        socket_id: this.socketId,
        channel_name: this.channel,
      });
      if (this.ws !== targetWs) return;
      const auth = res.data?.auth;
      if (!auth) {
        try { targetWs.close(); } catch {}
        return;
      }
      targetWs.send(JSON.stringify({
        event: 'pusher:subscribe',
        data: { channel: this.channel, auth },
      }));
    } catch {
      if (this.ws === targetWs) {
        try { targetWs.close(); } catch {}
      }
    }
  }

  private scheduleReconnect() {
    if (this.stopped || this.reconnectTimer) return;
    const delay = Math.min(30000, 1500 * Math.pow(1.6, this.attempts++));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }
}

export const realtime = new RealtimeClient();
