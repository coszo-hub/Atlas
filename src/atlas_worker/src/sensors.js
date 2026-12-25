// "Where is dissolved oxygen measured?": every sensor that measures it, from the sensor list (sensor_list.json,
// src/instrument_inventory/build_sensor_list.py) with Nereus's status now. The search returned some of the records, one
// sensor under two names, and none said which are not deployed.
import SENSOR_LIST from "./sensor_list.json" with { type: "json" };
import { nereusLive } from "./watch.js";
import { asksForPapers, isMarginQuestion, isDataAccessQuestion } from "./helpers.js";

// What a question names → the sensors that measure it, by type (and by name or designator where the type is not enough).
// A narrower one comes first and stands for the wider one that its words also match.
const PRESSURE = /^(?:pressure|bottom pressure|absolute pressure|differential pressure|self calibrating pressure|hpies)/;
const MEASURED = [
  ["dissolved oxygen", /\boxygen\b|\boptodes?\b|\bdosta\b|\bdofst\b/i, (s) => s.type === "dissolved oxygen" || /CTD-DO/.test(s.name)],
  ["pCO2", /\bp ?co2\b|\bcarbon dioxide\b/i, (s) => s.type === "pco2"],
  ["pH", /\bph\b|\bphsen\b|\bacidity\b/i, (s) => s.type === "ph" || /THSPH/.test(s.id)],
  ["nitrate", /\bnitrates?\b|\bnutrients?\b/i, (s) => s.type === "nitrate"],
  ["chlorophyll, CDOM and turbidity (fluorometers)", /\bchlorophyll\b|\bfluoromet\w*|\bcdom\b|\bfluorescence\b|\bturbidity\b/i, (s) => s.type === "fluorometer"],
  ["photosynthetically active radiation (PAR)", /\bPAR\b|\bphotosynthetic\w*/, (s) => s.type === "par"],
  ["spectral irradiance", /\birradiance\b/i, (s) => s.type === "irradiance"],
  ["optical absorption and attenuation", /\bspectrophotomet\w*|\bac-s\b|\boptaa\b|\boptical absorption\b/i, (s) => s.type === "spectrophotometer"],
  ["dissolved gases", /\bdissolved gas(?:es)?\b|\bmethane\b|\bmass spec\w*/i, (s) => /^(?:mass spectrometer|dissolved gas)$/.test(s.type)],
  ["conductivity and salinity (CTDs)", /\bctds?\b|\bconductivity\b|\bsalinity\b|\bseawater density\b/i, (s) => s.type === "ctd"],
  ["tilt", /\btilt\w*/i, (s) => /BOTPT/.test(s.id) || /tilt/.test(s.type)],
  ["absolute pressure", /\babsolute (?:seafloor )?pressure\b|\bapgs?\b/i, (s) => s.type === "absolute pressure gauge", "pressure"],
  ["differential pressure", /\bdifferential pressure\b|\bdpgs?\b/i, (s) => s.type === "differential pressure gauge", "pressure"],
  ["self-calibrated pressure", /\bself[- ]calibrat\w*|\bscprs?\b|\ba-?0-?a\b/i, (s) => /^self calibrating/.test(s.type), "pressure"],
  ["pressure", /\bpressure\b|\bbotpts?\b|\bbprs?\b|\bprest\b|\btides?\b|\btide gauges?\b/i, (s) => PRESSURE.test(s.type),
    null, "The CTDs also measure pressure and are not listed here."],
  ["ground motion (seismometers)", /\bseismomet\w*|\bseismic (?:stations?|sensors?|waves?|activity|data|signals?)\b|\bseismicity\b|\bground motion\b|\bearthquakes?\b|\baccelerom\w*|\bobs\b/i,
    (s) => /seismic|seismometer/.test(s.type) || /Accelerometer/.test(s.name)],
  ["underwater sound (hydrophones)", /\bhydrophones?\b|\bunderwater sound\b|\bocean sound\b|\b(?:ocean|ambient|underwater) noise\b|\bacoustics?\b(?! (?:rang|transponder|geode))/i, (s) => /hydrophone/.test(s.type)],
  ["currents, by the VEL3D point current meters", /\bvel3ds?\b|\b3-?d current|\bthree[- ]dimensional current/i, (s) => /VEL3D/.test(s.id) || s.type === "three dimensional current meter", "currents"],
  ["currents, by the ADCPs", /\badcps?\b|\bcurrent profil\w*/i, (s) => s.type === "adcp", "currents"],
  ["currents", /\b(?:ocean |water |bottom |deep )?currents?\b(?! (?:status|state))|\b(?:water|current) velocit\w*/i, (s) => /^(?:velocimeter|adcp|three dimensional current meter)$/.test(s.type)],
  ["vent temperature", /\b(?:vent|hydrothermal)(?: fluid)? temperatures?\b|\bthermistors?\b/i, (s) => /thermistor|camera temperature/.test(s.type) , "temperature"],
  ["temperature", /\btemperatures?\b/i, (s) => /thermistor|camera temperature/.test(s.type) || s.type === "ctd",
    null, "The seafloor pressure sensors, current meters and oxygen sensors also record temperature, as a secondary reading, and are not listed here."],
  ["images (cameras)", /\bcameras?\b|\bvideos?\b|\bimages?\b/i, (s) => /^camera$/.test(s.type)],
  ["sonar images and echoes", /\bsonars?\b|\bcovis\b/i, (s) => s.type === "sonar"],
  ["strain", /\bstrain\w*/i, (s) => /strainmeter|^das$|distributed fiber/.test(s.type)],
  ["acoustic ranges", /\bacoustic rang\w*|\btransponders?\b/i, (s) => s.type === "acoustic ranging station"],
];
const PLACES = [
  [/\baxial (?:seamount )?base\b/i, /^Axial Seamount Base/], [/\bcentral caldera\b/i, /Central Caldera/], [/\beast(?:ern)? caldera\b/i, /Eastern Caldera/],
  [/\bashes\b/i, /^ASHES/], [/\binternational district\b/i, /International District/], [/\bslope base\b/i, /^Oregon Slope Base/],
  [/\bmid[- ]?slope\b/i, /^Oregon Mid Slope/], [/\bhydrate ridge\b|\bshr\b/i, /^Southern Hydrate Ridge/], [/\bouter shelf\b/i, /^Oregon Outer Shelf/],
  [/\boffshore\b/i, /^Oregon Offshore/], [/\bshelf\b/i, /^Oregon Shelf/], [/\bcaldera\b/i, /Caldera|caldera|ASHES|International District/], [/\baxial\b/i, /Axial/],
];
const VERB = "(?:measured|recorded|monitored|observed|sensed|sampled|detected|collected|measuring|recording|monitoring)";
const MEASURES = "(?:measures?|records?|monitors?|sens(?:e|es)|observes?|samples?)";
const NOUN = "(?:sensors?|instruments?|gauges?|recorders?|meters?|stations?|probes?|packages?)";
const NAMES = "(?:seismometers?|hydrophones?|ctds?|adcps?|vel3ds?|botpts?|bprs?|apgs?|dpgs?|scprs?|cameras?|sonars?|tiltmeters?|accelerometers?|thermistors?|fluorometers?|optodes?|strainmeters?|transponders?|mass spectrometers?|spectrophotometers?)";
const ASKS = [
  new RegExp(`\\bwhere\\b(?! (?:can|could|do|would|should) i (?:get|find|download|access)\\b[^?]*\\bdata\\b).{0,80}\\b(?:${VERB}|${MEASURES}|${NOUN}|${NAMES})\\b`, "i"),
  new RegExp(`\\b(?:which|what|at what|at which) (?:sites?|locations?|places?|parts?|depths?)\\b.{0,80}\\b(?:${VERB}|${MEASURES}|have|has|${NOUN}|${NAMES})\\b`, "i"),
  new RegExp(`\\b(?:which|what) (?:\\w+ )?${NOUN} (?:that |are |is |can |do |here |on the rca )*(?:${MEASURES}|measuring|recording|monitoring)\\b`, "i"),
];
// Not a list of sensors: a time in the past, a value or an extreme, an asset's history, one instrument by its code.
const OTHER = /\b(?:was|were|did|had|highest|lowest|strongest|largest|deepest|warmest|hottest|most|least|maximum|minimum|epicent\w*|located earthquakes|serial|(?<!self[- ])calibrat(?:ed|ions?)|manufacturers?|cruises?|replaced|coszo|how (?:is|are|does|do|many)|why|when)\b|\b(?:19|20)\d\d\b/i;
const ONE_INSTRUMENT = /\b(?:AX[A-Z]{2}\d|HYS[A-Z0-9]\d?|[A-Z]{2}\d{2}[A-Z0-9]{4}(?:-\w+)*|[A-Z0-9]{5,6}\d{3}|O[1-6]B?)\b/;

