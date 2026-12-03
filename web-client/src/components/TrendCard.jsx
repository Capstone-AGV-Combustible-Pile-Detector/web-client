import { useMemo, useState } from "react";
import { useDashboard } from "../lib/DashboardContext.jsx";
import { bucketize, TrendChart, TREND_SERIES } from "./charts";
import { IconLine, IconBar } from "./icons";

/* "Detection trend": Low / Medium / High counts per time bucket, as a
   3-series line chart (toggle to bars), with a checkbox legend and an
   optional dashed overlay of the previous period. */
export default function TrendCard() {
  const { rows, prevRows } = useDashboard();
  const [mode, setMode] = useState("line");
  const [visible, setVisible] = useState({ Low: true, Medium: true, High: true });
  const [showPrev, setShowPrev] = useState(false);

  const buckets = useMemo(() => bucketize(rows, 16), [rows]);
  const prevBuckets = useMemo(() => bucketize(prevRows, 16), [prevRows]);

  return (
    <section className="card">
      <div className="card-title">
        <h2>Detection trend</h2>
        <div className="card-controls">
          <div className="legend">
            {TREND_SERIES.map(s => (
              <button
                key={s.key}
                className="leg"
                style={{ "--c": s.color }}
                aria-pressed={visible[s.key]}
                onClick={() => setVisible(v => ({ ...v, [s.key]: !v[s.key] }))}
              >
                <span className={"box" + (visible[s.key] ? " on" : "")}></span>
                {s.key}
              </button>
            ))}
          </div>
          <div className="seg" role="group" aria-label="Chart type">
            <button className={mode === "line" ? "on" : ""} title="Line chart" onClick={() => setMode("line")}><IconLine /></button>
            <button className={mode === "bar" ? "on" : ""} title="Bar chart" onClick={() => setMode("bar")}><IconBar /></button>
          </div>
          <button
            className={"switch" + (showPrev ? " on" : "")}
            disabled={!prevRows.length}
            onClick={() => setShowPrev(v => !v)}
          >
            <i></i> Vs. previous period
          </button>
        </div>
      </div>
      {buckets.length ? (
        <TrendChart buckets={buckets} prevBuckets={prevBuckets} mode={mode} visible={visible} showPrev={showPrev} />
      ) : (
        <div className="empty">No detections in this range.</div>
      )}
    </section>
  );
}
