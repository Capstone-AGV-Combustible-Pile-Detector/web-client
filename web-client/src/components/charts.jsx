import { useState } from "react";
import { fmtClock } from "../lib/fmt";

/* ---------- shared helpers ---------- */

/* Bucketize rows into n equal time bins, counting per risk level. */
export function bucketize(rows, n = 16) {
  if (!rows.length) return [];
  const sorted = rows.slice().sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  const t0 = Date.parse(sorted[0].time);
  const t1 = Date.parse(sorted[sorted.length - 1].time);
  const span = Math.max(60000, t1 - t0);
  const out = Array.from({ length: n }, (_, i) => ({
    t0: t0 + (span * i) / n, t1: t0 + (span * (i + 1)) / n,
    Low: 0, Medium: 0, High: 0, total: 0,
  }));
  for (const d of sorted) {
    let i = Math.floor(((Date.parse(d.time) - t0) / span) * n);
    i = Math.max(0, Math.min(n - 1, i));
    out[i][d.risk] = (out[i][d.risk] || 0) + 1;
    out[i].total++;
  }
  return out;
}

const niceMax = v => {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 4, 5, 8, 10]) if (v <= m * p) return m * p;
  return 10 * p;
};

/* Catmull-Rom -> cubic bezier smooth path through [x, y] points. */
function smoothPath(pts) {
  if (pts.length < 2) return "";
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

/* ---------- KPI mini-visualizations ---------- */

export function Sparkline({ values, w = 140, h = 40 }) {
  const vals = values && values.length ? values : [0];
  const max = Math.max(1, ...vals);
  // <2 points: draw a flat baseline instead of an invalid path.
  const pts = vals.length < 2
    ? [[0, h - 3], [w, h - 3]]
    : vals.map((v, i) => [(i / (vals.length - 1)) * w, h - 3 - (v / max) * (h - 8)]);
  const d = smoothPath(pts);
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <path d={`${d} L${w},${h} L0,${h} Z`} fill="var(--accent)" opacity=".12" />
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth="1.5" />
    </svg>
  );
}

/* Red -> yellow -> green gradient meter with a position marker. */
export function GradientMeter({ pct }) {
  return (
    <div className="meter" style={{ "--pct": Math.min(100, Math.max(0, pct)) + "%" }} aria-hidden="true">
      <i></i>
    </div>
  );
}

/* Slim vertical bars, one per recent detection, coloured by risk. */
export function RiskBars({ rows, n = 40 }) {
  const last = rows.slice(-n);
  return (
    <div className="riskbars" aria-hidden="true">
      {last.map(d => (
        <i key={d.id} title={`${d.risk} · ${Math.round(d.area * 100)}%`}
          style={{ height: 15 + d.area * 85 + "%", background: `var(--${d.risk === "High" ? "hi" : d.risk === "Medium" ? "med" : "lo"})` }} />
      ))}
    </div>
  );
}

/* ---------- main trend chart ---------- */

export const TREND_SERIES = [
  { key: "Low", color: "var(--lo)" },
  { key: "Medium", color: "var(--med)" },
  { key: "High", color: "var(--hi)" },
];

