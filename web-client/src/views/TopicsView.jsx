import { useMemo, useState } from "react";
import { ago } from "../lib/fmt";
import { useDashboard } from "../lib/DashboardContext.jsx";

/* Topics: everything the foxglove bridge is streaming, decoded in the
   browser. The left table lists each advertised channel with its message
   count, last receive and size, and which dashboard role it was routed to;
   clicking a row shows the latest decoded message. The right card shows
   the selected message and the bridge's log lines. In relay mode this
   view is empty by design. */

const ROLE_COLOR = {
  detection: "var(--accent)",
  health: "var(--accent)",
  pose: "var(--accent-2)",
  image: "var(--accent-2)",
  other: "var(--text-3)",
};

const safeJson = (v, max = 12000) => {
  if (v === null || v === undefined) return "—";
  const s = JSON.stringify(v, (k, val) => (val instanceof Uint8Array ? `[Uint8Array(${val.length})]` : val), 2);
  if (s === undefined) return "—";
  return s.length > max ? s.slice(0, max) + "\n… (truncated)" : s;
};

/* The advertised schema is .msg text; show its fields, not the comments. */
const schemaSummary = text => {
  const lines = (text || "").split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("#"));
  return lines.slice(0, 4).join("  ·  ") || "—";
};

export default function TopicsView() {
  const { topics, logs, protocol, status } = useDashboard();
  const [sel, setSel] = useState(null);
  const list = useMemo(
    () => Object.entries(topics).sort((a, b) => a[0].localeCompare(b[0])),
    [topics]
  );
  const selected = sel && topics[sel] ? { topic: sel, ...topics[sel] } : null;

  return (
    <div className="bento">
      <div className="bcol">
        <section className="card table-card">
          <div className="card-title">
            <h2>Topics</h2>
            <span className="card-sub num">{list.length} channels</span>
          </div>
          {protocol !== "foxglove" ? (
            <div className="empty">
              This view reads the <b>foxglove bridge</b> (ROS 2). Switch the
              source to “Foxglove bridge (ROS 2)” in Connect robot.
            </div>
          ) : list.length === 0 ? (
            <div className="empty">
              {status === "live"
                ? "Connected — no topics advertised yet."
                : <>Waiting for the bridge… If this persists: is the Pi on, is <code>ros2_foxglove_bridge</code> running (port 8765), and is the tunnel up?</>}
            </div>
          ) : (
            <div className="tbl-wrap compact">
              <table>
                <thead>
                  <tr>
                    <th>Topic</th>
                    <th>Message</th>
                    <th>Role</th>
                    <th className="r">Msgs</th>
                    <th className="r">Last</th>
                    <th className="r">Size</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map(([topic, t]) => (
                    <tr key={topic} onClick={() => setSel(topic)}
                      style={sel === topic ? { background: "var(--hover)" } : undefined}>
                      <td><code className="topic">{topic}</code></td>
                      <td className="topic-schema" title={t.schema}>{schemaSummary(t.schema)}</td>
                      <td>
                        <span className="role"><i style={{ background: ROLE_COLOR[t.role] || "var(--text-3)" }}></i>{t.role}</span>
                      </td>
                      <td className="r num">{t.count}</td>
                      <td className="r num">{t.lastTs ? ago(new Date(t.lastTs).toISOString()) : "—"}</td>
                      <td className="r num">{t.lastSize ? (t.lastSize / 1024).toFixed(1) + " KB" : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
      <div className="bcol">
        <section className="card">
          <div className="card-title">
            <h2>Latest message</h2>
            {selected && <span className="card-sub"><code className="topic">{selected.topic}</code></span>}
          </div>
          {selected ? (
            <pre className="msg-pre">{safeJson(selected.lastData)}</pre>
          ) : (
            <div className="empty">Select a topic to inspect its latest decoded message.</div>
          )}
        </section>
        <section className="card">
          <div className="card-title">
            <h2>Bridge log</h2>
            <span className="card-sub num">{logs.length} lines</span>
          </div>
          {logs.length ? (
            <pre className="log-pre">
              {logs.slice().reverse().map((l, i) => (
                <div key={i} className="log-line">
                  <span className="log-when num">{new Date(l.ts).toLocaleTimeString()}</span>{" "}
                  <span className="log-lv" data-lv={l.level}>{["INFO", "WARN", "ERROR", "FATAL"][l.level] || "INFO"}</span>{" "}
                  {l.name ? <span className="log-name">{l.name}:</span> : null} {l.msg}
                </div>
              ))}
            </pre>
          ) : (
            <div className="empty">No log lines yet.</div>
          )}
        </section>
      </div>
    </div>
  );
}
