import { HashRouter, Routes, Route } from "react-router";
import { DashboardProvider } from "./lib/DashboardContext.jsx";
import AppShell from "./components/AppShell";
import Overview from "./views/Overview";
import LiveView from "./views/LiveView";
import MapView from "./views/MapView";
import LogView from "./views/LogView";
import GalleryView from "./views/GalleryView";
import TopicsView from "./views/TopicsView";

/* Hash routing on purpose: the Pi serves plain static files, so
   /#/map works without any server-side rewrite rules. */
export default function App() {
  return (
    <DashboardProvider>
      <HashRouter>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/" element={<Overview />} />
            <Route path="/live" element={<LiveView />} />
            <Route path="/map" element={<MapView />} />
            <Route path="/log" element={<LogView />} />
            <Route path="/gallery" element={<GalleryView />} />
            <Route path="/topics" element={<TopicsView />} />
            <Route path="*" element={<Overview />} />
          </Route>
        </Routes>
      </HashRouter>
    </DashboardProvider>
  );
}
