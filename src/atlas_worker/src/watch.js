// The Watcher's live layer (GET /v1/watch/live): Nereus's current status for every instrument it tracks, the RS and
// Endurance cabled arrays, from the one query its Helm page makes (Nereus answers only its own pages' queries; this is
// src/atlas_watch/nereus_helm.graphql). The map lays it over the daily report (atlas/watch/latest.json), so a sensor
// that stopped since midnight shows. Cached five minutes; about 475 kB from Nereus, a few kB out.
export const NEREUS_GRAPHQL = "https://nereus.ooirsn.uw.edu/hasura/v1/graphql";
export const NEREUS_HELM_QUERY = "query HelmQuery {\n    instruments(order_by: { designator: asc }) {\n      ...HelmInstrumentFragment\n    }\n    nodes(order_by: { designator: asc }) {\n      ...HelmNodeFragment\n    }\n  }\n  fragment HelmInstrumentFragment on instruments {\n    __typename\n    id\n    designator\n    details\n    ipAddress: ip_address\n    operationalStatusCode: operational_status_code\n    alertsAreEnabled: alerts_are_enabled\n    alertStateCode: alert_state_code\n    alertStateEndsAt: alert_state_ends_at\n    dataCheckIsEnabled: data_check_is_enabled\n    pingCheckIsEnabled: ping_check_is_enabled\n    fileCheckIsEnabled: file_check_is_enabled\n    gfdCheckIsEnabled: gfd_check_is_enabled\n    powerCheckIsEnabled: power_check_is_enabled\n    isPiInstrument: is_pi_instrument\n    emsPortType: ems_port_type\n    emsPortNumber: ems_port_number\n    latestDataStatusConnection: latest_data_status_connection {\n      __typename\n      status: data_status {\n        __typename\n        instrumentId: instrument_id\n        code\n        delay\n        endedAt: ended_at\n        checkedAt: checked_at\n      }\n    }\n    latestFileStatusConnection: latest_file_status_connection {\n      __typename\n      status: file_status {\n        __typename\n        instrumentId: instrument_id\n        code\n        checkedAt: checked_at\n      }\n    }\n    latestPingStatusConnection: latest_ping_status_connection {\n      __typename\n      status: ping_status {\n        __typename\n        instrumentId: instrument_id\n        code\n        checkedAt: checked_at\n      }\n    }\n    latestGfdStatusConnection: latest_gfd_status_connection {\n      __typename\n      status: gfd_status {\n        __typename\n        instrumentId: instrument_id\n        code\n        codeHigh: code_high\n        codeLow: code_low\n        valueHigh: value_high\n        valueLow: value_low\n        checkedAt: checked_at\n      }\n    }\n    latestPowerStatusConnection: latest_power_status_connection {\n      __typename\n      status: power_status {\n        __typename\n        instrumentId: instrument_id\n        powerState: power_state\n        current\n        voltage\n        checkedAt: checked_at\n      }\n    }\n    currentDeploymentConnection: current_deployment_connection {\n      __typename\n      deployment {\n        id\n        assetId: asset_id\n        cruiseName: cruise_name\n        number\n        startedAt: started_at\n        endedAt: ended_at\n        latitude\n        longitude\n        depth\n        waterDepth: water_depth\n        notes\n        asset {\n          id\n          description\n          manufacturer\n          model\n          type\n          uid\n          serialNumber: serial_number\n        }\n      }\n    }\n    latestDeploymentConnection: latest_deployment_connection {\n      __typename\n      deployment {\n        id\n        assetId: asset_id\n        cruiseName: cruise_name\n        number\n        startedAt: started_at\n        endedAt: ended_at\n        latitude\n        longitude\n        depth\n        waterDepth: water_depth\n        notes\n        asset {\n          id\n          description\n          manufacturer\n          model\n          type\n          uid\n          serialNumber: serial_number\n        }\n      }\n    }\n  }\n\n  fragment HelmNodeFragment on nodes {\n    __typename\n    id\n    parentId: parent_id\n    designator\n    description\n    ipAddress: ip_address\n    mooringUid: mooring_uid\n    site: site\n    type\n    subtype\n    operationalStatusCode: operational_status_code\n    alertsAreEnabled: alerts_are_enabled\n    alertStateCode: alert_state_code\n    alertStateEndsAt: alert_state_ends_at\n    pingCheckIsEnabled: ping_check_is_enabled\n    powerCheckIsEnabled: power_check_is_enabled\n    emsPortType: ems_port_type\n    emsPortNumber: ems_port_number\n    latestPingStatusConnection: latest_ping_status_connection {\n      __typename\n      status: ping_status {\n        __typename\n        nodeId: node_id\n        code\n        checkedAt: checked_at\n      }\n    }\n    latestPowerStatusConnection: latest_power_status_connection {\n      __typename\n      status: power_status {\n        __typename\n        nodeId: node_id\n        powerState: power_state\n        current\n        voltage\n        checkedAt: checked_at\n      }\n    }\n    currentDeploymentConnection: current_deployment_connection {\n      __typename\n      deployment {\n        id\n        assetId: asset_id\n        cruiseName: cruise_name\n        number\n        startedAt: started_at\n        endedAt: ended_at\n        latitude\n        longitude\n        depth\n        waterDepth: water_depth\n        notes\n        asset {\n          id\n          description\n          manufacturer\n          model\n          type\n          uid\n          serialNumber: serial_number\n        }\n      }\n    }\n    latestDeploymentConnection: latest_deployment_connection {\n      __typename\n      deployment {\n        id\n        assetId: asset_id\n        cruiseName: cruise_name\n        number\n        startedAt: started_at\n        endedAt: ended_at\n        latitude\n        longitude\n        depth\n        waterDepth: water_depth\n        notes\n        asset {\n          id\n          description\n          manufacturer\n          model\n          type\n          uid\n          serialNumber: serial_number\n        }\n      }\n    }\n  }\n";
const LIVE_SECONDS = 300;
import WATCHLIST from "../../atlas_watch/watchlist.json" with { type: "json" };

