/* Minimal CDR (little-endian, ROS 2) decoder for the browser.
   The foxglove bridge advertises each channel with its .msg schema body,
   so we parse that and decode the payload generically — no per-topic code.
   Standard ROS 2 types (Header, Time, Image, TF, …) are resolved from the
   built-in registry; unknown nested types come back as a hex marker. */

/* ---------- CDR reader ---------- */

class Cdr {
  constructor(bytes, pos = 0) {
    this.b = bytes;
    this.v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.base = pos; // alignment is relative to the start of the CDR data
    this.pos = pos;
  }
  align(n) {
    const r = (this.pos - this.base) % n;
    if (r) this.pos += n - r;
  }
  u8() { return this.v.getUint8(this.pos++); }
  i8() { return this.v.getInt8(this.pos++); }
  u16() { this.align(2); const x = this.v.getUint16(this.pos, true); this.pos += 2; return x; }
  i16() { this.align(2); const x = this.v.getInt16(this.pos, true); this.pos += 2; return x; }
  u32() { this.align(4); const x = this.v.getUint32(this.pos, true); this.pos += 4; return x; }
  i32() { this.align(4); const x = this.v.getInt32(this.pos, true); this.pos += 4; return x; }
  f32() { this.align(4); const x = this.v.getFloat32(this.pos, true); this.pos += 4; return x; }
  f64() { this.align(8); const x = this.v.getFloat64(this.pos, true); this.pos += 8; return x; }
  i64() { this.align(8); const x = this.v.getBigInt64(this.pos, true); this.pos += 8; return Number(x); }
  u64() { this.align(8); const x = this.v.getBigUint64(this.pos, true); this.pos += 8; return Number(x); }
  bool() { return this.u8() !== 0; }
  string() {
    const len = this.u32();
    if (this.pos + len + 1 > this.b.length) throw new Error("string overruns buffer");
    const s = new TextDecoder().decode(this.b.subarray(this.pos, this.pos + len));
    this.pos += len + 1; // length excludes the null terminator
    return s;
  }
  bytes() {
    const len = this.u32();
    if (this.pos + len > this.b.length) throw new Error("sequence overruns buffer");
    const x = this.b.slice(this.pos, this.pos + len);
    this.pos += len;
    return x;
  }
  remaining() { return this.b.length - this.pos; }
}

/* ---------- .msg schema parser ---------- */

/* Parses .msg text (comments and blank lines ignored) into fields:
   { type, name, fixed?: n, seq?: true }. Cached per unique schema text. */
const schemaCache = new Map();
export function parseSchema(text) {
  const key = (text || "").trim();
  const hit = schemaCache.get(key);
  if (hit) return hit;
  const fields = [];
  for (const raw of key.split("\n")) {
    let line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const h = line.indexOf("#");
    if (h >= 0) line = line.slice(0, h).trim();
    if (!line) continue;
    let m;
    if ((m = line.match(/^(\S+)\[(\d+)\]\s+(\S+)$/))) fields.push({ type: m[1], name: m[3], fixed: +m[2] });
    else if ((m = line.match(/^(\S+)\[\]\s+(\S+)$/))) fields.push({ type: m[1], name: m[2], seq: true });
    else if ((m = line.match(/^(\S+)\s+(\S+)$/))) fields.push({ type: m[1], name: m[2] });
  }
  schemaCache.set(key, fields);
  return fields;
}

/* ---------- standard type registry (.msg bodies) ---------- */

const STD = {
  "builtin_interfaces/Time": "int32 sec\nuint32 nanosec",
  "std_msgs/Header": "builtin_interfaces/Time stamp\nstring frame_id",
  "std_msgs/Empty": "",
  "std_msgs/String": "string data",
  "std_msgs/Int32": "int32 data",
  "std_msgs/Int64": "int64 data",
  "std_msgs/Float32": "float32 data",
  "std_msgs/Float64": "float64 data",
  "std_msgs/Bool": "bool data",
  "std_msgs/KeyValue": "string key\nstring value",
  "std_msgs/ColorRGBA": "float32 r\nfloat32 g\nfloat32 b\nfloat32 a",
  "geometry_msgs/Point": "float64 x\nfloat64 y\nfloat64 z",
  "geometry_msgs/Vector3": "float64 x\nfloat64 y\nfloat64 z",
  "geometry_msgs/Quaternion": "float64 x\nfloat64 y\nfloat64 z\nfloat64 w",
  "geometry_msgs/Twist": "geometry_msgs/Vector3 linear\ngeometry_msgs/Vector3 angular",
  "geometry_msgs/Pose": "geometry_msgs/Point position\ngeometry_msgs/Quaternion orientation",
  "geometry_msgs/PoseStamped": "std_msgs/Header header\ngeometry_msgs/Pose pose",
  "geometry_msgs/Transform": "geometry_msgs/Vector3 translation\ngeometry_msgs/Quaternion rotation",
  "tf2_msgs/Transform": "geometry_msgs/Vector3 translation\ngeometry_msgs/Quaternion rotation",
  "tf2_msgs/TransformStamped": "std_msgs/Header header\nstring child_frame_id\ntf2_msgs/Transform transform",
  "tf2_msgs/TFMessage": "tf2_msgs/TransformStamped[] transforms",
  "sensor_msgs/Image": "std_msgs/Header header\nuint32 height\nuint32 width\nstring encoding\nuint8 is_bigendian\nuint32 step\nuint8[] data",
  "sensor_msgs/CompressedImage": "std_msgs/Header header\nstring format\nuint8[] data",
  "sensor_msgs/Imu": "std_msgs/Header header\ngeometry_msgs/Quaternion orientation\ngeometry_msgs/Vector3 angular_velocity\ngeometry_msgs/Vector3 linear_acceleration",
  "sensor_msgs/Temperature": "std_msgs/Header header\nfloat64 temperature",
  "sensor_msgs/PointField": "string name\nuint32 offset\nuint8 datatype\nuint32 count",
  "sensor_msgs/PointCloud2": "std_msgs/Header header\nuint32 height\nuint32 width\nsensor_msgs/PointField[] fields\nbool is_bigendian\nuint32 point_step\nuint32 row_step\nuint8[] data\nbool is_dense",
  "nav_msgs/Odometry": "std_msgs/Header header\nstring frame_id\ngeometry_msgs/Pose pose\ngeometry_msgs/Twist twist",
  "diagnostic_msgs/Diagnostic": "std_msgs/Header header\nstring name\nstring level\nstring message\nstd_msgs/KeyValue[] values",
  "diagnostic_msgs/DiagnosticArray": "diagnostic_msgs/Diagnostic[] status",
};

