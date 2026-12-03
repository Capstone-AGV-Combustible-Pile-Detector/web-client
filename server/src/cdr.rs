//! Minimal CDR (little-endian, ROS 2) decoder.
//!
//! The foxglove bridge advertises each channel with its `.msg` schema body,
//! so we parse that and decode the payload generically — no per-topic code.
//! Standard ROS 2 types (Header, Time, Image, TF, …) are resolved from a
//! built-in registry; unknown nested types come back as a hex marker.
//!
//! Faithful port of the web client's `src/lib/cdr.js`.

use crate::shared::json_num;
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::sync::OnceLock;

#[derive(Debug, Clone)]
pub struct CdrError(pub String);
impl std::fmt::Display for CdrError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for CdrError {}

/// Standard ROS 2 type registry: full type name → `.msg` body.
const STD: &[(&str, &str)] = &[
    ("builtin_interfaces/Time", "int32 sec\nuint32 nanosec"),
    ("std_msgs/Header", "builtin_interfaces/Time stamp\nstring frame_id"),
    ("std_msgs/Empty", ""),
    ("std_msgs/String", "string data"),
    ("std_msgs/Int32", "int32 data"),
    ("std_msgs/Int64", "int64 data"),
    ("std_msgs/Float32", "float32 data"),
    ("std_msgs/Float64", "float64 data"),
    ("std_msgs/Bool", "bool data"),
    ("std_msgs/KeyValue", "string key\nstring value"),
    ("std_msgs/ColorRGBA", "float32 r\nfloat32 g\nfloat32 b\nfloat32 a"),
    ("geometry_msgs/Point", "float64 x\nfloat64 y\nfloat64 z"),
    ("geometry_msgs/Vector3", "float64 x\nfloat64 y\nfloat64 z"),
    ("geometry_msgs/Quaternion", "float64 x\nfloat64 y\nfloat64 z\nfloat64 w"),
    ("geometry_msgs/Twist", "geometry_msgs/Vector3 linear\ngeometry_msgs/Vector3 angular"),
    ("geometry_msgs/Pose", "geometry_msgs/Point position\ngeometry_msgs/Quaternion orientation"),
    ("geometry_msgs/PoseStamped", "std_msgs/Header header\ngeometry_msgs/Pose pose"),
    ("geometry_msgs/Transform", "geometry_msgs/Vector3 translation\ngeometry_msgs/Quaternion rotation"),
    ("tf2_msgs/Transform", "geometry_msgs/Vector3 translation\ngeometry_msgs/Quaternion rotation"),
    ("tf2_msgs/TransformStamped", "std_msgs/Header header\nstring child_frame_id\ntf2_msgs/Transform transform"),
    ("tf2_msgs/TFMessage", "tf2_msgs/TransformStamped[] transforms"),
    ("sensor_msgs/Image", "std_msgs/Header header\nuint32 height\nuint32 width\nstring encoding\nuint8 is_bigendian\nuint32 step\nuint8[] data"),
    ("sensor_msgs/CompressedImage", "std_msgs/Header header\nstring format\nuint8[] data"),
    ("sensor_msgs/Imu", "std_msgs/Header header\ngeometry_msgs/Quaternion orientation\ngeometry_msgs/Vector3 angular_velocity\ngeometry_msgs/Vector3 linear_acceleration"),
    ("sensor_msgs/Temperature", "std_msgs/Header header\nfloat64 temperature"),
    ("sensor_msgs/PointField", "string name\nuint32 offset\nuint8 datatype\nuint32 count"),
    ("sensor_msgs/PointCloud2", "std_msgs/Header header\nuint32 height\nuint32 width\nsensor_msgs/PointField[] fields\nbool is_bigendian\nuint32 point_step\nuint32 row_step\nuint8[] data\nbool is_dense"),
    ("nav_msgs/Odometry", "std_msgs/Header header\nstring frame_id\ngeometry_msgs/Pose pose\ngeometry_msgs/Twist twist"),
    ("diagnostic_msgs/Diagnostic", "std_msgs/Header header\nstring name\nstring level\nstring message\nstd_msgs/KeyValue[] values"),
    ("diagnostic_msgs/DiagnosticArray", "diagnostic_msgs/Diagnostic[] status"),
];

