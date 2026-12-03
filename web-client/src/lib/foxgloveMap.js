/* foxgloveMap: turns decoded foxglove-bridge messages into the dashboard's
   own vocabulary (detections, health, robot pose, camera images).

   The robot's exact topic names and custom message types vary, so routing
   is by topic name first, then by message shape (field heuristics).
   Everything that doesn't fit a role still shows up in the Topics view,
   so nothing from the bridge is silently dropped. */

import { CLS } from "./classes";

/* YOLO class id → dashboard class key (order matches the training set). */
const CLASS_BY_ID = { 0: "dry_leaf", 1: "twig", 2: "garbage", 3: "mix" };

const pick = (o, ...keys) => {
  for (const k of keys) {
    const v = o?.[k];
    if (v !== undefined && v !== null) return v;
  }
  return undefined;
};

const asClass = v => {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "number") return CLASS_BY_ID[v] || undefined;
  const s = String(v).toLowerCase();
  return CLS[s] ? s : s.replace(/[\s-]+/g, "_");
};

const asRatio = (v, scale = 100) => {
  if (v === undefined || v === null) return undefined;
  const n = Number(v);
  if (!isFinite(n)) return undefined;
  return n > 1 ? n / scale : n;
};

/* ---------- detection ---------- */

/* Normalise one box-like object to {cls, conf, x, y, w, h} (0-1 of frame). */
function normBox(b, imgW, imgH) {
  if (!b || typeof b !== "object") return null;
  const cls = asClass(pick(b, "cls", "class", "class_name", "label", "name", "class_id"));
  const conf = asRatio(pick(b, "conf", "confidence", "score"), 1);
  let x = Number(pick(b, "x", "min_x", "x_min")) || 0;
  let y = Number(pick(b, "y", "min_y", "y_min")) || 0;
  let w = Number(pick(b, "w", "width", "w_px")) || 0;
  let h = Number(pick(b, "h", "height", "h_px")) || 0;
  // Pixel coordinates → frame fractions when they clearly exceed 1.
  if (imgW && (x > 1 || w > 1)) { x /= imgW; w /= imgW; }
  if (imgH && (y > 1 || h > 1)) { y /= imgH; h /= imgH; }
  return { cls: cls || "mix", conf: conf ?? 0, x, y, w, h };
}

/* Does this decoded object look like a detection (or a list of them)? */
function asDetections(data, ts, idHint) {
  if (!data || typeof data !== "object") return null;
  const list = Array.isArray(data) ? data : pick(data, "detections", "boxes", "results");
  const items = Array.isArray(list) ? list : [data];
  const out = [];
  items.forEach((it, i) => {
    if (!it || typeof it !== "object") return;
    const cls = asClass(pick(it, "cls", "class", "class_name", "label", "name", "class_id"));
    const conf = asRatio(pick(it, "conf", "confidence", "score"), 1);
    if (cls === undefined && conf === undefined) return; // not a detection
    const boxes = Array.isArray(pick(it, "boxes", "detections"))
      ? pick(it, "boxes", "detections").map(b => normBox(b)).filter(Boolean)
      : [];
    const imgW = Number(pick(it, "width", "img_width")) || 0;
    const imgH = Number(pick(it, "height", "img_height")) || 0;
    if (!boxes.length && (pick(it, "x") !== undefined || pick(it, "w") !== undefined)) {
      const b = normBox(it, imgW, imgH);
      if (b) boxes.push(b);
    }
    const rawId = pick(it, "id", "seq", "msg_id", "index");
    out.push({
      id: rawId !== undefined && rawId !== null ? Number(rawId) : idHint(i),
      time: new Date(ts).toISOString(),
      cls: cls || (boxes[0] && boxes[0].cls) || "mix",
      conf: conf ?? (boxes[0] && boxes[0].conf) ?? 0,
      area: asRatio(pick(it, "area", "area_ratio", "frame_share"), 1)
        ?? (boxes[0] ? boxes[0].w * boxes[0].h : 0),
      x: Number(pick(it, "x", "pos_x")) || 0,
      y: Number(pick(it, "y", "pos_y")) || 0,
      temp: pick(it, "temp", "temperature") !== undefined ? Number(pick(it, "temp", "temperature")) : undefined,
      image: undefined,
      boxes,
    });
  });
  return out.length ? out : null;
}

