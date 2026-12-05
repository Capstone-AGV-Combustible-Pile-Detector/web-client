/* CameraSocket: the dashboard's wrapper around the vendored PiCamera
   (pi_webrtc WebRTC camera, see lib/piwebrtc/).
   Adds dashboard-level concerns:
     - dynamic import of lib/piwebrtc, so the mqtt.js bundle (the only
       heavy dependency) is only loaded when a camera source is enabled;
     - maps RTCPeerConnectionState onto the dashboard's status states
       ("offline" | "connecting" | "live" | "error");
     - reconnect with exponential backoff (1s → 30s) when the peer fails
       or the signaling/broker is unreachable;
     - short-lived TURN credentials (Cloudflare Realtime), rotated before
       every (re)connect. pi-webrtc only accepts a fixed username/
       password, so a new session = new credentials = a process restart
       on the Pi. Three modes, chosen at build time (see .env.example),
       checked in this order:
         1. "camera endpoint" (recommended): VITE_CAMERA_ENDPOINT —
            POST <endpoint>/start with the viewer's access token; the
            Pi's supervisor (pi/camera_server.py) holds the TURN key,
            mints the credentials, (re)starts pi-webrtc with them and
            returns the iceServers the browser should use. One round
            trip; the key never leaves the Pi.
         2. "browser-minted": VITE_TURN_KEY_ID + VITE_TURN_KEY_SECRET —
            the browser calls Cloudflare's credential API itself and,
            if an endpoint is configured, hands the result to the Pi's
            /start. The key then ships in the JS bundle (extractable).
         3. "static": VITE_TURN_URL / VITE_TURN_USERNAME /
            VITE_TURN_PASSWORD — baked in at build time (legacy).
       With none of these configured, STUN only.

   The camera is a second, independent connection: it runs alongside the
   data source (relay / foxglove), so the dashboard can show the live
   feed and the detections at the same time. */

const RECONNECT_MAX_MS = 30000;
const CONNECT_TIMEOUT_MS = 15000;
const STUN = ["stun:stun1.l.google.com:19302", "stun:stun2.l.google.com:19302"];
const CF_TURN_API = "https://rtc.live.cloudflare.com/v1/turn/keys";

const ttlSeconds = () => {
  const t = Number(import.meta.env.VITE_TURN_TTL || 3600);
  return t > 0 ? t : 3600;
};

/* Cloudflare's response is an iceServers array ready for
   RTCPeerConnection (one STUN entry + one TURN entry carrying several
   URLs). The vendored PiCamera takes a single stunUrls + turnUrl/
   username/password, so map onto that shape — turnUrl is a string[]
   here, which the RTCPeerConnection spec accepts. */
const mapIceServers = iceServers => {
  const stun = (iceServers || []).find(s => !s.username);
  const turn = (iceServers || []).find(s => s.username);
  return {
    stunUrls: stun?.urls?.length ? stun.urls : STUN,
    turnUrl: turn?.urls || undefined,
    turnUsername: turn?.username || undefined,
    turnPassword: turn?.credential || undefined,
  };
};

const staticTurn = () => ({
  turnUrl: import.meta.env.VITE_TURN_URL || undefined,
  turnUsername: import.meta.env.VITE_TURN_USERNAME || undefined,
  turnPassword: import.meta.env.VITE_TURN_PASSWORD || undefined,
});

export class CameraSocket {
  constructor({ uid, host, path = "/cam", port, user = "", pass = "", accessToken = "", onStatus, onStream, onSnapshot }) {
    this.uid = uid;
    this.host = host;
    this.path = path;
    this.port = port ? Number(port) : undefined;
    this.user = user;
    this.pass = pass;
    this.accessToken = accessToken;
    this.onStatus = onStatus;
    this.onStream = onStream;
    this.onSnapshot = onSnapshot;
    this.pi = null;
    this.closed = false;
    this.terminating = false;
    this.attempts = 0;
    this.retryTimer = null;
  }

  async connect() {
    this.closed = false;
    await this._open();
  }

  close() {
    this.closed = true;
    this._stopRetry();
    this._terminate();
    this.onStatus("offline");
    this._notifyStop();
  }

  _terminate() {
    this.terminating = true;
    if (this.pi) {
      try { this.pi.terminate(); } catch {}
      this.pi = null;
    }
    this.terminating = false;
  }

