#!/usr/bin/env python3
"""Pile Watch — pi-webrtc camera supervisor (runs on the Raspberry Pi).

A small HTTP endpoint behind the Cloudflare tunnel
(whep.afrizallea.dev/camera) that lets the Pile Watch dashboard
"click connect" for a live camera feed:

  POST /camera/start   {"ttl": 3600}                   → mint a short-lived
                                                         Cloudflare Realtime
                                                         TURN credential with
                                                         the local TURN key,
                                                         (re)start pi-webrtc
                                                         with it, return
                                                         {"iceServers": [...]}
  POST /camera/start   {"iceServers": [...], "ttl":…}  → use the provided
                                                         credential instead
                                                         (browser-minted mode)
  POST /camera/stop    → stop pi-webrtc (releases the camera)
  GET  /camera/status  → {"running": …, "pid": …, "expiresAt": …}
  GET  /healthz        → 200 (no auth; tunnel check)

All camera endpoints require `Authorization: Bearer <CAMERA_TOKEN>` —
the same access token the Pile Watch relay checks.

Why the (re)start: pi-webrtc only accepts a fixed TURN username/
password (no mid-session refresh), and Cloudflare Realtime only issues
short-lived credentials. So each viewer session gets a fresh pair and
the process is (re)started with it. The camera is held exclusively by
pi-webrtc, so a new session = a process restart (a few seconds). The
supervisor auto-kills the process when the credential expires, so the
camera is released even if the viewer vanishes.

Configuration (environment, normally via /etc/pilewatch/camera.env):
  CAMERA_TOKEN      access token viewers must present (required)
  TURN_KEY_ID       Cloudflare Realtime TURN key id (required to mint;
                    `npx cf realtime turn keys create` or the dashboard)
  TURN_KEY_SECRET   Cloudflare Realtime TURN key secret (shown once, at
                    key creation)
  PI_WEBRTC         path to the pi-webrtc binary (default /opt/pi-webrtc/pi-webrtc)
  PI_UID            --uid for pi-webrtc (required)
  PI_CAMERA         --camera for pi-webrtc (default libcamera:0)
  PI_TURN_URL       --turn-url (default turn:turn.cloudflare.com:3478?transport=udp;
                    use ?transport=tcp on networks that block UDP)
  PI_EXTRA_ARGS     extra pi-webrtc args (e.g. "--no-audio --hw-accel")
  PI_READY_PATTERN  log line meaning pi-webrtc is ready
                    (default "MQTT service is ready")
  PI_READY_TIMEOUT  seconds to wait for the ready line (default 15)
  TURN_TTL_MAX      max credential lifetime in seconds (default 86400)
  PI_LOG_FILE       where pi-webrtc's output is written (default /var/log/pi-webrtc.log)
  LISTEN_ADDR       bind address (default 127.0.0.1:8090 — the tunnel
                    connects locally, so keep it loopback-only)

Stdlib only — no pip dependencies.
"""

import hmac
import json
import os
import shlex
import signal
import subprocess
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# ── config ──────────────────────────────────────────────────────────────
LISTEN_ADDR = os.environ.get("LISTEN_ADDR", "127.0.0.1:8090")
CAMERA_TOKEN = os.environ.get("CAMERA_TOKEN", "")
TURN_KEY_ID = os.environ.get("TURN_KEY_ID", "")
TURN_KEY_SECRET = os.environ.get("TURN_KEY_SECRET", "")
TURN_TTL_MAX = int(os.environ.get("TURN_TTL_MAX", "86400"))
PI_WEBRTC = os.environ.get("PI_WEBRTC", "/opt/pi-webrtc/pi-webrtc")
PI_UID = os.environ.get("PI_UID", "")
PI_CAMERA = os.environ.get("PI_CAMERA", "libcamera:0")
PI_TURN_URL = os.environ.get("PI_TURN_URL", "turn:turn.cloudflare.com:3478?transport=udp")
PI_EXTRA_ARGS = os.environ.get("PI_EXTRA_ARGS", "")
PI_READY_PATTERN = os.environ.get("PI_READY_PATTERN", "MQTT service is ready")
PI_READY_TIMEOUT = float(os.environ.get("PI_READY_TIMEOUT", "15"))
PI_LOG_FILE = Path(os.environ.get("PI_LOG_FILE", "/var/log/pi-webrtc.log"))
CF_TURN_API = "https://rtc.live.cloudflare.com/v1/turn/keys"

