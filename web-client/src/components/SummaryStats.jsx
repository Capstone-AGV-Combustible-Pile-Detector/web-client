import { useDashboard } from "../lib/DashboardContext.jsx";

/* Three risk counts with thick progress bars (High / Medium / Low). */
export default function SummaryStats() {
  const { rows } = useDashboard();
  const total = rows.length;
  const counts = { High: 0, Medium: 0, Low: 0 };
  for (const d of rows) counts[d.risk]++;
  const defs = [
    { key: "High", color: "var(--hi)" },
    { key: "Medium", color: "var(--med)" },
    { key: "Low", color: "var(--lo)" },
  ];

  return (
    <div className="stats">
      {defs.map(s => (
        <div className="stat" key={s.key}>
          <span className="label">{s.key} risk</span>
          <div className="v num">
            {counts[s.key]}
            <small>{total ? Math.round((counts[s.key] / total) * 100) : 0}% of range</small>
          </div>
          <div className="bar">
            <i style={{ width: (total ? (counts[s.key] / total) * 100 : 0) + "%", background: s.color }}></i>
          </div>
        </div>
      ))}
    </div>
  );
}
