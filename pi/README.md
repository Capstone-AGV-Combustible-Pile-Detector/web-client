# Pile Watch — Pi-side camera supervisor

Reference components for the Raspberry Pi (the robot) — **not part of
the web client build**; copy them to the Pi and deploy. They let the
dashboard "click connect" for a live camera feed: the supervisor mints
short-lived Cloudflare Realtime TURN credentials, (re)starts
`pi-webrtc` with them, and serves the browser over the existing
`whep.afrizallea.dev` tunnel.

## Why

- Cloudflare Realtime TURN only issues **short-lived** credentials
  (no static users).
- `pi-webrtc` only accepts a **fixed** TURN username/password
  (no mid-session refresh).
- ⇒ each viewer session gets a fresh credential pair, and
  `pi-webrtc` is (re)started with it. The camera is held exclusively
  by `pi-webrtc`, so a new session = a process restart (a few
  seconds). The supervisor auto-kills the process when the credential
  expires, so the camera is released even if the viewer vanishes.

## Flow

```
dashboard (browser)                        Pi (this box)
1. POST /camera/start {ttl}  ───────────►  2. mint credential (TURN key)
   (Authorization: Bearer <access token>)  3. (re)start pi-webrtc with it
                                            4. wait for "MQTT service is ready"
   ◄────────────────────────────────────  5. 200 {iceServers}
6. MQTT wss /cam → WebRTC media (P2P, via TURN, same credential)
7. POST /camera/stop (best-effort, when the viewer disconnects)
```

## Deploy

1. **Create a TURN key** (once; the secret is shown only at creation):

   ```sh
   npx cf realtime turn keys create --name pile-watch
   # or: Cloudflare dashboard → Realtime → TURN Server → create key
   ```

2. **Copy the files to the Pi**:

   ```sh
   sudo mkdir -p /opt/pilewatch /etc/pilewatch
   sudo cp camera_server.py /opt/pilewatch/
   sudo cp pi-camera.service /etc/systemd/system/
   ```

3. **Configure** `/etc/pilewatch/camera.env` (`chmod 600`):

   ```ini
   CAMERA_TOKEN=pile-watch-dev        # same value as the relay's RELAY_TOKEN
   TURN_KEY_ID=<uid from step 1>
   TURN_KEY_SECRET=<secret from step 1>
   PI_WEBRTC=/opt/pi-webrtc/pi-webrtc
   PI_UID=<your pi_webrtc --uid>
   PI_CAMERA=libcamera:0
   # PI_TURN_URL=turn:turn.cloudflare.com:3478?transport=udp
   # PI_EXTRA_ARGS=--no-audio --hw-accel
   # PI_READY_PATTERN=MQTT service is ready
   ```

4. **Start the service**:

   ```sh
   sudo systemctl daemon-reload
   sudo systemctl enable --now pi-camera
   journalctl -u pi-camera -f
   ```

5. **Add the tunnel route** for the `whep.afrizallea.dev` hostname,
   next to the existing `/cam` → MQTT broker route:

   ```
   /camera  →  http://127.0.0.1:8090
   ```

   The supervisor binds to loopback only, so it is reachable solely
   through the tunnel.

6. **Point the web client at it**: set
   `VITE_CAMERA_ENDPOINT=https://whep.afrizallea.dev/camera` in
   `client/.env` (already the default in `.env.example`) and rebuild
   (`../build.sh -b client`).

## Verify

```sh
# from the Pi (the endpoint is loopback-only):
curl -s localhost:8090/healthz
curl -s -X POST localhost:8090/camera/start \
     -H "Authorization: Bearer pile-watch-dev" -H "Content-Type: application/json" \
     -d '{"ttl":3600}'
curl -s localhost:8090/camera/status -H "Authorization: Bearer pile-watch-dev"
curl -s -X POST localhost:8090/camera/stop -H "Authorization: Bearer pile-watch-dev"
```

`journalctl -u pi-camera -f` shows the mint, start and ready lines.
Then open the dashboard, flip the camera switch on, and connect.

## Security notes

- The supervisor binds to `127.0.0.1` only — reachable solely through
  the Cloudflare tunnel (TLS).
- Every camera endpoint requires the access token (the same one the
  relay checks). CORS is open, but a page on another origin cannot
  read the token — it lives in the dashboard origin's `localStorage` —
  so the token is the real gate.
- The TURN key never leaves the Pi; the credentials it mints expire
  after the TTL and can be revoked from the Cloudflare dashboard.
