//! Pile Watch relay-protocol WebSocket server (axum).
//!
//! Speaks the existing relay protocol at `/ws` so the web client's
//! `RobotSocket` works with it unchanged:
//!
//! ```text
//! browser → relay:  {"type":"auth","token":"..."}
//! browser → relay:  {"type":"hello","since":<lastId>}
//! relay → browser:  {"type":"hello","lastId":N,"serverTime":"ISO"}
//! relay → bridge:   {"type":"detection","d":{...}}   # replay since `lastId`, then live
//! relay → browser:  {"type":"health","h":{...}}
//! relay → browser:  {"type":"pose","p":{...}}        # extra; safely ignored by old clients
//! relay → browser:  {"type":"ping","t":...}          # keep-alive; the client answers pong
//! ```
//!
//! Auth: if `RELAY_TOKEN` is set, the client's `token` must match it;
//! otherwise any token (including empty) is accepted.
//!
//! Static files: if `WEB_DIR` (default `web-client/dist`) contains a built
//! web client, it is served at `/` so one process and one port host both the
//! dashboard and the WebSocket. The client is hash-routed, so the only path
//! that needs answering is `/` (index.html) — no SPA fallback is required.
//! A missing directory is a warning, not an error: the relay stays
//! WebSocket-only.

use axum::{
    extract::{
        ws::{Message as WsMessage, WebSocket, WebSocketUpgrade},
        State,
    },
    response::Response,
    routing::get,
    Router,
};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::net::TcpListener;
use tokio::sync::broadcast;
use tower_http::services::ServeDir;

use crate::shared::{RelayEvent, SharedArc};

#[derive(Clone)]
struct RelayState {
    shared: SharedArc,
    tx: Arc<broadcast::Sender<RelayEvent>>,
    token: String,
}

const PING_INTERVAL: Duration = Duration::from_secs(20);
const AUTH_TIMEOUT: Duration = Duration::from_secs(10);

pub async fn serve(
    host: &str,
    port: u16,
    shared: SharedArc,
    tx: Arc<broadcast::Sender<RelayEvent>>,
) -> anyhow::Result<()> {
    let state = RelayState {
        shared,
        tx,
        token: std::env::var("RELAY_TOKEN").unwrap_or_default(),
    };
    let addr = format!("{host}:{port}");
    let listener = TcpListener::bind(&addr).await?;
    eprintln!(
        "[relay] listening on ws://{addr}/ws (token: {})",
        if state.token.is_empty() { "open" } else { "required" }
    );
    let web_dir = std::env::var("WEB_DIR").unwrap_or_else(|_| "web-client/dist".into());
    // `with_state` must come before `fallback_service`: the latter consumes
    // the state and yields a `Router<()>`.
    let app = if std::path::Path::new(&web_dir).is_dir() {
        eprintln!("[relay] serving web client from {web_dir} at http://{addr}/");
        Router::new()
            .route("/ws", get(ws_handler))
            .with_state(state)
            .fallback_service(ServeDir::new(web_dir))
    } else {
        eprintln!("[relay] no web client at {web_dir} — WebSocket only");
        Router::new()
            .route("/ws", get(ws_handler))
            .with_state(state)
    };
    axum::serve(listener, app).await?;
    Ok(())
}

async fn ws_handler(ws: WebSocketUpgrade, State(state): State<RelayState>) -> Response {
    ws.on_upgrade(move |socket| handle_socket(socket, state))
}