log = lambda *a: print(time.strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)


# ── pi-webrtc process management ────────────────────────────────────────
def pi_webrtc_args(username, credential, turn_url):
    # Flags as in current upstream mazupo/pi-webrtc.
    return [
        PI_WEBRTC,
        f"--camera={PI_CAMERA}",
        f"--uid={PI_UID}",
        f"--turn-url={turn_url}",
        f"--turn-username={username}",
        f"--turn-password={credential}",
        *shlex.split(PI_EXTRA_ARGS),
    ]


class Pi:
    """The pi-webrtc process, its credential expiry and its auto-kill."""

    def __init__(self):
        self.lock = threading.Lock()
        self.proc = None
        self.log_fh = None
        self.expires_at = None  # epoch seconds
        self._timer = None

    @property
    def running(self):
        return self.proc is not None and self.proc.poll() is None

    def stop(self, why=""):
        with self.lock:
            self._stop_unlocked(why)

    def _stop_unlocked(self, why=""):
        if self._timer:
            self._timer.cancel()
            self._timer = None
        if self.proc is None:
            return
        p, self.proc = self.proc, None
        self.expires_at = None
        try:
            os.killpg(os.getpgid(p.pid), signal.SIGTERM)
            p.wait(timeout=5)
        except Exception:
            try:
                os.killpg(os.getpgid(p.pid), signal.SIGKILL)
            except Exception:
                pass
        if self.log_fh:
            self.log_fh.close()
            self.log_fh = None
        if why:
            log("pi-webrtc stopped:", why)

    def start(self, username, credential, turn_url, ttl):
        """(Re)start pi-webrtc with the given credential.

        Returns (ok, ready): ok = the process is alive after the start
        window, ready = the ready log line was seen in time (the viewer
        copes either way — its own retry loop re-issues /start).
        """
        with self.lock:
            self._stop_unlocked("new session (fresh credentials)")
            PI_LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
            self.log_fh = open(PI_LOG_FILE, "w")
            cmd = pi_webrtc_args(username, credential, turn_url)
            self.proc = subprocess.Popen(
                cmd, stdout=self.log_fh, stderr=subprocess.STDOUT,
                start_new_session=True,
            )
            log(f"pi-webrtc started (pid {self.proc.pid}): {' '.join(cmd)}")
            deadline = time.time() + PI_READY_TIMEOUT
            ready = False
            while time.time() < deadline:
                if self.proc.poll() is not None:
                    break
                # A fresh handle per poll: the child writes through
                # self.log_fh, whose file offset we must not move.
                try:
                    with open(PI_LOG_FILE, "r") as f:
                        if PI_READY_PATTERN in f.read():
                            ready = True
                            break
                except Exception:
                    pass
                time.sleep(0.25)
            self.expires_at = time.time() + ttl
            if self._timer:
                self._timer.cancel()
            self._timer = threading.Timer(ttl, lambda: self.stop("credential expired"))
            self._timer.daemon = True
            self._timer.start()
            ok = self.proc.poll() is None
        return ok, ready


pi = Pi()