// The live high-rate check: the Navy's diversion comes and goes (22-23 Nov 2026: the 200 Hz data off for about 7 hours,
// on for 7 to 10, every station together), so the daily report's "diverted" can be hours out of date. For each sensor
// the daily check grades by its high-rate data, whether they are arriving now: a seismometer's or low-frequency
// hydrophone's 200 Hz channel at EarthScope (a minute, six minutes ago: EarthScope has them within about two), a
// broadband hydrophone's five-minute files on OOI's raw data server (one within the last 30 minutes).
const FDSN = "https://service.earthscope.org/fdsnws";
const RAWDATA = "https://rawdata.oceanobservatories.org/files";
const HIGH_RATE_CHANNELS = ["HHZ", "EHZ"];
const RAW_FILE = /(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?Z\.mseed/g;
const RAW_RECENT_MIN = 30;
export const HIGH_RATE_PROBES = WATCHLIST.sensors
  .filter((s) => s.check?.method === "earthscope" || s.check?.method === "rawdata")
  .map((s) => (s.check.method === "earthscope"
    ? { id: s.id, kind: "earthscope", network: s.check.network || "OO", station: s.check.station, channel: s.check.channel || null }
    : { id: s.id, kind: "rawdata", path: s.check.path }));

const stamp = (d) => d.toISOString().slice(0, 19);

async function earthscopeArriving(probe, now) {
  const a = new Date(now - 6 * 60_000), b = new Date(now - 5 * 60_000);
  // A seismometer's 200 Hz channel is HHZ or EHZ (the daily check takes whichever EarthScope lists); asked for both,
  // EarthScope answers with the one it has.
  const cha = probe.channel || HIGH_RATE_CHANNELS.join(",");
  const url = `${FDSN}/dataselect/1/query?net=${probe.network}&sta=${probe.station}&loc=*&cha=${cha}&start=${stamp(a)}&end=${stamp(b)}&nodata=404`;
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (r.status === 404 || r.status === 204) return false;
  if (!r.ok) throw new Error(`EarthScope ${r.status}`);
  return (await r.arrayBuffer()).byteLength > 0;
}

async function rawdataArriving(probe, now) {
  const days = [new Date(now), new Date(now - RAW_RECENT_MIN * 60_000)].map((d) => d.toISOString().slice(0, 10).replaceAll("-", "/"));
  let newest = 0;
  for (const day of [...new Set(days)]) {
    const r = await fetch(`${RAWDATA}/${probe.path}/${day}/`, { signal: AbortSignal.timeout(15_000) });
    if (r.status === 404) continue;
    if (!r.ok) throw new Error(`raw data server ${r.status}`);
    for (const m of (await r.text()).matchAll(RAW_FILE)) newest = Math.max(newest, Date.parse(`${m[1]}Z`));
  }
  return newest >= now - RAW_RECENT_MIN * 60_000;
}

// { checkedAt, sensors: { id: { arriving, source } } }; a probe that fails is left out (no statement about the sensor).
export async function highRateLive(now = Date.now(), probes = HIGH_RATE_PROBES) {
  const results = await Promise.allSettled(probes.map((p) => (p.kind === "earthscope" ? earthscopeArriving(p, now) : rawdataArriving(p, now))));
  const sensors = {};
  probes.forEach((p, i) => {
    if (results[i].status === "fulfilled") sensors[p.id] = { arriving: results[i].value, source: p.kind === "earthscope" ? "EarthScope" : "OOI raw data server" };
  });
  return { checkedAt: new Date(now).toISOString(), sensors };
}

// Each instrument's operational status, its data check (GOOD, BAD, WARN, UNMONITORED; else its file check, for those
// Nereus checks only by files), minutes behind, and when Nereus checked.
export function nereusSummary(data) {
  const out = {};
  for (const row of data?.instruments || []) {
    if (!row?.designator) continue;
    const status = (kind) => row[`latest${kind}StatusConnection`]?.status || null;
    const data = row.dataCheckIsEnabled ? status("Data") : null;
    const file = row.fileCheckIsEnabled ? status("File") : null;
    const check = data && data.code !== "UNMONITORED" ? { ...data, kind: "data" } : file && file.code !== "UNMONITORED" ? { ...file, kind: "file" } : data || file;
    out[row.designator] = { operational: row.operationalStatusCode || null, check: check?.code || null, kind: check?.kind || null,
      delayMin: check?.delay ?? null, checkedAt: check?.checkedAt || null };
  }
  return out;
}

// Nereus's live summary, from the Worker's cache when it is under five minutes old.
async function nereusLive(ctx) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const key = new Request("https://rca-atlas.cache/v1/watch/live");
  const cached = cache && await cache.match(key);
  if (cached) return cached.json();
  const upstream = await fetch(NEREUS_GRAPHQL, {
    method: "POST", headers: { "content-type": "application/json", "user-agent": "RCA-Atlas-Watcher/1.0" },
    body: JSON.stringify({ operationName: "HelmQuery", variables: {}, query: NEREUS_HELM_QUERY }), signal: AbortSignal.timeout(20_000),
  });
  const result = upstream.ok ? await upstream.json() : null;
  if (!result?.data) throw new Error(`Nereus ${upstream.status}`);
  const live = { source: "Nereus", fetchedAt: new Date().toISOString(), instruments: nereusSummary(result.data) };
  if (cache) {
    const put = cache.put(key, new Response(JSON.stringify(live), { headers: { "content-type": "application/json", "cache-control": `public, max-age=${LIVE_SECONDS}` } }));
    if (ctx?.waitUntil) ctx.waitUntil(put); else await put;
  }
  return live;
}