async fn handle_socket(mut socket: WebSocket, state: RelayState) {
    // 1. Read the auth + hello frames (the client sends both on open).
    let (authed, since) = read_auth_hello(&mut socket, &state).await;
    if !authed {
        eprintln!("[relay] client auth failed; closing");
        let _ = socket.send(WsMessage::Close(None)).await;
        return;
    }
    eprintln!("[relay] client connected (since={since})");

    // 2. Subscribe to the live fan-out *before* snapshotting history, so no
    //    event falls between the two (see the gap analysis in the design).
    let mut rx = state.tx.subscribe();

    // 3. Snapshot the history + latest health for the replay.
    let (replay, last_id, health) = {
        let s = state.shared.lock().unwrap();
        let last_id = s.next_id.saturating_sub(1); // highest id ever assigned
        let replay: Vec<Value> = s
            .history
            .iter()
            .filter(|e| e.id > since)
            .map(|e| e.d.clone())
            .collect();
        (replay, last_id, s.health.clone())
    };

    // 4. hello (with the current lastId + server time).
    let hello = json!({
        "type": "hello",
        "lastId": last_id,
        "serverTime": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    });
    if socket.send(WsMessage::Text(hello.to_string().into())).await.is_err() {
        return;
    }
    // 5. Replay anything missed since `since`.
    for d in replay {
        let m = json!({ "type": "detection", "d": d });
        if socket.send(WsMessage::Text(m.to_string().into())).await.is_err() {
            return;
        }
    }
    // 6. Send the latest health so the sub-bar is populated immediately.
    if let Some(h) = health {
        let m = json!({ "type": "health", "h": h });
        if socket.send(WsMessage::Text(m.to_string().into())).await.is_err() {
            return;
        }
    }

    // 7. Live loop: forward new events + periodic ping; watch for close.
    let mut ping = tokio::time::interval(PING_INTERVAL);
    ping.tick().await; // first tick is immediate — skip it
    loop {
        tokio::select! {
            maybe_event = rx.recv() => match maybe_event {
                Ok(RelayEvent::Detection { id, d }) if id > last_id => {
                    let m = json!({ "type": "detection", "d": d });
                    if socket.send(WsMessage::Text(m.to_string().into())).await.is_err() {
                        return;
                    }
                }
                Ok(RelayEvent::Detection { .. }) => {
                    // id <= last_id: already sent in the replay.
                }
                Ok(RelayEvent::Health { h }) => {
                    let m = json!({ "type": "health", "h": h });
                    if socket.send(WsMessage::Text(m.to_string().into())).await.is_err() {
                        return;
                    }
                }
                Ok(RelayEvent::Pose { p }) => {
                    let m = json!({ "type": "pose", "p": p });
                    if socket.send(WsMessage::Text(m.to_string().into())).await.is_err() {
                        return;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(n)) => {
                    eprintln!("[relay] client lagged by {n}; will catch up on reconnect");
                }
                Err(_) => return, // sender dropped
            },
            _ = ping.tick() => {
                let t = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                let m = json!({ "type": "ping", "t": t });
                if socket.send(WsMessage::Text(m.to_string().into())).await.is_err() {
                    return;
                }
            }
            maybe_msg = socket.recv() => match maybe_msg {
                Some(Ok(WsMessage::Close(_))) | None => return,
                // pong / other client frames are ignored (auth already done).
                Some(Ok(_)) => {}
                Some(Err(_)) => return,
            },
        }
    }
}

/// Read frames until we have what we need: a `hello`, and a valid `auth`
/// when a token is configured (open mode needs no auth frame). Returns
/// `(authed, since)`. The client sends both frames on open, so this
/// returns as soon as they arrive — the relay then replies with its own
/// `hello` immediately.
async fn read_auth_hello(socket: &mut WebSocket, state: &RelayState) -> (bool, u64) {
    let mut authed = state.token.is_empty(); // open mode: no auth frame required
    let mut since: Option<u64> = None;
    for _ in 0..8 {
        let msg = match tokio::time::timeout(AUTH_TIMEOUT, socket.recv()).await {
            Ok(Some(Ok(m))) => m,
            _ => break,
        };
        match msg {
            WsMessage::Text(t) => {
                let v: Value = match serde_json::from_str(&t) {
                    Ok(v) => v,
                    Err(_) => continue,
                };
                match v.get("type").and_then(|t| t.as_str()) {
                    Some("auth") => {
                        let token = v.get("token").and_then(|t| t.as_str()).unwrap_or("");
                        authed = state.token.is_empty() || token == state.token;
                        // A wrong token is terminal: reject now, don't wait.
                        if !authed {
                            return (false, 0);
                        }
                    }
                    Some("hello") => {
                        since = Some(v.get("since").and_then(|t| t.as_u64()).unwrap_or(0));
                    }
                    _ => {}
                }
            }
            WsMessage::Close(_) => return (false, 0),
            _ => {}
        }
        if authed && since.is_some() {
            break;
        }
    }
    (authed, since.unwrap_or(0))
}
