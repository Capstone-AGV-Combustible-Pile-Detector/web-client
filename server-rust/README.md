# pile-relay (Rust)

A Rust implementation of the Pile Watch relay that handles the robot's
`ros2_foxglove_bridge` directly — no Python relay, no thin publisher on the
Pi. It runs **on a server** (not the Pi):

```
Pi 5 (robot)                          server                        browser
┌─────────────────────┐   wss tunnel  ┌────────────────────┐   /ws   ┌────────────┐
│ ros2_foxglove_bridge│◄──────────────│ pile-relay (Rust)  │◄───────│ Pile Watch │
│ (foxglove.websocket │  (this box)   │  bridge client     │  ws(s)  │ web client │
│  .v1, port 8765)    │               │  CDR decoder       │         │ (RobotSock-│
└─────────────────────┘               │  role router       │         │  et or     │
                                      │  relay WS + static │         │  Foxglove- │
                                      └────────────────────┘         │  Socket)   │
                                                                     └────────────┘
```

* **Upstream** — a `foxglove.websocket.v1` client: connects to the bridge
  (over `wss://rpi-foxglove.afrizallea.dev` or any `ws://` address),
  subscribes to every advertised channel, and decodes each binary frame
  (`[0x01][u32 channelId LE][u64 timestamp ns LE][CDR]`) against the
  advertised `.msg` schema.
* **Router** — turns decoded messages into dashboard roles (detection /
  health / pose / image / other), a faithful port of the web client's
  `foxgloveMap.js`.
* **Downstream** — an axum WebSocket server at `/ws` speaking the existing
  Pile Watch relay protocol, so the web client's `RobotSocket` works
  unchanged. If `WEB_DIR` (default `web-client/dist`) holds a built web
  client, the relay also serves it at `/` — one process and one port for
  dashboard + socket (the client is hash-routed, so no SPA fallback is
  needed).

## Build & run

```sh
cargo build --release

# bridge URL as argv[1] or FOXGLOVE_BRIDGE (default ws://127.0.0.1:8765)
./target/release/pile-relay wss://rpi-foxglove.afrizallea.dev

# or:
FOXGLOVE_BRIDGE=wss://rpi-foxglove.afrizallea.dev ./target/release/pile-relay
```

| Setting         | Env / arg            | Default            | Meaning                                   |
|-----------------|----------------------|--------------------|-------------------------------------------|
| Bridge URL      | `argv[1]` / `FOXGLOVE_BRIDGE` | `ws://127.0.0.1:8765` | the Pi's foxglove bridge |
| Listen host     | `RELAY_HOST`         | `0.0.0.0`          | where the web client connects             |
| Listen port     | `RELAY_PORT`         | `8080`             | the relay serves at `<host>:<port>/ws`    |
| Client token    | `RELAY_TOKEN`        | *(empty = open)*   | if set, the client's `auth.token` must match |
| Web client dir  | `WEB_DIR`            | `web-client/dist`  | served at `/` if present; missing = WebSocket only |

The web client connects to `ws(s)://<host>:<port>/ws` (its Connect dialog
accepts `http(s)://host[:port]` and appends `/ws` automatically). When the
relay serves the web client (`WEB_DIR`), the dashboard is at
`http(s)://<host>:<port>/` and the socket is same-origin at `/ws`.

## Relay protocol

```
browser → relay:  {"type":"auth","token":"..."}
browser → relay:  {"type":"hello","since":<lastId>}
relay → browser:  {"type":"hello","lastId":N,"serverTime":"ISO"}
relay → browser:  {"type":"detection","d":{...}}   # replay since `since`, then live
relay → browser:  {"type":"health","h":{...}}
relay → browser:  {"type":"pose","p":{...}}        # extra; old clients ignore it safely
relay → browser:  {"type":"ping","t":...}          # every 20 s; client answers pong
```

* Detection ids are **monotonic and assigned by the relay** (the bridge's
  messages carry no id). The last 1000 detections are kept in memory; a
  reconnecting client with `since` gets everything it missed.
* The latest camera frame is attached to new detections (`image` data URL)
  so the gallery/snapshot views have a picture without a separate image
  stream.
* If the bridge is down, the relay keeps serving `/ws` (clients get a
  valid `hello` with the last known state) and retries the bridge with
  exponential backoff (1 s → 30 s cap).

## Foxglove handshake gotcha

The bridge only accepts the WebSocket upgrade when the client offers
**both** subprotocols `foxglove.websocket.v1` and `foxglove.sdk.v1` (it
negotiates `foxglove.sdk.v1`); a single-subprotocol request times out.
`bridge_client` always sends both.

## Tests

```sh
cargo test                 # 14 unit tests: CDR decoder (7 cases mirroring
                           # the web client's test suite), role router,
                           # frame parsing
```

End-to-end without the robot: `examples/mock_bridge.rs` simulates the Pi's
bridge (advertises `/tf`, `/detections`, `/status`,
`/camera/image/compressed` and streams CDR frames at 2 Hz):

```sh
cargo run --example mock_bridge &          # listens on 127.0.0.1:18765
FOXGLOVE_BRIDGE=ws://127.0.0.1:18765 RELAY_PORT=18080 cargo run
# then point the web client at http://<server>:18080 (protocol: relay)
```

Or the one-command runner in the parent folder — it builds whatever is
missing, starts the mock bridge + relay, serves the web client, and cleans
up on Ctrl+C:

```sh
../run.sh                                                    # open http://localhost:18080
../run.sh --bridge wss://rpi-foxglove.afrizallea.dev         # real bridge instead of the mock
```

## Deployment

Two ways to run it:

**Systemd service (production, with nginx serving the web client).** The
unit file `pile-relay.service` lives in the parent `server-client/`
folder. It runs the release binary WebSocket-only (`WEB_DIR` empty — nginx
serves the client), on `127.0.0.1:18080`, token-authenticated
(`RELAY_TOKEN` must match the value the web client stores in
`localStorage.pileToken`, `pile-watch-dev` in the current setup, so
open-mode is not exposed publicly), upstream the Pi's bridge through its
Cloudflare tunnel. nginx proxies the site's `/ws` to it, so the page is
`https` and the socket upgrades to `wss` automatically:

```sh
sudo cp pile-relay.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now pile-relay
journalctl -u pile-relay -f          # logs
../build.sh -b server                # rebuild + restart
```

**Single process (local / all-in-one).** Serve the web client from the
relay itself: point `WEB_DIR` at a built `web-client/dist` and the tunnel
can host the dashboard at the root (`https://<tunnel>/`) with the socket
at `wss://<tunnel>/ws` — one origin, no separate static host. The
one-command runner `../run.sh` does exactly that locally.
