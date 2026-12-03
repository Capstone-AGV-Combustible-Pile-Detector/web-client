//! pile-relay: a Rust service that handles the robot's `ros2_foxglove_bridge`.
//!
//! It is a *relay*: it connects to the Pi's foxglove bridge (as a
//! foxglove.websocket.v1 client), decodes each CDR payload against its
//! advertised `.msg` schema, routes the result to a dashboard role, and
//! serves the Pile Watch web client over the existing relay protocol
//! (auth / hello + replay / detection / health / pose / ping) at `/ws`.
//!
//! If `WEB_DIR` (default `web-client/dist`) holds a built web client, the
//! relay also serves it at `/` — one process, one port, dashboard + socket.
//!
//! Configuration (env or argv):
//!   argv[1]        bridge URL   (or `FOXGLOVE_BRIDGE`)   default `ws://127.0.0.1:8765`
//!   RELAY_HOST     listen host  (default `0.0.0.0`)
//!   RELAY_PORT     listen port  (default `8080`)
//!   RELAY_TOKEN    required client token (empty = open mode)
//!   WEB_DIR        web client dir served at `/` (missing = WebSocket only)
//!
//! The web client connects to `ws(s)://<host>:<port>/ws`; when served by the
//! relay it lives at `http(s)://<host>:<port>/`.

mod bridge_client;
mod cdr;
mod relay_server;
mod router;
mod shared;

use anyhow::Result;
use std::sync::Arc;
use tokio::sync::broadcast;

use crate::shared::{RelayEvent, SharedArc};

const BROADCAST_CAPACITY: usize = 4096;

#[tokio::main]
async fn main() -> Result<()> {
    // rustls crypto provider (needed for `wss://` to the bridge through a tunnel).
    rustls::crypto::ring::default_provider()
        .install_default()
        .expect("failed to install rustls crypto provider");

    let bridge_url = std::env::args()
        .nth(1)
        .or_else(|| std::env::var("FOXGLOVE_BRIDGE").ok())
        .unwrap_or_else(|| "ws://127.0.0.1:8765".to_string());
    let host = std::env::var("RELAY_HOST").unwrap_or_else(|_| "0.0.0.0".into());
    let port: u16 = std::env::var("RELAY_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8080);

    eprintln!(
        "[pile-relay] bridge={bridge_url}  relay=ws://{host}:{port}/ws"
    );

    let (tx, _rx) = broadcast::channel::<RelayEvent>(BROADCAST_CAPACITY);
    let tx = Arc::new(tx);
    let shared: SharedArc = Arc::new(std::sync::Mutex::new(shared::Shared::new()));

    // Upstream: talk to the foxglove bridge (reconnects forever).
    tokio::spawn(bridge_client::run(bridge_url, shared.clone(), tx.clone()));

    // Downstream: serve the web client over the relay protocol.
    relay_server::serve(&host, port, shared, tx).await?;

    Ok(())
}