/* ---------- health ---------- */

function asHealth(data, ts) {
  if (!data || typeof data !== "object") return null;
  const cpu = pick(data, "cpu_temp", "cpu_temperature", "temperature", "temp");
  const fps = pick(data, "fps", "frame_rate");
  const battery = pick(data, "battery", "battery_level", "charge");
  if (cpu === undefined && fps === undefined && battery === undefined) return null;
  return {
    cpu_temp: cpu !== undefined ? Number(cpu) : undefined,
    fps: fps !== undefined ? Number(fps) : undefined,
    battery: battery !== undefined ? (Number(battery) <= 1 ? Math.round(Number(battery) * 100) : Math.round(Number(battery))) : undefined,
    last_seen: new Date(ts).toISOString(),
  };
}

/* ---------- pose (TF) ---------- */

/* Yaw from a quaternion (ROS convention). */
const yaw = q => {
  if (!q) return 0;
  return Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z));
};

function asPose(data, ts, baseFrame) {
  if (!data || !Array.isArray(data.transforms) || !data.transforms.length) return null;
  const t = data.transforms.find(t => t.child_frame_id === baseFrame) || data.transforms[data.transforms.length - 1];
  const tr = t?.transform;
  if (!tr) return null;
  return {
    x: tr.translation?.x ?? 0,
    y: tr.translation?.y ?? 0,
    theta: yaw(tr.rotation),
    frame: t.child_frame_id,
    ts,
  };
}

/* ---------- images ---------- */

function compressedToDataUrl(msg) {
  if (!msg || !msg.data) return null;
  const fmt = String(msg.format || "jpeg").replace(/^image\//, "").toLowerCase();
  const mime = fmt === "png" ? "png" : "jpeg";
  let bin = "";
  // The CDR decoder returns uint8[] as a plain number array; normalise to a
  // Uint8Array so chunked subarray works for either shape.
  const bytes = msg.data instanceof Uint8Array ? msg.data : Uint8Array.from(msg.data);
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  }
  return "data:image/" + mime + ";base64," + btoa(bin);
}

function rawImageToDataUrl(msg) {
  if (!msg || !msg.data) return null;
  const { width, height, encoding, data } = msg;
  if (!width || !height || data.length < width * height) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(width, height);
  const d = img.data;
  if (encoding === "rgb8" || encoding === "bgr8") {
    const swap = encoding === "bgr8";
    for (let i = 0; i < width * height; i++) {
      d[i * 4] = data[swap ? i * 3 + 2 : i * 3];
      d[i * 4 + 1] = data[i * 3 + 1];
      d[i * 4 + 2] = data[swap ? i * 3 : i * 3 + 2];
      d[i * 4 + 3] = 255;
    }
  } else if (encoding === "mono8") {
    for (let i = 0; i < width * height; i++) {
      d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = data[i];
      d[i * 4 + 3] = 255;
    }
  } else {
    return null; // 16-bit / compressed / unknown
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/jpeg", 0.8);
}

/* ---------- routing ---------- */

const TOPIC_ROLES = {
  "/tf": "pose",
  "/tf_static": "pose",
};

/* Route one decoded bridge message to a dashboard role.
   Returns { kind: "detection"|"health"|"pose"|"image"|"other", ... } */
export function routeMessage(msg, opts = {}) {
  const { baseFrame = "base_link" } = opts;
  const { topic, data, ts } = msg;

  if (topic && TOPIC_ROLES[topic] === "pose") {
    const p = asPose(data, ts, baseFrame);
    if (p) return { kind: "pose", pose: p };
  }

  // Camera topics: by schema shape (height/width/encoding or format/data).
  if (data && typeof data === "object") {
    const isCompressed = data.format !== undefined && Array.isArray(data.data);
    const isRaw = data.height !== undefined && data.width !== undefined && data.encoding !== undefined && Array.isArray(data.data);
    if (isCompressed || isRaw) {
      const url = isCompressed ? compressedToDataUrl(data) : rawImageToDataUrl(data);
      return { kind: "image", url, topic };
    }
  }

  const det = asDetections(data, ts, i => 0);
  if (det) return { kind: "detection", detections: det };

  const health = asHealth(data, ts);
  if (health) return { kind: "health", health };

  return { kind: "other" };
}
