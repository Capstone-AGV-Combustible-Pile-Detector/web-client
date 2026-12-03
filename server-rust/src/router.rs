//! Turns decoded foxglove-bridge messages into the dashboard's own
//! vocabulary (detections, health, robot pose, camera images).
//!
//! The robot's exact topic names and custom message types vary, so routing
//! is by topic name first, then by message shape (field heuristics).
//! Everything that doesn't fit a role still comes back as `Other` (it is
//! never silently dropped).
//!
//! Faithful port of the web client's `src/lib/foxgloveMap.js`.

use crate::shared::json_num;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde_json::{Map, Value};

/// YOLO class id → dashboard class key (order matches the training set).
fn class_by_id(id: i64) -> Option<&'static str> {
    match id {
        0 => Some("dry_leaf"),
        1 => Some("twig"),
        2 => Some("garbage"),
        3 => Some("mix"),
        _ => None,
    }
}
const CLS_KEYS: [&str; 4] = ["dry_leaf", "twig", "garbage", "mix"];

/// The routed role of a decoded bridge message.
#[derive(Debug)]
pub enum Routed {
    Detection { detections: Vec<Value> },
    Health { health: Value },
    Pose { pose: Value },
    Image { url: Option<String> },
    Other,
}

/// First non-null value among `keys` in `o` (mirrors `pick`).
fn pick<'a>(o: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    for k in keys {
        if let Some(v) = o.get(k) {
            if !v.is_null() {
                return Some(v);
            }
        }
    }
    None
}

fn as_class(v: &Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::Number(n) => {
            let id = n.as_i64()?;
            class_by_id(id).map(String::from)
        }
        Value::String(s) => {
            let s = s.to_lowercase();
            if CLS_KEYS.contains(&s.as_str()) {
                Some(s)
            } else {
                Some(normalize_class(&s))
            }
        }
        _ => None,
    }
}

/// `s.replace(/[\s-]+/g, "_")` — collapse runs of whitespace/hyphen to `_`.
fn normalize_class(s: &str) -> String {
    let mut out = String::new();
    let mut in_run = false;
    for c in s.chars() {
        if c.is_whitespace() || c == '-' {
            if !in_run {
                out.push('_');
                in_run = true;
            }
        } else {
            out.push(c);
            in_run = false;
        }
    }
    out
}

/// `asRatio(v, scale)` — `n > 1 ? n / scale : n` (finiteness-checked).
fn as_ratio(v: &Value, scale: f64) -> Option<f64> {
    let n = v.as_f64()?;
    if !n.is_finite() {
        return None;
    }
    Some(if n > 1.0 { n / scale } else { n })
}

/// Normalise one box-like object to `{cls, conf, x, y, w, h}` (0-1 of frame).
fn norm_box(b: &Value, img_w: f64, img_h: f64) -> Option<Value> {
    if !b.is_object() {
        return None;
    }
    let cls = as_class(pick(b, &["cls", "class", "class_name", "label", "name", "class_id"]).unwrap_or(&Value::Null));
    let conf = as_ratio(pick(b, &["conf", "confidence", "score"]).unwrap_or(&Value::Null), 1.0);
    let mut x = pick(b, &["x", "min_x", "x_min"]).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let mut y = pick(b, &["y", "min_y", "y_min"]).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let mut w = pick(b, &["w", "width", "w_px"]).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let mut h = pick(b, &["h", "height", "h_px"]).and_then(|v| v.as_f64()).unwrap_or(0.0);
    // Pixel coordinates → frame fractions when they clearly exceed 1.
    if img_w > 0.0 && (x > 1.0 || w > 1.0) {
        x /= img_w;
        w /= img_w;
    }
    if img_h > 0.0 && (y > 1.0 || h > 1.0) {
        y /= img_h;
        h /= img_h;
    }
    let mut bx = Map::new();
    bx.insert("cls".into(), Value::String(cls.unwrap_or_else(|| "mix".into())));
    bx.insert("conf".into(), json_num(conf.unwrap_or(0.0)));
    bx.insert("x".into(), json_num(x));
    bx.insert("y".into(), json_num(y));
    bx.insert("w".into(), json_num(w));
    bx.insert("h".into(), json_num(h));
    Some(Value::Object(bx))
}

