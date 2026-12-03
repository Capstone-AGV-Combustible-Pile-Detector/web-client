//! foxglove.websocket.v1 bridge client.
//!
//! Connects to the robot's `ros2_foxglove_bridge`, subscribes to every
//! advertised channel, decodes each CDR payload against its advertised
//! `.msg` schema, routes the result to a dashboard role, and fans the
//! result out to the relay server (live) and the shared state (replay).
//!
//! The bridge only accepts the WebSocket upgrade when the client offers
//! *both* `foxglove.websocket.v1` and `foxglove.sdk.v1` (it negotiates
//! `foxglove.sdk.v1`), so both are always sent.

use anyhow::Result;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::broadcast;
use tokio_tungstenite::{
    connect_async,
    tungstenite::{client::IntoClientRequest, http::HeaderValue, Message},
};

use crate::cdr::decode_cdr;
use crate::router::{route_message, Routed};
use crate::shared::{ChannelInfo, HistoryEntry, RelayEvent, SharedArc};

const SUBPROTOCOLS: &str = "foxglove.websocket.v1, foxglove.sdk.v1";
const MAX_HISTORY: usize = 1000;

/// Run the bridge client forever, reconnecting with backoff on failure.
pub async fn run(url: String, shared: SharedArc, tx: Arc<broadcast::Sender<RelayEvent>>) {
    let mut backoff = Duration::from_secs(1);
    loop {
        let start = Instant::now();
        match connect_once(&url, &shared, &tx).await {
            Ok(()) => {
                if start.elapsed() > Duration::from_secs(10) {
                    backoff = Duration::from_secs(1); // was healthy; reset
                }
            }
            Err(e) => eprintln!("[bridge] connection error: {e}"),
        }
        eprintln!("[bridge] reconnecting to {url} in {backoff:?}");
        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(Duration::from_secs(30));
    }
}