/// CDR reader. `base` is the start of the CDR data (after the 4-byte
/// encapsulation header, if present); alignment is relative to it.
struct Cdr<'a> {
    b: &'a [u8],
    base: usize,
    pos: usize,
}

impl<'a> Cdr<'a> {
    fn new(bytes: &'a [u8], base: usize) -> Self {
        Self { b: bytes, base, pos: base }
    }
    fn align(&mut self, n: usize) {
        if n == 0 {
            return;
        }
        let r = (self.pos - self.base) % n;
        if r != 0 {
            self.pos += n - r;
        }
    }
    fn u8(&mut self) -> Result<u8, CdrError> {
        if self.pos + 1 > self.b.len() {
            return Err(CdrError("overrun".into()));
        }
        let x = self.b[self.pos];
        self.pos += 1;
        Ok(x)
    }
    fn i8(&mut self) -> Result<i8, CdrError> {
        Ok(self.u8()? as i8)
    }
    fn u16(&mut self) -> Result<u16, CdrError> {
        self.align(2);
        if self.pos + 2 > self.b.len() {
            return Err(CdrError("overrun".into()));
        }
        let x = u16::from_le_bytes([self.b[self.pos], self.b[self.pos + 1]]);
        self.pos += 2;
        Ok(x)
    }
    fn i16(&mut self) -> Result<i16, CdrError> {
        Ok(self.u16()? as i16)
    }
    fn u32(&mut self) -> Result<u32, CdrError> {
        self.align(4);
        if self.pos + 4 > self.b.len() {
            return Err(CdrError("overrun".into()));
        }
        let x = u32::from_le_bytes([
            self.b[self.pos],
            self.b[self.pos + 1],
            self.b[self.pos + 2],
            self.b[self.pos + 3],
        ]);
        self.pos += 4;
        Ok(x)
    }
    fn i32(&mut self) -> Result<i32, CdrError> {
        Ok(self.u32()? as i32)
    }
    fn f32(&mut self) -> Result<f32, CdrError> {
        Ok(f32::from_bits(self.u32()?))
    }
    fn u64(&mut self) -> Result<u64, CdrError> {
        self.align(8);
        if self.pos + 8 > self.b.len() {
            return Err(CdrError("overrun".into()));
        }
        let mut a = [0u8; 8];
        a.copy_from_slice(&self.b[self.pos..self.pos + 8]);
        self.pos += 8;
        Ok(u64::from_le_bytes(a))
    }
    fn i64(&mut self) -> Result<i64, CdrError> {
        Ok(self.u64()? as i64)
    }
    fn f64(&mut self) -> Result<f64, CdrError> {
        Ok(f64::from_bits(self.u64()?))
    }
    fn bool(&mut self) -> Result<bool, CdrError> {
        Ok(self.u8()? != 0)
    }
    fn string(&mut self) -> Result<String, CdrError> {
        let len = self.u32()? as usize;
        if self.pos + len + 1 > self.b.len() {
            return Err(CdrError("string overruns buffer".into()));
        }
        let s = String::from_utf8_lossy(&self.b[self.pos..self.pos + len]).into_owned();
        self.pos += len + 1; // length excludes the null terminator
        Ok(s)
    }
    fn remaining(&self) -> usize {
        self.b.len().saturating_sub(self.pos)
    }
}

/// A parsed `.msg` field.
#[derive(Debug, Clone)]
struct Field {
    ty: String,
    name: String,
    fixed: Option<usize>,
    seq: bool,
}

/// Parse `.msg` text (comments and blank lines ignored) into fields.
fn parse_schema(text: &str) -> Vec<Field> {
    let mut fields = Vec::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = match line.find('#') {
            Some(h) => line[..h].trim(),
            None => line,
        };
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 2 {
            continue;
        }
        let ty_tok = parts[0];
        let name = parts[1].to_string();
        if let Some(bracket) = ty_tok.find('[') {
            let ty = ty_tok[..bracket].to_string();
            let rest = &ty_tok[bracket + 1..];
            if let Some(close) = rest.find(']') {
                let inner = &rest[..close];
                if inner.is_empty() {
                    fields.push(Field { ty, name, fixed: None, seq: true });
                    continue;
                }
                if let Ok(n) = inner.parse::<usize>() {
                    fields.push(Field { ty, name, fixed: Some(n), seq: false });
                    continue;
                }
            }
            continue; // malformed bracket
        }
        if parts.len() != 2 {
            continue;
        }
        fields.push(Field { ty: ty_tok.to_string(), name, fixed: None, seq: false });
    }
    fields
}

