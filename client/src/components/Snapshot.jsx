import { classColor, classLabel } from "../lib/classes";

/* Snapshot: real image with boxes when available, otherwise a placeholder frame with the boxes.
   `image` is either a data: URL (live mode, sent over the WS) or a path
   relative to the robot base (legacy REST). */
export default function Snapshot({ d, base }) {
  const u = (base || "").replace(/\/$/, "");
  const src = d.image
    ? d.image.startsWith("data:") ? d.image : u + d.image
    : null;
  const boxes = d.boxes && d.boxes.length
    ? d.boxes
    : [{ cls: d.cls, conf: d.conf, x: 0.3, y: 0.3, w: 0.4, h: 0.4 }];
  return (
    <svg viewBox="0 0 640 480" role="img" aria-label={"Snapshot of detection " + d.id}>
      {src ? (
        <image href={src} width="640" height="480" preserveAspectRatio="xMidYMid slice" />
      ) : (
        <>
          <rect width="640" height="480" fill="var(--hover)" />
          <text x="320" y="248" textAnchor="middle" style={{ fontSize: "20px" }}>No image saved</text>
        </>
      )}
      {boxes.map((b, i) => {
        const c = classColor(b.cls);
        return (
          <g key={i}>
            <rect x={b.x * 640} y={b.y * 480} width={b.w * 640} height={b.h * 480} fill="none" stroke={c} strokeWidth="4" />
            <text x={b.x * 640 + 4} y={Math.max(16, b.y * 480 - 6)} style={{ fill: c, fontSize: "18px", fontWeight: 700 }}>
              {classLabel(b.cls)} {Math.round(b.conf * 100)}%
            </text>
          </g>
        );
      })}
    </svg>
  );
}
