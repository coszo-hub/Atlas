import { useEffect, useMemo, useState } from "react";
import { series, variables } from "../../api/gateway.js";
import { fmtUtc, safeHref } from "../../data/format.js";
import Chart from "./Chart.jsx";
import Failure from "./Failure.jsx";
import { defaultMeasurement } from "./measurement.js";
import { checkCustom, preset } from "./ranges.js";
import { useLive } from "./useLive.js";

const RANGE_WORDS = { "24h": "24 hours", "7d": "7 days", "30d": "30 days" };

export default function SeriesView({ refdes, onFeed }) {
  const vars = useLive(`vars:${refdes}`, o => variables(refdes, o));
  const [varName, setVar] = useState(null), [range, setRange] = useState("24h"), [custom, setCustom] = useState(null);
  const [draft, setDraft] = useState({ from: "", to: "" }), [draftErr, setDraftErr] = useState(null);
  const listed = vars.data?.variables ?? [];
  useEffect(() => { if (vars.data?.coverage?.end) onFeed?.(vars.data); }, [vars.data, onFeed]);
  const chosen = varName ?? defaultMeasurement(refdes, listed.map(v => v.name));
  // A preset is fixed when chosen (so re-renders do not refetch as the clock ticks) and ends then: the last 24 hours,
  // 7 or 30 days. A sensor that has stopped shows an empty range and its newest reading.
  const presetWin = useMemo(() => (range === "custom" ? null : preset(range, new Date())), [range]);
  const win = range === "custom" ? custom : presetWin;
  const key = chosen && win ? `series:${refdes}:${chosen}:${win.start}:${win.end}` : null;
  const data = useLive(key, o => series(refdes, { var: chosen, start: win.start, end: win.end }, o));

  if (vars.state === "loading") return <p className="muted">Loading variables…</p>;
  if (vars.state === "error") return <Failure error={vars.error} retry={vars.retry} />;
  const list = vars.data?.variables ?? [];
  if (!list.length) return <p className="muted">This dataset lists no plottable measurements.</p>;
  const meta = list.find(v => v.name === chosen);
  const apply = () => {
    const r = checkCustom(draft.from, draft.to);   // checked here, before any request
    if (r.ok) { setCustom(r); setDraftErr(null); } else setDraftErr(r.message);
  };
  return (
    <div className="series">
      <div className="series-bar">
        <select aria-label="Measurement" value={chosen} onChange={e => setVar(e.target.value)}>
          {list.map(v => <option key={v.name} value={v.name}>{v.longName ?? v.name}{v.units ? ` (${v.units})` : ""}</option>)}
        </select>
        <div className="seg" role="group" aria-label="Time range">
          {["24h", "7d", "30d"].map(k => <button key={k} aria-pressed={range === k} onClick={() => setRange(k)}>{k}</button>)}
          <button aria-pressed={range === "custom"} onClick={() => setRange("custom")}>Custom</button>
        </div>
      </div>
      {range === "custom" && (
        <div className="custom-range">
          <label>From <input type="datetime-local" aria-label="From" value={draft.from} onChange={e => setDraft({ ...draft, from: e.target.value })} /></label>
          <label>To <input type="datetime-local" aria-label="To" value={draft.to} onChange={e => setDraft({ ...draft, to: e.target.value })} /></label>
          <button onClick={apply}>Apply</button>
          <span className="muted">Times in UTC.</span>
          {draftErr && <p className="degraded">{draftErr}</p>}
        </div>
      )}
      {data.state === "loading" && <p className="muted">Loading readings…</p>}
      {data.state === "error" && <Failure error={data.error} retry={data.retry} />}
      {data.state === "ok" && (data.data.points.length
        ? (<><Chart points={data.data.points} unit={data.data.units} label={meta?.longName ?? chosen} />
            <p className="chart-foot mono">{data.data.rawCount.toLocaleString("en-US")} readings{data.data.every > 1 ? ` (1 in ${data.data.every.toLocaleString("en-US")})` : ""}{data.data.rawCount > data.data.points.length ? `, shown as ${data.data.points.length.toLocaleString("en-US")}` : ""} · drag to zoom, double-click to reset · <a href={safeHref(data.data.downloadUrl)} target="_blank" rel="noreferrer">{data.data.source ? `${data.data.source} files (netCDF) ↗` : "Download this range (CSV)"}</a></p></>)
        : <p className="series-empty">No readings {range === "custom" ? "in this range" : `in the last ${RANGE_WORDS[range]}`}.
            {data.data.latest ? ` The newest ${meta?.longName ?? chosen} reading is from ${fmtUtc(data.data.latest)}.`
              : vars.data?.coverage?.end ? ` The data run to ${fmtUtc(vars.data.coverage.end)}.` : ""}</p>)}
    </div>
  );
}