/// Normalise a `.msg` body: strip `#…` to end of line, collapse whitespace.
fn normalize(text: &str) -> String {
    text.split('\n')
        .map(|l| l.split('#').next().unwrap_or(l).trim())
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// ROS 2 CDR streams start with a 4-byte encapsulation header.
fn data_start(b: &[u8]) -> usize {
    if b.len() >= 4 && b[0] == 0 && b[1] == 1 && b[2] == 0 && b[3] == 0 {
        4
    } else {
        0
    }
}

fn std_body(full: &str) -> Option<&'static str> {
    STD.iter().find(|(f, _)| *f == full).map(|x| x.1)
}

/// Bare-name index for nested types written without a package prefix.
fn bare_index() -> &'static HashMap<&'static str, Vec<&'static str>> {
    static BARE: OnceLock<HashMap<&'static str, Vec<&'static str>>> = OnceLock::new();
    BARE.get_or_init(|| {
        let mut m: HashMap<&'static str, Vec<&'static str>> = HashMap::new();
        for (full, _) in STD {
            let full_str = *full;
            let name = full_str.rsplit('/').next().unwrap_or(full_str);
            m.entry(name).or_default().push(full_str);
        }
        m
    })
}

fn resolve_type(base: &str, t: &str, bare: &HashMap<&str, Vec<&'static str>>) -> Option<String> {
    if t.contains('/') {
        return Some(t.to_string());
    }
    let cands = bare.get(t)?;
    if cands.len() == 1 {
        return Some(cands[0].to_string());
    }
    let pkg = base.split('/').next().unwrap_or("");
    let found = cands.iter().find(|c| c.split('/').next() == Some(pkg));
    Some(found.unwrap_or(&cands[0]).to_string())
}

fn to_hex(b: &[u8]) -> String {
    let mut s = String::new();
    for chunk in b.chunks(16) {
        s.push(' ');
        for x in chunk {
            s.push_str(&format!("{:02x}", x));
        }
    }
    s.trim_start().to_string()
}

fn error_value(msg: &str, hex_bytes: &[u8]) -> Value {
    let mut o = Map::new();
    o.insert("$error".into(), Value::String(msg.to_string()));
    o.insert("$hex".into(), Value::String(to_hex(hex_bytes)));
    Value::Object(o)
}

fn decode_field(
    r: &mut Cdr,
    ty: &str,
    base: &str,
    bare: &HashMap<&str, Vec<&'static str>>,
) -> Result<Value, CdrError> {
    match ty {
        "bool" => Ok(Value::Bool(r.bool()?)),
        "int8" | "char" => Ok(Value::Number((r.i8()? as i64).into())),
        "uint8" => Ok(Value::Number((r.u8()? as u64).into())),
        "int16" => Ok(Value::Number((r.i16()? as i64).into())),
        "uint16" => Ok(Value::Number((r.u16()? as u64).into())),
        "int32" => Ok(Value::Number((r.i32()? as i64).into())),
        "uint32" => Ok(Value::Number((r.u32()? as u64).into())),
        "float32" => Ok(json_num(r.f32()? as f64)),
        "int64" => Ok(Value::Number((r.i64()? as i64).into())),
        "uint64" => Ok(Value::Number((r.u64()? as u64).into())),
        "float64" | "double" => Ok(json_num(r.f64()?)),
        "string" => Ok(Value::String(r.string()?)),
        _ => match resolve_type(base, ty, bare) {
            Some(full) if std_body(&full).is_some() => decode_message(&full, r, bare),
            _ => {
                // Unknown nested type: hex marker (no crash).
                let start = r.pos;
                let end = r.b.len().min(start + 64);
                let mut o = Map::new();
                o.insert("$unknown".into(), Value::String(ty.to_string()));
                o.insert("$hex".into(), Value::String(to_hex(&r.b[start..end])));
                Ok(Value::Object(o))
            }
        },
    }
}

