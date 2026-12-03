//! Mock foxglove bridge — a dev tool that simulates the Pi's
//! `ros2_foxglove_bridge` so the relay can be tested end-to-end without the
//! robot.
//!
//! It speaks `foxglove.websocket.v1`:
//!   * negotiates the `foxglove.sdk.v1` subprotocol (like the real bridge)
//!   * advertises four channels: /tf, /detections, /status,
//!     /camera/image/compressed
//!   * on `subscribe`, emits CDR binary frames every 500 ms:
//!       - /tf: a robot moving in a circle (x, y, theta)
//!       - /detections: one detection per frame (class id cycles 0..3)
//!       - /status: cpu_temp / fps / battery
//!       - /camera/image/compressed: a small JPEG
//!
//! Run: `cargo run --example mock_bridge`  (listens on 127.0.0.1:18765,
//! override with `MOCK_BRIDGE_PORT`).

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::{
        handshake::server::{Request, Response},
        http::HeaderValue,
        Message,
    },
};

const SUBPROTOCOL: &str = "foxglove.sdk.v1";

/// Channels advertised to the bridge client (channelId, topic, .msg schema).
const CHANNELS: &[(u32, &str, &str)] = &[
    (
        1,
        "/tf",
        "tf2_msgs/TransformStamped[] transforms",
    ),
    (
        2,
        "/detections",
        "std_msgs/Header header\nstring cls\nfloat64 conf\nfloat64 area\nfloat64 x\nfloat64 y\nfloat64 temp",
    ),
    (
        3,
        "/status",
        "std_msgs/Header header\nfloat64 cpu_temp\nfloat64 fps\nfloat64 battery",
    ),
    (
        4,
        "/camera/image/compressed",
        "std_msgs/Header header\nstring format\nuint8[] data",
    ),
];

/// CDR writer (little-endian, with alignment) — mirrors the test encoder.
struct W {
    out: Vec<u8>,
}

impl W {
    fn new() -> Self {
        W { out: Vec::new() }
    }
    fn align(&mut self, n: usize) {
        let r = self.out.len() % n;
        if r != 0 {
            self.out.extend(std::iter::repeat(0u8).take(n - r));
        }
    }
    fn i32(&mut self, x: i32) {
        self.align(4);
        self.out.extend_from_slice(&x.to_le_bytes());
    }
    fn u32(&mut self, x: u32) {
        self.align(4);
        self.out.extend_from_slice(&x.to_le_bytes());
    }
    fn f64(&mut self, x: f64) {
        self.align(8);
        self.out.extend_from_slice(&x.to_bits().to_le_bytes());
    }
    fn str(&mut self, s: &str) {
        self.u32(s.len() as u32);
        self.out.extend_from_slice(s.as_bytes());
        self.out.push(0);
    }
    fn bytes(&mut self, b: &[u8]) {
        self.u32(b.len() as u32);
        self.out.extend_from_slice(b);
    }
    /// 4-byte CDR encapsulation header + body.
    fn enc(self) -> Vec<u8> {
        let mut out = vec![0x00, 0x01, 0x00, 0x00];
        out.extend_from_slice(&self.out);
        out
    }
}

/// A binary log frame: [0x01][u32 channelId LE][u64 ts ns LE][CDR].
fn frame(channel_id: u32, ts_ns: u64, cdr: &[u8]) -> Vec<u8> {
    let mut out = vec![0x01];
    out.extend_from_slice(&channel_id.to_le_bytes());
    out.extend_from_slice(&ts_ns.to_le_bytes());
    out.extend_from_slice(cdr);
    out
}

