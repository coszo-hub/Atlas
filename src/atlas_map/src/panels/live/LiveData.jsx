import { useState } from "react";
import { fmtUtc, safeHref } from "../../data/format.js";
import FileBrowser from "./FileBrowser.jsx";
import OsuPlots from "./OsuPlots.jsx";
import ScprSeries from "./ScprSeries.jsx";
import SeriesView from "./SeriesView.jsx";
import WaveformView from "./WaveformView.jsx";

// One primary view, in this order: ERDDAP series, else EarthScope waveform, else the SCPR's hourly CSV; then OSU's
// Axial plots and PI files (a link beside a plot, else the file browser). The RCA QA/QC plots are not shown (removed
// 2026-12-18); Get this data still links the QA/QC site.
export default function LiveData({ sensor }) {
  const by = k => sensor.access.find(a => a.kind === k);
  const erddap = by("erddap"), es = by("earthscope"), scpr = by("scpr_hourly"), osu = by("osu_axial"),
    pi = sensor.access.filter(a => a.kind === "pi_portal");
  // A sensor with a plot links to its PI portal files (the combined folder, which holds the others) rather than browsing
  // each folder: the SCPR's five routes listed only their year folders. One with nothing else keeps the browser; Get
  // this data lists every route.
  const piLink = (erddap || es || scpr) && pi.length ? (pi.find(r => /combined/i.test(r.label)) ?? pi[0]) : null;
  // ERDDAP's copy can stop while the instrument records on (the Oregon Offshore current meter's ends 1 Oct 2026, the
  // Shelf one's in March 2024; Nereus has both recording): say so.
  // The gateway then reads OOI's Gold Copy, where it has the sensor; else only the older ERDDAP record is left.
  const [feed, setFeed] = useState(null);
  const erddapEnd = feed?.source ? feed.erddapEnd : feed?.coverage?.end;
  const stale = !!erddapEnd && Date.now() - Date.parse(erddapEnd) > 2 * 864e5;
  return (
    <section className="live-data"><h3>Live data</h3>
      {erddap ? <SeriesView refdes={sensor.refdes} onFeed={setFeed} /> : es ? <WaveformView route={es} /> : scpr ? <ScprSeries route={scpr} />
        : null}
      {erddap && stale && <p className="series-empty">OOI ERDDAP has this sensor's data only to {fmtUtc(erddapEnd)}.
        {feed.source ? ` This plot reads ${feed.source}, which has data to ${fmtUtc(feed.coverage.end)}.`
          : " Its recent data are not on ERDDAP; see Get this data for OOI's other routes."}</p>}
      {osu && <Lazy summary="OSU Axial monitoring plots">{() => <OsuPlots route={osu} />}</Lazy>}
      {piLink ? <p className="pi-link"><a href={safeHref(piLink.url)} target="_blank" rel="noreferrer">Data files on the PI data portal ↗</a></p>
        : pi.map(r => <FileBrowser key={r.endpointId ?? r.url} route={r} />)}
    </section>
  );
}

// A plot section (and its requests) waits until the reader first opens the section; it stays mounted after that.
function Lazy({ summary, children }) {
  const [opened, setOpened] = useState(false);
  return (
    <details onToggle={e => e.currentTarget.open && setOpened(true)}>
      <summary>{summary}</summary>
      {opened && children()}
    </details>
  );
}
