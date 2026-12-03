import { useDashboard, RANGES, RANGE_LABELS } from "../lib/DashboardContext.jsx";
import { ago } from "../lib/fmt";

/* Thin bar under the top bar: time-range filter (left) and
   "last update" (right). Connection status lives in the top bar. */
export default function SubBar() {
  const { range, setRange, lastUpdated } = useDashboard();

  return (
    <div className="subbar">
      <div className="subbar-left">
        <select
          className="field"
          aria-label="Time range"
          value={range}
          onChange={e => setRange(e.target.value)}
        >
          {Object.keys(RANGES).map(k => (
            <option key={k} value={k}>{RANGE_LABELS[k]}</option>
          ))}
        </select>
      </div>
      <span className="updated">Last update: {lastUpdated ? ago(lastUpdated.toISOString()) : "—"}</span>
    </div>
  );
}
