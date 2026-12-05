import CameraCard from "../components/CameraCard";
import KpiCard from "../components/KpiCard";
import TrendCard from "../components/TrendCard";
import SizeCard from "../components/SizeCard";
import ClassesCard from "../components/ClassesCard";
import RecentCard from "../components/RecentCard";

/* Dashboard: full-width live-camera strip (pi-webrtc) on top, then the
   45/55 bento. Left — KPIs, trend, pile size.
   Right — recent detections (risk stats + 8-row table) and classes. */
export default function Overview() {
  return (
    <>
      <CameraCard />
      <div className="bento">
        <div className="bcol">
          <KpiCard />
          <TrendCard />
          <SizeCard />
        </div>
        <div className="bcol">
          <RecentCard />
          <ClassesCard />
        </div>
      </div>
    </>
  );
}
