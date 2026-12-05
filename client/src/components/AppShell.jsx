import { Outlet } from "react-router";
import { useDashboard } from "../lib/DashboardContext.jsx";
import Header from "./Header";
import SubBar from "./SubBar";
import SnapshotDialog from "./SnapshotDialog";
import ConnectDialog from "./ConnectDialog";

/* .shell (topbar + subbar) → .page (gray) → .panel (white rounded container)
   → the routed view's bento grid. */
export default function AppShell() {
  const { openDetection, connectOpen, base, token, protocol, camera, connect, setConnectOpen, setOpenId } = useDashboard();
  return (
    <div className="shell">
      <Header />
      <SubBar />
      <main className="page">
        <div className="panel"><Outlet /></div>
      </main>
      {openDetection && (
        <SnapshotDialog d={openDetection} base={base} onClose={() => setOpenId(null)} />
      )}
      {connectOpen && (
        <ConnectDialog
          initial={base}
          initialToken={token}
          initialProtocol={protocol}
          initialCamera={camera}
          onConnect={connect}
          onClose={() => setConnectOpen(false)}
        />
      )}
    </div>
  );
}
