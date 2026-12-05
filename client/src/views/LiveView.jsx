import { useEffect, useRef } from "react";
import { useDashboard } from "../lib/DashboardContext.jsx";
import { IconVideo } from "../components/icons";

/* Live view: the pi-webrtc feed at full size (16:9, letterboxed when
   the feed's aspect differs). The <video> is fed from the same shared
   MediaStream as the Dashboard strip, so both can show it at once.
   The player controls let the user pause and unmute the Pi's audio
   (recvonly — the browser never sends its own microphone). */
export default function LiveView() {
  const { camera, camStatus, cameraStream } = useDashboard();
  const videoRef = useRef(null);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.srcObject !== cameraStream) v.srcObject = cameraStream;
  }, [cameraStream]);

  const mode =
    camStatus === "live" ? "Live"
    : camStatus === "connecting" ? "Connecting…"
    : camStatus === "error" ? "Error"
    : "Offline";

  let ph;
  if (!camera.enabled) ph = "Live camera is off — enable it in the connection settings (top-right).";
  else if (camStatus === "connecting") ph = "Connecting to the camera…";
  else if (camStatus === "error") ph = "Camera unreachable — retrying (backoff 1s → 30s).";
  else if (!cameraStream) ph = "Waiting for the first frame…";

  // Any configured credential source means the media can use TURN:
  // the camera endpoint (mode 1), browser-minted keys (mode 2) or the
  // static .env values (mode 3).
  const turnOn = !!(import.meta.env.VITE_CAMERA_ENDPOINT
    || import.meta.env.VITE_TURN_KEY_ID
    || import.meta.env.VITE_TURN_URL);

  return (
    <section className="card">
      <div className="card-title">
        <h2><IconVideo s={16} /> Live camera</h2>
        <span className="card-sub">
          {camera.enabled ? camera.host + (camera.port ? ":" + camera.port : "") + " · " + mode : "pi-webrtc"}
        </span>
      </div>
      <div className="cam-viewport cam-big">
        <video ref={videoRef} autoPlay muted playsInline controls />
        {ph && <div className="cam-ph"><p>{ph}</p></div>}
      </div>
      <div className="cam-foot">
        <i className={"dot" + (camStatus === "live" ? " on" : camStatus === "error" ? " err" : "")}></i>
        <span>
          {camera.enabled
            ? "pi-webrtc WebRTC · video + audio (recvonly) · media is P2P (TURN " + (turnOn ? "on" : "off") + ")"
            : "Enable the camera in the connection settings (top-right)."}
        </span>
      </div>
    </section>
  );
}
