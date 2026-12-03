import { useMemo } from "react";
import { useDashboard } from "../lib/DashboardContext.jsx";
import { CLS, classLabel } from "../lib/classes.js";
import { SegmentedBar } from "./charts";

/* "Classes": segmented bar + per-class list (dot, name, count, share). */
export default function ClassesCard() {
  const { rows } = useDashboard();
  const counts = useMemo(() => {
    const c = {};
    for (const d of rows) c[d.cls] = (c[d.cls] || 0) + 1;
    return c;
  }, [rows]);
  const total = rows.length;
  const parts = Object.keys(CLS).map(k => ({ key: k, value: counts[k] || 0, color: CLS[k].color }));

  return (
    <section className="card">
      <div className="card-title">
        <h2>Classes</h2>
        <span className="card-sub num">{total} detections</span>
      </div>
      <SegmentedBar parts={parts} />
      <div className="class-list">
        {parts.map(p => (
          <div className="class-row" key={p.key}>
            <span className="chip">
              <span className="c-dot" style={{ "--c": p.color }}></span>
              {classLabel(p.key)}
            </span>
            <b className="num">{p.value}</b>
            <span className="pct num">{total ? Math.round((p.value / total) * 100) : 0}%</span>
          </div>
        ))}
      </div>
    </section>
  );
}
