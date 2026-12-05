# Pile Watch — server & web client

Dashboard stack for the combustible-pile detection robot (Pi 5, Hailo-8L,
YOLOv11n). The robot's `ros2_foxglove_bridge` is relayed by a Rust
WebSocket server to a React dashboard.

```
Pi 5 (robot)                          server                        browser
┌─────────────────────┐   wss tunnel  ┌────────────────────┐   /ws   ┌────────────┐
│ ros2_foxglove_bridge│◄──────────────│ pile-relay (Rust)  │◄───────│ Pile Watch │
│ (foxglove.websocket │  (this box)   │  bridge client     │  ws(s)  │ web client │
│  .v1, port 8765)    │               │  CDR decoder       │         │ (React)    │
└─────────────────────┘               │  role router       │         └────────────┘
                                      │  relay WS + static │
                                      └────────────────────┘
```

## Layout

| Path                | What it is                                                        |
|---------------------|-------------------------------------------------------------------|
| `server/`           | `pile-relay` — Rust (axum/tokio) bridge client, CDR decoder, role router, `/ws` server. See its [README](server/README.md). |
| `client/`           | React + Vite dashboard (hash-routed, PWA). Served by nginx or by the relay itself. See its [README](client/README.md). |
| `pi/`               | Pi-side camera supervisor (reference, deployed on the robot — not part of this build): mints short-lived Cloudflare TURN credentials and (re)starts `pi-webrtc` per session. See its [README](pi/README.md). |
| `build.sh`          | Build one or both halves: `-b server` (cargo + `systemctl restart pile-relay`), `-b client` (vite → `dist/`), `-b all`. |
| `run.sh`            | One-command local runner: mock foxglove bridge + relay + web client on one port (`http://localhost:18080`). |
| `pile-relay.service`| systemd unit for the relay (WebSocket-only, `127.0.0.1:18080`; nginx serves the client and proxies `/ws`). |

## Quick start (local, no Pi)

```sh
./run.sh          # mock bridge + relay + web client
# → http://localhost:18080  (Connect dialog: relay, address "localhost:18080")
```

`./run.sh --bridge wss://rpi-foxglove.afrizallea.dev` connects the relay to
the real Pi bridge instead of the mock.

## Production (this server)

```sh
sudo cp pile-relay.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now pile-relay
./build.sh -b all
journalctl -u pile-relay -f
```

nginx serves `client/dist/` on `capstone.afrizallea.dev` and proxies
`/ws` to the relay at `127.0.0.1:18080`. The relay token
(`RELAY_TOKEN=pile-watch-dev`) must match the web client's
`localStorage.pileToken`.

## Live camera (pi-webrtc)

Independent of the relay above, the browser also watches the Pi's
camera directly: `pi_webrtc` on the Pi, plus its MQTT broker (WebSocket
path `/cam`), are exposed through the Cloudflare tunnel at
`whep.afrizallea.dev` for one-shot signaling; the video/audio then flows
P2P (WebRTC, `recvonly` — the browser never sends its microphone). The
feed shows as a full-width strip on the Dashboard and in the Live view,
and it runs alongside the data connection (both at once).

Both sides are behind NAT, so the media needs a TURN relay. This
deployment uses **Cloudflare Realtime TURN**, which only issues
short-lived credentials — and `pi-webrtc` only accepts a fixed
username/password, so the camera is (re)started per session with fresh
ones:

1. The browser (camera enabled) POSTs `whep.afrizallea.dev/camera/start`
   with the relay's access token.
2. The Pi's camera supervisor (`pi/camera_server.py`) mints a
   short-lived credential with its own TURN key, (re)starts
   `pi-webrtc` with it, and returns the `iceServers` to the browser.
3. The browser connects via the MQTT signaling (as above); the media
   flows P2P through Cloudflare TURN with the same credential.
4. On disconnect (or when the credential's TTL expires) the Pi stops
   `pi-webrtc` and releases the camera.

The Pi side is a small reference supervisor in [`pi/`](pi/) (not part
of this build — deploy it on the robot, see `pi/README.md`). The client
picks the credential mode at build time via `client/.env` — see
`client/.env.example`; Vite inlines it, so rebuild the client after
changing it.