export function whereMeasured(question) {
  const q = String(question || "");
  if (!ASKS.some((asked) => asked.test(q)) || OTHER.test(q) || ONE_INSTRUMENT.test(q) || asksForPapers(q) || isDataAccessQuestion(q)) return null;
  const named = MEASURED.filter(([, asked]) => asked.test(q));
  const wider = new Set(named.map(([, , , within]) => within).filter(Boolean));
  const measured = named.filter(([what]) => !wider.has(what));
  if (!measured.length) return null;
  const place = PLACES.find(([asked]) => asked.test(q));
  return { what: measured.map(([what]) => what), notes: measured.map(([, , , , note]) => note).filter(Boolean), margin: isMarginQuestion(q), place: place?.[0].exec(q)[0],
    has: (s) => measured.some(([, , is]) => is(s)) && (!place || place[1].test(s.site)) && !(isMarginQuestion(q) && s.region === "Axial Seamount") };
}

const STATUS = { OPERATIONAL: "operational", NOT_DEPLOYED: "not deployed", FAILED: "failed", RETIRED: "retired", RECOVERED: "recovered", SUPERSEDED: "superseded",
  UNCABLED: "uncabled", PARTIALLY_FUNCTIONAL: "partially functional" };
const at = (iso) => String(iso || "").slice(0, 16).replace("T", " ");