// The live high-rate check, cached five minutes apart from Nereus's. It makes a subrequest a sensor (about 25), so only
// the map's /v1/watch/live runs it; Ask Atlas, whose answers make many subrequests of their own, takes it from the cache.
async function highRateCached(ctx, run) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const key = new Request("https://rca-atlas.cache/v1/watch/high-rate");
  const cached = cache && await cache.match(key);
  if (cached) return cached.json();
  if (!run) return null;
  const highRate = await highRateLive();
  if (cache) {
    const put = cache.put(key, new Response(JSON.stringify(highRate), { headers: { "content-type": "application/json", "cache-control": `public, max-age=${LIVE_SECONDS}` } }));
    if (ctx?.waitUntil) ctx.waitUntil(put); else await put;
  }
  return highRate;
}

async function withHighRate(live, ctx, run) {
  const highRate = await highRateCached(ctx, run).catch(() => null);
  return highRate ? { ...live, highRate } : live;
}

export async function watchLive(cors, ctx) {
  try {
    const live = await withHighRate(await nereusLive(ctx), ctx, true);
    return new Response(JSON.stringify(live), { status: 200, headers: { ...cors, "content-type": "application/json", "cache-control": `public, max-age=${LIVE_SECONDS}` } });
  } catch {
    return new Response(JSON.stringify({ error: { source: "Nereus", message: "Nereus is unreachable just now" } }),
      { status: 503, headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" } });
  }
}

// Ask Atlas: "which sensors stopped recording?", "are any instruments down?", "what is under Navy diversion?". The
// daily report (the map's atlas/watch/latest.json) with Nereus's live status laid over it, as the map's Watcher view
// shows it (src/atlas_map/src/watch/watch.js, currentState).
export const WATCH_REPORT_URL = "https://coszo.org/atlas/atlas/watch/latest.json";
const PROBLEM_WORDS = /\b(?:stopped|stop recording|not recording|no data|down|offline|not working|failed|failing|broken|gaps?|missing data|outages?|diver(?:ted|sion))\b/i;
export function isWatchQuestion(question) {
  const q = String(question || "");
  return /\bnavy diversion\b|\bwatcher\b/i.test(q)
    || (/\b(?:which|what|list|any|how many|are there)\b/i.test(q) && /\b(?:sensors?|instruments?|stations?|seismometers?|hydrophones?)\b/i.test(q) && PROBLEM_WORDS.test(q))
    // "is anything broken at Axial?", "any outages today?"
    || /\b(?:anything|everything)\b.*\b(?:broken|down|offline|not working|recording)\b|\b(?:any|current)\s+outages?\b/i.test(q);
}

const DAY_MIN = 1440;
// As the map's (src/atlas_map/src/watch/watch.js): when a sensor stopped is the report's last data time, Nereus's delay
// only without one (it read 148 days for hydrophones good until the day before), never before the day the report saw
// it recording.
export function currentState(row, live, now = Date.now(), from = null) {
  const nereus = row.refdes && live?.instruments?.[row.refdes];
  const base = { state: row.state, since: row.since, detail: row.detail || null, live: false };
  const hr = row.state === "diverted" && live?.highRate?.sensors?.[row.id];
  if (hr) return highRateState(row, hr, live.highRate.checkedAt, base);
  if (!nereus || !nereus.check || nereus.check === "UNMONITORED" || row.state === "diverted") return base;
  if (nereus.check === "BAD") {
    let stopped = row.lastData ? Date.parse(row.lastData) : nereus.delayMin != null ? now - nereus.delayMin * 60_000 : null;
    if (stopped != null && from && row.state !== "no_data") stopped = Math.max(stopped, Date.parse(from.length === 10 ? `${from}T00:00:00Z` : from));
    const minutes = stopped == null ? null : (now - stopped) / 60_000;
    const at = stopped == null ? "" : new Date(stopped).toISOString().slice(0, 16).replace("T", " ");
    if (minutes == null || minutes >= DAY_MIN) {
      return { state: "no_data", since: row.state === "no_data" ? row.since : at.slice(0, 10) || row.since,
        detail: at ? `Nereus finds no data now; the last was ${at} UTC` : "Nereus finds no data now", live: true, liveAt: nereus.checkedAt || live?.fetchedAt || null, dailyState: row.state };
    }
    if (minutes > (row.gap ?? 60)) return { state: "gaps", since: at.slice(0, 10), detail: `Nereus finds no data since ${at} UTC`, live: true, liveAt: nereus.checkedAt || live?.fetchedAt || null, dailyState: row.state };
    return base;
  }
  if ((nereus.check === "GOOD" || nereus.check === "WARN") && (row.state === "no_data" || row.state === "gaps") && /^Nereus/.test(row.source || "")
      && row.agree !== false) {   // a state ERDDAP's independent check set (it disagreed with Nereus) is not Nereus's to clear
    return { state: "ok", since: null, detail: "recording again by Nereus's live check", live: true, liveAt: nereus.checkedAt || live?.fetchedAt || null, dailyState: row.state };
  }
  return base;
}

const at = (iso) => String(iso || "").slice(0, 16).replace("T", " ");

// As the map's: the live high-rate check outweighs the daily report's "diverted", both ways.
function highRateState(row, hr, checkedAt, base) {
  const what = hr.source === "EarthScope" ? "200 Hz data" : "high-rate files";
  return hr.arriving
    ? { state: "ok", since: null, detail: `${what} arriving now (${hr.source}, live check ${at(checkedAt)} UTC)`, live: true, liveAt: checkedAt, liveBy: hr.source, dailyState: row.state }
    : { ...base, detail: `no ${what} now either (${hr.source}, live check ${at(checkedAt)} UTC)`, live: true, liveAt: checkedAt, liveBy: hr.source, dailyState: row.state };
}

// The evidence record: the day, the counts, and every sensor not recording, under diversion, or with gaps.
export function watchHit(report, live, now = Date.now()) {
  const rows = (report?.sensors || []).map((row) => ({ ...row, ...currentState(row, live, now, report.from || report.day) }));
  const span = report.to && !report.to.endsWith("T00:00:00Z") ? `the 24 hours to ${report.to.slice(0, 16).replace("T", " ")} UTC` : `${report.day} (UTC)`;
  const of = (state) => rows.filter((r) => r.state === state);
  const id = (r) => r.refdes || r.id.replace(/^EARTHSCOPE-OO-/, "OO.");
  const words = (st) => (st ? st.toLowerCase().replaceAll("_", " ") : "");
  const back = rows.filter((r) => r.dailyState === "diverted" && r.state === "ok");
  const down = of("no_data"), diverted = of("diverted"), gaps = of("gaps"), unchecked = of("unchecked").length + of("failed").length;
  const recording = rows.length - down.length - unchecked;
  const lines = [
    `Watcher report for ${span}: each watched sensor graded from Nereus's hourly data checks, OOI ERDDAP, EarthScope, OOI's raw data server and the PI data portal${live?.fetchedAt ? `, with Nereus's live status at ${live.fetchedAt.slice(0, 16).replace("T", " ")} UTC laid over it` : ""}.`,
    `${rows.length} sensors watched: ${recording} recording (${recording - gaps.length - diverted.length} normally, ${gaps.length} with gaps longer than normal, ${diverted.length} under the Navy's diversion of their high-rate data), ${down.length} not recording, ${unchecked} not checked (no public data check). Temporary, campaign, planned and not-deployed sensors are not watched.`,
    down.length ? `Not recording (no sample for 24 hours or more):\n${down.map((r) => `- ${r.name} (${id(r)}), since ${String(r.since || "").slice(0, 10)}${r.nereusStatus && r.nereusStatus !== "OPERATIONAL" ? `; Nereus lists it as ${words(r.nereusStatus)}` : ""}${r.live ? `; checked live by ${r.liveBy || "Nereus"} at ${at(r.liveAt)} UTC: ${r.detail}` : ""}${r.note?.title ? `; the operators' open note: "${r.note.title}"` : ""}`).join("\n")}` : "No watched sensor is without data.",
    diverted.length ? `${live?.highRate ? "Under the Navy's diversion now (a live check found no high-rate data)" : "Navy diversion, by the daily check"} (the high-rate data held back: a seismometer's or low-frequency hydrophone's 8 Hz data reaching EarthScope without its 200 Hz; a broadband hydrophone without its files on the raw data server since they stopped together): ${diverted.map((r) => `${r.name} (${id(r)})`).join("; ")}.` : "",
    // The live check answers "now": said first and plainly, as Gemma, given the daily finding beside it, answered "yes,
    // under Navy diversion, though high-rate data is now arriving".
    back.length
      ? `Not under the Navy's diversion now: a live check at ${at(live.highRate.checkedAt)} UTC found the high-rate data arriving (EarthScope's 200 Hz data; the broadband hydrophones' files) for ${back.length === rows.filter((r) => r.dailyState === "diverted" || r.state === "diverted").length ? "every sensor" : `${back.length} sensors`} the daily check had found held back for part of its 24 hours: ${back.map((r) => `${r.name} (${id(r)})`).join("; ")}.` : "",
    gaps.length ? `Recording with gaps (samples in the 24 hours, but a gap longer than normal):\n${gaps.map((r) => `- ${r.name} (${id(r)})${r.detail ? `: ${r.detail}` : r.longestGapMin ? `: a ${r.longestGapMin}-minute gap` : ""}`).join("\n")}` : "",
    // The report keeps one of two fixed values for the page's line (check.py, axial_200hz), never its text.
    report.axial200Hz === "Navy Diversion"
      ? (back.length && !diverted.length ? "The Axial Seamount earthquake catalog page's status line still names a Navy diversion of its 200 Hz waveform data; it is a standing note, and the live check finds the 200 Hz data arriving now."
        : "The Axial Seamount earthquake catalog page lists its 200 Hz waveform data as under Navy diversion.")
      : report.axial200Hz === "No diversion stated" ? "The Axial Seamount earthquake catalog page does not list its 200 Hz waveform data as under Navy diversion." : "",
  ].filter(Boolean);
  return { chunk_id: `WATCHER-${report.day}`, collection_id: "watcher", title: `Watcher report: sensors not recording (${report.day})`,
    text: lines.join("\n"), citations: [{ source_id: "WATCHER", title: "RCA Atlas Watcher daily report", url: WATCH_REPORT_URL }] };
}

// Ask Atlas's live high-rate check: the map's from the cache, else a check of only the sensors the answer needs that the
// report has as diverted (asked "is AXAS1 under Navy diversion right now?" with the cache gone, Gemma read the day-old
// report and said yes, with AXAS1's 200 Hz data arriving). EarthScope sensors on one station take one probe: the
// diversion holds a station's channels together. Not cached: it covers only those sensors.
export async function highRateFor(rows, now = Date.now(), probe = highRateLive) {
  const diverted = new Set(rows.filter((r) => r.state === "diverted").map((r) => r.id));
  const wanted = HIGH_RATE_PROBES.filter((p) => diverted.has(p.id));
  const byStation = new Map();
  const probes = wanted.filter((p) => {
    if (p.kind !== "earthscope") return true;
    const first = byStation.get(p.station);
    if (first) return false;
    byStation.set(p.station, p.id);
    return true;
  });
  if (!probes.length) return null;
  const out = await probe(now, probes);
  for (const p of wanted) {
    const shared = p.kind === "earthscope" && out.sensors[byStation.get(p.station)];
    if (!out.sensors[p.id] && shared) out.sensors[p.id] = shared;
  }
  return out;
}

async function loadWatch(ctx, pick = (rows) => rows) {
  const report = await fetch(WATCH_REPORT_URL, { signal: AbortSignal.timeout(15_000) }).then((r) => (r.ok ? r.json() : null));
  if (!report?.sensors) return null;
  const live = await nereusLive(ctx).catch(() => null);
  if (!live) return { report, live };
  const cached = await highRateCached(ctx, false).catch(() => null);
  const highRate = cached || await highRateFor(pick(report.sensors)).catch(() => null);
  return { report, live: highRate ? { ...live, highRate } : live };
}

export async function watchRecords(ctx) {
  try {
    const w = await loadWatch(ctx);
    return w ? [watchHit(w.report, w.live)] : [];
  } catch (error) {
    console.error("watcher report failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

const WORDS = { ok: "recording normally", gaps: "recording, with gaps longer than normal", diverted: "recording, its high-rate data under the Navy's diversion",
  no_data: "not recording", unchecked: "not checked", failed: "not checked (the check failed)" };

// One sensor's Watcher row, for a status question that names it ("Is the Central Caldera BOTPT working?"): what its
// data show over the 24 hours, beside the live per-instrument check, which sees only Nereus's status (UNMONITORED for
// that BOTPT, whose every pressure and tilt value has been NaN since 28 Oct 2026).
export function watchSensorHit(report, live, row, now = Date.now()) {
  const s = { ...row, ...currentState(row, live, now, report.from || report.day) };
  const span = report.to && !report.to.endsWith("T00:00:00Z") ? `the 24 hours to ${at(report.to)} UTC` : `${report.day} (UTC)`;
  const id = row.refdes || row.id.replace(/^EARTHSCOPE-OO-/, "OO.");
  const parts = [s.live && row.state === "diverted"
    ? (s.state === "ok"
      ? `${row.name} (${id}) is not under the Navy's diversion now: a live check by ${s.liveBy} at ${at(s.liveAt)} UTC found its ${s.liveBy === "EarthScope" ? "200 Hz data" : "high-rate files"} arriving, and it is recording normally. (The daily check of ${span} had found its high-rate data held back for part of those hours.)`
      : `${row.name} (${id}) is under the Navy's diversion now: a live check by ${s.liveBy} at ${at(s.liveAt)} UTC found no ${s.liveBy === "EarthScope" ? "200 Hz data" : "high-rate files"}, as the daily check of ${span} had.`)
    : s.live
    ? `${row.name} (${id}) is ${WORDS[s.state] || s.state}, checked live by ${s.liveBy || "Nereus"} at ${at(s.liveAt)} UTC; the daily check of ${span} found it ${WORDS[row.state] || row.state}, from ${row.source || row.method}.`
    : `${row.name} (${id}) is ${WORDS[s.state] || s.state}, by the daily check of ${span} (run ${at(report.generatedAt || report.to)} UTC), from ${row.source || row.method}.`];
  if (s.state === "no_data") parts.push(s.lastData || row.lastData ? `Its last sample: ${at(s.lastData || row.lastData)} UTC.` : `No sample since ${s.since}.`);
  if (s.state === "gaps" && row.longestGapMin) parts.push(`Its longest gap: ${row.longestGapMin} minutes (normal for it: ${row.gap}).`);
  if (s.detail && !(s.live && row.state === "diverted")) parts.push(`${s.detail}.`);
  if (row.nereusStatus && row.nereusStatus !== "OPERATIONAL") parts.push(`Nereus lists its operational status as ${row.nereusStatus.toLowerCase().replaceAll("_", " ")}.`);
  if (row.erddap && row.agree === false) parts.push(`OOI ERDDAP found it ${WORDS[row.erddap.state] || row.erddap.state}.`);
  // The operators' open note in Nereus, quoted as written (plain text, cut to 600 characters by the daily check).
  if (row.note?.title) parts.push(`The RCA operators' open note on it in Nereus, from ${String(row.note.startedAt || "").slice(0, 10)}, quoted: "${row.note.title}: ${row.note.message || ""}"`);
  return { chunk_id: `WATCHER-${row.id}`, collection_id: "watcher", title: `Watcher: ${row.name}`, text: parts.join(" "),
    citations: [{ source_id: "WATCHER", title: "RCA Atlas Watcher daily report", url: WATCH_REPORT_URL }] };
}

// The Watcher rows of the instruments a status question's live checks named (LIVE-<refdes>, LIVE-OO.<station>).
export async function watchSensorRecords(liveHits, ctx) {
  const ids = new Set((liveHits || []).map((h) => String(h.chunk_id || "").replace(/^LIVE-/, "")).filter(Boolean));
  if (!ids.size) return [];
  try {
    const key = (row) => [row.refdes, row.id, row.id.replace(/^EARTHSCOPE-OO-/, "OO.")];
    const w = await loadWatch(ctx, (rows) => rows.filter((row) => key(row).some((k) => k && ids.has(k))));
    if (!w) return [];
    return w.report.sensors.filter((row) => key(row).some((k) => k && ids.has(k))).map((row) => watchSensorHit(w.report, w.live, row));
  } catch (error) {
    console.error("watcher rows failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}
