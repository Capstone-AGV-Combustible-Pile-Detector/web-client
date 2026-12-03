//! Shared types for the pile-relay service.
//!
//! The relay sits between the robot's `ros2_foxglove_bridge` (upstream, a
//! foxglove.websocket.v1 client) and the Pile Watch web client (downstream,
//! a Pile Watch relay-protocol WebSocket server). `Shared` is the in-memory
//! bridge state; `RelayEvent` is the live fan-out to connected web clients.

use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

/// An advertised bridge channel (one per ROS topic).
#[derive(Clone)]
pub struct ChannelInfo {
    pub topic: String,
    pub schema: String,
    pub encoding: String,
}

/// One detection kept in the replay buffer.
#[derive(Clone)]
pub struct HistoryEntry {
    pub id: u64,
    pub d: Value,
}

/// A live event pushed to every connected web client.
#[derive(Clone)]
pub enum RelayEvent {
    Detection { id: u64, d: Value },
    Health { h: Value },
    Pose { p: Value },
}

/// In-memory relay state, shared between the bridge client (producer) and
/// the relay server (consumer). Guarded by a std `Mutex` — it is only held
/// briefly, never across an `.await`.
pub struct Shared {
    /// channelId → advertised channel (for the Topics view / debugging).
    pub channels: HashMap<u32, ChannelInfo>,
    /// Latest health snapshot (sent to new clients on connect).
    pub health: Option<Value>,
    /// Latest camera frame as a data: URL (attached to new detections).
    pub image: Option<String>,
    /// Bounded detection history for replay on reconnect.
    pub history: VecDeque<HistoryEntry>,
    /// Next monotonic detection id to assign (the relay is the source of truth).
    pub next_id: u64,
}

impl Shared {
    pub fn new() -> Self {
        Self {
            channels: HashMap::new(),
            health: None,
            image: None,
            history: VecDeque::new(),
            next_id: 0,
        }
    }
}

/// `Arc<Mutex<Shared>>` — the shared relay state handle.
pub type SharedArc = Arc<Mutex<Shared>>;

/// Convert a `f64` to a JSON number (NaN/inf become null, matching the
/// web client's `Number` semantics closely enough for the dashboard).
pub fn json_num(x: f64) -> Value {
    serde_json::Number::from_f64(x).map(Value::Number).unwrap_or(Value::Null)
}
