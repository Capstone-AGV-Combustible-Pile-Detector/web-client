/* RobotSocket: push connection to the relay (ws(s)://<host>/ws).
   Handles auth, hello/replay, reconnect with backoff and a heartbeat.
   The relay replays anything missed since `lastId`, so reconnects
   backfill the log instead of losing data. */

const RECONNECT_MAX_MS = 30000;
const HEARTBEAT_TIMEOUT_MS = 30000;

export class RobotSocket {
  constructor({ url, token = "", onStatus, onDetection, onHealth, onPose }) {
    this.url = url;
    this.token = token;
    this.onStatus = onStatus;
    this.onDetection = onDetection;
    this.onHealth = onHealth;
    this.onPose = onPose; // optional: relay pose frames (old relays never send these)
    this.ws = null;
    this.lastId = 0; // highest detection id seen (sent as `since` on reconnect)
    this.closed = false;
    this.attempts = 0;
    this.lastActivity = 0;
    this.heartbeatTimer = null;
  }

  connect() {
    this.closed = false;
    this._open();
  }

  close() {
    this.closed = true;
    this._stopHeartbeat();
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
  }

  _send(obj) {
    if (this.ws && this.ws.readyState === 1) {
      try { this.ws.send(JSON.stringify(obj)); } catch {}
    }
  }

  _open() {
    if (this.closed) return;
    this.onStatus("connecting");
    let ws;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this._scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.attempts = 0;
      this._send({ type: "auth", token: this.token });
      this._send({ type: "hello", since: this.lastId });
    };
    ws.onmessage = ev => {
      this.lastActivity = Date.now();
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      switch (m.type) {
        case "hello":
          this.lastId = Math.max(this.lastId, m.lastId || 0);
          this.onStatus("live");
          break;
        case "detection":
          if (m.d && m.d.id) this.lastId = Math.max(this.lastId, m.d.id);
          this.onStatus("live");
          this.onDetection(m.d);
          break;
        case "health":
          this.onStatus("live");
          this.onHealth(m.h);
          break;
        case "pose":
          this.onStatus("live");
          if (this.onPose) this.onPose(m.p);
          break;
        case "ping":
          this._send({ type: "pong", t: m.t });
          break;
      }
    };
    ws.onclose = () => {
      this.ws = null;
      this._scheduleReconnect();
    };
    ws.onerror = () => {
      // let onclose drive the reconnect
    };
    this._startHeartbeat();
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    this.lastActivity = Date.now();
    this.heartbeatTimer = setInterval(() => {
      // No frame at all (not even pings) for a while → the pipe is dead.
      if (this.ws && this.ws.readyState === 1 && Date.now() - this.lastActivity > HEARTBEAT_TIMEOUT_MS) {
        try { this.ws.close(); } catch {}
      }
    }, 5000);
  }

  _stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  _scheduleReconnect() {
    this._stopHeartbeat();
    if (this.closed) return;
    this.onStatus("error");
    const delay = Math.min(RECONNECT_MAX_MS, 1000 * 2 ** this.attempts);
    this.attempts += 1;
    setTimeout(() => this._open(), delay);
  }
}

/* Derive the relay WS URL from whatever the user typed in the Connect dialog:
   http(s)://host[:port]  →  ws(s)://host[:port]/ws
   ws(s)://host[:port]    →  used as-is, /ws appended if missing
   host[:port]            →  ws(s):// (by the page's protocol) + /ws */
import { toWsBase } from "./url";

export const toWsUrl = base => {
  const u = toWsBase(base);
  return u ? (u.endsWith("/ws") ? u : u + "/ws") : "";
};
