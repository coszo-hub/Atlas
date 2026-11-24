import LiveStatus from "../panels/live/LiveStatus.jsx";
import { fmtUtc } from "../data/format.js";
import { useWatch } from "./WatchProvider.jsx";
import { WatchMark, reportSpan } from "./WatchPanel.jsx";

// A sensor card's one status: what the Watcher found its data doing over the 24 hours (with Nereus's live status laid
// over it), in a sentence, then what the operators say (Nereus's status, and their open note on it), then where the
// finding comes from. A sensor the Watcher does not grade (planned, campaign, no public data check) shows the live
// per-instrument status line instead.
const fmtDay = iso => new Date(String(iso).length === 10 ? `${iso}T00:00:00Z` : iso)
  .toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const dur = min => (min >= 120 ? `${Math.round(min / 60)} hours` : `${Math.round(min)} minutes`);
const OPERATIONAL = { FAILED: "failed", OFFLINE: "offline", PARTIALLY_FUNCTIONAL: "partially functional", NOT_DEPLOYED: "not deployed" };

// The Navy's diversion comes and goes (22-23 Nov 2026: off for about 7 hours, on for 7 to 10), so a diverted sensor
// says for how many of the 24 hours its high-rate data were missing and whether they were back by the check's end:
// a seismometer from its hourly 200 Hz probes (hour h probed at the window's start + h hours 30 minutes), a broadband
// hydrophone from its files.
const HOUR = 3600e3;
function diverted(s, report) {
  const from = report?.from && Date.parse(report.from), to = report?.to && Date.parse(report.to);
  const hr = s.highRate;
  if (hr?.hoursMissing?.length && from) {
    const n = hr.hoursMissing.length, lastMissing = Math.max(...hr.hoursMissing);
    const lead = `no high rate (200 Hz) data for ${n} of the ${hr.hoursProbed || 24} hours, held back by the Navy`;
    return lastMissing < (hr.hoursProbed || 24) - 1
      ? `${lead}; back by ${fmtUtc(new Date(from + (lastMissing + 1) * HOUR + HOUR / 2).toISOString())}.`
      : `${lead}, and still missing at the check's end.`;
  }
  if (s.method === "rawdata" && to && s.lastData && s.coverage != null) {
    const n = Math.round((1 - s.coverage) * 24);
    const back = Date.parse(s.lastData) >= to - 10 * 60e3;
    return back ? `no high rate files for about ${n} of the 24 hours, held back by the Navy; files again by the check's end.`
      : `no high rate files since ${fmtUtc(s.lastData)}, held back by the Navy.`;
  }
  return "its high-rate data were held back by the Navy (no high rate data).";
}

export function sentence(s, report) {
  const last = s.lastData ? fmtUtc(s.lastData) : s.since ? fmtDay(s.since) : null;
  switch (s.state) {
    case "no_data": return ["Not recording", last ? `no data since ${last}.` : "no data in the last 24 hours."];
    case "diverted": return ["Recording", diverted(s, report)];
    case "gaps": return ["Recording, with gaps", s.longestGapMin ? `the longest ${dur(s.longestGapMin)} (normal for it: up to ${dur(s.gap)}).` : "longer than normal for it."];
    // Cleared by a live check: what it found, not the day's last data time.
    default: return ["Recording normally", s.day === false && s.detail ? `${s.detail}.` : s.lastData ? `data through ${fmtUtc(s.lastData)}.` : ""];
  }
}

const DAILY_WORDS = { no_data: "Not recording", diverted: "No high rate data", gaps: "Recording, with gaps", ok: "Recording normally" };

// How and when the status was found: the daily check (when it ran, over the 24 hours before) or Nereus's live check
// (when Nereus checked), with what the daily check had said.
export function checkedLine(s, report) {
  const t = report.generatedAt || report.to, daily = t ? fmtUtc(t) : reportSpan(report);
  if (s.day !== false) return `Daily check: ${daily} (the 24 h before) · from ${s.source || s.method}`;
  return `Checked live: ${s.liveAt ? fmtUtc(s.liveAt) : "now"} · by ${s.liveBy || "Nereus"} (daily check, ${daily}: ${DAILY_WORDS[s.dailyState] || s.dailyState})`;
}

export default function SensorStatus({ sensor, manifest }) {
  const { report, states } = useWatch();
  const s = states[sensor.id];
  if (!report || !s || s.state === "unchecked" || s.state === "failed") return <LiveStatus sensor={sensor} manifest={manifest} />;
  const [head, rest] = sentence(s, report);
  const word = OPERATIONAL[s.nereusStatus];
  return (
    <section className="sensor-status">
      <p className="state"><WatchMark state={s.state} /><b>{head}</b>{rest ? `: ${rest}` : ""}</p>
      {s.detail && s.state !== "diverted" && !(s.day === false && s.state === "ok") && <p className="hint">{s.detail}.</p>}
      {s.liveNote && <p className="hint">{s.liveNote}, {fmtUtc(s.liveAt)}.</p>}
      {s.note ? (
        <details className="note">
          <summary>Operators' note, {fmtDay(s.note.startedAt)}: {s.note.title}{word ? ` · Nereus lists it as ${word}` : ""}</summary>
          <p>{s.note.message}</p>
          <p className="hint">From Nereus, the RCA's instrument monitor; quoted as written.</p>
        </details>
      ) : word && <p className="hint">Nereus, the RCA's instrument monitor, lists it as {word}.</p>}
      {s.erddap && s.agree === false && <p className="hint">OOI ERDDAP disagrees: it found it {s.erddap.state.replace("_", " ")}.</p>}
      <p className="hint src">{checkedLine(s, report)}</p>
    </section>
  );
}
