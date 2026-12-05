import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { risk } from "./risk";
import { RobotSocket, toWsUrl } from "./robotSocket";
import { FoxgloveSocket, toBridgeUrl } from "./foxgloveSocket";
import { routeMessage } from "./foxgloveMap";
import { CameraSocket } from "./cameraSocket";

const Ctx = createContext(null);
export const useDashboard = () => useContext(Ctx);

const readBase = () => {
  try { return localStorage.getItem("pileBase") || ""; } catch { return ""; }
};
const readToken = () => {
  try { return localStorage.getItem("pileToken") || ""; } catch { return ""; }
};
const readProtocol = () => {
  try { return localStorage.getItem("pileProtocol") || "relay"; } catch { return "relay"; }
};

/* Camera (pi-webrtc) source config, stored separately from the data
   source: the two connections are independent and can run together.
   The host/port/path defaults are this deployment's tunnel; the uid is
   per-Pi (the pi_webrtc --uid) and must be entered once. */
export const DEFAULT_CAMERA = {
  enabled: false, uid: "", host: "whep.afrizallea.dev", path: "/cam", port: "443", user: "", pass: "",
};
const readCamera = () => {
  try {
    const raw = localStorage.getItem("pileCamera");
    if (!raw) return DEFAULT_CAMERA;
    return { ...DEFAULT_CAMERA, ...JSON.parse(raw) };
  } catch { return DEFAULT_CAMERA; }
};

/* Time ranges for the sub-bar filter; "all" = the whole buffer. */
export const RANGES = {
  "1h": 3600e3,
  "6h": 6 * 3600e3,
  "24h": 24 * 3600e3,
  all: null,
};
export const RANGE_LABELS = { "1h": "Last hour", "6h": "Last 6 hours", "24h": "Last 24 hours", all: "All time" };

/* Shared empty values, exposed while not live so consumers see a stable
   reference (no re-render churn) and every metric computes to 0. */
const EMPTY = [];
const EMPTY_OBJ = {};

/* Shared dashboard state: robot address, token, protocol, detections, health.
   Two live backends:
     "relay"    — the Pile Watch relay protocol (auth/hello/detection/health)
     "foxglove" — the robot's ros2_foxglove_bridge (foxglove.websocket.v1),
                  decoded in-browser; see foxgloveSocket.js / foxgloveMap.js.
   Live mode is a push WebSocket (not polling). All views read from here so
   they stay in sync. `rows` is the buffer filtered by the time range;
   `prevRows` is the window before it ("vs. previous period" comparisons). */
