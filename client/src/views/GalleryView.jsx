import { classColor, classLabel } from "../lib/classes";
import { fmt } from "../lib/fmt";
import { useDashboard } from "../lib/DashboardContext.jsx";
import Snapshot from "../components/Snapshot";

/* Gallery: one snapshot per detection, newest first. */
export default function GalleryView() {
  const { rows, base, setOpenId } = useDashboard();
  const items = rows.slice().reverse();
  return (
    <section className="card">
      <div className="card-title">
        <h2>Gallery</h2>
        <span className="card-sub num">{items.length} snapshots, newest first</span>
      </div>
      <div className="thumbs">
        {items.length === 0 && <div className="empty">No snapshots in this range.</div>}
        {items.map(d => (
          <button key={d.id} className="thumb" onClick={() => setOpenId(d.id)} aria-label={"Open snapshot " + d.id}>
            <Snapshot d={d} base={base} />
            <span className="thumb-foot">
              <span className="chip">
                <span className="c-dot" style={{ "--c": classColor(d.cls) }}></span>
                {classLabel(d.cls)}
              </span>
              <span className={"rbadge " + d.risk}>{d.risk}</span>
              <span className="num" style={{ color: "var(--text-3)" }}>{fmt(d.time)}</span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
