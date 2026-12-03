import { useDashboard } from "../lib/DashboardContext.jsx";
import { SizeBars } from "./charts";

/* "Pile size": average frame share as the big number, one slim bar per
   recent detection, with a dashed line at the 25% big-pile threshold
   (the bonus used by risk scoring). */
export default function SizeCard() {
  const { rows } = useDashboard();
  const avg = rows.length ? rows.reduce((a, d) => a + d.area, 0) / rows.length : 0;
  const max = rows.length ? Math.max(...rows.map(d => d.area)) : 0;

  return (
    <section className="card">
      <div className="card-title">
        <h2>Pile size</h2>
        <span className="card-sub">share of frame · dashed = 25% big-pile threshold</span>
      </div>
      <div className="size-head">
        <div>
          <span className="label">Avg area</span>
          <div className="kpi-value num">{Math.round(avg * 100)}<small>% of frame</small></div>
        </div>
        <div>
          <span className="label">Largest</span>
          <div className="kpi-value num">{Math.round(max * 100)}<small>%</small></div>
        </div>
      </div>
      <SizeBars rows={rows} />
    </section>
  );
}
