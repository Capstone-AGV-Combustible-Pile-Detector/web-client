# Pile Watch (web client)

React dashboard for the combustible-pile detection robot (Pi 5, Hailo-8L, YOLOv11n).
Neomorphic (soft UI) look: one flat pastel background, elements defined by
dual light/dark shadows (raised cards and buttons, sunken inputs, pressed
active states) instead of borders; a slate dark theme (light is the default,
toggled in the header), installable as a PWA.
The original single-file page is kept as `index.html.orig`.

## Views

Hash-routed (works on any static file server, no rewrite rules needed):

| Route       | View     | Contents                                                        |
|-------------|----------|-----------------------------------------------------------------|
| `/#/`       | Dashboard| 45/55 bento: KPI card (detected + delta, avg confidence meter, high-risk bars), 3-series trend chart (line/bar, legend, vs. previous period), pile-size bars with the 25% threshold, recent detections (risk stats + 8-row table), class mix |
| `/#/map`    | Map      | full-width location map with class legend                       |
| `/#/log`    | Log      | full detection table: risk pills, search (`/` or Ctrl/⌘K), sortable time/conf/area, checkbox selection → CSV (selected or all), 10/25/50 pagination, print |
| `/#/gallery`| Gallery  | all snapshots, newest first, click for the snapshot dialog      |
| `/#/topics` | Topics   | foxglove bridge channels: schema, routed role, counts, latest decoded message, bridge log |

The top bar holds the logo + workspace (robot host, "No robot" when nothing
is configured), the centered underlined tabs, the theme toggle and the
connection-status button — a raised pill with a coloured dot and the state
(Offline / Connecting… / Live / Error), plus the address (and "foxglove"
when that source is used) once connected. Clicking it opens the "Connect
robot" dialog. The sub-bar below it holds the time-range filter (last hour /
6 h / 24 h / all — it applies to every view) and the "last update" time. On
mobile the tabs wrap under the header as a scrollable row and the status
button hides its address. The sun/moon button toggles light/dark (light is
the default; the choice persists in `localStorage`).

## How it connects

The dashboard is a **push** client: it opens one WebSocket and receives
frames — no polling. The "Connect robot" dialog picks the source, stored
in `localStorage` as `pileProtocol` (`relay` or `foxglove`); the address
itself lives in `pileBase` (and `pileToken` for the relay). Leave the
address empty to stay offline. There is no demo data: with no robot
configured, and while connecting or after a dropped connection, every
value stays 0 (all views read a shared, live-gated buffer).

- **Pile Watch relay** — `ws(s)://<relay>/ws`; `http(s)://` is translated
  to `ws(s)://…/ws` automatically. The app's own protocol:

```
browser → relay:  {"type":"auth","token":"..."}     # first frame
browser → relay:  {"type":"hello","since":<lastId>} # 0 on first connect
relay → browser:  {"type":"hello","lastId":N,"serverTime":"ISO"}
relay → browser:  {"type":"detection","d":{...}}    # replay of anything since `lastId`, then live
relay → browser:  {"type":"health","h":{...}}
relay → browser:  {"type":"pose","p":{...}}         # newer relays: x, y, theta, frame, ts (map arrow)
relay → browser:  {"type":"ping","t":...}           # keep-alive; the client answers with a pong
```

Detection fields: `id, time (ISO), cls, conf (0-1), area (0-1), x, y,
temp (optional, °C near the pile), image (optional, data: URL),
boxes (optional, [{cls, conf, x, y, w, h}] with values 0-1 of the image)`.
Health fields: `cpu_temp, fps, battery (0-100), last_seen (ISO)`.
`cls`: `dry_leaf` | `twig` | `garbage` | `mix`.