  /* Ask the credential source for a fresh TURN credential and tell the
     Pi to (re)start pi-webrtc with it. Returns the iceServers the
     browser should use, or null when no dynamic mode is configured
     (the static / STUN-only path). Every (re)connect rotates a fresh
     pair, so a dropped session never reuses an expired credential. */
  async _getIceServers() {
    const ttl = ttlSeconds();
    let iceServers = null;

    // Mode 2: the browser mints the credential itself.
    const keyId = import.meta.env.VITE_TURN_KEY_ID;
    const keySecret = import.meta.env.VITE_TURN_KEY_SECRET;
    if (keyId && keySecret) {
      const res = await fetch(`${CF_TURN_API}/${keyId}/credentials/generate-ice-servers`, {
        method: "POST",
        headers: { Authorization: `Bearer ${keySecret}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl }),
      });
      if (!res.ok) throw new Error(`TURN credential failed (HTTP ${res.status})`);
      iceServers = (await res.json()).iceServers;
    }

    // Mode 1 (or mode 2 with a Pi): the Pi's supervisor (re)starts
    // pi-webrtc and, in mode 1, returns the credential to use.
    const endpoint = (import.meta.env.VITE_CAMERA_ENDPOINT || "").trim();
    if (endpoint) {
      const res = await fetch(`${endpoint}/start`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {}),
        },
        body: JSON.stringify(iceServers ? { iceServers, ttl } : { ttl }),
      });
      if (!res.ok) throw new Error(`camera start failed (HTTP ${res.status})`);
      const data = await res.json();
      iceServers = data.iceServers || iceServers;
    }

    return iceServers;
  }

  /* Best-effort: tell the Pi to stop pi-webrtc and release the camera.
     keepalive so it still arrives when the tab closes; the Pi's own
     TTL timer is the safety net when it doesn't. */
  _notifyStop() {
    const endpoint = (import.meta.env.VITE_CAMERA_ENDPOINT || "").trim();
    if (!endpoint) return;
    try {
      fetch(`${endpoint}/stop`, {
        method: "POST",
        keepalive: true,
        headers: { Authorization: `Bearer ${this.accessToken}` },
      }).catch(() => {});
    } catch {}
  }

  async _open() {
    if (this.closed) return;
    this._terminate(); // drop any previous instance (e.g. after a timeout)
    this.onStatus("connecting");

    let ice;
    try {
      ice = await this._getIceServers();
    } catch (e) {
      console.warn("[camera]", e.message);
      this._retry();
      return;
    }
    if (this.closed) return;

    const mod = await import("./piwebrtc/index.js");
    if (this.closed) return;

    this.pi = new mod.PiCamera({
      deviceUid: this.uid,
      mqttHost: this.host,
      mqttPath: this.path,
      mqttPort: this.port,
      mqttUsername: this.user,
      mqttPassword: this.pass,
      stunUrls: STUN,
      ...(ice ? mapIceServers(ice) : staticTurn()),
      isSpeakerOn: true,
      timeout: CONNECT_TIMEOUT_MS,
    });
    this.pi.onConnectionState = s => this._mapState(s);
    this.pi.onStream = s => this.onStream(s);
    this.pi.onSnapshot = b64 => this.onSnapshot?.(b64);
    this.pi.onTimeout = () => this._retry();
    this.pi.connect();
  }

  _mapState(s) {
    if (s === "connected") {
      this.attempts = 0;
      this.onStatus("live");
    } else if (s === "failed") {
      this._terminate();
      this._retry();
    } else if (s === "closed") {
      // "closed" is also what our own terminate() emits — don't retry
      // when we initiated it, or when the failure path already did.
      if (this.closed || this.terminating) return;
      this._retry();
    } else {
      // "new" | "connecting" | "disconnected" (WebRTC auto-retries while
      // "disconnected"; if that fails the state becomes "failed").
      this.onStatus("connecting");
    }
  }

  _retry() {
    this._stopRetry();
    if (this.closed) return;
    this.onStatus("error");
    const delay = Math.min(RECONNECT_MAX_MS, 1000 * 2 ** this.attempts);
    this.attempts += 1;
    this.retryTimer = setTimeout(() => this._open(), delay);
  }

  _stopRetry() {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }
}
