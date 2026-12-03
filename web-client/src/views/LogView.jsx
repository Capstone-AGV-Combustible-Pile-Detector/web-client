import { useDashboard } from "../lib/DashboardContext.jsx";
import DetectionTable from "../components/DetectionTable";

/* Log: the full detection table — risk pills, search, sortable columns,
   checkbox selection (CSV exports the selection, or all), pagination,
   print. The sub-bar time range applies to this view too. */
export default function LogView() {
  const { rows } = useDashboard();
  return (
    <section className="card table-card">
      <div className="card-title">
        <h2>Detection log</h2>
        <span className="card-sub">click a row to see its snapshot · CSV exports the selection</span>
      </div>
      <DetectionTable rows={rows} log />
    </section>
  );
}
