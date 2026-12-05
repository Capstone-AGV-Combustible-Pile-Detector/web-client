# piwebrtc (vendored)

WebRTC client for the **pi_webrtc** camera server (the Pi's camera,
streamed to the browser).

Vendored from **PiCamera.js** —
[rkretzschmann/webrtc-client](https://github.com/rkretzschmann/webrtc-client),
a fork of [mazupo/client-sdk-js](https://github.com/mazupo/client-sdk-js)
(originally by TzuHuanTai, <https://github.com/TzuHuanTai/RaspberryPi-WebRTC>).

**License: AGPL-3.0-only** — see `LICENSE`. The files here are a modified
version of that work; the AGPL terms apply to them (and, if this app is
conveyed, to the app as a whole).

## Adaptations from upstream

- The `github.com/TzuHuanTai` watermark (live stream + snapshots) is
  **removed**.
- No `navigator.mediaDevices.getUserMedia` — the browser never sends its
  microphone (upstream sent it to the Pi for two-way intercom). Audio is
  `recvonly`: the Pi's audio, if any, plays through the video element.
- `attach(el)` is replaced by an `onStream(stream | null)` callback so the
  dashboard can feed several `<video>` elements from one stream.
- The `track` handler accumulates tracks instead of rebuilding the
  `MediaStream` per track event.
- The four negotiated data channels (`command` / `stream` / `_lossy` /
  `_reliable`, ids 0–3) are declared in the offer — matching the server —
  but left idle: the dashboard only receives the video, and the Pi
  releases the camera via the supervisor's HTTP `/stop` and the
  TURN-credential TTL, not over the data channel (upstream drove
  snapshots / recording / IPC over them).
- Default MQTT path is `/cam` (this deployment's broker path).
- Ported from TypeScript to plain JS to match the rest of the client.

## Protocol (matches current upstream pi_webrtc)

- Signaling: MQTT 5 over WebSocket. The client publishes its SDP offer to
  `<uid>/offer/<clientId>`; the server answers on `<uid>/answer/<clientId>`.
  ICE candidates flow over the shared `<uid>/ice/<clientId>` topic in both
  directions (subscriptions use no-local so a side never receives its own
  publishes). The broker connection is dropped once the peer connects.
- Media: `video` + `audio` transceivers, both `recvonly`.
- Data channels: four pre-negotiated channels (`command` / `stream` /
  `_lossy` / `_reliable`, ids 0–3) are declared in the offer so their
  m-lines line up with the server's; the dashboard does not use them.

## Usage (see `src/lib/cameraSocket.js`)

```js
const { PiCamera } = await import("./piwebrtc/index.js");

const cam = new PiCamera({
  deviceUid: "…",            // must match the Pi's pi_webrtc --uid
  mqttHost: "whep.afrizallea.dev",
  mqttPath: "/cam",
  mqttPort: 443,
  mqttUsername: "…",
  mqttPassword: "…",
  stunUrls: ["stun:stun1.l.google.com:19302"],
  turnUrl: "turn:relay.example.com:3478",  // optional
  turnUsername: "…",
  turnPassword: "…",
});
cam.onStream = stream => { /* attach to <video> */ };
cam.onConnectionState = state => {};
cam.connect();
// cam.terminate();
```
