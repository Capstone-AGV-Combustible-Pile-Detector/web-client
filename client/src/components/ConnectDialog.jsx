import { useEffect, useRef, useState } from "react";
import { useModalDialog } from "../lib/useModalDialog";
import { IconX, IconPower, IconVideo } from "./icons";
import { toWsBase } from "../lib/url";
import { DEFAULT_CAMERA } from "../lib/DashboardContext.jsx";

const PROTOCOLS = {
  relay: "Pile Watch relay",
  foxglove: "Foxglove bridge (ROS 2)",
};

/* Empty address = stay offline (all values 0), always allowed. A non-empty one
   must parse as a WebSocket base URL, otherwise the socket would retry forever
   behind the scenes and the user would be stuck on "Offline" with no
   explanation.
   Note: the URL parser silently percent-encodes spaces in ws:// hosts, so
   we reject any whitespace up front. */
const validAddress = v => {
  const b = (v || "").trim();
  if (!b) return true;
  if (/\s/.test(b)) return false;
  try {
    const u = new URL(toWsBase(b));
    return !!u.host;
  } catch {
    return false;
  }
};

export default function ConnectDialog({
  initial, initialToken, initialProtocol = "relay",
  initialCamera, onConnect, onClose,
}) {
  const [value, setValue] = useState(initial);
  const [token, setToken] = useState(initialToken || "");
  const [protocol, setProtocol] = useState(PROTOCOLS[initialProtocol] ? initialProtocol : "relay");
  const [cam, setCam] = useState(() =>
    initialCamera ? { ...DEFAULT_CAMERA, ...initialCamera } : { ...DEFAULT_CAMERA }
  );
  const [error, setError] = useState("");
  const ref = useModalDialog(onClose);
  const inputRef = useRef(null);
  useEffect(() => { inputRef.current?.focus(); }, []);
  const fox = protocol === "foxglove";
  const setCamField = k => e => setCam(c => ({ ...c, [k]: e.target.value }));
  const submit = e => {
    e.preventDefault();
    if (!validAddress(value)) {
      setError(
        "That address doesn't look right. Use " +
        (fox ? "ws://<host>:8765 or a tunnel host" : "https://<host> or ws://<host>:<port>") +
        " — or leave it empty to stay offline."
      );
      return;
    }
    if (cam.enabled) {
      const h = (cam.host || "").trim();
      const u = (cam.uid || "").trim();
      if (!h || /\s/.test(h)) {
        setError("Camera: that host doesn't look right (e.g. whep.afrizallea.dev).");
        return;
      }
      if (!u) {
        setError("Camera: the device UID is required (the Pi's pi_webrtc --uid).");
        return;
      }
    }
    onConnect(value, token, protocol, cam);
  };
  return (
    <dialog ref={ref} id="dlg">
      <div className="dlg-head">
        <h2><IconPower s={15} /> Connect robot</h2>
        <button className="btn ghost icon" aria-label="Close" onClick={onClose}><IconX /></button>
      </div>
      <form onSubmit={submit}>
        <label className="field">
          <span>Source</span>
          <select className="field" value={protocol} onChange={e => setProtocol(e.target.value)}>
            {Object.entries(PROTOCOLS).map(([k, label]) => (
              <option key={k} value={k}>{label}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>
            Robot address{" "}
            <span className="field-hint">
              {fox
                ? "(the ros2_foxglove_bridge — ws://<pi>:8765, or a tunnel host like rpi-foxglove.example.com; leave empty to stay offline)"
                : "(e.g. https://pile.example.com — leave empty to stay offline)"}
            </span>
          </span>
          <input
            ref={inputRef}
            value={value}
            onChange={e => { setValue(e.target.value); if (error) setError(""); }}
            placeholder={fox ? "ws://…" : "https://…"}
            aria-invalid={!!error}
          />
          {error && <span className="field-err">{error}</span>}
        </label>
        {!fox && (
          <label className="field">
            <span>Access token <span className="field-hint">(must match the relay's RELAY_TOKEN; optional if auth is off)</span></span>
            <input value={token} onChange={e => setToken(e.target.value)} autoComplete="off" />
          </label>
        )}

        {/* Camera (pi-webrtc): an independent second connection — the live
            feed runs alongside the data source above. Credentials are
            minted automatically per session (Cloudflare Realtime TURN),
            so the switch is all the viewer normally needs; the MQTT
            signaling details live in the collapsed advanced section. */}
        <div className="cam-sec">
          <div className="cam-sec-head">
            <span className="label"><IconVideo s={14} /> Camera (pi-webrtc)</span>
            <button
              type="button"
              className={"switch" + (cam.enabled ? " on" : "")}
              aria-pressed={cam.enabled}
              onClick={() => { setCam(c => ({ ...c, enabled: !c.enabled })); if (error) setError(""); }}
            >
              <i></i> Live camera
            </button>
          </div>
          {cam.enabled && (
            <>
              <p className="cam-note">
                TURN credentials are minted automatically per session and the
                Pi's camera is (re)started for you — nothing to configure.
              </p>
              <details className="cam-adv">
                <summary>Advanced (MQTT signaling)</summary>
                <div className="duo">
                  <label className="field">
                    <span>Device UID <span className="field-hint">(the Pi's pi_webrtc --uid — required)</span></span>
                    <input value={cam.uid} onChange={setCamField("uid")} placeholder="e.g. 8f3a…" aria-invalid={!!error} />
                  </label>
                  <label className="field">
                    <span>MQTT host <span className="field-hint">(the tunnel host, e.g. whep.afrizallea.dev)</span></span>
                    <input value={cam.host} onChange={setCamField("host")} placeholder="whep.afrizallea.dev" aria-invalid={!!error} />
                  </label>
                </div>
                <div className="duo">
                  <label className="field">
                    <span>MQTT path <span className="field-hint">(the broker's WebSocket path)</span></span>
                    <input value={cam.path} onChange={setCamField("path")} placeholder="/cam" />
                  </label>
                  <label className="field">
                    <span>MQTT port <span className="field-hint">(443 through a tunnel; 8884 direct)</span></span>
                    <input value={cam.port} onChange={setCamField("port")} placeholder="443" inputMode="numeric" />
                  </label>
                </div>
                <div className="duo">
                  <label className="field">
                    <span>MQTT username <span className="field-hint">(optional — only if the broker requires auth)</span></span>
                    <input value={cam.user} onChange={setCamField("user")} autoComplete="off" />
                  </label>
                  <label className="field">
                    <span>MQTT password <span className="field-hint">(optional)</span></span>
                    <input value={cam.pass} onChange={setCamField("pass")} type="password" autoComplete="off" />
                  </label>
                </div>
              </details>
            </>
          )}
        </div>

        <div className="dlg-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn pri">Save &amp; connect</button>
        </div>
      </form>
    </dialog>
  );
}
