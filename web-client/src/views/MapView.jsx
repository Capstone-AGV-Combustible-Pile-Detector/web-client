import { CLS, classColor, classLabel } from "../lib/classes";
import { useDashboard } from "../lib/DashboardContext.jsx";

const W = 900, H = 360, P = 40;

/* Map: detections plotted by position (metres from the start point),
   dot size = frame share, high-risk dots get a red outline. The robot's
   current pose (from /tf) is drawn as a heading arrow. */
export default function MapView() {
  const { rows, pose, setOpenId } = useDashboard();
  const maxX = Math.max(12, ...rows.map(d => d.x), pose ? pose.x : 0);
  const maxY = Math.max(5, ...rows.map(d => d.y), pose ? pose.y : 0);
  const px = x => P + (x / maxX) * (W - 2 * P);
  const py = y => P + (y / maxY) * (H - 2 * P);
  return (
    <section className="card">
      <div className="card-title">
        <h2>Map</h2>
        <span className="card-sub">metres from the start point · dot size = frame share</span>
      </div>
      <svg id="map" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Map of detections">
        {[0, 1, 2, 3, 4].map(i => {
          const gx = P + (W - 2 * P) * i / 4, gy = P + (H - 2 * P) * i / 4;
          return (
            <g key={i}>
              <line x1={gx} y1={P} x2={gx} y2={H - P} stroke="var(--border)" />
              <line x1={P} y1={gy} x2={W - P} y2={gy} stroke="var(--border)" />
              <text x={gx} y={H - P + 20} textAnchor="middle">{(maxX * i / 4).toFixed(0)}</text>
              <text x={P - 10} y={gy + 4} textAnchor="end">{(maxY * i / 4).toFixed(0)}</text>
            </g>
          );
        })}
        {rows.map(d => {
          const cx = px(d.x), cy = py(d.y);
          const r = 5 + d.area * 24, c = classColor(d.cls);
          return (
            <circle
              key={d.id}
              cx={cx} cy={cy} r={r}
              fill={c} fillOpacity=".4"
              stroke={d.risk === "High" ? "var(--hi)" : c}
              strokeWidth={d.risk === "High" ? 3 : 1}
              style={{ cursor: "pointer" }}
              onClick={() => setOpenId(d.id)}
            >
              <title>{classLabel(d.cls) + ", " + d.risk + " risk"}</title>
            </circle>
          );
        })}
        {pose && (
          <g transform={`translate(${px(pose.x)}, ${py(pose.y)}) rotate(${(-pose.theta * 180) / Math.PI})`}>
            <path d="M 10 0 L -7 7 L -3 0 L -7 -7 Z" fill="var(--text)" opacity=".85" />
            <title>Robot ({pose.frame}): {pose.x.toFixed(2)}, {pose.y.toFixed(2)} m</title>
          </g>
        )}
      </svg>
      <div className="map-legend">
        {Object.keys(CLS).map(k => (
          <span key={k}><i className="sw" style={{ background: CLS[k].color }}></i>{CLS[k].label}</span>
        ))}
        <span><i className="sw" style={{ background: "var(--hi)" }}></i>high-risk outline</span>
        <span><i className="sw" style={{ background: "var(--text)" }}></i>robot</span>
      </div>
    </section>
  );
}
