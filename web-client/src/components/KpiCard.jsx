import { useDashboard } from "../lib/DashboardContext.jsx";
import { bucketize, Sparkline, GradientMeter, RiskBars } from "./charts";

/* "Piles" KPI card: three KPIs in one row — total detected (with delta
   vs. previous period and a sparkline), average confidence (gradient
   meter), and high-risk share (one slim bar per recent detection).
   More piles = worse, so the delta badge is red when it goes up. */
export default function KpiCard() {
  const { rows, prevRows } = useDashboard();
  const total = rows.length;
  const delta = total - prevRows.length;
  const deltaCls = delta > 0 ? "bad" : delta < 0 ? "good" : "";
  const avgConf = total ? rows.reduce((a, d) => a + d.conf, 0) / total : 0;
  const hi = rows.filter(d => d.risk === "High").length;
  const hiPct = total ? Math.round((hi / total) * 100) : 0;
  const spark = bucketize(rows, 24).map(b => b.total);

  return (
    <section className="card">
      <div className="card-title">
        <h2>Piles</h2>
        <span className="card-sub">detections in range</span>
      </div>
      <div className="kpis">
        <div className="kpi">
          <span className="label">Detected</span>
          <div className="kpi-value num">
            {total}
            {prevRows.length > 0 && delta !== 0 && (
              <span className={"delta " + deltaCls}>
                {delta > 0 ? "↑" : "↓"} {Math.abs(delta)}
              </span>
            )}
          </div>
          <Sparkline values={spark.length ? spark : [0]} />
        </div>
        <div className="kpi">
          <span className="label">Avg confidence</span>
          <div className="kpi-value num">{Math.round(avgConf * 100)}<small>%</small></div>
          <GradientMeter pct={avgConf * 100} />
        </div>
        <div className="kpi">
          <span className="label">High risk</span>
          <div className="kpi-value num">{hiPct}<small>%</small></div>
          <RiskBars rows={rows} />
        </div>
      </div>
    </section>
  );
}