async fn connect_once(
    url: &str,
    shared: &SharedArc,
    tx: &Arc<broadcast::Sender<RelayEvent>>,
) -> Result<()> {
    let mut req = url.into_client_request()?;
    req.headers_mut().insert(
        "Sec-WebSocket-Protocol",
        HeaderValue::from_static(SUBPROTOCOLS),
    );
    let (ws, _) = connect_async(req).await?;
    eprintln!("[bridge] connected to {url}");
    let (mut wtx, mut rtx) = ws.split();

    // channelId → channel info (local to this connection).
    let mut channels: HashMap<u32, ChannelInfo> = HashMap::new();
    let mut subscribed = false;

    while let Some(msg) = rtx.next().await {
        let msg = msg?;
        match msg {
            Message::Text(t) => {
                let v: Value = match serde_json::from_str(&t) {
                    Ok(v) => v,
                    Err(_) => continue,
                };
                match v.get("op").and_then(|o| o.as_str()) {
                    Some("advertise") => {
                        if let Some(chs) = v.get("channels").and_then(|c| c.as_array()) {
                            for ch in chs {
                                let id = ch.get("id").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
                                let topic = ch
                                    .get("topic")
                                    .and_then(|x| x.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                let schema = ch
                                    .get("schema")
                                    .and_then(|x| x.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                let encoding = ch
                                    .get("encoding")
                                    .and_then(|x| x.as_str())
                                    .unwrap_or("cdr")
                                    .to_string();
                                eprintln!("[bridge] advertise {id}: {topic} ({encoding})");
                                channels.insert(
                                    id,
                                    ChannelInfo {
                                        topic: topic.clone(),
                                        schema: schema.clone(),
                                        encoding: encoding.clone(),
                                    },
                                );
                            }
                            // Mirror into shared state (Topics view / debugging).
                            {
                                let mut s = shared.lock().unwrap();
                                for (id, ci) in &channels {
                                    s.channels.insert(*id, ci.clone());
                                }
                            }
                            // Subscribe to every advertised channel (once).
                            if !subscribed && !channels.is_empty() {
                                let subs: Vec<Value> = channels
                                    .keys()
                                    .map(|id| json!({ "id": id, "channelId": id }))
                                    .collect();
                                let sub = json!({ "op": "subscribe", "subscriptions": subs });
                                wtx.send(Message::Text(sub.to_string().into())).await?;
                                subscribed = true;
                                eprintln!("[bridge] subscribed to {} channels", subs.len());
                            }
                        }
                    }
                    Some("log") | Some("error") => {
                        let level = v.get("level").and_then(|x| x.as_str()).unwrap_or("info");
                        let m = v.get("message").and_then(|x| x.as_str()).unwrap_or("");
                        eprintln!("[bridge][{level}] {m}");
                    }
                    _ => {}
                }
            }
            // Binary log frame: [0x01][u32 channelId LE][u64 timestamp ns LE][CDR payload]
            Message::Binary(b) if b.len() > 13 && b[0] == 0x01 => {
                let (channel_id, ts_ns, payload) = match parse_log_frame(&b) {
                    Some(x) => x,
                    None => continue,
                };
                let info = match channels.get(&channel_id) {
                    Some(ci) => ci.clone(),
                    None => continue,
                };
                if info.encoding != "cdr" {
                    continue; // only CDR payloads are decodable
                }
                let data = decode_cdr(&info.schema, payload);
                let ts = iso_from_ns(ts_ns);
                let routed = route_message(&info.topic, &data, &ts, "base_link");
                handle_routed(routed, shared, tx).await;
            }
            _ => {}
        }
    }
    Ok(())
}

/// Apply a routed message to the shared state and fan it out to clients.
async fn handle_routed(
    routed: Routed,
    shared: &SharedArc,
    tx: &Arc<broadcast::Sender<RelayEvent>>,
) {
    match routed {
        Routed::Detection { detections } => {
            let mut events = Vec::new();
            {
                let mut s = shared.lock().unwrap();
                for mut d in detections {
                    let id = s.next_id;
                    s.next_id += 1;
                    if let Some(o) = d.as_object_mut() {
                        o.insert("id".into(), Value::Number(id.into()));
                        // Attach the latest camera frame if the detection has none.
                        if !o.contains_key("image") {
                            if let Some(img) = s.image.clone() {
                                o.insert("image".into(), Value::String(img));
                            }
                        }
                    }
                    s.history.push_back(HistoryEntry { id, d: d.clone() });
                    while s.history.len() > MAX_HISTORY {
                        s.history.pop_front();
                    }
                    events.push(RelayEvent::Detection { id, d });
                }
            }
            for e in events {
                let _ = tx.send(e);
            }
        }
        Routed::Health { health } => {
            {
                let mut s = shared.lock().unwrap();
                s.health = Some(health.clone());
            }
            let _ = tx.send(RelayEvent::Health { h: health });
        }
        Routed::Pose { pose } => {
            let _ = tx.send(RelayEvent::Pose { p: pose });
        }
        Routed::Image { url } => {
            if let Some(u) = url {
                let mut s = shared.lock().unwrap();
                s.image = Some(u);
            }
        }
        Routed::Other => {}
    }
}

/// Parse a binary log frame: `[0x01][u32 channelId LE][u64 ts ns LE][CDR]`.
/// Returns `(channelId, timestamp ns, CDR payload)`.
fn parse_log_frame(b: &[u8]) -> Option<(u32, u64, &[u8])> {
    if b.len() <= 13 || b[0] != 0x01 {
        return None;
    }
    let channel_id = u32::from_le_bytes([b[1], b[2], b[3], b[4]]);
    let ts_ns = u64::from_le_bytes([b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12]]);
    Some((channel_id, ts_ns, &b[13..]))
}

/// Convert nanoseconds-since-epoch to an ISO 8601 string (millisecond precision).
fn iso_from_ns(ns: u64) -> String {
    let secs = (ns / 1_000_000_000) as i64;
    let nanos = (ns % 1_000_000_000) as u32;
    chrono::DateTime::from_timestamp(secs, nanos)
        .unwrap_or_else(|| chrono::Utc::now())
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 6) frame wrapper parse: [0x01][u32 channelId][u64 ts ns][payload].
    #[test]
    fn log_frame() {
        let mut f = vec![0x01u8];
        f.extend_from_slice(&7u32.to_le_bytes());
        f.extend_from_slice(&1_764_567_890_123_456_789u64.to_le_bytes());
        f.extend_from_slice(&[0x00, 0x01, 0x00, 0x00]); // CDR header as payload
        let (ch, ts, payload) = parse_log_frame(&f).unwrap();
        assert_eq!(ch, 7);
        assert_eq!(ts, 1_764_567_890_123_456_789);
        assert_eq!(payload, &[0x00, 0x01, 0x00, 0x00]);
        // Too short / wrong magic byte.
        assert!(parse_log_frame(&[0x01, 0, 0, 0]).is_none());
        assert!(parse_log_frame(&[0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).is_none());
    }
}