// The evidence record: the sensors by place, each with its depth and its status.
export function whereMeasuredHit(asked, live, list = SENSOR_LIST) {
  const sensors = list.sensors.map(([region, site, name, type, id, nereus, depth, status, note]) => ({ region, site, type, id, nereus, depth, status, note,
    name: /BOTPT/.test(id) && !/tilt/.test(name) ? `${name} and Tilt` : name })).filter(asked.has);
  const state = (s) => {
    const now = live?.instruments?.[s.nereus];
    if (now?.operational) return `${STATUS[now.operational] || now.operational.toLowerCase().replace(/_/g, " ")}${now.operational === "OPERATIONAL" && now.check === "BAD" ? ", but no data arriving now" : ""}`;
    if (s.status === "Unknown") return "no live status";
    return live && s.nereus ? `${s.status.toLowerCase()} on ${list.day}` : s.status.toLowerCase();
  };
  const listed = sensors.filter((s) => s.status !== "Unconfirmed"), others = sensors.filter((s) => s.status === "Unconfirmed");
  const counts = new Map(), places = new Map(), rows = [];
  for (const s of listed) {
    const now = state(s), site = /^O\d/.test(s.site) ? `Bottom pressure recorder site ${s.site}` : s.site || "Location not recorded";
    counts.set(now, (counts.get(now) || 0) + 1);
    const depth = / to /.test(s.depth) ? `profiles from ${s.depth} m` : s.depth ? `${s.depth} m` : "depth not recorded";
    const row = `- ${s.name}${s.id ? ` (${s.id})` : ""}; ${depth}; ${now}${s.note ? `, ${s.note}` : ""}`;
    rows.push({ key: (s.id || s.name.replace(`${site} `, "")).toLowerCase(), site, row, sensor: { id: s.id || s.nereus, name: s.name } });
    places.set(site, [...(places.get(site) || []), row]);
  }
  const text = [
    `Sensors that measure ${asked.what.join("; ")}${asked.place ? ` at ${asked.place}` : ""}${asked.margin ? " on the Cascadia margin" : ""}: ${listed.length} in all (${[...counts].sort((a, b) => b[1] - a[1]).map(([s, n]) => `${n} ${s}`).join(", ") || "none"}).`,
    live ? `Status is Nereus's, live at ${at(live.fetchedAt)} UTC.` : `Nereus could not be reached just now: status is from the list of ${list.day}.`,
    ...asked.notes,
    ...[...places].map(([site, lines]) => `\n${site}:\n${lines.join("\n")}`),
    others.length ? `\nNamed in documents but not tracked by Nereus, so not counted: ${others.map((s) => `${s.name} (${s.id})`).join("; ")}.` : "",
  ].filter(Boolean).join("\n");
  const states = [...counts].sort((a, b) => b[1] - a[1]).map(([s, n]) => `${n} ${s}`);
  const untracked = listed.filter((s) => s.note && !s.nereus).length;
  const one = listed.length === 1, where = asked.margin ? " on the Cascadia margin" : asked.place ? ` at ${placeName(asked.place)}` : "";
  const summary = `There ${one ? "is 1 sensor" : `are ${listed.length} sensors`}${where} that ${one ? "records" : "record"} ${asked.what.join(" or ")}: ${states.join(", ")}. `
    + (live ? `Status is from Nereus, checked at ${at(live.fetchedAt)} UTC` : `Nereus could not be reached just now, so status is from the list of ${list.day}`)
    + `${untracked ? `; ${untracked} of them ${untracked === 1 ? "is" : "are"} not on Nereus, and that status is from the operator` : ""} [1].`;
  return { chunk_id: "SENSOR-LIST", collection_id: "sensor_list", title: "RCA and COSZO sensor list", text, inventory: true, sensorList: true,
    count: listed.length, rows, summary, sites: [...places.keys()], citations: [{ source_id: "SENSOR-LIST", title: "RCA and COSZO sensor list, with Nereus's live status", url: "https://coszo.org/atlas/" }] };
}

