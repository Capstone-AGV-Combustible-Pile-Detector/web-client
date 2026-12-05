import { useEffect, useRef } from "react";
import { useDashboard } from "../lib/DashboardContext.jsx";
import { IconVideo } from "./icons";

/* Full-width live-camera strip at the top of the Dashboard view.
   The <video> is fed from the shared MediaStream in the dashboard
   context, so the same stream also drives the Live view — one
   WebRTC connection, several video elements. The strip stays muted
   (autoplay policy); the Live view's player controls can unmute. */
export default function CameraCard() {
  const { camera, camStatus, cameraStream } = useDashboard();
  const videoRef = useRef(null);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.srcObject !== cameraStream) v.srcObject = cameraStream;
  }, [cameraStream]);

  const host = camera.enabled
    ? camera.host + (camera.port ? ":" + camera.port : "")
    : "pi-webrtc";

  let ph;
  if (!camera.enabled) ph = "Live camera is off — enable it in the connection settings (top-right).";
  else if (camStatus === "connecting") ph = "Connecting to the camera…";
  else if (camStatus === "error") ph = "Camera unreachable — retrying (backoff 1s → 30s).";
  else if (!cameraStream) ph = "Waiting for the first frame…";

  return (
    <section className="card cam-card">
      <div className="card-title">
        <h2><IconVideo s={16} /> Camera</h2>
        <span className="card-sub">{host}</span>
      </div>
      <div className="cam-viewport">
        <video ref={videoRef} autoPlay muted playsInline />
        {ph && <div className="cam-ph"><p>{ph}</p></div>}
      </div>
    </section>
  );
}