/// Does this decoded object look like a detection (or a list of them)?
fn as_detections(data: &Value, ts: &str) -> Option<Vec<Value>> {
    if !data.is_object() && !data.is_array() {
        return None;
    }
    let items: Vec<&Value> = if data.is_array() {
        data.as_array().unwrap().iter().collect()
    } else {
        match pick(data, &["detections", "boxes", "results"]) {
            Some(v) if v.is_array() => v.as_array().unwrap().iter().collect(),
            _ => vec![data],
        }
    };
    let mut out = Vec::new();
    for it in items.iter() {
        if !it.is_object() {
            continue;
        }
        let cls = as_class(pick(it, &["cls", "class", "class_name", "label", "name", "class_id"]).unwrap_or(&Value::Null));
        let conf = as_ratio(pick(it, &["conf", "confidence", "score"]).unwrap_or(&Value::Null), 1.0);
        if cls.is_none() && conf.is_none() {
            continue; // not a detection
        }
        let mut boxes = Vec::new();
        if let Some(bv) = pick(it, &["boxes", "detections"]) {
            if bv.is_array() {
                for b in bv.as_array().unwrap() {
                    if let Some(bx) = norm_box(b, 0.0, 0.0) {
                        boxes.push(bx);
                    }
                }
            }
        }
        let img_w = pick(it, &["width", "img_width"]).and_then(|v| v.as_f64()).unwrap_or(0.0);
        let img_h = pick(it, &["height", "img_height"]).and_then(|v| v.as_f64()).unwrap_or(0.0);
        if boxes.is_empty() && (pick(it, &["x"]).is_some() || pick(it, &["w"]).is_some()) {
            if let Some(bx) = norm_box(it, img_w, img_h) {
                boxes.push(bx);
            }
        }
        let mut d = Map::new();
        d.insert("time".into(), Value::String(ts.to_string()));
        let cls = cls
            .or_else(|| {
                boxes
                    .first()
                    .and_then(|b| b.get("cls"))
                    .and_then(|v| v.as_str())
                    .map(String::from)
            })
            .unwrap_or_else(|| "mix".into());
        d.insert("cls".into(), Value::String(cls));
        let conf = conf
            .or_else(|| boxes.first().and_then(|b| b.get("conf")).and_then(|v| v.as_f64()))
            .unwrap_or(0.0);
        d.insert("conf".into(), json_num(conf));
        let area = as_ratio(
            pick(it, &["area", "area_ratio", "frame_share"]).unwrap_or(&Value::Null),
            1.0,
        )
        .or_else(|| {
            boxes.first().and_then(|b| {
                let w = b.get("w").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let h = b.get("h").and_then(|v| v.as_f64()).unwrap_or(0.0);
                Some(w * h)
            })
        })
        .unwrap_or(0.0);
        d.insert("area".into(), json_num(area));
        d.insert("x".into(), json_num(pick(it, &["x", "pos_x"]).and_then(|v| v.as_f64()).unwrap_or(0.0)));
        d.insert("y".into(), json_num(pick(it, &["y", "pos_y"]).and_then(|v| v.as_f64()).unwrap_or(0.0)));
        if let Some(t) = pick(it, &["temp", "temperature"]) {
            if let Some(n) = t.as_f64() {
                d.insert("temp".into(), json_num(n));
            }
        }
        if !boxes.is_empty() {
            d.insert("boxes".into(), Value::Array(boxes));
        }
        out.push(Value::Object(d));
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn as_health(data: &Value, ts: &str) -> Option<Value> {
    if !data.is_object() {
        return None;
    }
    let cpu = pick(data, &["cpu_temp", "cpu_temperature", "temperature", "temp"]);
    let fps = pick(data, &["fps", "frame_rate"]);
    let battery = pick(data, &["battery", "battery_level", "charge"]);
    if cpu.is_none() && fps.is_none() && battery.is_none() {
        return None;
    }
    let mut h = Map::new();
    if let Some(v) = cpu {
        if let Some(n) = v.as_f64() {
            h.insert("cpu_temp".into(), json_num(n));
        }
    }
    if let Some(v) = fps {
        if let Some(n) = v.as_f64() {
            h.insert("fps".into(), json_num(n));
        }
    }
    if let Some(v) = battery {
        if let Some(n) = v.as_f64() {
            let pct = if n <= 1.0 { (n * 100.0).round() } else { n.round() };
            h.insert("battery".into(), Value::Number((pct as i64).into()));
        }
    }
    h.insert("last_seen".into(), Value::String(ts.to_string()));
    Some(Value::Object(h))
}

/// Yaw from a quaternion (ROS convention).
fn yaw(q: &Option<&Value>) -> f64 {
    let q = match q {
        Some(q) if q.is_object() => q,
        _ => return 0.0,
    };
    let w = q.get("w").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let x = q.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let y = q.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let z = q.get("z").and_then(|v| v.as_f64()).unwrap_or(0.0);
    (2.0 * (w * z + x * y)).atan2(1.0 - 2.0 * (y * y + z * z))
}

fn as_pose(data: &Value, ts: &str, base_frame: &str) -> Option<Value> {
    let o = data.as_object()?;
    let transforms = o.get("transforms")?.as_array()?;
    if transforms.is_empty() {
        return None;
    }
    let t = transforms
        .iter()
        .find(|t| t.get("child_frame_id").and_then(|v| v.as_str()) == Some(base_frame))
        .or_else(|| transforms.last())?;
    let tr = t.get("transform")?.as_object()?;
    let tx = tr.get("translation").and_then(|v| v.get("x")).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let ty = tr.get("translation").and_then(|v| v.get("y")).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let theta = yaw(&tr.get("rotation"));
    let frame = t.get("child_frame_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let mut p = Map::new();
    p.insert("x".into(), json_num(tx));
    p.insert("y".into(), json_num(ty));
    p.insert("theta".into(), json_num(theta));
    p.insert("frame".into(), Value::String(frame));
    p.insert("ts".into(), Value::String(ts.to_string()));
    Some(Value::Object(p))
}

/// Collect the bytes of a CDR-decoded `uint8[]` field (an array of numbers).
fn byte_array(v: &Value) -> Option<Vec<u8>> {
    let arr = v.as_array()?;
    Some(arr.iter().filter_map(|x| x.as_u64()).map(|x| x as u8).collect())
}

fn compressed_to_data_url(msg: &Value) -> Option<String> {
    let o = msg.as_object()?;
    let data = o.get("data")?;
    let bytes = byte_array(data)?;
    if bytes.is_empty() {
        return None;
    }
    let format = o.get("format").and_then(|v| v.as_str()).unwrap_or("jpeg");
    let fmt = format.trim_start_matches("image/").to_lowercase();
    let mime = if fmt == "png" { "png" } else { "jpeg" };
    let b64 = B64.encode(&bytes);
    Some(format!("data:image/{mime};base64,{b64}"))
}

fn raw_image_to_data_url(msg: &Value) -> Option<String> {
    let o = msg.as_object()?;
    let width = o.get("width").and_then(|v| v.as_u64())? as u32;
    let height = o.get("height").and_then(|v| v.as_u64())? as u32;
    let encoding = o.get("encoding").and_then(|v| v.as_str()).unwrap_or("");
    let bytes = byte_array(o.get("data")?)?;
    if width == 0 || height == 0 || bytes.len() < (width * height) as usize {
        return None;
    }
    let n = (width * height) as usize;
    let rgb: Vec<u8> = if encoding == "rgb8" || encoding == "bgr8" {
        let swap = encoding == "bgr8";
        let mut out = vec![0u8; n * 3];
        for i in 0..n {
            if swap {
                out[i * 3] = bytes[i * 3 + 2];
                out[i * 3 + 1] = bytes[i * 3 + 1];
                out[i * 3 + 2] = bytes[i * 3];
            } else {
                out[i * 3] = bytes[i * 3];
                out[i * 3 + 1] = bytes[i * 3 + 1];
                out[i * 3 + 2] = bytes[i * 3 + 2];
            }
        }
        out
    } else if encoding == "mono8" {
        let mut out = vec![0u8; n * 3];
        for i in 0..n {
            out[i * 3] = bytes[i];
            out[i * 3 + 1] = bytes[i];
            out[i * 3 + 2] = bytes[i];
        }
        out
    } else {
        return None; // 16-bit / compressed / unknown
    };
    let img = image::RgbImage::from_raw(width, height, rgb)?;
    let mut buf = Vec::new();
    let mut cur = std::io::Cursor::new(&mut buf);
    image::DynamicImage::ImageRgb8(img)
        .write_to(&mut cur, image::ImageFormat::Jpeg)
        .ok()?;
    let b64 = B64.encode(&buf);
    Some(format!("data:image/jpeg;base64,{b64}"))
}

/// Route one decoded bridge message to a dashboard role.
pub fn route_message(topic: &str, data: &Value, ts: &str, base_frame: &str) -> Routed {
    // Pose: by topic name.
    if topic == "/tf" || topic == "/tf_static" {
        if let Some(p) = as_pose(data, ts, base_frame) {
            return Routed::Pose { pose: p };
        }
    }
    // Camera: by schema shape (height/width/encoding or format/data).
    if let Some(o) = data.as_object() {
        let _ = o;
        let is_compressed = data.get("format").is_some() && data.get("data").map(|v| v.is_array()).unwrap_or(false);
        let is_raw = data.get("height").is_some()
            && data.get("width").is_some()
            && data.get("encoding").is_some()
            && data.get("data").map(|v| v.is_array()).unwrap_or(false);
        if is_compressed || is_raw {
            let url = if is_compressed {
                compressed_to_data_url(data)
            } else {
                raw_image_to_data_url(data)
            };
            return Routed::Image { url };
        }
    }
    // Detection: objects with cls/conf (or class/score, boxes).
    if let Some(dets) = as_detections(data, ts) {
        return Routed::Detection { detections: dets };
    }
    // Health: cpu_temp / fps / battery fields.
    if let Some(h) = as_health(data, ts) {
        return Routed::Health { health: h };
    }
    Routed::Other
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A TF message on /tf routes to Pose (base_link transform, yaw from quat).
    #[test]
    fn tf_to_pose() {
        let tf = json!({
            "transforms": [{
                "header": {"stamp": {"sec": 1, "nanosec": 0}, "frame_id": "map"},
                "child_frame_id": "base_link",
                "transform": {
                    "translation": {"x": 1.5, "y": -2.25, "z": 0.0},
                    "rotation": {"x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0}
                }
            }]
        });
        match route_message("/tf", &tf, "2026-01-01T00:00:00.000Z", "base_link") {
            Routed::Pose { pose } => {
                assert_eq!(pose["x"].as_f64().unwrap(), 1.5);
                assert_eq!(pose["y"].as_f64().unwrap(), -2.25);
                assert_eq!(pose["theta"].as_f64().unwrap(), 0.0);
                assert_eq!(pose["frame"], "base_link");
            }
            other => panic!("expected Pose, got {other:?}"),
        }
    }

    /// A detection with a numeric class id, pixel coords, and frame size
    /// normalises to frame fractions.
    #[test]
    fn detection_normalises() {
        let d = json!({
            "cls": 0,
            "conf": 0.91,
            "x": 100.0, "y": 200.0, "w": 50.0, "h": 40.0,
            "width": 640, "height": 480
        });
        match route_message("/detections", &d, "2026-01-01T00:00:00.000Z", "base_link") {
            Routed::Detection { detections } => {
                assert_eq!(detections.len(), 1);
                let det = &detections[0];
                assert_eq!(det["cls"], "dry_leaf");
                assert!((det["conf"].as_f64().unwrap() - 0.91).abs() < 1e-9);
                let b = &det["boxes"][0];
                assert!((b["x"].as_f64().unwrap() - 100.0 / 640.0).abs() < 1e-9);
                assert!((b["y"].as_f64().unwrap() - 200.0 / 480.0).abs() < 1e-9);
                assert!((b["w"].as_f64().unwrap() - 50.0 / 640.0).abs() < 1e-9);
                assert!((b["h"].as_f64().unwrap() - 40.0 / 480.0).abs() < 1e-9);
            }
            other => panic!("expected Detection, got {other:?}"),
        }
    }

    /// A list of detections (array of boxes) routes to Detection with one entry each.
    #[test]
    fn detection_list() {
        let d = json!([
            {"class_name": "twig", "score": 0.8, "min_x": 10, "min_y": 20, "w_px": 30, "h_px": 40},
            {"class_name": "garbage", "score": 0.5, "min_x": 100, "min_y": 100, "w_px": 50, "h_px": 60}
        ]);
        match route_message("/detections", &d, "2026-01-01T00:00:00.000Z", "base_link") {
            Routed::Detection { detections } => {
                assert_eq!(detections.len(), 2);
                assert_eq!(detections[0]["cls"], "twig");
                assert_eq!(detections[1]["cls"], "garbage");
            }
            other => panic!("expected Detection, got {other:?}"),
        }
    }

    /// cpu_temp / fps / battery route to Health (battery fraction → percent).
    #[test]
    fn health_fields() {
        let h = json!({"cpu_temp": 55.5, "fps": 24.0, "battery": 0.87});
        match route_message("/status", &h, "2026-01-01T00:00:00.000Z", "base_link") {
            Routed::Health { health } => {
                assert_eq!(health["cpu_temp"].as_f64().unwrap(), 55.5);
                assert_eq!(health["fps"].as_f64().unwrap(), 24.0);
                assert_eq!(health["battery"].as_i64().unwrap(), 87);
            }
            other => panic!("expected Health, got {other:?}"),
        }
    }

    /// A compressed image (format + byte array) routes to Image with a data URL.
    #[test]
    fn compressed_image() {
        let img = json!({
            "header": {"stamp": {"sec": 1, "nanosec": 0}, "frame_id": "camera"},
            "format": "jpeg",
            "data": [0xff, 0xd8, 0xff, 0xe0]
        });
        match route_message("/camera/image/compressed", &img, "2026-01-01T00:00:00.000Z", "base_link") {
            Routed::Image { url: Some(url) } => {
                assert!(url.starts_with("data:image/jpeg;base64,"), "{url}");
            }
            other => panic!("expected Image, got {other:?}"),
        }
    }

    /// A raw rgb8 image (height/width/encoding/data) routes to Image.
    #[test]
    fn raw_image() {
        let img = json!({
            "header": {"stamp": {"sec": 1, "nanosec": 0}, "frame_id": "camera"},
            "height": 1, "width": 2, "encoding": "rgb8", "is_bigendian": 0, "step": 6,
            "data": [10, 20, 30, 40, 50, 60]
        });
        match route_message("/camera/image", &img, "2026-01-01T00:00:00.000Z", "base_link") {
            Routed::Image { url: Some(url) } => {
                assert!(url.starts_with("data:image/jpeg;base64,"), "{url}");
            }
            other => panic!("expected Image, got {other:?}"),
        }
    }

    /// Nothing that fits a role comes back as Other (never dropped).
    #[test]
    fn other_falls_through() {
        let d = json!({"foo": "bar"});
        assert!(matches!(route_message("/misc", &d, "ts", "base_link"), Routed::Other));
    }
}