/* Bare-name index for nested types written without a package prefix
   (e.g. `Transform transform` inside tf2_msgs). Unambiguous names map
   straight to the full type; ambiguous ones are tried by the decoder. */
const BARE = {};
for (const [full, body] of Object.entries(STD)) {
  const name = full.split("/").pop();
  (BARE[name] ||= []).push(full);
}

/* ---------- decoding ---------- */

const toHex = b => {
  let s = "";
  for (let i = 0; i < b.length; i += 16) s += " " + b.slice(i, i + 16).map(x => x.toString(16).padStart(2, "0")).join("");
  return s.trim();
};

/* ROS 2 CDR streams start with a 4-byte header (0x00 0x01 0x00 0x00). */
const dataStart = b => (b.length >= 4 && b[0] === 0 && b[1] === 1 && b[2] === 0 && b[3] === 0) ? 4 : 0;

function resolveType(base, t) {
  if (t.includes("/")) return t;
  const cands = BARE[t];
  if (!cands) return null;
  if (cands.length === 1) return cands[0];
  const pkg = base ? base.split("/")[0] : null;
  return cands.find(c => c.split("/")[0] === pkg) || cands[0];
}

function decodeField(r, type, base) {
  switch (type) {
    case "bool": return r.bool();
    case "int8": case "char": return r.i8();
    case "uint8": return r.u8();
    case "int16": return r.i16();
    case "uint16": return r.u16();
    case "int32": return r.i32();
    case "uint32": return r.u32();
    case "float32": return r.f32();
    case "int64": return r.i64();
    case "uint64": return r.u64();
    case "float64": case "double": return r.f64();
    case "string": return r.string();
    default: {
      const full = resolveType(base, type);
      if (!full || !STD[full]) {
        const start = r.pos;
        return { $unknown: type, $hex: toHex(r.b.slice(start, Math.min(r.b.length, start + 64))) };
      }
      return decodeMessage(full, r);
    }
  }
}

function decodeMessage(type, r) {
  const out = {};
  for (const f of parseSchema(STD[type])) {
    if (f.fixed != null) {
      const arr = [];
      for (let i = 0; i < f.fixed && r.remaining() > 0; i++) arr.push(decodeField(r, f.type, type));
      out[f.name] = arr;
    } else if (f.seq) {
      const n = r.u32();
      const arr = [];
      for (let i = 0; i < n && r.remaining() > 0; i++) arr.push(decodeField(r, f.type, type));
      out[f.name] = arr;
    } else {
      out[f.name] = decodeField(r, f.type, type);
    }
  }
  return out;
}

/* Decode one CDR payload from its advertised .msg schema body.
   Returns a plain object, or { $error, $hex } when undecodable. */
export function decodeCdr(schemaText, bytes) {
  const body = (schemaText || "").replace(/#.*$/gm, "").replace(/\s+/g, " ").trim();
  if (!body) return { $error: "no schema", $hex: toHex(bytes.slice(0, 64)) };
  // The advertised body is the top-level message; find which known type it
  // matches (by normalised body) so nested same-package names resolve.
  const norm = t => t.replace(/#.*$/gm, "").replace(/\s+/g, " ").trim();
  let top = null;
  for (const [type, text] of Object.entries(STD)) {
    if (norm(text) === body) { top = type; break; }
  }
  try {
    if (top) return decodeMessage(top, new Cdr(bytes, dataStart(bytes)));
    // Custom message: decode the fields directly, no package context.
    const r = new Cdr(bytes, dataStart(bytes));
    const out = {};
    for (const f of parseSchema(schemaText)) {
      if (f.fixed != null) {
        const arr = [];
        for (let i = 0; i < f.fixed && r.remaining() > 0; i++) arr.push(decodeField(r, f.type, ""));
        out[f.name] = arr;
      } else if (f.seq) {
        const n = r.u32();
        const arr = [];
        for (let i = 0; i < n && r.remaining() > 0; i++) arr.push(decodeField(r, f.type, ""));
        out[f.name] = arr;
      } else {
        out[f.name] = decodeField(r, f.type, "");
      }
    }
    return out;
  } catch (e) {
    return { $error: String(e.message || e), $hex: toHex(bytes.slice(0, 128)) };
  }
}
