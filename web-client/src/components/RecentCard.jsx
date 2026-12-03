import { Link } from "react-router";
import { useDashboard } from "../lib/DashboardContext.jsx";
import SummaryStats from "./SummaryStats";
import DetectionTable from "./DetectionTable";

/* Right-column card: risk summary bars + the 8 most recent detections
   (compact table), with "View all" to the Log view. */
export default function RecentCard() {
  const { rows } = useDashboard();
  return (
    <section className="card table-card">
      <div className="card-title">
        <h2>Recent detections</h2>
        <Link className="link" to="/log">View all</Link>
      </div>
      <SummaryStats />
      <DetectionTable rows={rows} compact />
    </section>
  );
}
