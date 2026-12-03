import { useEffect, useMemo, useRef, useState } from "react";
import { useDashboard } from "../lib/DashboardContext.jsx";
import { fmt } from "../lib/fmt";
import { classColor, classLabel } from "../lib/classes.js";
import { IconSearch, IconChevronL, IconChevronR, IconSort, IconDownload, IconPrinter } from "./icons";

const RISK = ["All", "High", "Medium", "Low"];
const PAGES = [10, 25, 50];

/* Reusable detection table: pill filter, search ("/" or Ctrl/⌘+K),
   sortable time/conf/area, row selection (CSV exports the selection,
   or all when nothing is checked), kebab/row action opens the snapshot,
   ~44px rows with dividers only, and a "show by 10/25/50" pager.
   `compact` = the 8-row variant used in the dashboard's right column. */
export default function DetectionTable({ rows, compact = false, log = false }) {
  const { setOpenId } = useDashboard();
  const [risk, setRisk] = useState("All");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState({ key: "time", dir: -1 });
  const [page, setPage] = useState(0);
  const [per, setPer] = useState(10);
  const [selected, setSelected] = useState(() => new Set());
  const searchRef = useRef(null);

  useEffect(() => { setPage(0); }, [risk, q]);

  useEffect(() => {
    if (compact) return;
    const onKey = e => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (typing) return;
      if (e.key === "/" || ((e.key === "k" || e.key === "K") && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [compact]);

  const filtered = useMemo(() => {
    let out = rows;
    if (risk !== "All") out = out.filter(d => d.risk === risk);
    if (q) {
      const s = q.toLowerCase();
      out = out.filter(d => classLabel(d.cls).toLowerCase().includes(s) || String(d.id).includes(s));
    }
    return out.slice().sort((a, b) => {
      const va = sort.key === "time" ? Date.parse(a.time) : a[sort.key];
      const vb = sort.key === "time" ? Date.parse(b.time) : b[sort.key];
      return (va - vb) * sort.dir;
    });
  }, [rows, risk, q, sort]);

  const maxPage = Math.max(0, Math.ceil(filtered.length / per) - 1);
  const cur = Math.min(page, maxPage);
  const pageRows = filtered.slice(cur * per, cur * per + per);
  const visible = compact ? pageRows.slice(0, 8) : pageRows;

  const allIds = pageRows.map(d => d.id);
  const allSel = allIds.length > 0 && allIds.every(id => selected.has(id));
  const toggle = id => setSelected(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleAll = () => setSelected(s => {
    const n = new Set(s);
    if (allSel) allIds.forEach(id => n.delete(id)); else allIds.forEach(id => n.add(id));
    return n;
  });

  const onSort = key => setSort(s => s.key === key ? { key, dir: -s.dir } : { key, dir: key === "time" ? -1 : 1 });
  const SortBtn = ({ k, children }) => (
    <button className="th-sort" onClick={() => onSort(k)}>
      {children}
      {sort.key === k && <IconSort s={11} style={{ transform: sort.dir === 1 ? "scaleY(-1)" : undefined }} />}
    </button>
  );

  const downloadCsv = () => {
    const src = selected.size ? filtered.filter(d => selected.has(d.id)) : filtered;
    const lines = [["id", "time", "class", "conf", "area", "score", "risk", "x", "y"].join(",")];
    for (const d of src) lines.push([d.id, d.time, d.cls, d.conf, d.area, d.score, d.risk, d.x, d.y].join(","));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    a.download = "pile-detections.csv";
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="table-card">
      {!compact && (
        <div className="table-tools">
          <div className="pills">
            {RISK.map(r => (
              <button key={r} className={"pill" + (risk === r ? " on" : "")} onClick={() => setRisk(r)}>{r}</button>
            ))}
          </div>
          <div className="search">
            <span className="s-ic"><IconSearch s={13} /></span>
            <input
              ref={searchRef}
              type="search"
              placeholder="Search class or id…"
              value={q}
              onChange={e => setQ(e.target.value)}
            />
            <kbd>/</kbd>
          </div>
          <div className="pager-right">
            <button className="btn" title="Export CSV (selected rows, or all)" onClick={downloadCsv}>
              <IconDownload s={14} /> CSV
            </button>
            <button className="btn" title="Print" onClick={() => window.print()}>
              <IconPrinter s={14} /> Print
            </button>
          </div>
        </div>
      )}
      <div className={"tbl-wrap" + (compact ? " compact" : log ? " log" : "")}>
        <table>
          <thead>
            <tr>
              {!compact && <th className="ck"><input type="checkbox" aria-label="Select all" checked={allSel} onChange={toggleAll} /></th>}
              <th>#</th>
              <th><SortBtn k="time">Time</SortBtn></th>
              <th>Class</th>
              <th className="r"><SortBtn k="conf">Conf</SortBtn></th>
              <th className="r"><SortBtn k="area">Area</SortBtn></th>
              <th>Risk</th>
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 && (
              <tr><td colSpan={7}><div className="empty">No detections match.</div></td></tr>
            )}
            {visible.map(d => (
              <tr key={d.id} onClick={() => setOpenId(d.id)}>
                {!compact && (
                  <td className="ck" onClick={e => e.stopPropagation()}>
                    <input type="checkbox" aria-label={`Select ${d.id}`} checked={selected.has(d.id)} onChange={() => toggle(d.id)} />
                  </td>
                )}
                <td className="num">{d.id}</td>
                <td className="num">{fmt(d.time)}</td>
                <td>
                  <span className="chip">
                    <span className="c-dot" style={{ "--c": classColor(d.cls) }}></span>
                    {classLabel(d.cls)}
                  </span>
                </td>
                <td className="r num">{Math.round(d.conf * 100)}%</td>
                <td className="r num">{Math.round(d.area * 100)}%</td>
                <td><span className={"rbadge " + d.risk}>{d.risk}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!compact && (
        <div className="pager">
          <span className="num">{filtered.length ? `${cur * per + 1}–${Math.min(filtered.length, (cur + 1) * per)} of ${filtered.length}` : "0 results"}</span>
          <div className="pager-right">
            <select className="field" aria-label="Rows per page" value={per} onChange={e => { setPer(+e.target.value); setPage(0); }}>
              {PAGES.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
            <button className="btn icon" aria-label="Previous page" disabled={cur === 0} onClick={() => setPage(p => Math.max(0, p - 1))}><IconChevronL /></button>
            <span className="num">{cur + 1}/{maxPage + 1}</span>
            <button className="btn icon" aria-label="Next page" disabled={cur >= maxPage} onClick={() => setPage(p => Math.min(maxPage, p + 1))}><IconChevronR /></button>
          </div>
        </div>
      )}
    </div>
  );
}