export function TrendChart({ buckets, prevBuckets = null, mode = "line", visible = {}, showPrev = false }) {
  const [hover, setHover] = useState(null);
  const W = 560, H = 230, L = 34, R = 10, T = 10, B = 26;
  const active = TREND_SERIES.filter(s => visible[s.key] !== false);
  const max = niceMax(Math.max(1,
    ...buckets.flatMap(b => active.map(s => b[s.key])),
    ...(showPrev && prevBuckets ? prevBuckets.flatMap(b => active.map(s => b[s.key])) : [])));
  const iw = W - L - R, ih = H - T - B;
  const x = i => L + (buckets.length === 1 ? iw / 2 : (iw * i) / (buckets.length - 1));
  const y = v => T + ih - (v / max) * ih;

  const onMove = e => {
    const r = e.currentTarget.getBoundingClientRect();
    const fx = ((e.clientX - r.left) / r.width) * W;
    const i = Math.round((fx - L) / (iw / (buckets.length - 1 || 1)));
    setHover(Math.max(0, Math.min(buckets.length - 1, i)));
  };

  const step = Math.max(1, Math.ceil(buckets.length / 5));
  const f = hover != null ? hover / (buckets.length - 1 || 1) : 0;

  return (
    <div className="trend-wrap" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`}>
        {[0, 0.25, 0.5, 0.75, 1].map(g => (
          <g key={g}>
            <line x1={L} x2={W - R} y1={y(max * g)} y2={y(max * g)} stroke="var(--border)" strokeWidth="1" strokeDasharray="3 4" />
            <text x={L - 7} y={y(max * g) + 3.5} textAnchor="end" fontSize="10">{Math.round(max * g)}</text>
          </g>
        ))}
        {buckets.map((b, i) => (i % step === 0 ? (
          <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize="10">{fmtClock(b.t0)}</text>
        ) : null))}
        {showPrev && prevBuckets && active.map(s => (
          <path key={"p" + s.key} d={smoothPath(prevBuckets.map((b, i) => [x(i), y(b[s.key])]))}
            fill="none" stroke={s.color} strokeWidth="1.5" strokeDasharray="4 4" opacity=".55" />
        ))}
        {mode === "bar"
          ? active.map((s, si) => buckets.map((b, i) => (
            <rect key={s.key + i} x={x(i) - 5 + si * 4} y={y(b[s.key])}
              width="3" height={Math.max(0, T + ih - y(b[s.key]))} rx="1" fill={s.color} opacity=".85" />
          )))
          : active.map(s => {
            const d = smoothPath(buckets.map((b, i) => [x(i), y(b[s.key])]));
            return (
              <g key={s.key}>
                {s.key === "Low" && <path d={`${d} L${x(buckets.length - 1)},${T + ih} L${x(0)},${T + ih} Z`} fill={s.color} opacity=".1" />}
                <path d={d} fill="none" stroke={s.color} strokeWidth="1.8" />
              </g>
            );
          })}
        {hover != null && (
          <line x1={x(hover)} x2={x(hover)} y1={T} y2={T + ih} stroke="var(--text-3)" strokeWidth="1" strokeDasharray="3 3" />
        )}
      </svg>
      {hover != null && buckets[hover] && (
        <div className="trend-tip" style={{ left: `${f * 100}%`, transform: f > 0.6 ? "translateX(-108%)" : "translateX(8px)" }}>
          <div className="tt-time">{fmtClock(buckets[hover].t0)} – {fmtClock(buckets[hover].t1)}</div>
          {active.map(s => (
            <div className="tt-row" key={s.key}>
              <span className="tt-dot" style={{ background: s.color }} />
              {s.key}
              <span className="tt-val num">{buckets[hover][s.key]}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------- pile-size bars with threshold line ---------- */

export function SizeBars({ rows, n = 40, threshold = 0.25, scale = 0.5 }) {
  const last = rows.slice(-n);
  return (
    <div className="sizebars" aria-hidden="true">
      <div className="sizebars-bars">
        {last.map(d => (
          <i key={d.id} title={`${Math.round(d.area * 100)}% of frame`}
            style={{ height: Math.min(100, (d.area / scale) * 100) + "%", background: d.area > threshold ? "var(--hi)" : "var(--lo)" }} />
        ))}
      </div>
      <div className="sizebars-line" style={{ bottom: (threshold / scale) * 100 + "%" }}>
        <span>{Math.round(threshold * 100)}%</span>
      </div>
    </div>
  );
}

/* ---------- segmented class bar ---------- */

export function SegmentedBar({ parts }) {
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  return (
    <div className="segbar" aria-hidden="true">
      {parts.filter(p => p.value > 0).map(p => (
        <i key={p.key} style={{ width: (p.value / total) * 100 + "%", background: p.color }} />
      ))}
    </div>
  );
}