# ── Cloudflare Realtime TURN ────────────────────────────────────────────
def mint_credentials(ttl):
    """Ask Cloudflare for a short-lived credential pair (iceServers)."""
    if not TURN_KEY_ID or not TURN_KEY_SECRET:
        raise RuntimeError("TURN key not configured on the Pi (TURN_KEY_ID/TURN_KEY_SECRET)")
    req = urllib.request.Request(
        f"{CF_TURN_API}/{TURN_KEY_ID}/credentials/generate-ice-servers",
        data=json.dumps({"ttl": ttl}).encode(),
        headers={
            "Authorization": f"Bearer {TURN_KEY_SECRET}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as res:
        return json.loads(res.read())["iceServers"]


def pick_turn(ice_servers):
    """The single --turn-url for pi-webrtc (it takes one) + the
    username/credential. Plain UDP is preferred; PI_TURN_URL overrides
    (use ?transport=tcp on networks that block UDP)."""
    turn = next((s for s in ice_servers if s.get("username")), None)
    if not turn:
        raise ValueError("no TURN entry in iceServers")
    if PI_TURN_URL:
        url = PI_TURN_URL
    else:
        urls = turn.get("urls") or []
        url = next((u for u in urls if u.startswith("turn:") and "tcp" not in u),
                   next((u for u in urls if u.startswith("turn:")),
                        urls[0] if urls else "turn:turn.cloudflare.com:3478?transport=udp"))
    return url, turn["username"], turn["credential"]


# ── HTTP ────────────────────────────────────────────────────────────────
class Handler(BaseHTTPRequestHandler):
    server_version = "PileWatchCamera/1.0"

    def _cors(self):
        # The access token is the real gate (it lives in the dashboard
        # origin's localStorage, unreadable cross-origin); CORS is open
        # so the tunnel's origin doesn't have to be enumerated.
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")

    def _send(self, code, payload=None):
        body = json.dumps(payload).encode() if payload is not None else b""
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _authorized(self):
        if not CAMERA_TOKEN:
            return False
        return hmac.compare_digest(self.headers.get("Authorization", ""),
                                   "Bearer " + CAMERA_TOKEN)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if self.path == "/healthz":
            self._send(200, {"ok": True})
        elif self.path == "/camera/status":
            if not self._authorized():
                return self._send(401, {"error": "unauthorized"})
            with pi.lock:
                running = pi.running
                pid = pi.proc.pid if pi.proc else None
                exp = pi.expires_at
            self._send(200, {
                "running": running,
                "pid": pid,
                "expiresAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(exp)) if exp else None,
            })
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path not in ("/camera/start", "/camera/stop"):
            return self._send(404, {"error": "not found"})
        if not self._authorized():
            return self._send(401, {"error": "unauthorized"})
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b""
        try:
            body = json.loads(raw or b"{}")
        except ValueError:
            return self._send(400, {"error": "bad json"})

        if self.path == "/camera/stop":
            pi.stop("viewer asked to stop")
            return self._send(200, {"ok": True})

        ttl = int(body.get("ttl") or 3600)
        ttl = max(60, min(ttl, TURN_TTL_MAX))
        ice = body.get("iceServers")
        if not ice:
            try:
                ice = mint_credentials(ttl)
            except Exception as e:
                log("credential mint failed:", e)
                return self._send(502, {"error": f"credential mint failed: {e}"})
        try:
            url, username, credential = pick_turn(ice)
        except Exception as e:
            return self._send(400, {"error": f"bad iceServers: {e}"})
        ok, ready = pi.start(username, credential, url, ttl)
        if not ok:
            return self._send(503, {"error": "pi-webrtc exited during start"})
        log(f"session started (ttl {ttl}s, ready={ready})")
        self._send(200, {"ok": True, "ready": ready, "ttl": ttl, "iceServers": ice})

    def log_message(self, fmt, *args):
        log("http:", fmt % args)


def main():
    if not CAMERA_TOKEN:
        sys.exit("CAMERA_TOKEN is not set (put it in /etc/pilewatch/camera.env)")
    host, port = LISTEN_ADDR.rsplit(":", 1)
    srv = ThreadingHTTPServer((host, int(port)), Handler)
    log(f"camera supervisor listening on {LISTEN_ADDR} "
        f"(minting={'on' if TURN_KEY_ID else 'off'}, pi={PI_WEBRTC}, uid={PI_UID or '(unset!)'})")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        pi.stop("supervisor shutting down")


if __name__ == "__main__":
    main()
