// Where an Ask Atlas answer's evidence is on the map. Pure: the Worker response and the atlas bundle in,
// numbered evidence out. `n` is the 1-based index into answer_citations, the numbers the answer cites as [n].
//   located: sensors, sites, and DAS cables, each with a position (a cable's is a point on its route)
//   documents: everything else (papers, pages, guides), listed as further reading
//   A sensor-list answer ("where is tilt measured") cites one source and names many sensors, in response.sensors:
//   each is located under a number of its own, after the citations'.
//   events: the Axial quake-count route's hypocentres, when the Worker returns them
//   count: that route's day and count, even when it returns no events (the deployed Worker before `events`)

export const SITE_COLOR = "#ecebe6";

// DAS experiments by their PI-portal route (or name), and the DAS coverage layers (das.json) that draw them.
// DAS24 ran on the south cable's first span, which is the OptoDAS layer's extent.
const DAS_ROUTES = [
  { id: "das25-multidas", url: /\/das25\/data\/multidas/i, text: /\bmulti[\s-]?(?:das|span)\b/i, kinds: ["multidas"], code: "MultiDAS", where: "North & south", label: "DAS25 MultiDAS, 2025–26" },
  { id: "das25-optodas", url: /\/das25\/data\/optodas/i, text: /\boptodas\b/i, kinds: ["optodas"], code: "OptoDAS", where: "South, first span", label: "DAS25 OptoDAS, 2025–26" },
  { id: "das25", url: /\/das25\//i, kinds: ["multidas", "optodas"], code: "DAS25", where: "North & south", label: "DAS25 fibre sensing, 2025–26" },
  { id: "das24", url: /\/das24\//i, layers: ["optodas-south-first-span"], code: "DAS24", where: "South, first span", label: "DAS24 RAPID, 2024" },
  { id: "das21-north", url: /\/das\/.*north ?cable/i, layers: ["conventional-north"], code: "DAS21", where: "North cable", label: "2021 DAS community test, north cable" },
  { id: "das21-south", url: /\/das\/.*south ?cable/i, layers: ["conventional-south"], code: "DAS21", where: "South cable", label: "2021 DAS community test, south cable" },
  { id: "das21", url: /piweb\.ooirsn\.uw\.edu\/das\//i, kinds: ["conventional"], code: "DAS21", where: "North & south", label: "2021 DAS community test" },
];

const RECORD_KEYS = ["Instrument", "Canonical identifier", "Type", "Projects", "Location", "Status", "Deployment state", "Aliases",
  "Sensor components", "Manufacturer", "Model", "Notes", "Measurement roles"];

const cache = new WeakMap();
function indexOf(bundle) {
  if (cache.has(bundle)) return cache.get(bundle);
  const byInstrument = new Map(), byArcada = new Map(), byCode = new Map(), byUrl = new Map(), byName = new Map();
  for (const s of bundle.sensors ?? []) {
    byInstrument.set(s.instrumentId, s); byName.set(s.name, s);
    if (s.arcadaId) byArcada.set(s.arcadaId, s);
    // Its own id and refdes, and every alias the corpus names it by (OOI's reference designator for a PI instrument,
    // an OBS's EarthScope station, a COSZO station's EarthScope name, which several of its instruments share).
    for (const code of new Set([s.id, s.refdes, ...(s.aliases ?? [])])) {
      if (!code) continue;
      const k = code.toUpperCase();
      byCode.set(k, [...(byCode.get(k) ?? []), s]);
    }
    for (const u of new Set([...(s.sources ?? []), ...(s.access ?? []).map(a => a.url)])) {
      if (!u) continue;
      const k = normUrl(u); byUrl.set(k, [...(byUrl.get(k) ?? []), s]);
    }
  }
  // Site names and their short labels ("Axial Central Caldera"), longest first. Several sites share a name
  // (four "Southern Hydrate Ridge Summit" stations); the one with the most sensors stands for the name.
  const names = new Map();
  for (const site of bundle.sites ?? []) {
    for (const name of [site.name, site.label?.split(" · ")[0]]) {
      if (!name || name.length < 8) continue;
      const k = name.toLowerCase(), prev = names.get(k);
      if (!prev || site.sensorIds.length > prev.sensorIds.length) names.set(k, site);
    }
  }
  const siteNames = [...names].sort((a, b) => b[0].length - a[0].length);
  // Sensors by their reference designator's site and node (RS01SBPD-DP01A), for a code no sensor carries.
  const byNode = new Map();
  for (const s of bundle.sensors ?? []) {
    for (const code of [s.refdes, ...(s.aliases ?? [])]) {
      const m = /^([A-Z0-9]{8}-[A-Z0-9]{5})-/i.exec(code ?? "");
      if (m && !(byNode.get(m[1].toUpperCase()) ?? []).includes(s)) byNode.set(m[1].toUpperCase(), [...(byNode.get(m[1].toUpperCase()) ?? []), s]);
    }
  }
  const idx = { byInstrument, byArcada, byCode, byUrl, byName, byNode, siteNames };
  cache.set(bundle, idx);
  return idx;
}

const normUrl = u => String(u).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The hits behind a citation: those citing the same source id and URL (the Worker's own dedupe key), else the same id.
function hitsFor(cite, hits) {
  const key = h => (h.citations ?? []).map(c => `${c.source_id || h.chunk_id}|${c.url || ""}`);
  const exact = hits.filter(h => key(h).includes(`${cite.id}|${cite.url || ""}`));
  return exact.length ? exact : hits.filter(h => (h.citations ?? []).some(c => (c.source_id || h.chunk_id) === cite.id));
}

// Sensors named in text by id or refdes, EarthScope station (station_OO_AXCC1, ds.iris.edu/mda/OO/AXCC1), in order.
function sensorsIn(text, idx) {
  const found = [];
  const add = s => { if (s && !found.includes(s)) found.push(s); };
  for (const m of text.matchAll(/station_([A-Z0-9]{2})_([A-Z0-9]{3,6})\b|\/mda\/([A-Z0-9]{2})\/([A-Z0-9]{3,6})\b|[A-Z0-9]+(?:-[A-Z0-9]+){1,4}/gi)) {
    const code = m[1] || m[3] ? `EARTHSCOPE-${m[1] ?? m[3]}-${m[2] ?? m[4]}` : m[0];
    for (const s of idx.byCode.get(code.toUpperCase()) ?? []) add(s);
  }
  return found;
}

// A reference designator no sensor carries (a profiler's engineering stream RS01SBPD-DP01A-00-ENG000000, an instrument
// only Nereus lists) stands for its node's sensors, so its site; used only when the text names no sensor at all.
function nodeSensorsIn(text, idx) {
  const found = [];
  for (const m of text.matchAll(/\b((?:RS|CE)\d{2}[A-Z0-9]{4}-[A-Z0-9]{5})-(?:[A-Z0-9]{2}-)?[A-Z0-9]{9}\b/gi)) {
    for (const s of idx.byNode.get(m[1].toUpperCase()) ?? []) if (!found.includes(s)) found.push(s);
  }
  return found;
}

// A node's site: the one holding most of its sensors (ASHES's node spans two map sites).
function nodeSite(sensors, bundle) {
  const count = new Map();
  for (const s of sensors) if (s.site) count.set(s.site, (count.get(s.site) ?? 0) + 1);
  const best = [...count].sort((a, b) => b[1] - a[1])[0];
  return best ? siteItem(bundle.siteById[best[0]]) : null;
}

// One sensor is that sensor; several at one site are the site; spread over sites, the first named.
function oneOf(sensors, bundle) {
  if (!sensors.length) return null;
  const sites = new Set(sensors.map(s => s.site));
  if (sensors.length > 1 && sites.size === 1 && sensors[0].site) return siteItem(bundle.siteById[sensors[0].site]);
  return sensorItem(sensors[0], bundle);
}

function dasRoute(urls, texts) {
  return DAS_ROUTES.find(r => urls.some(u => r.url.test(u))) ?? DAS_ROUTES.find(r => r.text && texts.some(t => r.text.test(t))) ?? null;
}

function cableItem(route, bundle) {
  const layers = (bundle.das?.layers ?? []).filter(l => route.layers?.includes(l.id) || route.kinds?.includes(l.kind));
  if (!layers.length) return null;
  // Its anchor (tag, card, flights) is the middle of the longest layer.
  const len = l => l.coords.slice(1).reduce((a, c, i) => a + Math.hypot(c[0] - l.coords[i][0], c[1] - l.coords[i][1]), 0);
  const longest = layers.reduce((a, b) => (len(b) > len(a) ? b : a));
  const [lon, lat] = longest.coords[Math.floor(longest.coords.length / 2)];
  return { kind: "cable", id: route.id, layers: layers.map(l => l.id), lon, lat, depth: null, family: "fiber", color: layers[0].color,
    code: route.code, label: route.label, site: route.where, siteId: null, refdes: null };
}

function sensorItem(s, bundle) {
  const site = s.site ? bundle.siteById[s.site] : null;
  if (s.lat == null && !site) {
    // No position and no site: a DAS experiment draws as its cable; anything else is not on the map.
    const route = s.family === "fiber" && dasRoute([...(s.sources ?? []), ...(s.access ?? []).map(a => a.url).filter(Boolean)], [s.name]);
    return route ? cableItem(route, bundle) : null;
  }
  return { kind: "sensor", id: s.id, lon: s.lon ?? site.lon, lat: s.lat ?? site.lat, depth: s.depth ?? s.waterDepth ?? site?.seafloor ?? null,
    family: s.family, color: bundle.familyByKey?.[s.family]?.color ?? SITE_COLOR, code: codeOf(s), label: s.name,
    site: site ? shortSite(site.label) : "", siteId: site?.id ?? null, refdes: s.refdes ?? s.id };
}

function siteItem(site) {
  if (!site) return null;
  return { kind: "site", id: site.id, lon: site.lon, lat: site.lat, depth: site.seafloor ?? null, family: null, color: SITE_COLOR,
    code: "Site", label: site.name, site: shortSite(site.label), siteId: site.id, refdes: null };
}

const describe = s => [[s.manufacturer, s.model].filter(Boolean).join(" "), s.type?.replaceAll("_", " ")].filter(Boolean).join(" · ");

// The instrument's own code: the last part of its refdes (BOTPTA303) or EarthScope station (HYS12).
// A number alone (FETCH-2504) says nothing, so it keeps its prefix.
const codeOf = s => { const id = s.refdes ?? s.id, last = id.split("-").pop(); return /^\d+$/.test(last) ? id : last; };

export function shortSite(label = "") {
  let s = label.split(" · ")[0].replace(/^Axial Seamount /, "Axial ").replace(/^Southern Hydrate Ridge/, "Hydrate Ridge")
    .replace("International", "Intl").replace("Hydrothermal Field", "Vent Field");
  if (/^Axial /.test(s) && s !== "Axial Base") s = s.replace(/^Axial /, "");
  return s;
}

// URLs read badly in a quote and overflow the row: drop them, bracketed "(http://…)" or bare (keeping the sentence's
// own trailing punctuation), then close up the spaces left before punctuation.
const dropUrls = t => t.replace(/\s*[([]\s*(?:https?:\/\/|www\.)[^\s)\]]*\s*[)\]]/gi, "")
  .replace(/(?:https?:\/\/|www\.)\S*[^\s.,;:!?)\]]/gi, "")
  .replace(/\s+([,.;:!?…])/g, "$1").replace(/\s{2,}/g, " ").replace(/^[\s,.;:]+/, "").trim();