const placeName = (place) => (/^axial$/i.test(place) ? "Axial Seamount" : /^(?:ashes|shr)$/i.test(place) ? place.toUpperCase()
  : /^caldera$/i.test(place) ? "Axial's caldera" : place.replace(/\b[a-z]/g, (c) => c.toUpperCase()));

// The answer opens with the list's own counts: a model writing them called a recovered station's list "1 live", from
// "live at 07:26 UTC". What it wrote before the first site's heading or first sensor goes.
export function withSummary(answer, hit) {
  const plain = (line) => line.replace(/[#*_:]|\[[\d,\s–-]+\]/g, "").trim().toLowerCase();
  const sites = new Set(hit.sites.map(plain)), lines = String(answer || "").split("\n");
  const start = lines.findIndex((line) => sites.has(plain(line)) || /^\s*[-*•]\s/.test(line));
  return `${hit.summary}\n\n${(start < 0 ? lines : lines.slice(start)).join("\n").trim()}`;
}

// The list's sensors an answer left out, to go after it: a long list written by the model can lose some.
export function leftOut(answer, hit) {
  const said = String(answer || "").toLowerCase(), rows = hit?.rows || [];
  // One without a designator goes by its name, which an answer shortens under the site's heading and other sites share.
  const missing = rows.filter(({ key }) => said.split(key).length - 1 < rows.filter(({ row }) => row.toLowerCase().includes(key)).length);
  return missing.length ? ["**Also on the sensor list**", ...missing.map(({ site, row }) => `${row}; ${site}`)].join("\n") : "";
}

export async function whereMeasuredRecords(asked, env, ctx) {
  const live = await nereusLive(env, ctx).catch(() => null);
  const hit = whereMeasuredHit(asked, live);
  return hit.count ? [hit] : [];
}
