/* FoxgloveSocket: client for the foxglove.websocket.v1 protocol (the one
   ros2_foxglove_bridge speaks on the robot).

   The bridge serves at the WebSocket root (no /ws path): ws(s)://<host>:8765.
   On connect it advertises every topic; we subscribe to all of them and
   receive binary frames:
       [0x01][u32 channelId LE][u64 timestamp ns LE][CDR payload]

   There is no application-level keep-alive in the v1 protocol, so liveness
   is inferred: any frame (including a re-advertise) counts as activity, and
   a silent socket is only killed after a long idle timeout — a bridge with
   no active publishers is a healthy, quiet connection, not a dead one. */

import { decodeCdr } from "./cdr";
import { toWsBase } from "./url";

const RECONNECT_MAX_MS = 30000;
const IDLE_TIMEOUT_MS = 120000; // generous: an idle bridge is still alive

export class FoxgloveSocket {
  constructor({ url, onStatus, onMessage, onChannels, onLog }) {
    this.url = url;
    this.onStatus = onStatus;
    this.onMessage = onMessage;
    this.onChannels = onChannels;
    this.onLog = onLog;
    this.ws = null;
    this.channels = new Map(); // channelId -> {id, topic, schema, encoding}
    this.closed = false;
    this.attempts = 0;
    this.lastActivity = 0;
    this.idleTimer = null;
    this.seq = 0;
  }

  connect() {
    this.closed = false;
    this._open();
  }

  close() {
    this.closed = true;
    this._stopIdle();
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

  _subscribeAll() {
    const subs = [...this.channels.values()].map((c, i) => ({ id: this.seq++, channelId: c.id }));
    if (subs.length) this._send({ op: "subscribe", subscriptions: subs });
  }

  _open() {
    if (this.closed) return;
    this.onStatus("connecting");
    let ws;
    try {
      // The bridge only completes the WS upgrade when the client offers BOTH
      // subprotocols (it negotiates foxglove.sdk.v1); a single-subprotocol
      // request times out. The official SDK sends both, so we do too.
      ws = new WebSocket(this.url, ["foxglove.websocket.v1", "foxglove.sdk.v1"]);
    } catch {
      this._scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.binaryType = "arraybuffer";
    ws.onopen = () => {
      this.attempts = 0;
      // The bridge advertises on connect; nothing to send first.
    };
    ws.onmessage = ev => {
      this.lastActivity = Date.now();
      if (typeof ev.data === "string") {
        let m;
        try { m = JSON.parse(ev.data); } catch { return; }
        this._onJson(m);
      } else if (ev.data instanceof ArrayBuffer) {
        this._onBinary(new Uint8Array(ev.data));
      }
    };
    ws.onclose = () => {
      this.ws = null;
      this._scheduleReconnect();
    };
    ws.onerror = () => {}; // let onclose drive the reconnect
    this._startIdle();
  }

  _onJson(m) {
    switch (m.op) {
      case "advertise": {
        // An empty channels array means "unadvertise everything".
        this.channels = new Map(
          (m.channels || []).map(c => [c.id, { id: c.id, topic: c.topic, schema: c.schema, encoding: c.encoding }])
        );
        this.onChannels([...this.channels.values()]);
        this._subscribeAll();
        this.onStatus("live");
        break;
      }
      case "log":
        if (this.onLog) this.onLog(m.log || {});
        break;
      case "error":
        if (this.onLog) this.onLog({ level: 3, name: "bridge", msg: (m.error && m.error.message) || "error" });
        break;
      default:
        break; // heartbeat or unknown op: ignore
    }
  }

  _onBinary(b) {
    // [0x01][u32 channelId][u64 timestamp ns][payload]
    if (b.length < 13 || b[0] !== 0x01) return;
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const channelId = v.getUint32(1, true);
    const ts = Number((v.getBigUint64(5, true) / 1000000n));
    const payload = b.slice(13);
    const ch = this.channels.get(channelId);
    if (!ch) return;
    let data = null;
    if (ch.encoding === "json") {
      try { data = JSON.parse(new TextDecoder().decode(payload)); } catch {}
    } else if (ch.encoding === "cdr") {
      data = decodeCdr(ch.schema, payload);
    }
    this.onMessage({ topic: ch.topic, schema: ch.schema, encoding: ch.encoding, ts, data, raw: payload });
  }

  _startIdle() {
    this._stopIdle();
    this.lastActivity = Date.now();
    this.idleTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === 1 && Date.now() - this.lastActivity > IDLE_TIMEOUT_MS) {
        try { this.ws.close(); } catch {}
      }
    }, 15000);
  }

  _stopIdle() {
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
  }

  _scheduleReconnect() {
    this._stopIdle();
    if (this.closed) return;
    this.onStatus("error");
    const delay = Math.min(RECONNECT_MAX_MS, 1000 * 2 ** this.attempts);
    this.attempts += 1;
    setTimeout(() => this._open(), delay);
  }
}

/* Derive the bridge WS URL from what the user typed. The bridge serves at
   the root, so http(s)://host[:port] → ws(s)://host[:port] (no /ws);
   a scheme-less address takes the page's own protocol (wss on https). */
export const toBridgeUrl = toWsBase;