export function DashboardProvider({ children }) {
  const [base, setBase] = useState(readBase);
  const [token, setToken] = useState(readToken);
  const [protocol, setProtocol] = useState(readProtocol);
  const [camera, setCamera] = useState(readCamera);
  const [camStatus, setCamStatus] = useState("offline"); // "offline" | "connecting" | "live" | "error"
  const [cameraStream, setCameraStream] = useState(null); // remote MediaStream (null when no feed)
  const [data, setData] = useState([]);
  const [health, setHealth] = useState(null);
  const [status, setStatus] = useState("offline"); // "offline" | "connecting" | "live" | "error"
  const [lastUpdated, setLastUpdated] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [range, setRange] = useState("all");
  const [pose, setPose] = useState(null); // latest robot pose from /tf
  const [topics, setTopics] = useState({}); // topic -> {schema, encoding, count, lastTs, lastSize, lastData, role}
  const [logs, setLogs] = useState([]); // recent bridge log lines

  const MAX_ROWS = 1000;
  const MAX_LOGS = 50;
  const KEEP_IMAGES = 10; // rows that keep their camera image (memory bound)

  const foxRef = useRef(null); // { img, det, health, pose, topics, logs, id, last: {} }
  const flushTimer = useRef(null);
  const lastPoseAt = useRef(0); // relay pose throttle (TF can publish at tens of Hz)

  useEffect(() => {
    // foxglove scratch state (flushed to React state at a lower rate)
    foxRef.current = {
      img: null, det: [], health: null, pose: null,
      topics: {}, logs: [], id: 0, last: {}, topicsDirty: false,
    };
    const f = foxRef.current;

    const flush = () => {
      flushTimer.current = null;
      const had = { det: f.det.length > 0, health: !!f.health, pose: !!f.pose, topics: f.topicsDirty, logs: !!f.logs };
      if (had.det) {
        const batch = f.det;
        f.det = [];
        setData(prev => {
          const next = [...prev];
          for (const d of batch) {
            const updated = risk(d);
            const i = next.findIndex(p => p.id === updated.id);
            if (i >= 0) next[i] = updated;
            else next.push(updated);
          }
          next.sort((a, b) => a.id - b.id);
          return next.length > MAX_ROWS ? next.slice(next.length - MAX_ROWS) : next;
        });
      }
      if (had.health) { setHealth(f.health); f.health = null; }
      if (had.pose) { setPose(f.pose); f.pose = null; }
      if (had.topics) { setTopics({ ...f.topics }); f.topicsDirty = false; }
      if (had.logs) { setLogs(f.logs.slice(-MAX_LOGS)); f.logs = null; }
      if (had.det || had.health || had.pose || had.topics || had.logs) setLastUpdated(new Date());
    };
    const scheduleFlush = (minMs) => {
      const now = Date.now();
      if (now - f.last.t > minMs) {
        f.last.t = now;
        if (flushTimer.current) clearTimeout(flushTimer.current);
        flushTimer.current = setTimeout(flush, 0);
      } else if (!flushTimer.current) {
        flushTimer.current = setTimeout(flush, minMs - (now - f.last.t));
      }
    };

    const onFoxMessage = m => {
      const routed = routeMessage(m, { baseFrame: "base_link" });
      // Track the channel for the Topics view (throttled flush).
      const t = (f.topics[m.topic] ||= {
        schema: m.schema || "", encoding: m.encoding || "", count: 0,
        lastTs: 0, lastSize: 0, lastData: null, role: "other",
      });
      t.count += 1;
      t.lastTs = m.ts;
      t.lastSize = m.raw ? m.raw.length : 0;
      t.lastData = m.data;
      t.role = routed.kind;
      f.topicsDirty = true;

      switch (routed.kind) {
        case "detection":
          for (const d of routed.detections) {
            if (!d.id || d.id === 0) d.id = ++f.id;
            if (!d.image && f.img) d.image = f.img;
            f.det.push(d);
          }
          scheduleFlush(150);
          break;
        case "health":
          f.health = routed.health;
          scheduleFlush(500);
          break;
        case "pose":
          f.pose = routed.pose;
          scheduleFlush(250);
          break;
        case "image":
          if (routed.url) {
            f.img = routed.url;
            // New frame: drop images from older rows to bound memory.
            setData(prev => prev.length > KEEP_IMAGES
              ? prev.map((r, i) => (i < prev.length - KEEP_IMAGES ? { ...r, image: undefined } : r))
              : prev);
          }
          break;
        default:
          scheduleFlush(500);
      }
    };

    const onFoxLog = entry => {
      // A previous flush may have reset f.logs to null; re-create it.
      if (!f.logs) f.logs = [];
      f.logs.push({ ...entry, ts: Date.now() });
      scheduleFlush(500);
    };

    if (!base) {
      // No robot configured: nothing is connected, so every value stays 0.
      setData([]);
      setHealth(null);
      setPose(null);
      setTopics({});
      setLogs([]);
      setLastUpdated(null);
      setStatus("offline");
      return;
    }

    // A new connection starts from zero; the socket (relay replay or live
    // bridge traffic) fills the buffers in.
    setData([]);
    setHealth(null);
    setPose(null);
    setTopics({});
    setLogs([]);
    setLastUpdated(null);

    let sock;
    if (protocol === "foxglove") {
      sock = new FoxgloveSocket({
        url: toBridgeUrl(base),
        onStatus: s => setStatus(s),
        onMessage: onFoxMessage,
        onChannels: list => {
          // Advertised channels: register them so even quiet topics show up.
          for (const c of list || []) {
            const t = (f.topics[c.topic] ||= {
              schema: c.schema || "", encoding: c.encoding || "", count: 0,
              lastTs: 0, lastSize: 0, lastData: null, role: "other",
            });
            if (c.schema) t.schema = c.schema;
            if (c.encoding) t.encoding = c.encoding;
          }
          f.topicsDirty = true;
          scheduleFlush(500);
        },
        onLog: onFoxLog,
      });
    } else {
      sock = new RobotSocket({
        url: toWsUrl(base),
        token,
        onStatus: s => setStatus(s),
        onDetection: d => {
          setData(prev => {
            const updated = risk(d);
            const next = prev.some(p => p.id === d.id)
              ? prev.map(p => (p.id === d.id ? updated : p))
              : [...prev, updated];
            next.sort((a, b) => a.id - b.id);
            return next.length > MAX_ROWS ? next.slice(next.length - MAX_ROWS) : next;
          });
          setLastUpdated(new Date());
        },
        onHealth: h => {
          setHealth(h);
          setLastUpdated(new Date());
        },
        onPose: p => {
          // Throttled: the map arrow only needs a few updates per second.
          const now = Date.now();
          if (now - lastPoseAt.current < 250) return;
          lastPoseAt.current = now;
          setPose(p);
        },
      });
    }
    sock.connect();
    return () => {
      if (flushTimer.current) clearTimeout(flushTimer.current);
      sock.close();
    };
  }, [base, token, protocol]);

  /* Camera (pi-webrtc): a second, independent connection — the live feed
     runs alongside the data source above, so the dashboard can show the
     camera and the detections at the same time. The stream (when live)
     is exposed so several <video> elements can share it (the dashboard
     strip and the Live view). */
  const camKey = JSON.stringify(camera);
  useEffect(() => {
    setCamStatus("offline");
    setCameraStream(null);
    if (!camera.enabled || !(camera.host || "").trim() || !(camera.uid || "").trim()) return;
    const cam = new CameraSocket({
      uid: camera.uid.trim(),
      host: camera.host.trim(),
      path: (camera.path || "").trim() || "/cam",
      port: camera.port,
      user: camera.user,
      pass: camera.pass,
      // The relay's access token doubles as the camera endpoint's
      // credential (the Pi's supervisor checks the same value).
      accessToken: (token || "").trim(),
      onStatus: setCamStatus,
      onStream: setCameraStream,
    });
    cam.connect();
    return () => cam.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camKey, token]);

  // Everything the views read is gated on "live": not connected (no address,
  // connecting, or a dropped connection) means every value stays 0.
  const live = status === "live";

  const rows = useMemo(() => {
    if (!live) return EMPTY;
    const ms = RANGES[range];
    if (!ms) return data;
    const cut = Date.now() - ms;
    return data.filter(d => Date.parse(d.time) >= cut);
  }, [data, range, live]);

  const prevRows = useMemo(() => {
    if (!live) return EMPTY;
    const ms = RANGES[range];
    if (!ms) return [];
    const cut = Date.now() - ms;
    return data.filter(d => {
      const t = Date.parse(d.time);
      return t < cut && t >= cut - ms;
    });
  }, [data, range, live]);

  const connect = (b, t, p, cam) => {
    const bb = (b || "").trim();
    const tt = (t || "").trim();
    const pp = p === "foxglove" ? "foxglove" : "relay";
    const cc = cam && cam.enabled
      ? { ...DEFAULT_CAMERA, ...cam, uid: (cam.uid || "").trim(), host: (cam.host || "").trim() }
      : { ...DEFAULT_CAMERA };
    setBase(bb);
    setToken(tt);
    setProtocol(pp);
    setCamera(cc);
    try {
      localStorage.setItem("pileBase", bb);
      localStorage.setItem("pileToken", tt);
      localStorage.setItem("pileProtocol", pp);
      localStorage.setItem("pileCamera", JSON.stringify(cc));
    } catch {}
    setConnectOpen(false);
  };

  const openDetection = useMemo(
    () => (live ? data.find(d => d.id === openId) || null : null),
    [data, openId, live]
  );

  return (
    <Ctx.Provider value={{
      base, token, protocol, status,
      camera, camStatus, cameraStream,
      data: live ? data : EMPTY,
      rows, prevRows, range, setRange,
      health: live ? health : null,
      lastUpdated,
      pose: live ? pose : null,
      topics: live ? topics : EMPTY_OBJ,
      logs: live ? logs : EMPTY,
      connect, connectOpen, setConnectOpen, openId, setOpenId, openDetection,
    }}>
      {children}
    </Ctx.Provider>
  );
}
