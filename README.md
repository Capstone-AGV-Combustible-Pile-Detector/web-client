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
| `server-rust/`      | `pile-relay` — Rust (axum/tokio) bridge client, CDR decoder, role router, `/ws` server. See its [README](server-rust/README.md). |
| `web-client/`       | React + Vite dashboard (hash-routed, PWA). Served by nginx or by the relay itself. See its [README](web-client/README.md). |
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

nginx serves `web-client/dist/` on `capstone.afrizallea.dev` and proxies
`/ws` to the relay at `127.0.0.1:18080`. The relay token
(`RELAY_TOKEN=pile-watch-dev`) must match the web client's
`localStorage.pileToken`.