// Prose is quoted (without its URLs); an instrument record ("Instrument: … Type: … Manufacturer: …") reads as a short description.
export function readableExcerpt(text) {
  const t = String(text ?? "").trim();
  if (!t) return { excerpt: "", quote: false };
  if (!/^Instrument: /.test(t)) { const prose = dropUrls(t); return { excerpt: prose, quote: !!prose }; }
  const re = new RegExp(`(${RECORD_KEYS.map(escape).join("|")}): `, "g"), f = {};
  const marks = [...t.matchAll(re)];
  marks.forEach((m, i) => { f[m[1]] = t.slice(m.index + m[0].length, marks[i + 1]?.index ?? t.length).replace(/[…\s]+$/, "").trim(); });
  const useful = v => v && !/^(none|not separately enumerated)$/i.test(v);
  const parts = [[f.Manufacturer, f.Model].filter(useful).join(" "), f.Type?.replaceAll("_", " "), f["Measurement roles"], f["Sensor components"]];
  return { excerpt: parts.filter(useful).join(" · "), quote: false };
}

function locate(cite, hits, idx, bundle) {
  // A download recipe's type overview lists every instrument of a type, across sites: no one place is its location.
  if (/^RECIPE-SOURCE-recipe_type_/.test(cite.id ?? "")) return null;
  // 1. Instrument ids: the source itself, or the instrument chunk behind it.
  for (const id of [cite.id, ...hits.flatMap(h => [h.chunk_id, ...(h.citations ?? []).map(c => c.source_id)])]) {
    const m = /^(ARCADA-)?INSTRUMENT-(?:CHUNK-)?([0-9a-f]+)$/i.exec(id ?? "");
    const s = m && (m[1] ? idx.byArcada.get(`ARCADA-INSTRUMENT-${m[2]}`) : idx.byInstrument.get(`INSTRUMENT-${m[2].slice(0, 18)}`));
    if (s) return sensorItem(s, bundle);
  }
  // 1b. A paper that is one instrument's own source (its DOI): that instrument. A record of SCPR unit 001 from its
  // paper names the cabled SCPR it came before, which step 2 took for its place.
  if (/^https?:\/\/(?:dx\.)?doi\.org\//i.test(cite.url ?? "")) {
    const owners = idx.byUrl.get(normUrl(cite.url)) ?? [];
    if (owners.length === 1) return sensorItem(owners[0], bundle);
  }
  const urls = [cite.url, ...hits.flatMap(h => (h.citations ?? []).map(c => c.url))].filter(Boolean);
  const titles = [cite.title, ...hits.map(h => h.title)].filter(Boolean);
  const texts = [...titles, ...hits.flatMap(h => [JSON.stringify(h.metadata ?? {}), h.excerpt])].filter(Boolean);
  // 2. A refdes, canonical id, or EarthScope station in the titles, metadata, excerpts or URL.
  const all = [...texts, ...urls].join("\n");
  const named = oneOf(sensorsIn(all, idx), bundle) ?? nodeSite(nodeSensorsIn(all, idx), bundle);
  if (named) return named;
  // 3. A DAS experiment's portal route: the cited route's own URL first. Its record also cites its other routes, and
  // matching those first put every 2021 route (south cable, Silixa) on the north cable.
  const route = (cite.url && dasRoute([cite.url], [])) ?? dasRoute(urls, titles);
  if (route) return cableItem(route, bundle);
  // 4. A URL that is a sensor's own data or documentation page.
  for (const u of urls) {
    const owners = idx.byUrl.get(normUrl(u)) ?? [], hit = oneOf(owners, bundle);
    if (hit && (owners.length === 1 || hit.kind === "site")) return hit;
  }
  // 5. A site named in a title or excerpt (the earliest mention wins).
  for (const t of texts) {
    let best = null;
    for (const [name, site] of idx.siteNames) {
      const at = t.search(new RegExp(`\\b${escape(name)}\\b`, "i"));
      if (at >= 0 && (!best || at < best.at)) best = { at, site };
    }
    if (best) return siteItem(best.site);
  }
  return null;
}