/// A small valid JPEG (32x32 diagonal gradient), encoded once at startup.
fn make_jpeg() -> Vec<u8> {
    let (w, h) = (32u32, 32u32);
    let rgb: Vec<u8> = (0..w * h)
        .flat_map(|i| {
            let x = (i % w) as f64;
            let y = (i / w) as f64;
            vec![
                (x * 8.0) as u8,
                (y * 8.0) as u8,
                ((x + y) * 4.0) as u8,
            ]
        })
        .collect();
    let img = image::RgbImage::from_raw(w, h, rgb).unwrap();
    let mut buf = Vec::new();
    let mut cur = std::io::Cursor::new(&mut buf);
    image::DynamicImage::ImageRgb8(img)
        .write_to(&mut cur, image::ImageFormat::Jpeg)
        .unwrap();
    buf
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let port: u16 = std::env::var("MOCK_BRIDGE_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(18765);
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    eprintln!("[mock-bridge] listening on ws://127.0.0.1:{port} (subprotocol {SUBPROTOCOL})");
    let jpeg = make_jpeg();

    loop {
        let (stream, _addr) = listener.accept().await?;
        let jpeg = jpeg.clone();
        tokio::spawn(async move {
            if let Err(e) = handle(stream, &jpeg).await {
                eprintln!("[mock-bridge] {e}");
            }
        });
    }
}

async fn handle(stream: tokio::net::TcpStream, jpeg: &[u8]) -> anyhow::Result<()> {
    // Negotiate the subprotocol like the real bridge does.
    let ws = accept_hdr_async(
        stream,
        |_req: &Request, mut resp: Response| {
            resp.headers_mut().insert(
                "Sec-WebSocket-Protocol",
                HeaderValue::from_static(SUBPROTOCOL),
            );
            Ok(resp)
        },
    )
    .await?;
    eprintln!("[mock-bridge] client connected");
    let (mut wtx, mut rtx) = ws.split();

    // Advertise all channels.
    let channels: Vec<Value> = CHANNELS
        .iter()
        .map(|(id, topic, schema)| {
            json!({ "id": id, "topic": topic, "schema": schema, "encoding": "cdr" })
        })
        .collect();
    wtx.send(Message::Text(json!({ "op": "advertise", "channels": channels }).to_string().into())).await?;
    wtx.send(Message::Text(json!({ "op": "log", "level": "info", "message": "mock bridge ready" }).to_string().into())).await?;

    let start = Instant::now();
    let mut subscribed = false;
    let mut tick = tokio::time::interval(Duration::from_millis(500));
    tick.tick().await;

    loop {
        tokio::select! {
            maybe = rtx.next() => match maybe {
                Some(Ok(Message::Text(t))) => {
                    let v: serde_json::Value = serde_json::from_str(&t).unwrap_or(serde_json::Value::Null);
                    if v.get("op").and_then(|o| o.as_str()) == Some("subscribe") && !subscribed {
                        subscribed = true;
                        eprintln!("[mock-bridge] subscribed; streaming");
                    }
                }
                Some(Ok(Message::Close(_))) | None => return Ok(()),
                Some(Err(e)) => return Err(e.into()),
                _ => {}
            },
            _ = tick.tick() => {
                if !subscribed {
                    continue;
                }
                let t = start.elapsed().as_secs_f64();
                let ts_ns = (t * 1e9) as u64
                    + 1_764_567_890_000_000_000; // stable base so ISO times look sane
                // /tf: robot circling the origin.
                let mut w = W::new();
                w.u32(1);
                w.i32(1764567890);
                w.u32(0);
                w.str("map");
                w.str("base_link");
                w.f64(t.cos());
                w.f64(t.sin());
                w.f64(0.0);
                w.f64(0.0);
                w.f64(0.0);
                w.f64((t / 2.0).sin());
                w.f64((t / 2.0).cos());
                wtx.send(Message::Binary(frame(1, ts_ns, &w.enc()).into())).await?;
                // /detections: one detection, class id cycles 0..3.
                let cls = (t * 2.0) as u32 % 4;
                let mut w = W::new();
                w.i32(1764567890);
                w.u32(0);
                w.str("camera");
                w.str(&format!("class{cls}"));
                w.f64(0.8 + 0.1 * (cls as f64));
                w.f64(0.05 + 0.01 * (cls as f64));
                w.f64(100.0 + 10.0 * (cls as f64));
                w.f64(120.0 + 10.0 * (cls as f64));
                w.f64(33.0 + (cls as f64));
                wtx.send(Message::Binary(frame(2, ts_ns, &w.enc()).into())).await?;
                // /status: cpu_temp / fps / battery.
                let mut w = W::new();
                w.i32(1764567890);
                w.u32(0);
                w.str("robot");
                w.f64(50.0 + 10.0 * t.sin());
                w.f64(25.0);
                w.f64(0.87);
                wtx.send(Message::Binary(frame(3, ts_ns, &w.enc()).into())).await?;
                // /camera/image/compressed: the small JPEG.
                let mut w = W::new();
                w.i32(1764567890);
                w.u32(0);
                w.str("camera");
                w.str("jpeg");
                w.bytes(jpeg);
                wtx.send(Message::Binary(frame(4, ts_ns, &w.enc()).into())).await?;
            }
        }
    }
}
