import { classLabel } from "../lib/classes";
import { fmt } from "../lib/fmt";
import { useModalDialog } from "../lib/useModalDialog";
import { IconX } from "./icons";
import Snapshot from "./Snapshot";

export default function SnapshotDialog({ d, base, onClose }) {
  const ref = useModalDialog(onClose);
  return (
    <dialog ref={ref} id="dlg">
      <div className="dlg-head">
        <h2>
          Detection {d.id}
          <span className={"rbadge " + d.risk}>{d.risk} risk</span>
        </h2>
        <button id="dclose" className="btn ghost icon" aria-label="Close" onClick={onClose}><IconX /></button>
      </div>
      <div className="dlg-img"><Snapshot d={d} base={base} /></div>
      <div className="dlg-info">
        {classLabel(d.cls)} · {fmt(d.time)} · confidence {Math.round(d.conf * 100)}% · frame area {Math.round(d.area * 100)}% · position {d.x}, {d.y}
        {d.temp ? ` · ${d.temp}°C nearby` : ""}
      </div>
    </dialog>
  );
}
