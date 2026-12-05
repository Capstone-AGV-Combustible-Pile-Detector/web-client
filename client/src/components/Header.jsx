import { useEffect, useState } from "react";
import { NavLink } from "react-router";
import { useDashboard } from "../lib/DashboardContext.jsx";
import { IconSun, IconMoon, LogoMark } from "./icons";

const NAV = [
  { to: "/", label: "Dashboard", end: true },
  { to: "/live", label: "Live" },
  { to: "/map", label: "Map" },
  { to: "/log", label: "Log" },
  { to: "/gallery", label: "Gallery" },
  { to: "/topics", label: "Topics" },
];

export default function Header() {
  const { base, protocol, status, setConnectOpen } = useDashboard();
  const [dark, setDark] = useState(() => {
    try { return localStorage.getItem("pileTheme") === "dark"; } catch { return false; }
  });

  useEffect(() => {
    const root = document.documentElement;
    if (dark) root.setAttribute("data-theme", "dark");
    else root.removeAttribute("data-theme");
    try {
      if (dark) localStorage.setItem("pileTheme", "dark");
      else localStorage.removeItem("pileTheme");
    } catch {}
  }, [dark]);

  let workspace = "No robot";
  if (base) {
    try { workspace = new URL(base).hostname || base; } catch { workspace = base; }
  }

  const mode =
    status === "live" ? "Live"
    : status === "connecting" ? "Connecting…"
    : status === "error" ? "Error"
    : "Offline";
  const tag = status !== "offline" ? " · " + (base || "") + (protocol === "foxglove" ? " · foxglove" : "") : "";
  const hint =
    status === "error"
      ? protocol === "foxglove"
        ? "Can't reach the foxglove bridge. Check the Pi is on, ros2_foxglove_bridge is running (port 8765), and the tunnel is up."
        : "Can't reach the relay. Check the relay is running and the address/token are correct."
      : status === "connecting"
        ? "Connecting to the robot…"
        : status === "live"
          ? "Connected — click to change the connection"
          : "Not connected — click to connect a robot";

  return (
    <header className="topbar">
      <div className="brand">
        <span className="logo" aria-hidden="true"><LogoMark /></span>
        <span className="brand-name">Pile Watch</span>
      </div>
      <div className="workspace" title={base || "No robot connected"}>{workspace}</div>
      <nav className="tabs" aria-label="Views">
        {NAV.map(n => (
          <NavLink
            key={n.to}
            to={n.to}
            end={n.end}
            className={({ isActive }) => "tab" + (isActive ? " active" : "")}
          >
            {n.label}
          </NavLink>
        ))}
      </nav>
      <div className="topbar-right">
        <button
          id="theme"
          className="btn ghost icon"
          title={dark ? "Switch to light theme" : "Switch to dark theme"}
          onClick={() => setDark(d => !d)}
        >
          {dark ? <IconSun /> : <IconMoon />}
        </button>
        <button
          id="cfg"
          className="btn status-btn"
          aria-label={"Connection status: " + mode + ". Click to open connection settings."}
          onClick={() => setConnectOpen(true)}
        >
          <i id="dot" className={"dot" + (status === "live" ? " on" : status === "error" ? " err" : "")}></i>
          <span id="mode" title={hint}>{mode}<span className="status-tag">{tag}</span></span>
        </button>
      </div>
    </header>
  );
}