function events(list) {
  if (!Array.isArray(list)) return null;
  return list.filter(e => Number.isFinite(e?.lat) && Number.isFinite(e?.lon) && e.time)
    .sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0))
    .map((e, i) => ({ n: i + 1, time: e.time, lat: e.lat, lon: e.lon, depth_km: Number.isFinite(e.depth_km) ? e.depth_km : null,
      mag: Number.isFinite(e.mag) ? e.mag : null }));
}

function countOf(response, ev) {
  const hint = (response.tool_hints ?? []).find(t => t.name === "axial_count_events");
  if (!hint) return null;
  const m = /There (?:were|have been) ([\d,]+) /.exec(response.answer ?? ""), s = hint.input_schema ?? {};
  return { day: s.day ?? null, tz: s.tz ?? "UTC", today: !!s.today, n: ev ? ev.length : m ? +m[1].replaceAll(",", "") : null };
}

export function resolveEvidence(response, bundle) {
  if (!response || typeof response !== "object") return { located: [], documents: [], downloads: [], events: null, count: null };
  const idx = indexOf(bundle), hits = Array.isArray(response.hits) ? response.hits : [];
  const located = [], documents = [];
  // Only the sources the answer cites are its evidence: retrieval also returns related records (the 2021 and 2024
  // DAS pages beside a multi-span answer) that would crowd the map. An answer that cites nothing keeps them all.
  const cited = citedNumbers(response.answer);
  (response.answer_citations ?? []).forEach((cite, i) => {
    const n = i + 1, behind = hitsFor(cite, hits);
    if (cited.size && !cited.has(n)) return;
    const title = cite.title || behind[0]?.title || cite.id;
    let { excerpt, quote } = readableExcerpt(behind.map(h => h.excerpt).find(Boolean));
    const item = locate(cite, behind, idx, bundle);
    // A sensor without a prose excerpt (the deployed Worker sends none) is described from the bundle.
    if (item?.kind === "sensor" && !quote) ({ excerpt, quote } = { excerpt: describe(bundle.sensorById[item.id]) || excerpt, quote: false });
    if (item) located.push({ n, ...item, title, excerpt, quote, sourceUrl: cite.url || null });
    else documents.push({ n, title, url: cite.url || null, excerpt, quote });
  });
  let n = (response.answer_citations ?? []).length;
  for (const { id, name } of response.sensors ?? []) {
    const coded = (id && idx.byCode.get(id.toUpperCase())) || [], s = coded.find(x => x.name === name) ?? coded[0] ?? idx.byName.get(name);
    const item = s && sensorItem(s, bundle);
    if (item && !located.some(x => x.kind === item.kind && x.id === item.id)) located.push({ n: ++n, ...item, title: s.name, excerpt: [s.name, describe(s)].filter(Boolean).join(" · "), quote: false, sourceUrl: null });
  }
  // Several sources on one cable or sensor (the six 2021 DAS routes) are one place on the map: each item names
  // the first of them, its lead, and the lead carries all their numbers.
  const first = new Map();
  for (const x of located) {
    const key = `${x.kind}:${x.id}`;
    if (!first.has(key)) first.set(key, { ...x, ns: [] });
    x.lead = first.get(key).n; first.get(key).ns.push(x.n);
  }
  for (const x of located) if (x.n === x.lead) x.ns = first.get(`${x.kind}:${x.id}`).ns;
  const ev = events(response.events);
  return { located, documents, downloads: downloadsOf(response), events: ev?.length ? ev : null, count: countOf(response, ev) };
}