fn decode_message(
    ty: &str,
    r: &mut Cdr,
    bare: &HashMap<&str, Vec<&'static str>>,
) -> Result<Value, CdrError> {
    let body = std_body(ty).ok_or_else(|| CdrError(format!("no body for {ty}")))?;
    let mut o = Map::new();
    for f in parse_schema(body) {
        if let Some(n) = f.fixed {
            let mut arr = Vec::new();
            for _ in 0..n {
                if r.remaining() == 0 {
                    break;
                }
                arr.push(decode_field(r, &f.ty, ty, bare)?);
            }
            o.insert(f.name.clone(), Value::Array(arr));
        } else if f.seq {
            let n = r.u32()? as usize;
            let mut arr = Vec::new();
            for _ in 0..n {
                if r.remaining() == 0 {
                    break;
                }
                arr.push(decode_field(r, &f.ty, ty, bare)?);
            }
            o.insert(f.name.clone(), Value::Array(arr));
        } else {
            o.insert(f.name.clone(), decode_field(r, &f.ty, ty, bare)?);
        }
    }
    Ok(Value::Object(o))
}

/// Decode one CDR payload from its advertised `.msg` schema body.
/// Returns a plain `Value`, or `{$error, $hex}` when undecodable.
pub fn decode_cdr(schema_text: &str, bytes: &[u8]) -> Value {
    let body = normalize(schema_text);
    if body.is_empty() {
        return error_value("no schema", &bytes[..bytes.len().min(64)]);
    }
    // The advertised body is the top-level message; find which known type it
    // matches (by normalised body) so nested same-package names resolve.
    let top = STD.iter().find(|(_, text)| normalize(text) == body).map(|x| x.0);
    let start = data_start(bytes);
    let bare = bare_index();
    let result = (|| -> Result<Value, CdrError> {
        let mut r = Cdr::new(bytes, start);
        if let Some(t) = top {
            decode_message(t, &mut r, bare)
        } else {
            // Custom message: decode the fields directly, no package context.
            let mut o = Map::new();
            for f in parse_schema(schema_text) {
                if let Some(n) = f.fixed {
                    let mut arr = Vec::new();
                    for _ in 0..n {
                        if r.remaining() == 0 {
                            break;
                        }
                        arr.push(decode_field(&mut r, &f.ty, "", bare)?);
                    }
                    o.insert(f.name.clone(), Value::Array(arr));
                } else if f.seq {
                    let n = r.u32()? as usize;
                    let mut arr = Vec::new();
                    for _ in 0..n {
                        if r.remaining() == 0 {
                            break;
                        }
                        arr.push(decode_field(&mut r, &f.ty, "", bare)?);
                    }
                    o.insert(f.name.clone(), Value::Array(arr));
                } else {
                    o.insert(f.name.clone(), decode_field(&mut r, &f.ty, "", bare)?);
                }
            }
            Ok(Value::Object(o))
        }
    })();
    result.unwrap_or_else(|e| error_value(&e.0, &bytes[..bytes.len().min(128)]))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// CDR writer (little-endian, with alignment) — mirrors the JS test encoder.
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

    /// 1) tf2_msgs/TFMessage (the exact shape the pose router expects).
    #[test]
    fn tf_message() {
        let schema = "# This message holds a set of transforms between coordinate frames.\n\ntf2_msgs/TransformStamped[] transforms";
        let mut w = W::new();
        w.u32(1); // one transform
        // Header
        w.i32(1764567890);
        w.u32(123456789);
        w.str("map");
        w.str("base_link");
        // Transform
        w.f64(1.5);
        w.f64(-2.25);
        w.f64(0.0);
        w.f64(0.0);
        w.f64(0.0);
        w.f64(0.375f64.sin());
        w.f64(0.375f64.cos());
        let got = decode_cdr(schema, &w.enc());
        let t = &got["transforms"][0];
        let r = &t["transform"]["rotation"];
        let (x, y, z, wq) = (
            r["x"].as_f64().unwrap(),
            r["y"].as_f64().unwrap(),
            r["z"].as_f64().unwrap(),
            r["w"].as_f64().unwrap(),
        );
        let yaw = (2.0 * (wq * z + x * y)).atan2(1.0 - 2.0 * (y * y + z * z));
        assert_eq!(t["header"]["frame_id"], "map");
        assert_eq!(t["header"]["stamp"]["sec"], 1764567890);
        assert_eq!(t["child_frame_id"], "base_link");
        assert!((t["transform"]["translation"]["x"].as_f64().unwrap() - 1.5).abs() < 1e-9);
        assert!((t["transform"]["translation"]["y"].as_f64().unwrap() + 2.25).abs() < 1e-9);
        assert!((yaw - 0.75).abs() < 1e-9, "yaw={yaw}");
    }

    /// 2) sensor_msgs/CompressedImage (custom schema text, not the STD name).
    #[test]
    fn compressed_image() {
        let jpeg = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4];
        let mut w = W::new();
        w.i32(1764567890);
        w.u32(0);
        w.str("camera");
        w.str("jpeg");
        w.bytes(&jpeg);
        let got = decode_cdr("std_msgs/Header header\nstring format\nuint8[] data", &w.enc());
        assert_eq!(got["format"], "jpeg");
        let data = got["data"].as_array().unwrap();
        assert_eq!(data.len(), 8);
        assert_eq!(data[0].as_u64().unwrap(), 0xff);
    }

    /// 3) sensor_msgs/Image (raw rgb8, 2x1).
    #[test]
    fn raw_image() {
        let mut w = W::new();
        w.i32(1764567891);
        w.u32(0);
        w.str("camera");
        w.u32(1);
        w.u32(2);
        w.str("rgb8");
        w.u32(0);
        w.u32(6);
        w.bytes(&[10, 20, 30, 40, 50, 60]);
        let got = decode_cdr(
            "std_msgs/Header header\nuint32 height\nuint32 width\nstring encoding\nuint8 is_bigendian\nuint32 step\nuint8[] data",
            &w.enc(),
        );
        assert_eq!(got["height"], 1);
        assert_eq!(got["width"], 2);
        assert_eq!(got["encoding"], "rgb8");
        assert_eq!(got["data"].as_array().unwrap().len(), 6);
    }

    /// 4) custom detection message (not in the STD registry).
    #[test]
    fn custom_detection() {
        let schema = "std_msgs/Header header\nstring cls\nfloat64 conf\nfloat64 area\nfloat64 x\nfloat64 y\nfloat64 temp";
        let mut w = W::new();
        w.i32(1764567892);
        w.u32(0);
        w.str("camera");
        w.str("dry_leaf");
        w.f64(0.91);
        w.f64(0.32);
        w.f64(3.1);
        w.f64(1.4);
        w.f64(33.5);
        let got = decode_cdr(schema, &w.enc());
        assert_eq!(got["cls"], "dry_leaf");
        assert!((got["conf"].as_f64().unwrap() - 0.91).abs() < 1e-9);
        assert_eq!(got["x"].as_f64().unwrap(), 3.1);
        assert!((got["temp"].as_f64().unwrap() - 33.5).abs() < 1e-9);
    }

    /// 5) unknown nested type must not throw (hex marker instead).
    #[test]
    fn unknown_nested() {
        let schema = "std_msgs/Header header\nmypkg/Weird weird";
        let mut w = W::new();
        w.i32(1);
        w.u32(0);
        w.str("f");
        w.f64(1.0);
        let got = decode_cdr(schema, &w.enc());
        assert_eq!(got["weird"]["$unknown"], "mypkg/Weird");
    }

    /// 7) schema parser edge cases (fixed array, seq, comments, inline comment).
    #[test]
    fn schema_parser() {
        let f = parse_schema("float64[3] vec\nuint8[] data\nstring name\n\n# comment\nint32 x # inline");
        assert_eq!(f.len(), 4);
        assert_eq!(f[0].fixed, Some(3));
        assert!(f[1].seq);
        assert_eq!(f[2].name, "name");
        assert_eq!(f[3].name, "x");
    }
}
