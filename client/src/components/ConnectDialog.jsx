import { useEffect, useRef, useState } from "react";
import { useModalDialog } from "../lib/useModalDialog";
import { IconX, IconPower } from "./icons";
import { toWsBase } from "../lib/url";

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

export default function ConnectDialog({ initial, initialToken, initialProtocol = "relay", onConnect, onClose }) {
  const [value, setValue] = useState(initial);
  const [token, setToken] = useState(initialToken || "");
  const [protocol, setProtocol] = useState(PROTOCOLS[initialProtocol] ? initialProtocol : "relay");
  const [error, setError] = useState("");
  const ref = useModalDialog(onClose);
  const inputRef = useRef(null);
  useEffect(() => { inputRef.current?.focus(); }, []);
  const fox = protocol === "foxglove";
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
    onConnect(value, token, protocol);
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
        <div className="dlg-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn pri">Save &amp; connect</button>
        </div>
      </form>
    </dialog>
  );
}