// Download routes the answer cites (the PI data portal's directories), each once, in source order. Every route is
// listed when the answer cites nothing at all, so an answer without citations still says where to download.
const PORTAL = /^https?:\/\/piweb\.ooirsn\.uw\.edu\/./i;

// The source numbers an answer cites: [3], [1, 2], and ranges [1-6] (any hyphen or dash).
export function citedNumbers(answer) {
  const cited = new Set();
  for (const [, inner] of String(answer ?? "").matchAll(/\[([\d,\s–\u2010-\u2012-]+)\]/g)) {
    for (const part of inner.split(",")) {
      const [a, b] = part.split(/[–\u2010-\u2012-]/).map(v => parseInt(v, 10));
      if (Number.isFinite(a)) for (let k = a; k <= (Number.isFinite(b) && b - a < 200 ? b : a); k++) cited.add(k);
    }
  }
  return cited;
}

function downloadsOf(response) {
  const cited = citedNumbers(response.answer);
  const routes = (response.answer_citations ?? []).map((c, i) => ({ n: i + 1, title: c.title || c.url, url: c.url || "" }))
    .filter(r => PORTAL.test(r.url));
  // An answer that cites sources lists only the routes it cites (none for "who developed it"); one citing nothing lists them all.
  const chosen = cited.size ? routes.filter(r => cited.has(r.n)) : routes;
  const seen = new Set();
  return chosen.filter(r => !seen.has(r.url) && seen.add(r.url));
}

// The evidence the ← / → tour steps through: one stop per place on the map (each lead), or the quake events.
export const tourOf = ev => (ev?.located?.length ? ev.located.filter(x => (x.lead ?? x.n) === x.n) : ev?.events ?? []);