The relay keeps the detection history, so a reconnecting browser gets
everything it missed. The relay is normally exposed as `wss` through a
Cloudflare tunnel. Two implementations exist: the original Python relay
(sibling `server/` project, fed by the Pi's thin WebSocket publisher) and
the Rust relay (sibling `server-rust/`), which connects directly to the
Pi's `ros2_foxglove_bridge` and serves this same protocol — either one
works unchanged.

- **Foxglove bridge (ROS 2)** — the robot's `ros2_foxglove_bridge`
  (`foxglove.websocket.v1`), at `ws(s)://<pi>:8765`. The bridge serves at
  the WebSocket **root**, so the address is used as-is (no `/ws` suffix,
  no token — v1 has no auth). On connect it advertises every topic it is
  publishing; the client subscribes to all of them:

```
bridge → browser:  {"op":"advertise","channels":[{"id":0,"topic":"/tf","schema":"…","encoding":"cdr"}]}
browser → bridge:  {"op":"subscribe","subscriptions":[{"id":1,"channelId":0}, …]}
bridge → browser:  binary frames: [0x01][u32 channelId LE][u64 timestamp ns LE][CDR payload]
```

The CDR payload is decoded in the browser (`src/lib/cdr.js`) against the
advertised `.msg` schema. The bridge advertises the message body only (no
type name), so the decoder matches normalised bodies against a built-in
registry of standard ROS 2 types (`TFMessage`, `Image`, `CompressedImage`,
`Odometry`, `DiagnosticArray`, …) and falls back to a hex marker for
unknown nested types instead of crashing. v1 has no keep-alive op, so
liveness is inferred from any traffic, with a generous 120 s idle timeout
— a bridge with no active publishers is a healthy, quiet connection, not
a dead one.

One handshake gotcha: the bridge only completes the WebSocket upgrade when
the client offers **both** subprotocols, `foxglove.websocket.v1` and
`foxglove.sdk.v1` (it negotiates `foxglove.sdk.v1`); a request offering
only one of them times out. `FoxgloveSocket` always sends both.

Decoded messages are routed to dashboard roles by topic name first, then
message shape, so the robot's exact topic names and custom message types
don't have to match in advance:

| Role        | Match                                                        | Feeds                              |
|-------------|--------------------------------------------------------------|------------------------------------|
| pose        | `/tf`, `/tf_static` (`TFMessage`)                            | robot heading arrow on the map     |
| image       | `CompressedImage` / `Image` (`format`+`data` / `h,w,encoding`) | gallery + detection snapshots    |
| detection   | objects with `cls`/`conf` (or `class`/`score`, `boxes`)      | every detection view               |
| health      | `cpu_temp` / `fps` / `battery` fields                        | shared state (KPIs)              |
| other       | anything else (still listed, not dropped)                    | Topics view only                   |

Nothing from the bridge is silently dropped: every advertised channel
shows up in the **Topics** view with its schema, routed role, message
count, last receive and size, and clicking a row shows the latest decoded
message. The bridge's own `log`/`error` ops are collected in the same view.

## Scripts

```sh
npm install
npm run dev       # local dev server (Vite)
npm run build     # static build in dist/ (includes manifest + service worker)
npm run preview   # preview the build
```

For the whole local stack in one command (web client + Rust relay + mock
bridge, served on a single port), use the runner in the parent folder:

```sh
../run.sh                 # open http://localhost:18080
```

## Deployment

Production layout: **nginx serves the client, a systemd service runs the
relay** (both in the parent `server-client/` folder):

1. `dist/` is fully static — nginx serves it (e.g. the
   `capstone.afrizallea.dev` site, port 8002). The PWA service worker
   precaches the app shell only; live data flows over the WebSocket, which
   the SW does not intercept.
2. The relay runs as the `pile-relay` systemd service (unit file
   `pile-relay.service` in the parent folder, installed to
   `/etc/systemd/system/`): WebSocket-only (`WEB_DIR` empty), listening on
   `127.0.0.1:18080`, token-authenticated, upstream the Pi's bridge
   through its Cloudflare tunnel. It retries the bridge with backoff while
   it is down and keeps serving `/ws` with the last known state.
3. nginx proxies the same origin's `/ws` to `127.0.0.1:18080`
   (Upgrade/Connection headers, `proxy_read_timeout 3600s`), so the page
   is `https` and the socket upgrades to `wss` automatically — the user
   just enters the site's own address in the Connect dialog.

Rebuild and apply with `../build.sh`: `-b server` (cargo release + service
restart), `-b client` (vite → `dist/`, picked up by nginx from disk). The
relay can also serve the build itself: point `WEB_DIR` at `dist/` and it
hosts the dashboard at `/` with the socket at `/ws` on one port — same
origin, no separate static host (that is what `../run.sh` does locally).

- **Install requires a secure context.** `localhost` works out of the box;
  `http://raspberrypi.local:8000` does not. Options:
  - serve the page over HTTPS (self-signed is fine — accept the browser
    exception once and the page counts as secure), or
  - a TLS reverse proxy, or
  - Tailscale (`tailscale serve` gives HTTPS on the tailnet).
  With a Cloudflare tunnel in front of nginx, the page is `https` and
  the socket is `wss` automatically.

## Layout

```
src/
  main.jsx                 entry point
  App.jsx                  HashRouter + routes + DashboardProvider
  styles.css               design system (all of it)
  lib/
    classes.js             class labels, colours, base risk weights
    risk.js                risk scoring
    fmt.js                 time formatting + "ago"
    cdr.js                 CDR (ROS 2) decoder + .msg schema parser
    DashboardContext.jsx   shared state: address, protocol, data, health, pose, topics
    useModalDialog.js      modal <dialog> helper (Esc/backdrop sync)
    robotSocket.js         push WebSocket client (relay protocol)
    foxgloveSocket.js      foxglove.websocket.v1 client (bridge, subscribe-all)
    foxgloveMap.js         bridge message → dashboard role routing
  components/
    AppShell.jsx           top bar + sub bar + panel + dialogs
    Header.jsx             logo, workspace, tabs, theme toggle, connection status
    SubBar.jsx             time-range filter, last update
    icons.jsx              thin-stroke line icons
    charts.jsx             sparkline, gradient meter, risk bars, trend chart, size bars, segmented bar
    KpiCard, TrendCard, SizeCard, ClassesCard, RecentCard, SummaryStats, DetectionTable
    Snapshot, SnapshotDialog, ConnectDialog
  views/
    Overview.jsx  MapView.jsx  LogView.jsx  GalleryView.jsx  TopicsView.jsx
```
