// Pure helpers for the answer route, kept apart from the Worker entry so node --test can import them.
import { instrumentAsked, linkInstruction, linkPlan, withoutNamedTerms } from "./links.js";

const EXCERPT_CHARS = 280;
const MAX_EVENTS = 5_000;
const MAX_EVIDENCE_CHARS = 18_000;

// The first ~280 characters of a chunk, whitespace-normalized, cut at a word with an ellipsis when longer.
export function excerpt(text) {
  const normalized = String(text || "").replace(/\s+/g, " ").trim();
  if (normalized.length <= EXCERPT_CHARS) return normalized;
  const cut = normalized.slice(0, EXCERPT_CHARS), space = cut.lastIndexOf(" ");
  return `${(space > EXCERPT_CHARS * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…`;
}

// Papers are never excerpted to readers: their citation links to the paper, where it can be read in full.
export function publicHit(hit) {
  return {
    chunk_id: hit.chunk_id,
    collection_id: hit.collection_id,
    collection_label: hit.collection_label,
    title: hit.title,
    score: hit.score,
    citations: hit.citations || [],
    metadata: hit.metadata || {},
    excerpt: sourceKind(hit) === "scientific literature" ? "" : excerpt(hit.text),
  };
}

const DOI_URL = /^https?:\/\/(?:dx\.)?doi\.org\//i;

// One key per cited source: the id plus its URL (a PI portal record lists several routes under one id). A paper is
// keyed by its DOI link, so its abstract, its full text and another collection's copy are one numbered source.
export const sourceKey = (id, url) => (DOI_URL.test(url || "") ? `doi|${String(url).toLowerCase().replace(/^http:/, "https:")}` : `${id}|${url || ""}`);

// The paper a hit belongs to, or null: the key the full-text layer is matched on.
export function paperKey(hit) {
  if (sourceKind(hit) !== "scientific literature") return null;
  const c = (hit.citations || [])[0] || {};
  return sourceKey(c.source_id || hit.chunk_id, c.url);
}

export const FULLTEXT_COLLECTION = "literature_fulltext";
// Four passages a paper and eight in all (a paper alone may take all eight), skipping passages that mostly repeat
// the evidence (a paper's first page restates its abstract): with the question searched part by part, that brings
// every asked fact of the full-text eval questions to the model (five passages missed two of them).
const FULLTEXT_PER_PAPER = 4;
const FULLTEXT_MAX = 8;
const PASSAGE_CHARS = 1_800;
// With passages the whole prompt stays near 26,000 characters (~5,800 tokens at Groq's ~4.5 characters a token):
// Groq's free tier refuses a request over 8,000 tokens a minute, and the 34,000-character prompts were refused.
const FULLTEXT_CHARS = 14_000;   // about eight passages (11,000 cut T3's answer at the sixth)
// A papers question's link passages (up to 25 papers, ~600 characters each) get room of their own size.
const LINKS_CHARS = 28_000;
export const LINKS_COLLECTION = "literature_links";
const MAIN_WITH_FULLTEXT_CHARS = 12_000;
const REPEAT_RUN = 8;
const REPEAT_SHARE = 0.2;
const isLayer = (hit) => hit.layer === true || hit.collection_id === FULLTEXT_COLLECTION;
// Download recipes (data/DataRecipes) have room of their own too: one instrument's runs to ~7,000 characters, and the
// site page and instrument records still lead the main evidence.
export const RECIPE_COLLECTION = "data_recipes";
// Task recipes (data/TaskRecipes): a task's steps and tested script share that room with the instrument's download recipe.
export const TASK_COLLECTION = "task_recipes";
const RECIPE_CHARS = 16_000;
// Beside a task recipe, the asked instrument's download recipe has room of its own: sharing the task's, it was cut
// after the longest tasks (mixed-layer depth's 14,000 characters) before its dataset ID, and Gemma kept the example's.
const DOWNLOAD_WITH_TASK_CHARS = 8_000;
const isTask = (hit) => hit.collection_id === TASK_COLLECTION;
const isRecipe = (hit) => hit.collection_id === RECIPE_COLLECTION || isTask(hit);
// The records of every instrument of a type (typeRecords, for "what bottom pressure gauges are there") have room of
// their own: the 29 pressure records run to ~18,000 characters with their headers, and in the main evidence's 12,000
// the list stopped at O1 (O2, O4, both planned SCPRs and two planned gauges went unlisted). Such a question asks for
// no paper passages, so the main evidence keeps what is left of the prompt's ~26,000.
const INVENTORY_CHARS = 30_000;   // a site's whole list (72 instruments at Axial)
const MAIN_WITH_INVENTORY_CHARS = 6_000;
const isInventory = (hit) => hit.inventory === true;

// The keys the passage search knows a paper by: its DOI (no resolver prefix) and its catalog or document ID. A
// paper the evidence only names by DOI (an OOI page "adapted from Philip et al., 2023, doi: 10.1126/...") counts
// too: its full text answers what the summary leaves out.
const DOI_IN_TEXT = /\b10\.\d{4,9}\/[^\s"<>,;)\]]+/gi;
const mentionedDois = (hits) => hits.flatMap((hit) => (String(hit.text || "").match(DOI_IN_TEXT) || [])
  .map((doi) => doi.toLowerCase().replace(/[.]+$/, "")));

export function paperKeys(hits) {
  const keys = [];
  for (const hit of hits) {
    if (!paperKey(hit)) continue;
    for (const c of hit.citations || []) {
      if (DOI_URL.test(c.url || "")) keys.push(String(c.url).toLowerCase().replace(DOI_URL, ""));
      if (c.source_id) keys.push(String(c.source_id));
    }
  }
  return [...new Set([...keys, ...mentionedDois(hits)])].slice(0, 12);
}

// A question asking two things ("how fast ..., and how many ...") is searched part by part: ranked for the whole
// question, the passage answering its second part fell behind those answering its first.
const PART_BREAK = /,?\s+and\s+(?=(?:how|what|which|when|where|who|why)\b)|[;?]\s*/i;
export function questionParts(question) {
  const parts = String(question || "").split(PART_BREAK).map((p) => p.trim()).filter((p) => p.length > 12);
  return parts.length > 1 ? parts.slice(0, 3) : [String(question || "")];
}

// Several ranked lists, alternated: each part's best passage, then each part's next, without repeats.
export function interleave(lists) {
  const out = [], seen = new Set();
  for (let i = 0; lists.some((l) => i < l.length); i += 1) {
    for (const list of lists) {
      const hit = list[i];
      if (hit && !seen.has(hit.chunk_id)) { seen.add(hit.chunk_id); out.push(hit); }
    }
  }
  return out;
}

// Full-text passages for the papers already in the evidence, best first: at most four per paper and eight in all,
// so the layer adds to a paper's evidence and never displaces another source.
// The words a search for papers keys on when the main search found none: numbers, names and long words
// ("2021 upwelling US Pacific Northwest"), at most six, OR'd. The main search's lexical half asks for every word of
// the question, which a long question rarely matches, so its vector half alone ranked web pages ("VISIONS'21 Live
// Video") above the paper; any six distinctive words find it, and more common words make the search too slow.
const QUESTION_WORDS = new Set(["a", "an", "and", "are", "at", "be", "between", "by", "did", "do", "does", "for", "from", "has", "have",
  "how", "in", "is", "it", "its", "of", "off", "on", "or", "than", "that", "the", "their", "there", "these", "this", "to", "was",
  "were", "what", "when", "where", "which", "who", "why", "with", "long", "many", "much", "about", "during", "since", "show"]);
export function distinctiveWords(question) {
  const words = (String(question || "").match(/[A-Za-z0-9][A-Za-z0-9-]*/g) || []).filter((w) => !QUESTION_WORDS.has(w.toLowerCase()));
  const first = words[0];
  const rank = (w) => (/\d/.test(w) ? 0 : /^[A-Z]/.test(w) && w !== first ? 1 : w.length >= 7 ? 2 : 3);
  return [...new Set(words.filter((w) => rank(w) < 3))].sort((a, b) => rank(a) - rank(b)).slice(0, 6);
}

export function fullTextFor(hits, passages) {
  const papers = new Set([...hits.map(paperKey).filter(Boolean),
    ...mentionedDois(hits).map((doi) => sourceKey("", `https://doi.org/${doi}`))]);
  const seen = runsOf(hits.map((hit) => hit.text), REPEAT_RUN);
  const candidates = (passages || []).filter((p) => isLayer(p) && papers.has(paperKey(p)));
  // One paper alone may fill every slot; several share them.
  const cap = new Set(candidates.map(paperKey)).size > 1 ? FULLTEXT_PER_PAPER : FULLTEXT_MAX;
  const perPaper = new Map();
  const chosen = [];
  for (const passage of candidates) {
    const key = paperKey(passage);
    if ((perPaper.get(key) || 0) >= cap) continue;
    const own = [...runsOf([passage.text], REPEAT_RUN)];
    if (own.length && own.filter((run) => seen.has(run)).length / own.length > REPEAT_SHARE) continue;
    perPaper.set(key, (perPaper.get(key) || 0) + 1);
    chosen.push(passage);
    if (chosen.length >= FULLTEXT_MAX) break;
  }
  return chosen;
}

// The DAS experiments by the names people type, the map's own labels included (DAS21, DAS24, DAS25). The corpus
// names them by year ("2021 RCA Distributed Acoustic and Temperature Sensing experiment"), so each carries the
// words that retrieve its records (search), the text that identifies them (record), and how to name it to the
// model (about). Specific routes come before their experiment, so "MultiDAS 2025" is MultiDAS.
export const DAS_PRODUCTS = [
  { key: "multidas", asked: /\bmulti[\s-]?das\b/, record: /multidas/i,
    about: "the 2025–26 multi-span DAS dataset (MultiDAS, Nokia), part of the 2025–2026 RCA Distributed Acoustic Sensing experiment",
    search: "2025–2026 RCA Distributed Acoustic Sensing experiment DAS25 MultiDAS" },
  { key: "optodas", asked: /\bopto[\s-]?das\b/, record: /optodas/i,
    about: "the 2025–26 OptoDAS dataset, part of the 2025–2026 RCA Distributed Acoustic Sensing experiment",
    search: "2025–2026 RCA Distributed Acoustic Sensing experiment DAS25 OptoDAS" },
  { key: "das21", asked: /\bdas[\s-]?21\b|\b2021\b[^?]*\b(?:das|dts)\b|\b(?:das|dts)\b[^?]*\b2021\b|\boptasense\b|\bsilixa\b/, record: /2021 RCA Distributed Acoustic/i,
    about: "DAS21, the 2021 conventional DAS experiment (the 2021 RCA Distributed Acoustic and Temperature Sensing experiment, with OptaSense and Silixa interrogators)",
    search: "2021 RCA Distributed Acoustic and Temperature Sensing experiment OptaSense Silixa DTS" },
  { key: "das24", asked: /\bdas[\s-]?24\b|\b2024\b[^?]*\bdas\b|\bdas\b[^?]*\b2024\b|\brapid\b/, record: /2024 RCA Distributed Acoustic|\bdas24\b/i,
    about: "DAS24, the 2024 multiplexed DAS experiment (the 2024 RCA Distributed Acoustic Sensing experiment, RAPID)",
    search: "2024 RCA Distributed Acoustic Sensing experiment DAS24 dphi RAPID" },
  { key: "das25", asked: /\bdas[\s-]?25\b|\b202[56]\b[^?]*\bdas\b|\bdas\b[^?]*\b202[56]\b/, record: /2025–2026 RCA Distributed Acoustic|\bdas25\b/i,
    about: "DAS25, the 2025–2026 RCA Distributed Acoustic Sensing experiment: the 2025–26 OptoDAS and 2025–26 multi-span DAS (MultiDAS) datasets",
    search: "2025–2026 RCA Distributed Acoustic Sensing experiment DAS25 MultiDAS OptoDAS" },
];
// Field shorthand the corpus spells out. "dv/v" appears once in the OOI article on Kidiwela et al. (2026), whose
// text says "seismic velocity" and "ambient seismic noise interferometry"; in a long question the shorthand lost
// to every paper matching "Cascadia subduction zone".
// Each was checked against the corpus, where the spelled-out form is the common one (OSB 1 vs "Slope Base" 1,399;
// IDF 0 vs "International District" 604). CI and ETS match only in capitals; as words they mean other things.
const SHORTHAND = [
  { asked: /(?:\bd|δ)v\s*\/\s*v\b/i, search: "relative seismic velocity change dv/v ambient seismic noise interferometry temporal velocity variations" },
  { asked: /\bamc\b/i, search: "axial magma chamber" },
  { asked: /\bcsz\b/i, search: "Cascadia subduction zone" },
  { asked: /\bjdf\b/i, search: "Juan de Fuca" },
  { asked: /\bv?lfes?\b/i, search: "low-frequency earthquakes" },
  { asked: /\bvlfes?\b/i, search: "very low frequency earthquakes" },
  { asked: /\bsses?\b/i, search: "slow slip events" },
  { asked: /\bETS\b/, search: "episodic tremor and slip" },
  { asked: /\bnvt\b/i, search: "non-volcanic tremor" },
  { asked: /\bobss?\b/i, search: "ocean bottom seismometer" },
  { asked: /\bonc\b/i, search: "Ocean Networks Canada" },
  { asked: /\bCI\b/, search: "Cascadia Initiative" },
  { asked: /\bidf\b/i, search: "International District hydrothermal field" },
  { asked: /\bosb\b/i, search: "Oregon Slope Base" },
  { asked: /\bshr\b/i, search: "Southern Hydrate Ridge" },
  { asked: /\bzplsc?\b/i, search: "bio-acoustic sonar zooplankton" },
  { asked: /\bvp\s*\/\s*vs\b/i, search: "P-wave to S-wave velocity ratio" },
  { asked: /\bt[- ]phases?\b/i, search: "T-phase hydroacoustic" },
  { asked: /\bmorb\b/i, search: "mid-ocean ridge basalt" },
  { asked: /\brtdd\b/i, search: "real-time double-difference earthquake location" },
  { asked: /\bbprs?\b/i, search: "bottom pressure recorder" },
  { asked: /\bapgs?\b/i, search: "absolute pressure gauge" },
  { asked: /\beew\b/i, search: "earthquake early warning" },
  { asked: /\bmef\b/i, search: "Main Endeavour Field" },
  { asked: /\bgnss[- ]a\b/i, search: "GNSS-Acoustic seafloor geodesy" },
  { asked: /\bbotpt\b/i, search: "bottom pressure and tilt" },
  // Replaced, not added: the token "DAS" itself pulls in every DAS-titled paper, which buried "seismic ocean
  // thermometry" behind them even with the phrase added.
  // Kept in data questions ("How do I get the DAS data?"), whose download records the token itself finds.
  { asked: /\bdas\b/gi, search: "distributed acoustic sensing", replace: true,
    unless: /\b(?:download|get|access|available|availability|files?|data|dataset)\b/i },
];

// The words the corpus search and the evidence ranking use for a question: the question, the corpus name of a
// named DAS experiment, and spelled-out shorthand.
export function searchText(question) {
  // An acronym's plural ("CTDs", "ADCPs") is not the word the records use: "the CTDs at Southern Hydrate Ridge" found
  // no CTD record, "the CTD at" did.
  let q = String(question || "").replace(/\b([A-Z]{2,6})s\b/g, "$1").replace(/\b(ctd|adcp|bpr|auv|rov)s\b/gi, "$1");
  const extra = [namedDas(q)?.search];
  for (const x of SHORTHAND) {
    x.asked.lastIndex = 0;
    if (!x.asked.test(q) || x.unless?.test(q)) continue;
    if (x.replace) { x.asked.lastIndex = 0; q = q.replace(x.asked, x.search); } else extra.push(x.search);
  }
  const words = extra.filter(Boolean);
  return words.length ? `${q} ${words.join(" ")}` : q;
}

export const namedDas = (question) => DAS_PRODUCTS.find((p) => p.asked.test(String(question || "").toLowerCase())) ?? null;

// A question about the DAS experiments in general ("what DAS experiments were done here") names none of them, and
// the search for it found web pages and one paper (2021 whale calls) before the experiments' own records: the 2025–26
// experiment went unmentioned. Such a question gets each experiment's record (dasExperimentRecords in the Worker).
export const DAS_EXPERIMENTS = ["das21", "das24", "das25"].map((key) => DAS_PRODUCTS.find((p) => p.key === key));
export function isDasOverview(question) {
  const q = String(question || "").toLowerCase();
  return !namedDas(q) && /\b(?:das|distributed acoustic sensing)\b/.test(q)
    // The plural, or what was done: "from the 4-day DAS experiment, how many earthquakes" asks about one paper's results.
    && /\b(?:experiments|deployments|campaigns|datasets|done|conducted|carried out|history)\b/.test(q);
}

// The four DAS datasets as the RCA team names them, one download link each. The corpus lists the 2021
// experiment's six sub-folders as routes of their own (OptaSense north and south cable receive and transmit
// fibers, Silixa DAS and DTS); they share one parent folder, which is that dataset's link.
export const DAS_DATASETS = [
  { route: /piweb\.ooirsn\.uw\.edu\/das\/data\//i, title: "2021 conventional DAS (OptaSense and Silixa)", url: "http://piweb.ooirsn.uw.edu/das/data/" },
  { route: /\/das24\/data\//i, title: "2024 multiplexed DAS", url: "http://piweb.ooirsn.uw.edu/das24/data/" },
  { route: /\/das25\/data\/optodas\//i, title: "2025–26 OptoDAS", url: "http://piweb.ooirsn.uw.edu/das25/data/OptoDAS/" },
  { route: /\/das25\/data\/multidas\//i, title: "2025–26 multi-span DAS (MultiDAS)", url: "http://piweb.ooirsn.uw.edu/das25/data/MultiDAS/" },
];
export const dasDataset = (url) => DAS_DATASETS.find((d) => d.route.test(url || "")) ?? null;

// A PI portal availability record names every download route in its text ("are available to download from
// DAS25 MultiDAS (http://…); DAS25 OptoDAS (http://…)."), but carries only the first as its citation, so the
// other routes never reached the answer's sources. Each named route becomes a citation of its own.
const ROUTE_LIST = /available to download from (.+?\))\.(?:\s|$)/;
// A task recipe lists its sources the same way ("Sources: ObsPy: Trace.remove_response (https://…); …").
const SOURCE_LIST = /(?:^|\n)Sources: (.+?\))\.(?:\s|$)/;
const ROUTE = /([^;()]+?)\s*\((https?:\/\/[^\s)]+)\)/g;
export function withRouteCitations(hit) {
  const list = ROUTE_LIST.exec(String(hit.text || "")) || (isTask(hit) ? SOURCE_LIST.exec(String(hit.text || "")) : null);
  if (!list) return hit;
  const labels = new Map([...list[1].matchAll(ROUTE)].map(([, label, url]) => [url, label.trim()]));
  const cited = hit.citations || [], base = cited[0] || { source_id: hit.chunk_id };
  // The record's own citation carries the corpus name ("Shared RCA and COSZO Instruments corpus"); name its route.
  const own = cited.map((c) => (labels.has(c.url) && /shared rca and coszo instruments corpus/i.test(c.title || "") ? { ...c, title: labels.get(c.url) } : c));
  const added = [...labels].filter(([url]) => !cited.some((c) => c.url === url))
    .map(([url, title]) => ({ ...base, source_id: base.source_id || hit.chunk_id, title, url }));
  // A DAS route is cited as its dataset: the 2021 record's six sub-folders become its one link.
  const seen = new Set();
  const routes = [...own, ...added].map((c) => { const d = dasDataset(c.url); return d ? { ...c, title: d.title, url: d.url } : c; })
    .filter((c) => !c.url || (!seen.has(c.url) && seen.add(c.url)));
  return { ...hit, citations: routes };
}

// The evidence text for the prompt: each hit under a header with its source numbers.
// What kind of source a hit is, so that where sources disagree the answer can prefer the scientific literature: the
// literature collection and its full-text layer, and any record cited by a DOI (the papers RCA Information carries).
export function sourceKind(hit) {
  const collection = String(hit.collection_id || "").toLowerCase();
  if (collection === "literature" || collection === LINKS_COLLECTION || isLayer(hit) || hit.metadata?.source_row_type === "paper"
      || (hit.citations || []).some((c) => DOI_URL.test(c.url || ""))) return "scientific literature";
  if (collection === "websites") return "website";
  return null;
}

export function evidencePackage(hits, sourceNumbers) {
  const sections = [];
  // Full-text passages come last, in room of their own (eight passages of ~1,300 characters, the median page):
  // the main evidence and the passages never take each other's room.
  const room = { main: hits.some(isLayer) ? MAIN_WITH_FULLTEXT_CHARS : hits.some(isInventory) ? MAIN_WITH_INVENTORY_CHARS : MAX_EVIDENCE_CHARS,
    layer: hits.some((hit) => hit.collection_id === LINKS_COLLECTION || hit.paperList) ? LINKS_CHARS : FULLTEXT_CHARS,
    task: RECIPE_CHARS, recipe: hits.some(isTask) ? DOWNLOAD_WITH_TASK_CHARS : RECIPE_CHARS, inventory: INVENTORY_CHARS };
  for (const hit of hits) {
    const budget = isLayer(hit) ? "layer" : isTask(hit) ? "task" : isRecipe(hit) ? "recipe" : isInventory(hit) ? "inventory" : "main";
    if (room[budget] <= 0) continue;
    const refs = [...new Set((hit.citations || []).map((c) => sourceNumbers.get(sourceKey(c.source_id || hit.chunk_id, c.url))).filter(Boolean))];
    const kind = isLayer(hit) ? "scientific literature, full text" : isTask(hit) ? "task recipe" : isRecipe(hit) ? "download recipe"
      : isInventory(hit) ? "instrument inventory" : sourceKind(hit);
    const header = `${hit.title}${kind ? ` (${kind})` : ""}${refs.length ? ` | sources: ${refs.map((n) => `[${n}]`).join(" ")}` : ""}\n`;
    const text = String((isTask(hit) ? settingsShown(hit.text) : isRecipe(hit) && hits.some(isTask) ? withoutScripts(hit.text) : hit.text) || "").slice(0, isLayer(hit) ? PASSAGE_CHARS : undefined).slice(0, Math.max(0, room[budget] - header.length));
    sections.push(`${header}${text}`);
    room[budget] -= header.length + text.length + 2;
  }
  return sections.join("\n\n");
}

// Rows of a daily UW hypo71 file (yyyymmdd HHMM SS.SS latD latM lonD lonM depth MW NWR GAP DMIN RMS ERH ERZ ID PMom SMom),
// longitude degrees west. Only rows for `stamp` (yyyymmdd) with all 18 columns count, as the live count always has.
export function hypo71Rows(text, stamp) {
  return String(text || "").split(/\r?\n/).map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 18 && parts[0] === stamp);
}

export function parseHypo71Events(text, stamp) {
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
  const round = (v, d) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);
  return hypo71Rows(text, stamp).slice(0, MAX_EVENTS).map((p) => {
    const hhmm = p[1].padStart(4, "0");
    const ms = Date.UTC(+p[0].slice(0, 4), +p[0].slice(4, 6) - 1, +p[0].slice(6, 8), +hhmm.slice(0, 2), +hhmm.slice(2, 4))
      + Math.round((num(p[2]) ?? 0) * 1000);   // 60.00 s rolls into the next minute
    const lat = num(p[3]) != null && num(p[4]) != null ? num(p[3]) + num(p[4]) / 60 : null;
    const lon = num(p[5]) != null && num(p[6]) != null ? -(num(p[5]) + num(p[6]) / 60) : null;
    return { time: new Date(ms).toISOString(), lat: round(lat, 6), lon: round(lon, 6), depth_km: num(p[7]), mag: num(p[8]) };
  });
}

// The catalog is one file per UTC day, but "today" means the asker's day: in Seattle at 7 pm that is already
// tomorrow in UTC. With the asker's IANA time zone the window is their calendar day (today, yesterday, or an explicit
// YYYY-MM-DD), which spans one or two UTC files; without one (the published RCA Atlas page) it stays the UTC day.
const DAY_MS = 86_400_000;
function validZone(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; } catch { return "UTC"; }
}
const ymd = (date, tz) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
function zoneOffset(tz, ms) {   // local wall time minus UTC, in ms, at the instant ms
  const f = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return Date.UTC(+f.year, +f.month - 1, +f.day, +f.hour, +f.minute, +f.second) - Math.floor(ms / 1000) * 1000;
}
function localMidnight(day, tz) {
  const wall = Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));
  const guess = wall - zoneOffset(tz, wall);
  return wall - zoneOffset(tz, guess);   // again at the guess, in case a DST change falls between
}

// A calendar day as people write it: 2026-10-01, October 1 2026, Oct 1st, 1 October, 10/1/2026 (US order), and with
// hyphens, slashes or dots between a named month and the numbers (11-Nov-2026, the catalog's own style; Nov-11-2026;
// 2026-Nov-11), with a slip in the ordinal ("1sr") allowed. Without a year it is the latest such day up to today.
// Null for none, or for a day that does not exist (February 30).
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DAY = "(\\d{1,2})(?:st|nd|rd|th|[a-z]{1,2})?";
const SEP = "(?:\\s+|\\s*[-/.]\\s*)";
const YEAR = "(?:(?:,\\s*|\\s*[-/.]\\s*|\\s+)(20\\d{2}))?";
export function namedDay(question, today) {
  const q = String(question || "").toLowerCase();
  let y, m, d;
  let match = q.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
  if (match) [, y, m, d] = match;
  else if ((match = q.match(new RegExp(`\\b(20\\d{2})${SEP}${MONTH}${SEP}${DAY}\\b`)))) { m = MONTHS.indexOf(match[2].slice(0, 3)) + 1; [, y, , d] = match; }
  else if ((match = q.match(new RegExp(`\\b${MONTH}${SEP}${DAY}\\b${YEAR}`)))) { m = MONTHS.indexOf(match[1].slice(0, 3)) + 1; [, , d, y] = match; }
  else if ((match = q.match(new RegExp(`\\b${DAY}${SEP}(?:of\\s+)?${MONTH}${YEAR}`)))) { m = MONTHS.indexOf(match[2].slice(0, 3)) + 1; [, d, , y] = match; }
  else if ((match = q.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(20\d{2}))?\b/))) [, m, d, y] = match;
  else return null;
  const iso = (year) => `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  let day = iso(y || today.slice(0, 4));
  if (!y && day > today) day = iso(Number(today.slice(0, 4)) - 1);
  const check = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== day ? null : day;
}

// The span of time a question asks for, as [first moment, first moment after it] in UTC. Told to set END, the models gave
// "March to October 2026" the END 2026-10-01 and "1 to 15 August" 2026-08-15: the month or the day before an END that is
// not included. Days, months and years in words or ISO form, two of them as a range ("April and May 2024", "10-14
// August"), clock times on a day, and a length from a day ("for 3 days from 15 September 2026"). Null when the question
// names no span, only one clock time (an earthquake's, a video's), times of another zone, or several separate spans.
const COUNTS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, half: 0.5, the: 1 };
const UNIT_MS = { minute: 60_000, hour: 3_600_000, day: DAY_MS, week: 7 * DAY_MS };
const CLOCK = "([01]?\\d|2[0-4]):([0-5]\\d)(?::([0-5]\\d)(?:\\.\\d+)?)?\\s*z?";
const JOIN = "(?:\\s*[-–—]\\s*|\\s+(?:up\\s+)?(?:to|through|thru|until|till|and)\\s+(?:the\\s+end\\s+of\\s+)?)";
const ORDINAL = "(\\d{1,2})(?:st|nd|rd|th)?(?![\\d:.])";
const DATE_WORDS = new RegExp([
  "\\b(20\\d{2})-(\\d{2})(?:-(\\d{2}))?(?!\\d)",                                                 // 2026-10-05, 2026-10
  `\\b${ORDINAL}(?:${JOIN}${ORDINAL})?\\s+(?:of\\s+)?${MONTH}(?![a-z])(?:,?\\s+(20\\d{2}))?`,      // 5 October, 10-14 August 2026
  `\\b${MONTH}\\s+${ORDINAL}(?:${JOIN}${ORDINAL}(?!\\s+[a-z]{3,9}\\s+20))?(?:,?\\s+(20\\d{2}))?`,  // October 5, October 1 to 7, 2026
  `\\b${MONTH}(?![a-z])(?:,?\\s+(20\\d{2}))?`,                                                   // October 2026
  "(?<=\\b(?:in|for|from|to|through|throughout|during|since|and|of|between|until|till|over|all|whole|year)\\s|[-–—]\\s?)(20\\d{2})\\b(?!-\\d\\d?\\b)",   // in 2025
  `(?<!\\bDAS\\s)\\b(20\\d{2})(?=${JOIN}20\\d{2}\\b(?!-\\d)|\\s+(?:earthquakes?|quakes?|events|seismicity|data)\\b)`,   // 2015 to 2019, 2023 earthquakes
].join("|"), "gi");

const LENGTH_FOR = /\b(?:(?:for|over|lasting)\s+(?:the\s+)?(?:first\s+)?)(\d+(?:\.\d+)?|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|half)(?:\s+|-(?=\w+\s+(?:from|starting|beginning|of|period|window|span|stretch)\b))(?:an?\s+)?(minute|hour|day|week|month|year)s?\b(?!-)/i;
const LENGTH_FROM = /(?<!\bevery\s)\b(\d+(?:\.\d+)?|an?|the|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(minute|hour|day|week|month|year)s?\s+(?:from|starting|beginning|of)\b(?!\s+(?:each|every))/i;
const PART_OF = /\b(first|second|third|fourth|last|1st|2nd|3rd|4th)\s+(half|quarter)\s+(?:of|in)\s*$/i;
const FIRST_OF = /\bfirst\s+(?:(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+)?(day|week)s?\s+(?:of|in)\s*$/i;

function dateWords(q) {
  const month = (name) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  return [...q.matchAll(DATE_WORDS)].filter((m) => m[0] !== "may")   // the verb
    .map((m) => {
      const at = { from: m.index, to: m.index + m[0].length };
      if (m[1]) return { ...at, y: +m[1], m: +m[2], d: m[3] ? +m[3] : null };
      if (m[6]) return { ...at, y: m[7] ? +m[7] : null, m: month(m[6]), d: +m[4], last: m[5] ? +m[5] : null };
      if (m[8]) return { ...at, y: m[11] ? +m[11] : null, m: month(m[8]), d: +m[9], last: m[10] ? +m[10] : null };
      return m[12] ? { ...at, y: m[13] ? +m[13] : null, m: month(m[12]), d: null } : { ...at, y: +(m[14] || m[15]), m: null, d: null };
    });
}

// The question without the words of its span: its dates, clock times and length.
function besidesSpan(question) {
  let q = String(question || "");
  for (const { from, to } of dateWords(q).reverse()) q = `${q.slice(0, from)} ${q.slice(to)}`;
  return q.replace(new RegExp(`(?<![\\d:])${CLOCK}(?![\\d:])`, "gi"), " ").replace(LENGTH_FOR, " ").replace(/\b(?:\d+(?:\.\d+)?|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(?:minute|hour|day|week|month|year)s?\s+(?:from|starting|beginning)\b/i, " ");
}

export function askedSpan(question, today = new Date().toISOString().slice(0, 10)) {
  const q = String(question || ""), found = dateWords(q);
  if (!found.length || /\b(?:[ap]\.?m\.?|[pmce][sd]t|akst|pacific|local) ?(?:time)?\b/i.test(q) && /\d:\d\d|\d ?[ap]m\b/i.test(q)) return null;
  const between = (a, b) => q.slice(a.to, b.from);
  const clocks = (text) => [...text.matchAll(new RegExp(`(?<![\\d:])${CLOCK}(?![\\d:])`, "gi"))].map((m) => (+m[1] * 3600 + +m[2] * 60 + +(m[3] || 0)) * 1000);
  const [a] = found;
  let b = null, open = false;
  if (found.length === 2 && !a.last && !found[1].last
    && new RegExp(`^(?:[ T]?${CLOCK})?(?:\\s*utc)?${JOIN}$`, "i").test(between(a, found[1]))) b = found[1];
  else if (found.length > 1) return null;
  if (b && !a.y && b.y) a.y = b.y - (a.m > b.m ? 1 : 0);
  if (b && a.y && !b.y) b.y = a.y + (a.m > b.m ? 1 : 0);
  const pad = (n) => String(n).padStart(2, "0");
  if (!a.y) a.y = +today.slice(0, 4) - (`${pad(a.m)}-${pad(a.d || 1)}` > today.slice(5) ? 1 : 0);
  if (b && !b.y) b.y = a.y + (a.m > b.m ? 1 : 0);
  const real = (t) => (!t.m || (t.m >= 1 && t.m <= 12)) && [t.d, t.last].every((d) => !d || (d >= 1 && d <= new Date(Date.UTC(t.y, t.m, 0)).getUTCDate()));
  if (!real(a) || (b && !real(b))) return null;
  const first = (t) => Date.UTC(t.y, (t.m || 1) - 1, t.d || 1);
  const after = (t) => t.d ? Date.UTC(t.y, t.m - 1, (t.last || t.d) + 1) : t.m ? Date.UTC(t.y, t.m, 1) : Date.UTC(t.y + 1, 0, 1);
  let start = first(a), end = after(b || a);
  const times = clocks(q);
  const lead = q.slice(0, a.from), tail = q.slice(a.to);
  if (b) {
    const [t1, t2] = [clocks(between(a, b)), clocks(q.slice(b.to, b.to + 12))];
    if (times.length && (t1.length !== 1 || t2.length !== 1 || times.length !== 2 || !a.d || !b.d)) return null;
    if (times.length) { start += t1[0]; end = first(b) + t2[0]; }
  } else if (!times.length && a.m && !a.d && FIRST_OF.test(lead)) {   // "the first three days of September"
    const [, n, unit] = FIRST_OF.exec(lead);
    end = start + (n ? Number(n) || COUNTS[n.toLowerCase()] : 1) * UNIT_MS[unit.toLowerCase()];
  } else if (!times.length && !a.d && PART_OF.test(lead) && (!a.m || /half/i.test(PART_OF.exec(lead)[2]))) {   // "the second half of 2023"
    const [, nth, part] = PART_OF.exec(lead), of = /half/i.test(part) ? 2 : 4, i = /last/i.test(nth) ? of - 1 : /second|2/i.test(nth) ? 1 : /third|3/i.test(nth) ? 2 : /fourth|4/i.test(nth) ? 3 : 0;
    if (i >= of) return null;
    [start, end] = a.m ? (i ? [Date.UTC(a.y, a.m - 1, 16), end] : [start, Date.UTC(a.y, a.m - 1, 16)]) : [Date.UTC(a.y, i * 12 / of, 1), Date.UTC(a.y, (i + 1) * 12 / of, 1)];
  } else if (/\b(?:first|last|early|late|mid|middle|start|beginning|end|half|part)(?:\s+(?:\w+\s+){0,2}of|\s*-)?\s*$/i.test(lead)) return null;   // part of it
  else if (!a.last && (a.d || /\b(?:from|starting|beginning)\s+(?:in\s+)?$/i.test(lead))) {
    const length = q.match(LENGTH_FOR) || q.match(LENGTH_FROM);
    if (times.length && !a.d) return null;
    if (times.length === 2 && new RegExp(`${CLOCK}(?:\\s*utc)?${JOIN}${CLOCK}`, "i").test(q)) { end = start + times[1] + (times[1] <= times[0] ? DAY_MS : 0); start += times[0]; }
    else if (times.length > 1 || (times.length && !length)) return null;
    else if (length) {
      const n = Number(length[1]) || COUNTS[length[1].toLowerCase()], unit = length[2].toLowerCase();
      start += times[0] || 0;
      const s = new Date(start);
      end = unit === "month" || unit === "year" ? Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + n * (unit === "year" ? 12 : 1), s.getUTCDate(), s.getUTCHours(), s.getUTCMinutes()) : start + n * UNIT_MS[unit];
    } else open = true;
  } else if (times.length) return null;
  else open = !a.last;
  if (open) {   // "since May 2024", "from 5 October 2026 on": up to and with today. "Until", "before" and "after" set one end only.
    if (/\b(?:before|until|till|up to|prior to|after|by|to|starting|beginning)\s+(?:the\s+(?:end|start)\s+of\s+)?$/i.test(lead)) return null;
    if (/\bsince\s+(?:in\s+|on\s+)?$/i.test(lead) || /^\s*(?:on(?:wards?)?\b(?!\s+\w)|onwards?\b|(?:to|until|till|through)\s+(?:now|today|(?:the )?present|date)\b)/i.test(tail)) {
      end = Date.parse(`${today}T00:00:00Z`) + DAY_MS;
    }
  }
  return start < end ? [new Date(start), new Date(end)] : null;
}

// The span as the recipe's script writes it: its own START, END (or DAYS, HOURS, MINUTES; ORIGIN with BEFORE and AFTER;
// an earthquake search's starttime and endtime) with the asked dates in the example's form.
export function spanSettings(script, span) {
  if (!span) return [];
  const [start, end] = span, line = (name) => (String(script || "").match(new RegExp(`^${name}\\b.*=.*$`, "m")) || [""])[0].replace(/\s+#.*$/, "");
  const iso = (t) => t.toISOString(), midnight = (t) => /T00:00:00\.000Z$/.test(iso(t));
  const literal = /(["'])\d{4}-\d{2}-\d{2}(T[\d:.]+)?(Z?)\1|None|((?:datetime\.)?datetime|UTCDateTime)\(\d[^)]*\)/g;
  const as = (t) => (old, quote, clock, z, call) => call ? `${call}(${[t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes()].join(", ")})`
    : `${quote || '"'}${iso(t).slice(0, clock || !midnight(t) ? 19 : 10)}${z || ""}${quote || '"'}`;
  const put = (text, dates) => { let i = 0; return text.replace(literal, (...m) => dates[i] ? as(dates[i++])(...m) : m[0]); };
  const over = (unit) => { const n = (end - start) / unit; return Number.isInteger(n) ? n : Math.round(n * 1000) / 1000; };
  const origin = line("ORIGIN"), both = line("START *, *END"), one = line("START"), query = line("QUERY");
  if (line("CLIMATOLOGY") && end - start < 5 * 365 * DAY_MS) return [];   // its START and END are the years the climatology needs
  if (both) return [put(both, [start, end])];
  if (origin) return end - start <= 6 * UNIT_MS.hour ? [put(origin, [start]), `BEFORE, AFTER = 0, ${over(1000)}`] : [];
  if (one) return [put(one, [start]), ...[["DAYS", DAY_MS], ["HOURS", UNIT_MS.hour], ["MINUTES", UNIT_MS.minute]].filter(([n]) => line(n)).map(([n, ms]) => `${n} = ${n === "DAYS" ? Math.ceil(over(ms)) : over(ms)}`)];   // the scripts ask for whole days
  if (query) return [`starttime="${iso(start).slice(0, midnight(start) ? 10 : 19)}", endtime="${iso(end).slice(0, midnight(end) ? 10 : 19)}" in QUERY`];
  return [];
}

// The catalog's home page says how far its locations reach ("with locations up to 08-Oct-2026 11:00:00 UTC"). Later
// hours are not located yet (the site backfills them), so their daily files are empty: not quiet, uncounted.
export function locatedUntil(html) {
  const m = String(html || "").match(/locations up to\s+(\d{1,2})-([a-z]{3})-(\d{4})\s+(\d{2}):(\d{2}):(\d{2})\s*UTC/i);
  const month = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
  return month < 0 ? null : new Date(Date.UTC(+m[3], month, +m[1], +m[4], +m[5], +m[6]));
}

// A magnitude floor in a count question: "above magnitude 2" (more than 2), "M2+", "magnitude 2.5 or larger",
// "at least M 3" (2.5 and 3 included). Null when the question sets none.
export function magnitudeFloor(question) {
  const q = String(question || "").toLowerCase();
  const strict = q.match(/\b(?:above|over|greater than|larger than|bigger than|more than|exceeding)\s+(?:an?\s+)?(?:magnitude|mag|mw?)\s*(-?\d+(?:\.\d+)?)/);
  if (strict) return { value: Number(strict[1]), inclusive: false };
  const inclusive = q.match(/\b(?:at least|minimum)\s+(?:an?\s+)?(?:magnitude|mag|mw?)\s*(-?\d+(?:\.\d+)?)/)
    || q.match(/\b(?:magnitude|mag|mw?)\s*(-?\d+(?:\.\d+)?)\s*(?:\+|or (?:above|more|greater|larger|bigger|higher))/)
    || q.match(/(?:≥|>=)\s*(?:magnitude|mag|mw?)?\s*(-?\d+(?:\.\d+)?)/);
  return inclusive ? { value: Number(inclusive[1]), inclusive: true } : null;
}

export function axialDayWindow(question, { tz, now = new Date() } = {}) {
  const q = String(question || "").toLowerCase();
  if (!/axial/.test(q) || !/(how many|count|number of)/.test(q) || !/earthquake/.test(q)) return null;
  const zone = tz ? validZone(tz) : "UTC", today = ymd(now, zone);
  const named = namedDay(q, today);
  let day;
  if (named) day = named;
  else if (q.includes("yesterday")) day = ymd(new Date(localMidnight(today, zone) - DAY_MS / 2), zone);
  else if (q.includes("today")) day = today;
  else return null;
  const start = localMidnight(day, zone), next = new Date(start + DAY_MS * 1.5);
  const end = localMidnight(ymd(next, zone), zone);
  const stamps = [];
  for (let t = Date.UTC(new Date(start).getUTCFullYear(), new Date(start).getUTCMonth(), new Date(start).getUTCDate()); t < end; t += DAY_MS) {
    stamps.push(new Date(t).toISOString().slice(0, 10).replaceAll("-", ""));
  }
  const label = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "long", month: "long", day: "numeric" }).format(new Date(start));
  const zoneName = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "long" }).formatToParts(new Date(start))
    .find((p) => p.type === "timeZoneName")?.value ?? zone;
  return { day, tz: zone, today: day === today, future: day > today, start: new Date(start), end: new Date(end), stamps, label, zoneName };
}

// Every event from the fetched files ([text, stamp] pairs) that falls inside the window, in time order.
export function eventsInWindow(files, window) {
  const from = window.start.toISOString(), to = window.end.toISOString();
  return files.flatMap(([text, stamp]) => parseHypo71Events(text, stamp))
    .filter((e) => e.time >= from && e.time < to)
    .sort((a, b) => (a.time < b.time ? -1 : 1));
}

// The synthesis prompt. Sources are numbered in answer_citations order; the evidence headers carry the same
// numbers, and the model cites them as [n] so the interface can link each claim to its source (and its place).
// Inventory questions ("which seismometers are at Axial?") must list every match, so they retrieve and keep more
// evidence than a narrative question: Axial alone has eight seismic stations, past the default six. Either a
// generic word or a named instrument type counts, alongside a place.
const INSTRUMENT_WORDS = /\b(sensors?|instruments?|equipment|seismometers?|seismic stations?|hydrophones?|tiltmeters?|accelerometers?|pressure sensors?|ctds?|adcps?|cameras?|thermistors?|fluorometers?)\b/;
const PLACE_WORDS = /\b(sites?|location|located|deployed|seafloor|southern hydrate ridge|hydrate ridge|axial|caldera|ashes|international district|oregon shelf|oregon offshore|slope base|summit)\b/;

export function isInstrumentInventoryQuestion(question) {
  const q = String(question || "").toLowerCase();
  return INSTRUMENT_WORDS.test(q) && PLACE_WORDS.test(q);
}

// "Is the pressure gauge at Slope Base operational?": a question about an instrument's current state, which the
// live monitor answers (the map card's own check) and no corpus record can.
export function isStatusQuestion(question) {
  const q = String(question || "").toLowerCase();
  // "Since when has it been recording?" asks for its history, not whether it records now.
  if (DATE_RANGE.test(q)) return false;
  if (/\b(?:operational|operating|working|online|offline|running|functioning|status|down|broken|healthy|recording|transmitting|streaming)\b/.test(q)) return true;
  // "Are there gaps in the BOTPT data at the central caldera?": its live check and the Watcher's row say it stopped on
  // 28 Oct 2026, which Gemma, without them, said the evidence did not state. Not how to fill or handle gaps.
  return /\b(?:gaps?|outages?|stopped|missing data|data loss)\b/.test(q) && !/\b(?:fill\w*|interpolat\w*|handl\w*|how (?:do|to|can|should|does))\b/.test(q);
}
// A question about the span of an instrument's data: its deployments answer it (the asset records), not the period a
// download service happens to hold, which Gemma gave instead (ERDDAP from 2015-04-01 for a CTD deployed in 2014).
const DATE_RANGE = /\b(?:date range|since when|start(?:s|ed)? and end|data record|been recording|first data|how long has|what years?|which years?)\b/i;
export const isDateRangeQuestion = (question) => DATE_RANGE.test(String(question || ""));
// OOI reference designators (RS01SLBS-MJ01A-06-PRESTA101, RS01SBPS-PC01A-4A-CTDPFA103, RS01SUM2-MJ01B-CTDPFA110), and
// the OO seismic stations EarthScope serves (AXEC1, HYSB1), which Nereus does not track: their waveform is checked.
// What a status question asks about, without the words that ask it: "Is the CTD at Southern Hydrate Ridge online?"
// ranked the CTD's record 48th, "the CTD at Southern Hydrate Ridge" 7th.
const STATUS_TERMS = /\b(?:is|are|was|were|it|they|still|currently|right now|now|operational|operating|working|online|offline|running|functioning|status|down|broken|healthy|recording|transmitting|streaming)\b/gi;
export const statusSearch = (question) => String(question || "").replace(STATUS_TERMS, " ").replace(/[?]/g, " ").replace(/\s+/g, " ").trim();

// The instrument types a status question can name, and the words their records use: only instruments of the type
// asked are checked live ("the CTD at Southern Hydrate Ridge" checks no ADCP). A question naming none checks all.
const INSTRUMENT_TYPES = [
  [/\bctds?\b|conductivity/i, /\bctd|conductivity/i], [/seismo|seismic station/i, /seismi/i], [/pressure|\bbpr|\bbotpt|tide gauge/i, /pressure|tidal|\bbotpt|\bprest/i],
  // The VEL3D point current meters ("where are the VEL3D sensors") before the ADCPs, which "current meter" also asks.
  [/hydrophone/i, /hydrophone/i], [/\bvel3d|\b3-?d current|three[- ]dimensional current/i, /\b3-?d current|three-dimensional current|\bvel3d/i],
  [/\badcps?\b|current meter|currents/i, /\badcp|velocity|current/i], [/camera/i, /camera/i],
  [/fluorometer|chlorophyll|cdom/i, /fluorometer|chlorophyll|cdom/i], [/oxygen|\bdo\b/i, /oxygen|\bdosta|\bctd-do/i], [/tilt/i, /tilt/i],
  [/thermistor|temperature/i, /thermistor|temperature|\btmpsf/i], [/sonar|covis/i, /sonar|covis/i], [/\bph\b/i, /\bph\b|\bphsen/i],
  [/spectrometer|mass spec/i, /spectrometer/i], [/profiler/i, /profiler/i], [/\bdas\b|fiber|fibre/i, /\bdas\b|fiber|fibre|distributed acoustic/i],
];
export function askedType(question) {
  const q = String(question || "");
  return INSTRUMENT_TYPES.filter(([asked]) => asked.test(q)).map(([, record]) => record);
}

// "Which CTD sensors are in the network?": one instrument type across the whole array. The search found web pages
// about the cruise CTD rosette and none of the 16 CTD records; such a question gets every record of the type
// (typeRecords in the Worker). A question naming a site is left to the inventory search, which keeps to the site.
const SPECIFIC_PLACE = /southern hydrate ridge|hydrate ridge|axial|caldera|ashes|international district|oregon shelf|oregon offshore|slope base|summit|mid slope|endurance|newport|\bshr\b|\bosb\b/i;
const TYPE_SEARCH = ["CTD", "seismometer seismic station", "pressure", "hydrophone", "3D current meter", "ADCP current", "camera", "fluorometer", "oxygen",
  "tilt", "temperature", "sonar", "pH", "spectrometer", "profiler", null];   // in INSTRUMENT_TYPES order; DAS has its own (isDasOverview)
export function typeInventory(question) {
  const q = String(question || "");
  if (SPECIFIC_PLACE.test(q) || isDasOverview(q)) return null;
  // The type is what the listing asks for, within a few words of it: "which CTD sensors", "how many pressure sensors",
  // "list all the hydrophones"; not "which fault drains the overpressured reservoir".
  // The type is counted as instruments: plural ("seismometers") or followed by "sensors", "gauges"…; not "what
  // temperature", "what depths were the hydrophones", "papers used COVIS data".
  const listed = (asked) => new RegExp(`\\b(?:which|what|list|all|every|how many|where are)\\W+(?:[\\w-]+\\W+){0,2}?(?:${asked.source})[\\w-]*?(?:s\\b|\\s+(?:sensors?|instruments?|gauges?|stations?|recorders?|meters?|probes?|packages?|devices?)\\b)`, "i").test(q);
  const i = INSTRUMENT_TYPES.findIndex(([asked]) => listed(asked));
  return i >= 0 && TYPE_SEARCH[i] ? { search: `${TYPE_SEARCH[i]} instrument`, record: INSTRUMENT_TYPES[i][1], margin: isMarginQuestion(q),
    coszo: /\bcoszo\b/i.test(q) } : null;
}

// The Cascadia margin is the subduction zone off Oregon (Slope Base, Hydrate Ridge, the shelf and slope sites);
// Axial Seamount is on the Juan de Fuca Ridge, 400 km west, so "the pressure gauges in the Cascadia region" are not
// its BOTPTs or SCPRs. A record is Axial's by its name or its Location line (International District, ASHES).
const MARGIN = /\bcascadia\b|\bcsz\b|\boregon margin\b|\bcontinental (?:margin|slope|shelf)\b|\bsubduction zone\b/i;
const AXIAL_PLACE = /\baxial\b|\bashes\b|\binternational district\b|\b(?:central|eastern) caldera\b/i;
// "Which pressure gauges are part of COSZO?": the records whose Projects line names COSZO. Gemma, given all 29
// pressure records, left out the Slope Base and Hydrate Ridge tidal gauges, which COSZO shares with the RCA.
export function isCoszoRecord(hit) {
  return /\bCOSZO\b/.test((String(hit.text || "").match(/^Projects: (.*)$/m) || [])[1] || "");
}

// A question about the margin that also names Axial ("is Axial part of the Cascadia margin?") is left alone.
export const isMarginQuestion = (question) => MARGIN.test(String(question || "")) && !AXIAL_PLACE.test(String(question || ""));
// The records a margin question drops when they are Axial's: instrument and asset records, and site pages.
const PLACED_COLLECTIONS = new Set(["instruments", "ooi_asset_management", "websites"]);
export const offMargin = (hit) => PLACED_COLLECTIONS.has(hit.collection_id) && isAxialRecord(hit);

// An asset-management type summary (every VEL3D, by make and model, then one line an instrument) on the margin: the
// Axial instruments' lines (RS03) go, and the count and makes are those left. Gemma, given the whole summary, listed
// Axial's current meters for "the VEL3D sensors at Cascadia slope", one as the Slope Base deep profiler's.
export function marginAssets(hit) {
  const text = String(hit.text || "");
  const head = /^The RCA has \d+ cabled (.+?) instruments in OOI asset-management\..*$/m.exec(text);
  if (!String(hit.chunk_id || "").startsWith("ooi_assets_type_") || !head) return hit;
  const lines = text.split("\n").filter((line) => !/^- RS03/.test(line));
  const kept = lines.filter((line) => line.startsWith("- ")).length;
  const summary = `The RCA has ${kept} cabled ${head[1]} instruments on the Cascadia margin in OOI asset-management; those at Axial Seamount, on the Juan de Fuca Ridge, are left out.`;
  return { ...hit, text: lines.map((line) => (line === head[0] ? summary : line)).join("\n") };
}

export function isAxialRecord(hit) {
  const location = (String(hit.text || "").match(/^Location: (.*)$/m) || [])[1] || "";
  return AXIAL_PLACE.test(`${hit.title || ""}\n${location}`);
}

// "What is the serial number of the SCPR?", "when was the BOTPT last recovered?", "what was deployed on Visions 25?",
// "which instruments are deeper than 2500 m?": OOI asset-management metadata (the ooi_asset_management collection).
// Its records are a few hundred among 22,000, so the main search ranks web pages about the same instrument above
// them; such a question also searches that collection (assetRecords in the Worker).
const ASSET_WORDS = /\b(?:serial|s\/n|firmware|calibrat\w*|coefficients?|deploy\w*|redeploy\w*|recover\w*|cruises?|visions|manufactur\w*|make and model|(?:what|which)\s+(?:model|make)|who makes|made by|deeper|deepest|how deep|shallower|shallowest|junction box(?:es)?|j-?box(?:es)?|timeline|history|changes?|changed|swapp?\w*|replaced|where|locat\w*|positions?|coordinates?|latitude|longitude|depths?|date range|since when|start(?:s|ed)? and end|data record|been recording|first data|how long has)\b/i;
// Where an instrument is: its deployments' positions and depths are in its asset record ("where is the SCPR at Axial
// Seamount?" otherwise found only a paper's position for an earlier unit, recovered in 2014).
const LOCATION_WORDS = /\b(?:where|locat\w*|positions?|coordinates?|latitude|longitude|depths?|how deep)\b/i;
// What the records of components from papers and pages answer; a location question asking none of it leaves them out.
const SOURCED_WORDS = /\b(?:serial|s\/n|components?|gauges?|parts?|history|earlier|previous|before|first|original|20[01]\d)\b/i;
// Makes and models ask the same records: "which CTDs are Sea-Bird SBE 16plus?".
const MAKERS = /\b(?:sea-?bird|sbe\s?\d+\w*|teledyne|rdi|aanderaa|nortek|sunburst|satlantic|wet ?labs|g[uü]ralp|paroscientific|nobska|kongsberg|simrad|hti|benthos|sonardyne|imagenex|nanometrics|turner)\b/i;
// "Self-calibrating" names the SCPR; it asks nothing about calibrations.
const unnamed = (question) => String(question || "").replace(/\bself[- ]calibrating\b/gi, " ");
export const isAssetQuestion = (question) => ASSET_WORDS.test(unnamed(question)) || MAKERS.test(String(question || ""));

// The asset-management chunks a question needs, by id, from the directory the asset builder writes
// (asset_directory.json): the named instrument's record (and its calibrations when asked), else the record of every
// instrument of the named type, a site's deployment counts, a year's cruises, the depth bands asked about.
// The RCA's places as questions name them, and the asset-management sites (TOC_L2) each one means.
const ASSET_PLACES = [
  [/\baxial (?:seamount )?base\b/i, /^Axial Base/], [/\bcentral caldera\b/i, /^Central Caldera/],
  [/\beast(?:ern)? caldera\b/i, /^Eastern Caldera/], [/\bashes\b/i, /^ASHES/],
  [/\binternational district (?:vent field )?1\b|\bint1\b/i, /^International District Vent Field 1/],
  [/\binternational district (?:vent field )?2\b|\bint2\b/i, /^International District Vent Field 2/],
  [/\binternational district\b(?!\s*(?:vent field\s*)?[12])/i, /^International District/],
  [/\bslope base\b|\bosb\b/i, /^Oregon Slope Base/], [/\bsouthern hydrate\b|\bhydrate ridge\b|\bhydrate summit\b|\bshr\b/i, /^Southern Hydrate/],
  [/\boregon offshore\b|\boffshore\b/i, /^Oregon Offshore/], [/\boregon shelf\b|\bshelf\b/i, /^Oregon Shelf/],
  [/\baxial\b/i, /^(?:Axial|Central Caldera|Eastern Caldera|ASHES|International District)/],
];
// Within a place, the platform a question names.
const ASSET_PLATFORMS = [[/\bshallow profiler\b|(?<!\b(?:than|below|above|under|over|beyond|to|from|of|at)\s)\b200[- ]?m(?:eters?|etres?)?\b(?! (?:deep|below|depth|water))|\b200 m platform\b/i, /Shallow Profiler/], [/\bdeep profiler\b/i, /Deep Profiler/],
  [/\bseafloor\b|\bbenthic\b/i, /Seafloor|Benthic|Caldera|ASHES|International District/]];
// Instrument words and the asset-management instrument types (vocab "Instrument") they mean.
const ASSET_TYPES = [
  [/\bctds?\b/i, /^CTD$/], [/\badcps?\b|\bcurrent profilers?\b|\bvelocity profilers?\b/i, /ADCP|Velocity Profiler/],
  [/\bbotpts?\b|\bbpts?\b|bottom pressure and tilt|\btilt\b/i, /^Bottom Pressure and Tilt$/],
  // The absolute SCPR (ASCPR) is a campaign instrument carried by ROV, not the cabled SCPR.
  [/\bscprs?\b|(?<!absolute\s)self[- ]calibrating pressure/i, /^Self-Calibrating Pressure Recorder$/],
  [/\baccelerometers?\b|\bscta\b/i, /Accelerometer/], [/\ba-0-a\b|\ba0a\b/i, /^A-0-A/],
  [/broadband hydrophones?/i, /^Broadband Acoustic Receiver/], [/low[- ]frequency hydrophones?/i, /^Low Frequency Acoustic Receiver/],
  [/\bhydrophones?\b/i, /Hydrophone/], [/broadband (?:ocean bottom )?seismometers?|\bobsbb\b/i, /^Broadband Ocean Bottom Seismometer$/],
  [/short[- ]period (?:ocean bottom )?seismometers?|\bobssp\b/i, /^Short-Period Ocean Bottom Seismometer$/],
  [/\bseismometers?\b|\bobs\b/i, /Seismometer/], [/\boxygen\b|\boptodes?\b|\bdosta\b/i, /^Dissolved Oxygen$/],
  [/\bph\b/i, /pH/], [/\bpco2\b/i, /pCO2/], [/fluorometers?|chlorophyll|\bcdom\b/i, /Fluorometer/],
  [/\bhd (?:video )?camera\b|\bcamhd\b/i, /^HD Digital Video Camera$/], [/\bcameras?\b/i, /Camera/],
  [/\bcovis\b|vent imaging sonar/i, /^Vent Imaging Sonar$/], [/\bsonars?\b|echosounders?/i, /Sonar/],
  [/\b(?:tidal |tide )?pressure (?:sensors?|gauges?)\b|\bprest\b/i, /^Tidal Seafloor Pressure$|^A-0-A Pressure Sensor$/],
  [/temperature arrays?|\btmpsf\b|diffuse vent/i, /Temperature Array/], [/\btemperature sensors?\b/i, /^Temperature Sensor$/],
  [/spectrophotometers?|\boptaa\b|\bac-s\b/i, /^Spectrophotometer$/], [/mass spectrometers?/i, /^Mass Spectrometer$/],
  [/current meters?|velocity meters?|\bvel3d\b/i, /3-D Single Point Velocity Meter/], [/\bhpies\b|inverted echo/i, /Inverted Echo Sounder/],
  [/osmo\w*/i, /^Osmosis-Based Water Sampler$/], [/dna sampler|\bppsdn\b/i, /DNA Sampler/],
  [/transponders?|\bfetch\b/i, /^Acoustic Transponders$/], [/\btrhph\b|resistivity/i, /Temperature and Resistivity/],
  [/\bthsph\b|in[- ]situ chemistry|vent fluid chemistry/i, /In-situ Chemistry/], [/\brasfl\b|interactive sampler|fluid sampler/i, /Interactive Sampler/],
  [/benthic fluid flow|\bflobn\b/i, /^Benthic Fluid Flow$/], [/\bprofilers?\b(?!\s+\w*\s*(?:ctd|oxygen|fluorometer|ph|par))/i, /^Profiler vehicle/],
];
// Types only the asset records know by these words: they do not change the download answers. "Current meter" is also the
// shallow profilers' single point meter, and "the pressure at ASHES", with no instrument named, is the seafloor gauges.
const ASSET_ONLY_TYPES = [
  [/\bpar\b|photosynthetically/i, /^Photosynthetically Available Radiation$/], [/\birradiance\b|\bspkir\b/i, /^Spectral Irradiance$/],
  [/\bnitrate\b|\bnutnr\b/i, /^Nitrate$/], [/(?<!3-?d )\bcurrent meters?\b|\bvelpt\b/i, /^Single Point Velocity Meter$/],
];
const PLAIN_PRESSURE = [/\bpressure\b/i, /^Bottom Pressure and Tilt$|^Tidal Seafloor Pressure$/];
const CALIBRATION_WORDS = /\bcalibrat\w*|\bcoefficients?\b/i;
// A node a question names: its code (LJ03A, MJ03F, PC03A, SF03A, DP03A, PN03B) or a junction box at a place.
const NODE_CODE = /\b(?:LJ|MJ|LV|PN|PC|SF|DP)\d{2}[A-Z]\b/gi;
const NODE_WORDS = /\bjunction box(?:es)?\b|\bj-?box(?:es)?\b|\bnodes?\b/i;
const CRUISE_WORDS = /\bcruises?\b|\bvisions\b|\bexpeditions?\b|\b(?:deployed|recovered|installed) (?:on|during|in)\b/i;
const SITE_COUNT_WORDS = /\b(?:most|often|how many (?:times|deployments)|number of deployments|redeploy\w*)\b/i;
const MAX_ASSET_CHUNKS = 6;

// A question about getting data ("how do I download data from the shallow profiler at Slope Base?"); a named DAS
// dataset has its own download routes (namedDas).
// A request for code for a task ("write a script to plot the waveform of an Axial earthquake at AXCC1"): the task
// recipe (task_recipes.json, build_task_recipes.py) whose task words and instrument words it both has, the one whose
// task and instrument words it has most of. Asking for code, how to do it, or the task itself ("plot …") counts as a request.
const TASK_REQUEST = /\b(?:scripts?|code|python|programs?|notebooks?|functions?|how (?:do|can|would|should|could) (?:i|we|you|one)|how to|write|make|show me)\b|^\s*(?:please\s+)?(?:plot|compute|calculate|make|draw|show|detect|remove|filter)\b/i;
// Words any task may draw ("plot the noise at AXCC1") count only between tasks with the same specific words.
const GENERIC_TASK_WORD = /^(?:plot\w*|figures?|graphs?|visuali[sz]\w*)$/;
// In code mode (the chat's Code toggle) every question asks for code, in whatever words.
// Words that only name an instrument are not a task. Asked to download each sensor's data by its name, 23 of 146
// questions went to a task: "Tidal Pressure Gauge" to de-tiding, "Current Meter" to the currents tasks,
// "Spectrophotometer" to the hydrophone spectrogram, "Benthic Package" to the event package, "Thermistor" to the vent
// temperature task and "Tiltmeter" to the BOTPT tilt task. The name phrases are left out of the task words; the words
// that ask for a task ("currents", "an event package", "the tides") still count.
const INSTRUMENT_NAME_WORDS = new RegExp("\\b(?:tidal (?:seafloor )?pressure(?: (?:gauges?|sensors?|recorders?))?|"
  + "(?:3-?d |point |single[- ]point )?current meters?|benthic (?:experiment )?packages?|spectrophotometers?|"
  + "(?:vent fluid )?thermistors?(?: arrays?)?|tiltmeters?)\\b", "gi");

export function taskRecipeIds(question, tasks, { code = false } = {}) {
  const q = String(question || "");
  if (!code && !TASK_REQUEST.test(q)) return [];
  const asked = q.replace(INSTRUMENT_NAME_WORDS, "instrument");   // for the task words only: names are instrument words
  const found = (pattern, text = asked) => [...new Set((text.match(new RegExp(pattern, "gi")) || []).map((w) => w.toLowerCase()))];
  const score = (words) => { const specific = words.filter((w) => !GENERIC_TASK_WORD.test(w)).length; return specific ? specific * 100 : words.length; };
  // Its instrument words count too: "the noise PSD of the AXCC1 hydrophone" is the hydrophone's task, not the seismometer's.
  const scored = (tasks || []).filter((t) => new RegExp(t.about, "i").test(q))
    .map((t) => [t, score(found(t.task)), found(t.about, q).length * 100])
    .filter(([, n]) => n > 0).map(([t, n, m]) => [t, n + m]).sort((a, b) => b[1] - a[1]);
  return scored.length ? [scored[0][0].chunk_id] : [];
}

// The keywords choose the wrong recipe for about one request in six ("which way HYSB1's horizontals point"), so the model
// is asked too, by the recipes' names (asked for a number it was often one off). It cannot be asked alone: it finds a
// task in plain requests for an instrument's data. Where the two differ it chooses between them.
const taskName = (task) => task.chunk_id.replace(/^task_/, "");
export function recipeChoicePrompt(question, tasks, instruments = []) {
  return "Tested scripts, each with its name and what it does:\n" + tasks.map((t) => `${taskName(t)}: ${t.title}`).join("\n")
    + "\nnone: the request asks for something no script above does, or only to download an instrument's data\n\nRequest: " + question
    + (instruments.length ? `\n(The instrument its words fit: ${instruments.map((i) => `${i.name}, ${i.refdes}`).join("; or ")})` : "")
    + "\n\nWhich script does the request ask for? Judge by what it wants worked out and by the kind of instrument it names; the script's places, dates and thresholds can be changed. Answer with the script's name only.";
}
export async function chosenTask(question, tasks, keyed, ask, instruments = []) {
  if (!keyed && /\bdownload|\bget (?:the |some )?(?:raw )?data\b/i.test(question)) return null;
  const choose = async (some) => {
    const answer = String(await ask(recipeChoicePrompt(question, some, instruments)));
    return [...some].sort((a, b) => b.chunk_id.length - a.chunk_id.length).find((t) => answer.includes(taskName(t)))?.chunk_id || null;
  };
  const picked = await choose(tasks);
  if (!picked || !keyed || picked === keyed) return picked || keyed;
  return await choose(tasks.filter((t) => [picked, keyed].includes(t.chunk_id))) || keyed;
}

// A task answer's script is the task recipe's tested script with the model's settings: its top-level constants
// (STATION, START, VARIABLES ...), each as the model wrote it. The model is asked for those lines only: copying 60 lines
// it dropped a quote now and then (protocol="tabledap, response="csv"), left the example's values in, or wrote a script of
// its own without the recipe's settings. A setting the model broke (an odd number of double quotes, a bracket left open)
// keeps the recipe's. An answer cut off at the model's token limit inside the block keeps all but its last line's.
const PYTHON_BLOCK = /```python\n([\s\S]*?)```/;
const SITE_PLACES = { RS01SUM1: [44.57, -125.15], RS01: [44.53, -125.39], RS03AX: [45.83, -129.75], RS03: [45.94, -130.0], CE02: [44.64, -124.31], CE04: [44.37, -124.95] };
const OPEN_PYTHON_BLOCK = /```python\n([\s\S]*?)(?:```|$)/;
function settings(code) {
  const lines = code.split("\n"), found = new Map();
  const opened = (line) => {
    const bare = line.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, "").replace(/#.*$/, "");
    return (bare.match(/[([{]/g) || []).length - (bare.match(/[)\]}]/g) || []).length;
  };
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^([A-Z][A-Z0-9_]*(?:\s*,\s*[A-Z][A-Z0-9_]*)*)\s*=(?!=)/.exec(lines[i]);
    if (!m) continue;
    let end = i, depth = opened(lines[i]);
    while (depth > 0 && end + 1 < lines.length) { end += 1; depth += opened(lines[end]); }
    const name = m[1].replace(/\s+/g, "");
    if (!found.has(name)) found.set(name, { start: i, end, text: lines.slice(i, end + 1) });
    if (depth > 0) found.delete(name);
    else i = end;
  }
  return found;
}
// Beside a task recipe, the instrument's download recipe gives its dataset, stream and variables, not another script to copy.
const withoutScripts = (text) => String(text || "").replace(/```python\n[\s\S]*?```\n?/g, "").replace(/^Tested \d{4}-\d\d-\d\d: the script ran .*\n?/gm, "");
// What the model sees of a task's script: its settings, with their comments. With the whole script before it, it copied
// that now and then, example values and all; the steps say what the rest does.
export function settingsShown(recipeText) {
  const text = String(recipeText || ""), tested = PYTHON_BLOCK.exec(text), change = (/^To change:.*$/m.exec(text) || [])[0];
  if (!tested || !change) return text;
  const at = [...settings(tested[1])].filter(([name]) => name.split(",").some((n) => new RegExp(`\\b${n}\\b`).test(change))).map(([, where]) => where);
  if (!at.length) return text;
  const lines = tested[1].split("\n"), keep = new Set();
  for (const { start, end } of at) {
    for (let i = start; i <= end; i += 1) keep.add(i);
    for (let i = start - 1; i >= 0 && /^#/.test(lines[i]); i -= 1) keep.add(i);
    for (let i = end + 1; i < lines.length && /^\s*#/.test(lines[i]); i += 1) keep.add(i);
  }
  return text.replace(PYTHON_BLOCK, () => `The script's settings, with its example's values:\n\`\`\`python\n${lines.filter((_, i) => keep.has(i)).join("\n")}\n\`\`\``);
}
export function withTestedScript(answer, recipeText) {
  const tested = PYTHON_BLOCK.exec(String(recipeText || "")), written = OPEN_PYTHON_BLOCK.exec(String(answer || ""));
  if (!tested) return answer;
  if (!written) return `${String(answer).trimEnd()}\n\n${tested[0]}`;   // no setting changed: the script as it is
  const cut = !written[0].endsWith("```"), last = written[1].split("\n").length - 1;
  const mine = new Map([...settings(written[1])].filter(([, at]) => !cut || at.end < last)), lines = tested[1].split("\n");
  const balanced = (text) => text.every((line) => (line.replace(/\\"/g, "").match(/"/g) || []).length % 2 === 0);
  const change = (/^To change:.*$/m.exec(String(recipeText)) || [])[0];   // its other constants (a table of visits, a URL) are not settings
  const named = (name) => !change || name.split(",").some((n) => new RegExp(`\\b${n}\\b`).test(change));
  const edits = [...settings(tested[1])].filter(([name]) => mine.has(name) && named(name) && balanced(mine.get(name).text))
    .sort((a, b) => b[1].start - a[1].start);
  // pandas and ERDDAP both read "3h"; "3hours" and "1 day" fail in one or the other (a script that says "1day" itself needs that form)
  const period = (text) => text.map((line) => line.replace(/^(AVERAGE\s*=\s*")(\d+)\s*(hour|day)s?"/i, (m, head, n, unit) =>
    unit.toLowerCase() === "hour" ? `${head}${n}h"` : /"1day"/.test(tested[1]) ? `${head}${n}day"` : `${head}${n}D"`));
  for (const [name, at] of edits) lines.splice(at.start, at.end - at.start + 1, ...period(mine.get(name).text));
  // The site's latitude and longitude follow from the dataset chosen, so they are not left to the model.
  const dataset = lines.map((line) => /^(?:DATASET|PROFILER)\s*=\s*["'](?:ooi-)?([a-z0-9]{8})/i.exec(line)).find(Boolean)?.[1].toUpperCase();
  const place = Object.entries(SITE_PLACES).find(([site]) => dataset?.startsWith(site))?.[1];
  if (place) lines.forEach((line, i) => { lines[i] = line.replace(/^LAT(\s*,\s*LON)?\s*=\s*[-\d.]+(?:\s*,\s*[-\d.]+)?/, (_, lon) => lon ? `LAT, LON = ${place.join(", ")}` : `LAT = ${place[0]}`); });
  return String(answer).replace(OPEN_PYTHON_BLOCK, () => "```python\n" + lines.join("\n") + "```");
}

// What the Worker works out from the question for the model: the asked span as the script's own settings, a distance in
// REGION's degrees, a band in Hz, and the instrument its words fit.
const codeBlock = (lines) => `\`\`\`python\n${lines.join("\n")}\n\`\`\``;
const askedRadius = (question) => {   // REGION's radius in degrees, from km or miles
  const m = question.match(/\b(\d+(?:\.\d+)?)\s?(km|kilomet(?:er|re)s?|miles?)\b/i);
  return m && [m[0], Math.round(m[1] * (/^k/i.test(m[2]) ? 1 : 1.609) / 11.12) / 10];
};
const eventMagnitude = (question) => {   // "the M5.6 earthquake of 24 June 2026": searched a little lower, the catalogue may have 5.59
  const m = question.match(/\b(?:the|an?)\s+(?:magnitude|M[wL]?)\s?(\d(?:\.\d+)?)\s+(?:earthquake|quake|event)\b(?!s)/i);
  return m && [m[0], String(Math.round((m[1] - 0.3) * 10) / 10)];
};
const askedMagnitude = (question) => {   // the smallest magnitude wanted: "M4.5 or larger", "M5+", "above magnitude 6"
  const m = question.match(/\b(?:magnitudes?|M[wL]?)\s?(?:of\s)?(\d(?:\.\d+)?)(?:\s?\+|\s(?:(?:or|and)\s)(?:larger|greater|above|more|over|up|bigger|higher|stronger)\b)/i)
    || question.match(/\b(?:at least|above|over|(?:larger|greater|bigger|stronger) than|≥|>=?)\s?(?:a\s)?(?:magnitude|M[wL]?)\s?(\d(?:\.\d+)?)\b/i);
  return m && [m[0], m[1]];
};
const kiloHertz = (question) => question.match(/\b(\d+(?:\.\d+)?)\s*(?:khz)?\s*(?:-|–|to|and)\s*(\d+(?:\.\d+)?)\s*khz\b/i);
function settingHints(question, recipeText, instruments, today) {
  const has = (name) => new RegExp(`^${name}\\b`, "m").test(recipeText);
  const radius = has("REGION") && askedRadius(question);
  const khz = has("FMIN") && kiloHertz(question);
  return { span: spanSettings((PYTHON_BLOCK.exec(recipeText) || [])[1], askedSpan(question, today)),
    hints: (radius ? `${radius[0]} is ${radius[1]} degrees, the unit of REGION's radius. ` : "")
      + (khz ? `${khz[0]} is ${khz[1] * 1000} to ${khz[2] * 1000} Hz. ` : "")
      + (instruments.length ? `The question's words fit ${instruments.length > 1 ? "these instruments" : "this instrument"}: ${instruments.map((i) => `${i.name}, ${i.refdes} (an ERDDAP dataset of its own would be ooi-${i.refdes.toLowerCase()})`).join("; ")}. Where a setting names an instrument the question asks for, use ${instruments.length > 1 ? "the one it means" : "this one"}, in the script's form. ` : "") };
}

// The settings as a form to fill in, a line each: the question's words, then the value they ask for. Asked for the changed
// lines of a script, Qwen wrote most of them out, a value of its own among them now and then; a line without the question's
// words is dropped here, and the span is the Worker's own.
const formNames = (recipeText, span) => {
  const tested = PYTHON_BLOCK.exec(String(recipeText || "")), change = (/^To change:.*$/m.exec(String(recipeText || "")) || [])[0];
  if (!tested || !change) return null;
  const own = new Set([...settings(span.join("\n")).keys()]);
  return new Map([...settings(tested[1])].filter(([name]) => !own.has(name) && name.split(",").some((n) => new RegExp(`\\b${n}\\b`).test(change))));
};
// Each setting as the script has it, with its comments: the lines after it up to the next, and any above it.
function settingLines(recipeText, names) {
  const lines = PYTHON_BLOCK.exec(recipeText)[1].split("\n");
  return [...names.values()].map(({ start, end }) => {
    let from = start, to = end;
    while (from > 0 && /^#/.test(lines[from - 1])) from -= 1;
    while (/^\s+#/.test(lines[to + 1] || "")) to += 1;
    return lines.slice(from, to + 1).join("\n");
  }).join("\n");
}
export function settingsFormPrompt({ question, evidence, recipeText, instruments = [], today = new Date().toISOString().slice(0, 10) }) {
  const { span, hints } = settingHints(question, recipeText, instruments, today), names = formNames(recipeText, span);
  if (!names?.size) return null;
  const list = [...names.keys()].map((name) => name.replace(/,/g, ", ")), change = /^To change:.*$/m.exec(recipeText)[0];
  return `Retrieved RCA Atlas evidence:\n\n${evidence}\n\n---\nThe record marked (task recipe) has a tested Python script; its settings are to be fitted to a question. These are the settings, with the example's values:\n${settingLines(recipeText, names)}\n${change}\n\nFill in a form, one line of three parts for each setting, in the same order: the setting's name, the question's own words about it, and the value those words ask for.\nAn example of the form, for another script and the question "weekly mean oxygen at 80 m, gaps over 3 days marked":\nMIN_GAP_DAYS | gaps over 3 days | 3\nAVERAGE | weekly mean | "7D"\nSMOOTH | none | keep\nJudge each setting by its comment. Where the question has no words about a setting, write none | keep: the script's own value was tested. The script's own values are only its example: one that does not fit the question's words must be changed. Write a value in the script's own form (a string stays a string, a list a list), whole, on one line and with no comment. Use only station codes, channels, dataset IDs and variable names the evidence gives. ${hints}${span.length ? `The time is already set (${span.join("; ")}). ` : ""}Today is ${today} (UTC).\n\nThe question: ${question}\n\nWrite only the form's ${list.length} line${list.length > 1 ? "s" : ""}, for ${list.join("; ")}.`;
}
const wordsOf = (text) => (String(text || "").toLowerCase().match(/[a-z]{3,}|\d+(?:\.\d+)?/g) || [])
  .filter((w) => !["the", "and", "for", "with", "from"].includes(w)).map((w) => /^\d/.test(w) ? String(Number(w)) : w);
// Python's kind of a value, and the parts of a list or tuple (none of them nested).
const kindOf = (v) => /^(?:None|True|False)$/.test(v) ? "word" : /^[-+]?[\d.]+(?:e-?\d+)?$/i.test(v) ? "number" : /^(["'])(?:(?!\1).)*\1$/.test(v) ? "string"
  : /^\[.*\]$/s.test(v) ? "list" : /^\(.*\)$/s.test(v) ? "tuple" : /^(?:\{.*\}|dict\(.*\))$/s.test(v) ? "dict" : /^[\w.]+\(.*\)$/s.test(v) ? "call" : "";
const partsOf = (v) => v.split(/,(?![^([{]*[)\]}])/).map((x) => x.trim()).filter(Boolean);
const bare = (v) => v.replace(/^(["'])(.*)\1$/s, "$2");
// A value in the example's form: a list for a comma-separated string or the other way round, a word without its quotes, a
// number or a date in them. Null when it is something else altogether.
function inForm(value, example) {
  const want = kindOf(example), text = bare(value).trim();
  if (text === "None" || (want !== "string" && /^(?:list|tuple|call)$/.test(kindOf(text)))) value = text;   // quotes around the whole value
  const have = kindOf(value);
  if (example === "None") return kindOf(text) === "number" ? text : have ? value : /^[\w.?*:-]+$/.test(value) ? `"${value}"` : null;
  if (value === "None") return value;
  if (want === "call") {
    const [, call] = /^([\w.]+)\(/.exec(example), t = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?)?Z?$/.exec(text);
    if (have === "call") return value;
    return !t ? null : /UTCDateTime/.test(call) ? `${call}("${text.replace(" ", "T")}")` : `${call}(${t.slice(1).filter(Boolean).map(Number).join(", ")})`;
  }
  if (want === "string") return have === "list" ? `"${partsOf(value.slice(1, -1)).map(bare).join(",")}"` : have === "string" ? value : /^[\w.?*:, -]+$/.test(value) ? `"${value}"` : null;
  if (want === "number") return kindOf(text) === "number" ? text : null;
  const pair = /^\[\s*\(/.test(example) && /^\D*([\d.]+)\D+([\d.]+)\D*$/.exec(value);   // one band, for a list of them
  if (pair) return `[(${pair[1]}, ${pair[2]})]`;
  if (want === "list" && (have === "string" || !have) && /^\[\s*["']/.test(example)) return `[${partsOf(text).map((v) => `"${bare(v)}"`).join(", ")}]`;
  if (want === "list" || want === "tuple") return have === "list" || have === "tuple" ? value : null;
  return have === want ? value : null;
}
function editsApart(a, b) {   // Levenshtein's distance
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i += 1) {
    const last = row; row = [i];
    for (let j = 1; j <= b.length; j += 1) row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return row[b.length];
}
export function filledSettings(form, { question, recipeText, instruments = [], refdes = [], today = new Date().toISOString().slice(0, 10) }) {
  const { span } = settingHints(question, recipeText, [], today), names = formNames(recipeText, span);
  if (!names) return null;
  // Once the span is set, its words decide nothing else: "for 30 minutes" is not the averaging too.
  const asked = new Set(wordsOf(question)), beside = span.length ? new Set(wordsOf(besidesSpan(question))) : asked;
  const uncommented = (line) => /^((?:[^#"']|"[^"]*"|'[^']*')*)#/.exec(line)?.[1] ?? line;
  const tested = (name) => names.get(name).text.map(uncommented).join("\n").replace(/^[^=]*=\s*/, "").trim();
  const shown = (name) => settingLines(recipeText, new Map([[name, names.get(name)]]));   // with its comments: the values it can take
  const rows = String(form || "").split("\n").map((row) => row.split("|").map((x) => x.trim())).filter((row) => row.length >= 2);
  const nameOf = (text) => text.replace(/[\s`*]+|^[-\d.]+/g, "");
  const whole = (name) => names.has(name) ? name : [...names.keys()].find((n) => n.split(",").includes(name));   // STATION, of NETWORK, STATION
  const known = rows.filter(([left]) => whole(nameOf(left)));
  if (!known.length && rows.length !== names.size) return null;
  const found = new Map();
  (known.length ? known : rows).forEach(([left, ...rest], i) => {
    const name = known.length ? nameOf(left) : [...names.keys()][i], all = whole(name), example = partsOf(tested(all));   // the rows in order, unnamed
    const words = rest.length > 1 ? rest[0] : "", value = (rest.length > 1 ? rest.slice(1).join("|") : rest[0]).replace(/\|\s*$/, "").trim().replace(/^`+|`+$/g, "").replace(/^[A-Z][A-Z0-9_, ]*=(?!=)\s*/, "").trim().replace(/^(["'])None\1$/, "None");
    if (!value || /^["']?(?:keep|none given)\b/i.test(value) || (value === "None" && !/\bNone\b/.test(shown(all)))) return;
    if (/^(?:OUTPUT|CATALOG|SOURCE|CABLE|FIBER|EXPERIMENT)$/.test(all) && !shown(all).includes(`"${bare(value)}"`)) return;
    // The row must rest on the question: on its words, a code or number of its own, or the instrument they name.
    const own = (value.match(/[A-Z]{2,}[A-Z0-9]*\d\w*/g) || []).some((code) => new RegExp(`\\b${code}\\b`, "i").test(question))
      || instruments.some((it) => value.toUpperCase().includes(it.refdes));
    const said = /^\W*none\W*$/i.test(words) ? [] : wordsOf(words), numbers = said.length && said.every((w) => /^\d/.test(w));
    const from = /\d{4}-\d\d/.test(value) ? asked : beside;
    if (!own && !(numbers ? said.every((w) => from.has(w)) : said.some((w) => from.has(w)))) return;
    // An earthquake's own time and place are the catalogue's to give, unless the question has its clock time.
    if (/^EVENTS?$/.test(all) && names.has("QUERY") && !/\d:\d\d/.test(question)) return;
    let fitted;
    if (all.includes(",")) {
      const mine = partsOf(/^[([].*[)\]]$/s.test(value) ? value.slice(1, -1) : value), at = all.split(",").indexOf(name), set = found.get(all)?.parts || [...example];
      if (at >= 0) set[at] = inForm(mine[mine.length === set.length ? at : 0] || "", example[at]);
      else if (mine.length === set.length) mine.forEach((v, j) => { set[j] = inForm(v, example[j]); });
      else if (all === "NETWORK,STATION" && mine.length === 1) set[1] = inForm(mine[0], example[1]);   // the station alone
      else return;
      if (set.some((v) => v === null)) return;
      fitted = { parts: set, text: set.join(", ") };
    } else fitted = { text: inForm(value, tested(all)) };
    if (fitted.text && fitted.text !== tested(all)) found.set(all, { ...fitted, words: words.replace(/^["'“]+|["'”]+$/g, "") });
  });
  // The stations the question names are the script's, whatever the form made of them.
  const codes = [...new Set((question.toUpperCase().match(/\b(?:AX(?:AS|BA|CC|EC|ID)\d|HYS(?:B1|1[1-4]))\b/g) || []))];
  for (const name of codes.length ? ["NETWORK,STATION", "STATIONS"].filter((n) => names.has(n)) : []) {
    const example = tested(name), now = found.get(name)?.text || example;
    if (name === "STATIONS" ? codes.every((c) => now.includes(c)) && found.has(name) : now.includes(codes[0])) continue;
    const text = name === "STATIONS" ? (kindOf(example) === "list" ? `[${codes.map((c) => `"${c}"`).join(", ")}]` : `"${codes.join(",")}"`) : `"OO", "${codes[0]}"`;
    if (text !== example) found.set(name, { text, words: codes.join(", ") });
  }
  // A band in kHz, in the script's Hz.
  const khz = names.has("FMIN,FMAX") && kiloHertz(question);
  if (khz) found.set("FMIN,FMAX", { text: `${khz[1] * 1000}, ${khz[2] * 1000}`, words: khz[0] });
  const radius = found.get("REGION") && askedRadius(question);
  if (radius) found.get("REGION").text = found.get("REGION").text.replace(/,\s*[\d.]+\s*\)$/, `, ${radius[1]})`);
  // Where to search is the question's: a centre far from Axial for "at the Axial hydrophones", or for no place at all, is invented.
  const centre = found.has("REGION") && !radius && /\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)/.exec(found.get("REGION").text);
  if (centre) {
    const near = Math.abs(centre[1] - 45.95) < 2 && Math.abs(Math.abs(centre[2]) - 130) < 2;
    const place = wordsOf(found.get("REGION").words).filter((w) => /^[a-z]/.test(w) && beside.has(w) && !/^(?:axial|earthquakes?|quakes?|events?|magnitude|hydrophones?|seismometers?|stations?)$/.test(w) && !MONTHS.includes(w.slice(0, 3)));
    if (!near && !place.length) found.delete("REGION");
  }
  // A seafloor ADCP's bins are not the example platform's: with no depth asked, all of them (less the top tenth of the water).
  const adcp = names.has("DEPTHS") && /^["'](CE02|CE04|RS\d\d)\w{4}-(?:LJ|MJ)/i.exec(found.get("DATASET")?.text || "");
  if (adcp && !/\d\s?(?:m|met(?:er|re)s?)\b/i.test(question)) found.set("DEPTHS", { text: { CE02: "(10, 80)", CE04: "(60, 580)" }[adcp[1].toUpperCase()] || "(0, 3000)", words: "" });
  // An instrument's code with a letter lost or changed ("lj1c" for "lj01c") is the one it is nearest to.
  for (const row of found.values()) row.text = row.text.replace(/\b(?:RS|CE)\d\d[A-Z]{2,5}\d?-[A-Z]{1,3}\d{1,3}[A-Z]?-[A-Z0-9]{1,3}-[A-Z0-9]{8,11}\b/gi, (code) => {
    const mine = code.toUpperCase();
    if (!refdes.length || refdes.includes(mine) || recipeText.toUpperCase().includes(mine)) return code;
    const [best, next] = refdes.filter((known) => known.slice(-3) === mine.slice(-3)).map((known) => [editsApart(mine, known), known]).sort((x, y) => x[0] - y[0]);
    return best?.[0] <= 2 && !(next?.[0] <= best[0]) ? (code === code.toLowerCase() ? best[1].toLowerCase() : best[1]) : code;
  });
  const magnitude = askedMagnitude(question);
  if (magnitude && names.has("MIN_MAGNITUDE")) found.set("MIN_MAGNITUDE", { text: magnitude[1], words: magnitude[0] });
  const least = magnitude || eventMagnitude(question);
  if (least && names.has("QUERY")) {
    const row = found.get("QUERY"), text = (row?.text || tested("QUERY")).replace(/(minmagnitude["']?\s*[=:]\s*)[\d.]+/, `$1${least[1]}`);
    if (text !== tested("QUERY")) found.set("QUERY", { text, words: row?.words || least[0] });
  }
  // A profiler's CTD against a fixed one: which of the two instruments the question names is on the moving profiler.
  const moving = instruments.filter((it) => /-(?:SF|DP)\d/.test(it.refdes)), still = instruments.filter((it) => !moving.includes(it));
  if (names.has("PROFILER") && names.has("FIXED") && moving.length === 1 && still.length === 1) {
    for (const [name, [it]] of [["PROFILER", moving], ["FIXED", still]]) found.set(name, { text: `"ooi-${it.refdes.toLowerCase()}"`, words: found.get(name)?.words });
  }
  const lines = [...names.keys()].filter((name) => found.has(name)).map((name) => {
    const { text, words } = found.get(name), quoted = wordsOf(words).some((w) => asked.has(w));
    return `${name.replace(/,/g, ", ")} = ${text}${quoted ? `   # asked: ${words.replace(/["`]/g, "")}` : ""}`;   // an odd quote mark there lost the whole line
  });
  const query = span.find((s) => / in QUERY$/.test(s));
  if (query) {
    const at = lines.findIndex((line) => /^QUERY\b/.test(line)), base = at >= 0 ? lines[at] : names.has("QUERY") && `QUERY = ${tested("QUERY")}`;
    const [, start, end] = /starttime="([^"]*)", endtime="([^"]*)"/.exec(query);
    if (base) lines.splice(at >= 0 ? at : lines.length, 1, base.replace(/(starttime["']?\s*[=:]\s*)["'][^"']*["']/, `$1"${start}"`).replace(/(endtime["']?\s*[=:]\s*)["'][^"']*["']/, `$1"${end}"`));
  }
  return [...span.filter((s) => s !== query), ...lines.map((line) => line.replace(/^(REGION\s*=\s*\(\s*[\d.]+\s*,\s*)(1\d\d)/, "$1-$2"))];   // every place here is west
}
// The answer with its script where the model put SCRIPT (or wrote code all the same), or after its first paragraph.
export function withFilledSettings(answer, lines) {
  const text = String(answer || ""), block = codeBlock(lines);
  if (OPEN_PYTHON_BLOCK.test(text)) return text.replace(OPEN_PYTHON_BLOCK, () => block).replace(/^\W*SCRIPT\W*$\n?/m, "");
  if (/^\W*SCRIPT\W*$/m.test(text)) return text.replace(/^\W*SCRIPT\W*$/m, () => `\n${block}\n`).replace(/\n{3,}/g, "\n\n");
  const [first, ...rest] = text.trim().split(/\n\s*\n/);
  return [first, block, ...rest].join("\n\n");
}

// Code mode with no tested recipe for the question: say which tasks have one, rather than write untested code.
export function codeModeAnswer(tasks) {
  return "Code mode writes code only from tested recipes, and none matches this question. Tasks with a tested recipe:\n"
    + (tasks || []).map((t) => `- ${t.title}`).join("\n")
    + "\nAsk for one of these, naming the instrument, place and time; or name an instrument to get a script that downloads its data.";
}

// Code and task requests about the sensors taken off the geophysical list (removal_request/: dissolved oxygen, pH, pCO2,
// nitrate, fluorometers, PAR, spectral irradiance, AC-S, bio-acoustic sonars) get one fixed answer. Questions about the
// instruments themselves (where, status, calibrations, papers, where their data are) are answered as before.
export const NON_GEOPHYSICAL_ANSWER = "We currently do not provide any information related to non geophysical tasks.";
// "backscatter", "attenuation" and "carbonate" alone are also the ADCPs', the seismometers' and Hydrate Ridge's words.
const NON_GEOPHYSICAL = new RegExp("\\b(?:(?:dissolved )?oxygen|optodes?|hypoxi\\w*|anoxi\\w*|deoxygenat\\w*|omz|p ?co2|co2|carbon dioxide|"
  + "ph(?!\\.? ?d\\b)|acidification|aragonite|calcite|alkalinity|co2sys|pyco2sys|carbonate (?:system|chemistry|saturation|ions?)|corrosive (?:water|days?)\\w*|"
  + "nitrates?|nitraclines?|nutriclines?|nutrients?|suna|isus|chlorophyll\\w*|chl-?a|fluoromet\\w*|fluorescence|cdom|phytoplankton|(?:algal|spring|plankton) blooms?|"
  + "turbidity|(?:optical|particulate|particle) backscatter|nepheloid|bbp|photosynthetic\\w*|euphotic|(?:sun)?light (?:attenuation|penetration|extinction|levels?|profiles?)|"
  + "(?:spectral |downwelling )?irradiance|spectrophotomet\\w*|ac-?s|optical (?:absorption|attenuation)|beam attenuation|"
  + "bio-?acoustic\\w*|zooplankton|krill|echograms?|(?:diel )?vertical migrations?|ek[68]0|"
  + "(?:dosta|dofst|phsen|pco2[wa]|nutnr|flort|flord|flntu|flcdr|parad|spkir|optaa|zplsc)\\w*)\\b", "i");
const NON_GEOPHYSICAL_CASED = /\bPAR\b|\bDO (?:sensors?|data|concentrations?|levels?|profiles?|saturation)\b|\bO2\b/;   // not "par", "do", nor the benchmark O2
const TASK_VERB = "(?:plot|graph|comput|calculat|estimat|deriv|detect|remov|filter|correct|convert|analy[sz]|process|compar|cross-?check|validat|integrat|"
  + "averag|smooth|interpolat|grid|bin|fit|visuali[sz]|draw|quality[- ]control|despik)\\w*";
const NON_GEOPHYSICAL_REQUEST = [
  // code, unless it is an instrument's own code ("what is the reference code of the oxygen sensor")
  /\b(?:scripts?|python|matlab|jupyter|notebooks?|snippets?)\b|(?<!\b(?:reference|instrument|sensor|site|node|platform|station|ooi|class|series|type)\s)(?<!\bwhat(?:'s| is| are) the\s)\bcode\b|\b(?:write|create|give me|need|want) (?:me )?an? (?:\w+ )?(?:program|function|recipe)\b/i,
  new RegExp(`^\\s*(?:please\\s+)?(?:can|could|would|will) you\\s+(?:please\\s+)?(?:help me\\s+)?${TASK_VERB}\\b`, "i"),
  new RegExp(`^\\s*(?:please\\s+)?(?:help me\\s+)?(?:to\\s+)?${TASK_VERB}\\b`, "i"),
  new RegExp(`\\b(?:how (?:do|can|would|should|could) (?:i|we|you|one)|how to|i (?:want|need|would like|'d like) to|help me)\\s+(?:\\w+\\s+){0,2}?${TASK_VERB}\\b`, "i"),
  /\b(?:make|draw|show|give|create|generate|produce|build)\s+(?:me\s+|us\s+)?(?:\S+\s+){0,5}?(?:plots?|figures?|graphs?|charts?|echograms?|time series|profiles?|sections?|spectr(?:a|um))\b/i,
];
export function isNonGeophysicalRequest(question, { code = false } = {}) {
  const q = String(question || "");
  const named = NON_GEOPHYSICAL.test(q) || (NON_GEOPHYSICAL_CASED.test(q) && !coszoSensorIds(q).length);
  return named && !asksForPapers(q) && (code || NON_GEOPHYSICAL_REQUEST.some((asked) => asked.test(q)));
}

// The COSZO sensors a question names that have no OOI code: the absolute pressure benchmarks O1-O6 and O2B (Cook et
// al., 2023) when it is about pressure ("O2" alone may be oxygen), and a planned cabled sensor by its site and type
// ("the Oregon Mid Slope absolute pressure gauge"). Their recipe IDs (COSZO-BPR-O1, COSZO-OO-CZMID-APG).
const COSZO_SITES = [[/\bmid[- ]?slope\b|\bCZMID\b/i, "CZMID"], [/\bouter shelf\b|\bCZOSH\b/i, "CZOSH"],
  [/\b(?:oregon )?offshore\b|\bCZOFF\b/i, "CZOFF"], [/(?<!outer )\bshelf\b|\bCZSHF\b/i, "CZSHF"]];
const COSZO_TYPES = [[/\babsolute pressure|\bAPGs?\b/i, "APG"], [/\bdifferential pressure|\bDPGs?\b/i, "DPG"],
  [/\bself[- ]calibrating|\bSCPRs?\b/i, "SCPR"], [/\bGSSM\b|geodetic (?:and|&) seismic/i, "GSSM"],
  [/\bCOBSO\b|\bbroadband seismom|\bstrong[- ]motion|\bseismometers?\b|\bOBS\b/i, "COBSO"],
  [/\blow[- ]frequency hydrophones?\b|\bHYDLF\b|\bhydrophones?\b/i, "HYDLF"],
  [/\bcurrent meters?\b|\bVEL3D\b|\bcurrents?\b/i, "VEL3D"]];
export function coszoSensorIds(question) {
  const q = String(question || "");
  const benchmarks = /\b(?:pressure|BPRs?|benchmarks?|ASCPR|recorders?|geodesy)\b/i.test(q)
    ? [...new Set(q.match(/\bO(?:2B|[1-6])\b/g) || [])].map((s) => `COSZO-BPR-${s}`) : [];
  const site = COSZO_SITES.find(([asked]) => asked.test(q));
  const types = site ? COSZO_TYPES.filter(([asked]) => asked.test(q)).map(([, code]) => `COSZO-OO-${site[1]}-${code}`) : [];
  // "absolute pressure" is not also the differential gauge; "low-frequency hydrophone" names one type.
  return [...benchmarks, ...types.slice(0, 1)];
}

// A download recipe with no OOI service among its routes (a UC San Diego pressure benchmark, a planned COSZO sensor, a
// seismometer EarthScope serves) names every way to its data. General pages on getting OOI data beside it (the M2M API, "accessible
// through the OOI data portal", BOTPT data "now available online") led answers to say its data are there too; they
// give way to it. Papers stay.
const OOI_ACCESS = /\b(?:OOI|M2M)\b|oceanobservatories/i;
const ACCESS_WORDS = /\bM2M\b|\bAPI\b|\bdata (?:portal|explorer)\b|\bdownload\w*|\baccessible through\b|\bavailable (?:online|through|via)\b/i;
export function withoutOffRouteAccess(hits, access) {
  const recipes = (access || []).filter((hit) => hit.collection_id === RECIPE_COLLECTION && !String(hit.chunk_id).startsWith("recipe_type_"));
  if (!recipes.length || recipes.some((hit) => /oceanobservatories/i.test(hit.text || ""))) return hits;
  return (hits || []).filter((hit) => {
    const text = `${hit.title || ""}\n${hit.text || ""}`;
    return sourceKind(hit) === "scientific literature" || !OOI_ACCESS.test(text) || !ACCESS_WORDS.test(text);
  });
}

export function isDataAccessQuestion(question) {
  const q = String(question || "");
  // Or a request for code ("a Python script for the Axial Base CTD temperature in March 2025"), which may name no data.
  return ((/\b(?:download|access|get|retrieve|obtain|fetch)\b/i.test(q)
    && /\b(?:data|datasets?|files?|recordings?|time series|waveforms?|images?|videos?)\b/i.test(q))
    || /\b(?:scripts?|code|python|matlab)\b/i.test(q)) && !namedDas(q);
}

// The OOI sites ("RS01SBPS") whose data a question asks for: those of the instruments at the place and platform it
// names, of the type it names when it names one. A place with no platform named is its seafloor site when it has
// one, as for asset questions ("the Axial Base CTD"). At most three.
// The instruments a data access question points at: those at the place, platform, node (MJ03F) or site code
// (RS03CCAL) it names, of the type it names if any, else of the OOI classes its words name ("pressure" is the bottom
// pressure and tilt, A-0-A and SCPR); a place alone means its seafloor instruments, not its moorings' profilers.
// typed says a type was named.
function accessInstruments(question, directory) {
  const q = String(question || "");
  const places = ASSET_PLACES.find(([asked]) => asked.test(q));
  const platform = ASSET_PLATFORMS.find(([asked]) => asked.test(q));
  const nodes = new Set((q.match(NODE_CODE) || []).map((code) => code.toUpperCase()));
  const sites = new Set((q.match(/\b(?:RS|CE)\d{2}[A-Z0-9]{4}\b/gi) || []).map((code) => code.toUpperCase()));
  if (!directory || (!places && !platform && !nodes.size && !sites.size)) return { instruments: [], typed: false };
  let instruments = directory.instruments.filter((i) => (!places || places[1].test(i.site)) && (!platform || platform[1].test(i.site))
    && (!nodes.size || nodes.has(i.refdes.split("-")[1])) && (!sites.size || sites.has(i.refdes.split("-")[0])));
  const types = ASSET_TYPES.filter(([asked]) => asked.test(q)).map(([, type]) => type);
  // The question's own words, less those naming the place or platform ("shallow profiler" is no "Velocity Profiler").
  const rest = [places, platform].reduce((text, found) => (found ? text.replace(new RegExp(found[0].source, "gi"), " ") : text), q);
  const words = (rest.toLowerCase().match(/\b[a-z]{5,}\b/g) || []).filter((w) => !/^(?:download|access|retrieve|obtain|where|which|there|profilers?|platforms?|moorings?|seafloor|script|python|between)$/.test(w));
  const matched = (i) => words.filter((w) => new RegExp(`\\b${w}\\b`, "i").test(i.instrument)).length;
  let typed = instruments.filter((i) => types.some((type) => type.test(i.instrument)));
  if (!typed.length) typed = instruments.filter((i) => matched(i) > 0);
  // The classes that match most of its words: "bottom pressure" is the Bottom Pressure and Tilt, not the Ocean Bottom
  // Seismometer; "broadband hydrophone" is not the low-frequency one.
  const best = Math.max(0, ...typed.map(matched));
  if (best > 0) typed = typed.filter((i) => matched(i) === best);
  if (typed.length) instruments = typed;
  if (places && !platform && !nodes.size) { const fixed = instruments.filter((i) => !/Profiler/.test(i.site)); if (fixed.length) instruments = fixed; }
  // A shallow profiler mooring holds the profiler vehicle (node SF) and the 200 m platform (PC): "the shallow profiler's
  // CTD" is the vehicle's, "the 200 m (platform) CTD" the platform's. Asked for the vehicle's, the platform's came first.
  if (platform && /Shallow Profiler/.test(platform[1].source)) {
    const part = /\b200[- ]?m|\bplatforms?\b/i.test(q) ? /^[^-]+-PC/ : /^[^-]+-SF/;
    instruments = [...instruments.filter((i) => part.test(i.refdes)), ...instruments.filter((i) => !part.test(i.refdes))];
  }
  return { instruments, typed: typed.length > 0 };
}

// Every instrument of the type a data access question names when it names no place, platform, node or site ("how do I
// download oxygen sensor data?"): the type's overview recipe lists them all, where each is and its easiest route.
export function typeOnlyInstruments(question, directory) {
  const q = String(question || "");
  if (!directory || ASSET_PLACES.some(([asked]) => asked.test(q)) || ASSET_PLATFORMS.some(([asked]) => asked.test(q))
      || (q.match(NODE_CODE) || []).length || /\b(?:RS|CE)\d{2}[A-Z0-9]{4}\b/i.test(q)) return [];
  const types = ASSET_TYPES.filter(([asked]) => asked.test(q)).map(([, type]) => type);
  if (types.length) return directory.instruments.filter((i) => types.some((type) => type.test(i.instrument))).map((i) => i.refdes);
  // Else the classes that match most of its words ("pressure" is the BOTPT, the tidal gauges, the HPIES, A-0-A and SCPR).
  const words = (q.toLowerCase().match(/\b[a-z]{5,}\b/g) || []).filter((w) => !/^(?:download\w*|access|retrieve|obtain|where|which|there|sensors?|instruments?|datasets?|files|script|python|between|could|would|about|their)$/.test(w));
  const matched = (i) => words.filter((w) => new RegExp(`\\b${w}\\b`, "i").test(i.instrument)).length;
  const best = Math.max(0, ...directory.instruments.map(matched));
  return best ? directory.instruments.filter((i) => matched(i) === best).map((i) => i.refdes) : [];
}

// A question about which way a seismometer's horizontal components point ("how are the seismometers at Axial
// oriented?", "the azimuth of AXEC3", "orientation issues", "which stations have disoriented components").
export function isOrientationQuestion(question) {
  const q = String(question || "");
  return /\b(?:(?:dis|mis|re)?orient\w*|azimuths?|(?:mis)?align\w*|(?:mis)?rotat\w*|which way)\b/i.test(q)
    && /\b(?:seism\w*|obs|stations?|components?|channels?|horizontals?|geophones?|(?:AX|HY|CZ)[A-Z]{1,3}\d)\b/i.test(q);
}

// "Which channels does AXEC1 record?", "what are the channels and sample rates at HYSB1?": a seismic station's channels.
export const asksStationChannels = (question) => /\bchannels?\b|\bsampl(?:e|ing) rates?\b/i.test(String(question || ""))
  && /\b(?:seism\w*|obs|stations?|(?:AX|HY|CZ)[A-Z]{1,3}\d)\b/i.test(String(question || "")) && !isOrientationQuestion(question);

// An orientation question that asks which stations are wrong ("which stations have misoriented components?", "not
// oriented to north", "alignment issues"), not how they all point.
export function isOrientationIssueQuestion(question) {
  return isOrientationQuestion(question)
    && /\b(?:(?:dis|mis)orient\w*|misalign\w*|misrotat\w*|rotated|not (?:\w+ )?(?:oriented|aligned|pointing)|north|issues?|problems?|errors?|wrong|bad|incorrect|disagree\w*|inconsistent)\b/i.test(String(question || ""));
}

// The OO stations an orientation question names (AXEC3) or that are at the place it names (Southern Hydrate Ridge):
// a place's seismometers by reference designator, each to its EarthScope station through instrument_ids.json, where
// both go to one instrument record.
export function orientationStations(question, directory, instrumentIds) {
  const { named, atPlace } = orientationStationParts(question, directory, instrumentIds);
  return [...new Set([...named, ...atPlace])];
}

// The stations an orientation question asks about by the place it names (none when it names no place).
export function placeStations(question, directory, instrumentIds) {
  if (!isOrientationQuestion(question)) return [];
  // A question naming stations ("does AXCC1 have an orientation issue?") is answered for them only: given the whole
  // summary, Gemma answered and then listed every misoriented station.
  const named = [...new Set(String(question || "").match(new RegExp(STATION_SOURCE, "g")) || [])];
  return named.length ? named : orientationStationParts(question, directory, instrumentIds).atPlace;
}

// The orientation summary cut to a place's stations: each "Label: STA (...), STA (...)." list keeps those stations
// (none left reads "none"), and each station's epoch line is kept only for them. Asked about Axial, a model copies the
// summary's list of every station with an issue (HYS11 too) into its first sentence however it is told not to.
export function orientationForStations(text, stations) {
  if (!stations.length) return String(text || "");
  const keep = new Set(stations);
  return String(text || "").split("\n").flatMap((line) => {
    const epoch = line.match(/^- OO\.([A-Z0-9]+) /);
    if (epoch) return keep.has(epoch[1]) ? [line] : [];
    const list = line.match(/^((?:Seismometers|Earlier seismometer epochs)[^:]*: )(.*)\.$/);
    if (!list || list[2] === "none") return [line];
    const items = [...list[2].matchAll(/([A-Z0-9]+) \([^()]*\)/g)].filter((m) => keep.has(m[1])).map((m) => m[0]);
    return [`${list[1]}${items.length ? items.join(", ") : "none"}.`];
  }).join("\n");
}

function orientationStationParts(question, directory, instrumentIds) {
  const q = String(question || "");
  const stationOf = new Map(Object.entries(instrumentIds || {}).filter(([id]) => /^EARTHSCOPE-OO-/.test(id))
    .map(([id, chunk]) => [chunk, id.slice("EARTHSCOPE-OO-".length)]));
  const known = new Set(stationOf.values());
  const named = (q.match(/\b(?:AX|HY|CZ)[A-Z]{1,3}\d?\b/gi) || []).map((c) => c.toUpperCase()).filter((c) => known.has(c));
  const places = ASSET_PLACES.find(([asked]) => asked.test(q));
  const atPlace = !places || !directory ? [] : directory.instruments
    .filter((i) => /Seismometer/.test(i.instrument) && places[1].test(i.site))
    .map((i) => stationOf.get(instrumentIds[i.refdes])).filter(Boolean);
  return { named, atPlace: [...new Set(atPlace)].sort() };
}

export function dataAccessSites(question, directory) {
  return [...new Set(accessInstruments(question, directory).instruments.map((i) => i.refdes.slice(0, 8)))].slice(0, 3);
}

// The reference designators of the instrument type a data access question names at its site ("the CTD on the 200 m
// platform at Axial Base"): every one of them, so the records' Mounted on lines tell the user which is which.
export function dataAccessInstruments(question, directory) {
  const { instruments, typed } = accessInstruments(question, directory);
  return typed ? instruments.map((i) => i.refdes).slice(0, 4) : [];
}

// The designators of the station codes a question names (AXBA1, "axba1"), each to its station: a station and its
// seismometer's designator share a record.
export function stationDesignators(question, instrumentIds = {}) {
  const out = new Map(), refdes = new RegExp(`^${REFDES_SOURCE.replace(/\\b/g, "")}$`);
  for (const m of String(question || "").matchAll(new RegExp(STATION_SOURCE, "gi"))) {
    const station = m[0].toUpperCase(), record = instrumentIds[`EARTHSCOPE-OO-${station}`];
    for (const [key, chunk] of Object.entries(instrumentIds)) {
      if (record && chunk === record && refdes.test(key)) out.set(key, station);
    }
  }
  return out;
}

// An asset record asked for by its station code, headed with that code: the records name only the designator, and
// asked for AXAS1's serial number with RS03ASHS-MJ03B-06-OBSSPA301's record before it, Gemma said it had none.
export function withStationName(hit, stations) {
  const refdes = String(hit?.chunk_id || "").match(new RegExp(REFDES_SOURCE.replace(/\\b/g, "")))?.[0];   // after "ooi_assets_"
  const station = refdes && stations.get(refdes);
  return station ? { ...hit, text: `(This is the record of station ${station}, OO.${station} on EarthScope: ${refdes}.)\n${hit.text || ""}` } : hit;
}

// A calibration record without its coefficients, for a question that asks which calibration or when, not its values: with
// them it runs to 10,000 characters, and the newest calibrations were cut from the evidence.
const COEFFICIENT_WORDS = /\bcoefficients?\b|\bvalues?\b|\bconstants?\b|\bscale factors?\b|\bslopes?\b(?! base)|\boffsets?\b|\bCC_\w+/i;
export function calibrationDates(hit, question) {
  if (!/^ooi_assets_calibration_/.test(String(hit?.chunk_id || "")) || COEFFICIENT_WORDS.test(String(question || ""))) return hit;
  return { ...hit, text: String(hit.text || "").replace(/^(Calibration \d{4}-\d\d-\d\d of [^\n]*?): CC_[^\n]*$/gm, "$1.") };
}

export function assetChunkIds(question, directory, instrumentIds = {}) {
  const q = String(question || "");
  if (!directory || !isAssetQuestion(q)) return [];
  const places = ASSET_PLACES.find(([asked]) => asked.test(q));
  const platform = ASSET_PLATFORMS.find(([asked]) => asked.test(q));
  const atPlace = (site) => (!places || places[1].test(site)) && (!platform || platform[1].test(site));
  // The most specific type a question names: "the CAMHD camera" is the HD video camera, not every camera; and
  // "profiler" is the profiler vehicle only when no instrument on it is named ("the deep profiler VEL3D").
  const family = (type) => (/Camera/.test(type.source) ? "camera" : /Hydrophone|Acoustic Receiver/.test(type.source) ? "hydrophone"
    : /Seismometer/.test(type.source) ? "seismometer" : /Sonar/.test(type.source) ? "sonar" : null);
  const types = [], families = new Set();
  for (const [asked, type] of [...ASSET_TYPES, ...ASSET_ONLY_TYPES]) {
    if (!asked.test(q) || (family(type) && families.has(family(type)))) continue;
    if (/Profiler vehicle/.test(type.source) && types.length) continue;
    types.push(type);
    if (family(type)) families.add(family(type));
  }
  if (!types.length && places && PLAIN_PRESSURE[0].test(q)) types.push(PLAIN_PRESSURE[1]);
  const codesNamed = [...q.matchAll(/\b([A-Z][A-Z0-9]{3,4})s?\b/g)].map((m) => m[1]);
  if (codesNamed.length && types.length > 1) {
    // A code names its type outright ("VEL3D", "CAMHD"): keep the types its instruments have.
    const byCode = directory.instruments.filter((i) => i.codes.some((c) => codesNamed.includes(c))).map((i) => i.instrument);
    const kept = types.filter((type) => byCode.some((name) => type.test(name)));
    if (kept.length) types.splice(0, types.length, ...kept);
  }
  const named = new Set([...(q.match(new RegExp(REFDES_SOURCE, "g")) || []), ...stationDesignators(q, instrumentIds).keys()]);
  // Codes as written, plural too ("VEL3Ds", "CTDs").
  const codes = new Set([...q.matchAll(/\b([A-Z][A-Z0-9]{3,4})s?\b/g)].map((m) => m[1]));
  const ofType = (i) => types.some((type) => type.test(i.instrument)) || i.codes.some((code) => codes.has(code));
  let instruments = directory.instruments.filter((i) => named.has(i.refdes));
  if (!instruments.length && (types.length || codes.size)) instruments = directory.instruments.filter((i) => ofType(i) && atPlace(i.site));
  // "The Axial Base CTD", with no platform named, is the seafloor one when there is one; the profilers' CTDs are
  // asked for as the shallow or deep profiler's.
  if (places && !platform && instruments.length > 1) {
    const fixed = instruments.filter((i) => !/Profiler/.test(i.site));
    if (fixed.length) instruments = fixed;
  }
  const ids = [];
  if (instruments.length && instruments.length <= 3) {
    for (const i of instruments) {
      ids.push(`ooi_assets_${i.refdes}`);
      if (i.calibration && CALIBRATION_WORDS.test(unnamed(q))) ids.push(`ooi_assets_calibration_${i.refdes}`);
      // Its components' serial numbers from papers and pages, each cited to its source; a location question gets only
      // those that give its position (a paper's beside the asset record's), not an earlier unit's.
      ids.push(...((!LOCATION_WORDS.test(q) || SOURCED_WORDS.test(q)) ? i.sourced || [] : i.located || []));
    }
  } else if (instruments.length && places) {
    // Several at a named place ("the Axial Base ADCP": the seafloor and both profiler ones): each one's record.
    ids.push(...instruments.map((i) => `ooi_assets_${i.refdes}`));
  } else if (instruments.length) {
    // A type across the network ("which CTDs are SBE 16plusV2?"): the record of every instance of each type.
    ids.push(...[...new Set(instruments.map((i) => directory.types[i.instrument]).filter(Boolean))].slice(0, 3));
  }
  const nodeCodes = new Set((q.match(NODE_CODE) || []).map((code) => code.toUpperCase()));
  if (directory.nodes && (nodeCodes.size || (places && NODE_WORDS.test(q) && !instruments.length))) {
    for (const [node, entry] of Object.entries(directory.nodes)) {
      const code = node.split("-")[1];
      if ((nodeCodes.size ? nodeCodes.has(code) : /^(?:LJ|MJ)/.test(code)) && atPlace(entry.site)) ids.push(entry.id, ...(entry.sourced || []));
    }
  }
  if (places && !instruments.length && !nodeCodes.size && SITE_COUNT_WORDS.test(q)) {
    ids.push(...Object.entries(directory.sites).filter(([site]) => atPlace(site)).map(([, id]) => id));
  }
  if (CRUISE_WORDS.test(q)) {
    const years = [...q.matchAll(/\b(20\d\d)\b/g)].map((m) => m[1])
      .concat([...q.matchAll(/\bvisions\s*['’]?\s*(\d\d)\b/gi)].map((m) => `20${m[1]}`));
    ids.push(...[...new Set(years)].map((year) => directory.cruise_years[year]).filter(Boolean));
  }
  if (!instruments.length || instruments.length > 3) {
    const deeper = q.match(/\b(?:deeper|below|more) than\s+(\d[\d,]*)/i), shallower = q.match(/\b(?:shallower|less) than\s+(\d[\d,]*)/i);
    const overlaps = (band, low, high) => (band.high == null || band.high > low) && (band.low == null || band.low < high);
    let bands = [];
    if (deeper) bands = directory.depth_bands.filter((b) => overlaps(b, Number(deeper[1].replace(/,/g, "")), Infinity));
    else if (shallower) bands = directory.depth_bands.filter((b) => overlaps(b, -Infinity, Number(shallower[1].replace(/,/g, ""))));
    else if (/\bdeepest\b/i.test(q)) bands = directory.depth_bands.slice(0, 1);
    else if (/\bshallowest\b/i.test(q)) bands = directory.depth_bands.slice(-1);
    ids.push(...bands.map((b) => b.id));
  }
  return [...new Set(ids)].slice(0, MAX_ASSET_CHUNKS);
}

// "What papers used AXEC1 and AXEC2?", "which studies used the Slope Base pressure gauge?": papers that used a sensor.
// No abstract names a sensor; the papers' full text does (by station code, reference designator or instrument code)
// or describes it in words. Such a question asks the whole full-text layer (papersFor in the Worker).
const PAPER_WORDS = /\b(?:papers?|studies|study|publications?|articles?|literature|research)\b/i;
const USE_WORDS = /\b(?:us(?:e|es|ed|ing)|cit(?:e|es|ed|ing)|mention(?:s|ed)?|based on|analy[sz](?:e|es|ed)|data from|relied|employ(?:s|ed)?|record(?:s|ed)?)\b/i;
// It asks for papers ("which papers used…", "what studies used…", "papers that mention…"), not about one study's
// methods ("which echosounder was used… in the 2016 study").
const ASKS_FOR_PAPERS = /\b(?:which|what|list|any|find|show|name)\s+(?:[\w-]+\s+){0,2}(?:papers?|studies|publications?|articles?)\b|\b(?:papers?|studies|publications?|articles?)\s+(?:that|which|have|has)\b/i;
export const isPaperUsageQuestion = (question) => ASKS_FOR_PAPERS.test(String(question || "")) && USE_WORDS.test(String(question || ""));
export const asksForPapers = (question) => ASKS_FOR_PAPERS.test(String(question || ""));
// "Which papers performed ambient noise interferometry using RCA data?": the method or topic asked about, without the
// request ("which papers performed"), the use words, or the RCA's names (every paper in the corpus is about the RCA,
// and "RCA data" ranked the papers that say RCA, the hydrophone ones, above the seismic noise papers).
const SCOPE_WORDS = /\b(?:RCA|OOI|Regional Cabled Array|Ocean Observatories Initiative|cabled array|data(?:sets?)?|observator(?:y|ies))\b/gi;
const TOPIC_STOP = /\b(?:which|what|list|any|find|show|name|have|has|had|that|the|a|an|did|do|does|done|perform(?:s|ed)?|appl(?:y|ies|ied)|conduct(?:s|ed)?|carr(?:y|ied) out|look(?:s|ed)? (?:at|into)|stud(?:y|ies|ied)|investigat(?:e|es|ed)|examin(?:e|es|ed)|about|on|with|from|by|for|of|in|at|to|its|their)\b/gi;
export const topicText = (question) => String(question || "").replace(new RegExp(PAPER_WORDS.source, "gi"), " ")
  .replace(new RegExp(USE_WORDS.source, "gi"), " ").replace(SCOPE_WORDS, " ").replace(TOPIC_STOP, " ")
  .replace(/[?.,;:]/g, " ").replace(/\s+/g, " ").trim();
// The topic leads when the question asks about more than an instrument ("machine learning on hydrophone data"); a
// question naming only an instrument ("papers that used COVIS") is the instrument's linked papers first.
export function topicLeads(question) {
  let rest = topicText(question);
  for (const type of askedType(question)) rest = rest.replace(new RegExp(`[\\w-]*(?:${type.source})[\\w-]*`, "gi"), " ");
  for (const code of questionCodes(question)) rest = rest.replace(new RegExp(`\\b${code}\\b`, "gi"), " ");
  // Where the instrument is ("at Southern Hydrate Ridge") is not a topic of its own.
  rest = rest.replace(/\b(?:Southern |South )?Hydrate Ridge|Axial (?:Seamount|Base|Volcano|caldera)|(?:Central|Eastern) Caldera|International District|ASHES|Slope Base|Oregon (?:Shelf|Offshore|Mid[- ]Slope|margin)|summit|caldera|cables?\b/gi, " ");
  return !(askedType(question).length || questionCodes(question).length) || /\b[a-z]{4,}\b/i.test(rest.replace(/\b(?:seafloor|instrument|sensor|station|broadband|seismomet\w*|seismic|OBS|hydrophone|camera|sonar|CTD|ADCP|gauge|pressure|tilt\w*|profiler|meter|recorder|package)s?\b/gi, " "));
}
export const instrumentSearch = (question) => String(question || "").replace(PAPER_WORDS, " ").replace(USE_WORDS, " ")
  .replace(/\b(?:what|which|have|has|had|the|that|any|did|do|does|data|of)\b/gi, " ").replace(/[?]/g, " ").replace(/\s+/g, " ").trim();
// The codes a paper names an instrument by: its station code (AXEC2), reference designator and that designator's
// instrument code (CTDPFB304), from the codes in the question and the instrument records found for it.
// The place a paper-usage question names ("Slope Base" in "the Slope Base pressure gauge"): its instrument words without
// the type and generic words. A passage found by meaning must name it, or it is about another gauge.
// The codes a question gives: station codes and designators, and acronyms in capitals (BOTPT, COVIS, MARUM) that
// papers write as the instrument's name; not the project's own (OOI, RCA, COSZO, NSF).
const NOT_INSTRUMENTS = new Set(["OOI", "RCA", "COSZO", "NSF", "UTC", "USA", "NOAA", "IRIS", "DAS"]);
export function questionCodes(question) {
  const acronyms = String(question || "").match(/\b[A-Z][A-Z0-9]{3,9}\b/g) || [];
  return [...new Set([...instrumentCodes([question]), ...acronyms.filter((a) => !NOT_INSTRUMENTS.has(a))])].slice(0, 6);
}
export function askedPlace(question) {
  let q = instrumentSearch(question);
  for (const [asked] of INSTRUMENT_TYPES) q = q.replace(new RegExp(asked.source, "gi"), " ");
  for (const code of questionCodes(q)) q = q.replace(code, " ");
  return q.replace(/\b(?:sensors?|gauges?|instruments?|recorders?|stations?|from|and|at|on|in)\b/gi, " ").replace(/\s+/g, " ").trim();
}
export function instrumentCodes(texts) {
  const codes = new Set();
  for (const text of texts) {
    const t = String(text || "");
    for (const m of t.matchAll(/\bEARTHSCOPE-OO-([A-Z0-9]{5})\b/g)) codes.add(m[1]);
    // A reference designator, its instrument code (CTDPFB304) and its node (MJ01A, the Slope Base node papers name).
    for (const m of t.matchAll(new RegExp(REFDES_SOURCE, "g"))) { codes.add(m[0]); codes.add(m[0].split("-").at(-1)); codes.add(m[0].split("-")[1]); }
    for (const m of t.matchAll(/\bCanonical identifier:\s*([A-Z]{6}\d{3})\b/g)) codes.add(m[1]);
    for (const m of t.matchAll(new RegExp(STATION_SOURCE, "g"))) codes.add(m[0]);
    // An acronym in a record's title, as papers write it: "Cabled Observatory Vent Imaging Sonar (COVIS)".
    for (const m of t.split("\n")[0].matchAll(/\(([A-Z][A-Z0-9-]{2,11})\)/g)) codes.add(m[1]);
  }
  return [...codes].slice(0, 6);
}

const REFDES_SOURCE = "\\b[A-Z]{2}\\d{2}[A-Z0-9]{4}-[A-Z0-9]{5}-(?:[A-Z0-9]{2}-)?[A-Z0-9]{9}\\b";
const STATION_SOURCE = "\\b(?:AX[A-Z]{2}|HYS[A-Z0-9])\\d\\b";
const REFDES = new RegExp(REFDES_SOURCE);
const STATION = new RegExp(STATION_SOURCE);
export const refdesOf = (hit) => `${hit.title || ""}\n${hit.text || ""}`.match(REFDES)?.[0] ?? null;
// One instrument's records under one name: its Arcada copies, OOI record and PI portal routing record.
export const instrumentKey = (title) => String(title || "").toLowerCase()
  .replace(/\s*\((?:description|params)\)$/, "").replace(/\s+data availability and routing$/, "").trim();
export function liveTargetOf(hit) {
  const refdes = refdesOf(hit);
  if (refdes) return { kind: "status", id: refdes };
  // A PI instrument record names its parts ("Canonical identifier: CTDPFA110", "OOI site RS01SUM2, node MJ01B").
  const text = `${hit.title || ""}\n${hit.text || ""}`;
  const id = text.match(/Canonical identifier:\s*([A-Z]{6}\d{3})\b|\/data\/([A-Z]{6}\d{3})\//)?.slice(1).find(Boolean), place = text.match(/OOI site ([A-Z]{2}\d{2}[A-Z0-9]{4}), node ([A-Z0-9]{5})\b/);
  if (id && place) return { kind: "status", id: `${place[1]}-${place[2]}-${id}` };
  const station = `${hit.title || ""}\n${hit.text || ""}`.match(STATION)?.[0];
  return station ? { kind: "waveform", id: `OO.${station}` } : null;
}
const STATUS_WORDS = { OPERATIONAL: "operating", PARTIALLY_FUNCTIONAL: "partially functional", NOT_DEPLOYED: "not deployed", RETIRED: "retired",
  SUPERSEDED: "superseded", RECOVERED: "recovered", UNCABLED: "uncabled", FAILED: "failed", OFFLINE: "offline", UNKNOWN: "of unknown status" };
const utcTime = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? null : `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`; };

// The evidence record for one instrument's live check, as the map card reads it: Nereus's status and latest data
// check, else (for an instrument Nereus does not track) the age of its newest data. It carries the instrument
// record's citations, so the answer cites, and the map pins, the instrument.
export function liveStatusHit(hit, refdes, live) {
  const name = String(hit.title || refdes).replace(/\s*\((?:description|params)\)$/i, "");
  let text;
  if (!live) text = `The live check of ${name} (${refdes}) could not be made just now; no current status is known.`;
  else if (live.kind === "waveform") {
    text = live.recording
      ? `${name} (${refdes}) is recording, checked live at EarthScope: its newest waveform (${live.channel}${live.rate ? `, ${live.rate} samples/s` : ""}) is from ${utcTime(live.latestMs) || "a recent time"}, ${live.delayMinutes ?? "?"} min behind real time.`
      : `${name} (${refdes}) has no recent waveform at EarthScope, checked live: ${live.message || "no recent data"}.`;
  }
  else if (live.untracked) text = `${name} (${refdes}) has no live status: the atlas's live monitor does not track it.`;
  else if (live.evidenceMode === "data_age") {
    text = `${name} (${refdes}) is not tracked by Nereus, the RCA's instrument monitor. Its newest data are from ${utcTime(live.latestAt) || "an unknown time"}`
      + `${live.basis === "erddap" ? " (OOI ERDDAP)" : " (its QA/QC plots)"}${live.status ? `, so it counts as ${STATUS_WORDS[live.status] || live.status}` : ""}.`;
  } else {
    const how = !live.evidenceMode || live.evidenceMode === "live" ? "checked live" : "from Nereus's last snapshot (the live check failed)";
    text = `${name} (${refdes}) is ${STATUS_WORDS[live.status] || "of unknown status"}, ${how} by Nereus, the RCA's instrument monitor`
      + `${live.data?.code ? `; its latest data check (${utcTime(live.data.checkedAt) || "time unknown"}) is ${live.data.code}` : ""}.`;
  }
  return { chunk_id: `LIVE-${refdes}`, collection_id: "live_status", title: `Live status: ${name}`, text, citations: hit.citations || [], live: true };
}

// A passage the paper search found by a range of station codes ("HYS11‐14" for HYS14): the model reads only the
// range, and left the paper out as not naming the station. The passage leads with the code it names, and how.
export function withRangeNote(hit, codes) {
  const text = String(hit.text || "");
  for (const code of codes || []) {
    const m = /^([A-Z]+)(\d+)$/.exec(code);
    if (!m || new RegExp(`(^|[^A-Za-z0-9])${code}($|[^A-Za-z0-9])`).test(text)) continue;
    const range = new RegExp(`${m[1]}(\\d+)\\s?[-‐‑–—]\\s?(?:${m[1]})?(\\d+)`, "g");
    for (const r of text.matchAll(range)) {
      const [lo, hi, n] = [Number(r[1]), Number(r[2]), Number(m[2])];
      if (lo < hi && hi - lo < 50 && n >= lo && n <= hi) return { ...hit, text: `(This passage names ${code} within the range "${r[0]}".)\n${text}` };
    }
  }
  return hit;
}

export function answerPrompt({ question, evidence, sources, mode, product = null, access = false, stations = [], instruments = [], filled = null, today = new Date().toISOString().slice(0, 10) }) {
  const recipes = /\(download recipe\) \| sources:/.test(evidence);
  const task = /\(task recipe\) \| sources:/.test(evidence);
  const typeOverview = /^Where to download .* data: every .* \(download recipe\) \| sources:/m.test(evidence);
  const sensorWatch = /^Watcher: /m.test(evidence)
    ? "A record titled \"Watcher: …\" says whether that sensor's data actually arrived over the 24 hours it names, read from the data themselves (OOI ERDDAP, EarthScope, OOI's raw data server, the PI data portal, Nereus's hourly checks). Lead with it: say whether the sensor is recording and since when it has not, with its source, and whether that was checked live (by Nereus, at the time given) or by the daily check (with its date); then give the live status record's finding too, and when the two disagree say so plainly rather than choosing one."
    : "";
  const watchInstruction = /^Watcher report: /m.test(evidence)
    ? "The record titled \"Watcher report\" grades every watched sensor over the period it names: answer from it, saying which period (UTC) it covers, naming each sensor not recording with the date since and any status Nereus gives, then those under Navy diversion and those with gaps; do not call a sensor it does not list as not recording down."
    : "";
  const liveInstruction = isStatusQuestion(question) && /^Live status: /m.test(evidence)
    ? "Records titled \"Live status\" were checked against the live monitor moments ago: say from them whether each instrument is operating now, with the time of its data check, ahead of any older or catalog status in other records."
    : "";
  // A type list (typeRecords) is every instrument of the type at the place asked, already narrowed to it: Gemma, given
  // the ten VEL3Ds of "the Cascadia slope", listed the three whose site names say slope or Hydrate Ridge.
  const inventoryInstruction = /^RCA and COSZO sensor list \(instrument inventory\)/m.test(evidence)
    ? "The record titled \"RCA and COSZO sensor list\" is every sensor that measures what the question asks about, at the place it names: it is complete, so say nothing of missing or incomplete evidence. The counts and the status time are put before your answer, so do not write them or any opening sentence: begin with the first site. Under a heading for each site, named exactly as the record names it, give every sensor once, in one line: its name, its reference designator or station code in parentheses (never called a serial number), its depth, and its status as the record gives it. Leave no sensor out and add none, and end with its note on what is not listed, if it has one."
    : /\(instrument inventory\)/.test(evidence)
    ? `Records marked (instrument inventory) are every instrument of the asked type at the place the question asks about${isMarginQuestion(question)
      ? " (the Cascadia margin, slope and shelf alike: the Oregon Shelf, Outer Shelf, Offshore, Mid Slope, Slope Base and Southern Hydrate Ridge sites; Axial Seamount, on the Juan de Fuca Ridge, is not part of it)" : ""}. List every one of them, each by name and identifier with its site; say that one whose record says Planned is planned and not yet operating.`
    : "";
  const bare = withoutNamedTerms(question);
  const plan = linkPlan(question, { instrument: instrumentAsked({ types: askedType(bare), codes: questionCodes(bare) }) });
  const papersInstruction = plan && plan.kind !== "profile" && /literature links|literature-link|applies the method|studies |is about |used data from|mentions/.test(evidence)
    ? linkInstruction(plan) + (plan.kind === "topic" ? " Papers found by meaning rather than by a link may follow: count one only when its passage shows it did that study." : "")
    : plan?.kind === "profile" && /Literature links of /.test(evidence)
    ? linkInstruction(plan)
    : asksForPapers(question) && topicLeads(question)
    ? "The question asks which papers did a kind of study: a method or a topic, with the RCA's or OOI's data. Passages and abstracts of papers found for it are in the evidence, each under its paper's title. List under 'Papers that did it' each paper whose passage shows it applied that method to RCA or OOI data or studied that topic with them (for a method: it computed, processed or analyzed with it), by title with its citation and a few words on what it did and with which instruments' data when the passage says. Papers whose passages only mention the method or topic, cite others who did it, or did it with other data go under 'Papers that mention it'; when in doubt, it is a mention. Leave out papers whose passages are about something else, and do not stop at the first few: give every paper in the evidence that did it. Only scientific papers count as papers: never list an instrument record, station metadata or a web page as a paper."
    : isPaperUsageQuestion(question)
    ? "The question asks which papers used an instrument. Full-text passages and abstracts from papers that name it or describe it are in the evidence; a passage may name a station within a range of stations (it says so). A literature-link record gives the link's judgment, made by rule from the paper's own words: the paper 'used data from' the instrument or 'mentions, without analyzing its data,' it, with why and a quote. Follow the judgment unless the quote plainly shows otherwise. A paper used the instrument only when its passage shows the paper analyzed the instrument's data: it processed, plotted, inverted, modeled or compared the data the instrument recorded ('we used data from', 'recorded by', 'time series from'). List those papers under 'Papers that used its data', each by title with its citation and a few words on the analysis, saying which of the station's instruments it used (its seismometer, or its hydrophone) when the passage says. Everything else goes under 'Papers that mention it': a paper that names the instrument, describes its deployment, specifications or site, lists it among a site's sensors, cites its method, reviews it, or plans for it, and any paper whose passage does not show the analysis. When in doubt, it is a mention. Leave out papers whose passages are about something else. Only scientific papers count as papers: never list an instrument record, station metadata or a web page as a paper."
    : "";
  // The orientation summary lists every OO station; a question about one place is answered for that place's stations.
  // Where an instrument is: OOI asset management and a paper can each give its position, metres apart.
  const dateRangeInstruction = isDateRangeQuestion(question)
    ? " The question asks for the span of an instrument's data. Answer from its deployment history in the OOI asset-management record: the data start with its first deployment (give that date) and run to the end of its last deployment, or are ongoing when its latest deployment has no end (say ongoing, with when that deployment began); name any gap between deployments. Then, separately, say what span each download service holds when it differs (an ERDDAP dataset that starts later)."
    : "";
  const positionInstruction = LOCATION_WORDS.test(String(question || ""))
    ? " When the evidence gives the asked instrument's position from more than one source (its OOI asset-management deployment record and a paper), give each position with its depth and its own citation, saying which source it is from; do not merge them or pick one. Give an earlier unit's position only as an earlier deployment."
    : "";
  // A question about issues names the stations with one, not every station's azimuth.
  const issues = isOrientationIssueQuestion(question);
  const stationInstruction = (stations.length
    ? ` The question asks about one place, whose OO seismometer stations are ${stations.join(", ")}. Answer for those stations only${issues ? "" : ", each with its azimuth and any orientation issue the evidence gives it"}; leave every other station out of the whole answer, the first sentence too, without remarking on it.`
    : "") + (issues
    ? " The question asks which stations are misoriented. Misoriented, misaligned, disoriented, misrotated, not correctly oriented, not oriented to north, rotated from north, and an orientation or alignment issue all mean one thing: a seismometer whose north component is not at 0° or east component not at 90°. Name each station the evidence gives as misoriented, with its azimuth. Then, as a separate point, name any whose orientation metadata is inconsistent, with how. Say in one sentence that the other stations are aligned with north; do not list them one by one."
    : "");
  const overviewInstruction = isDasOverview(question)
    ? `The RCA's DAS experiments are ${DAS_EXPERIMENTS.map((e) => e.about).join("; ")}. Count and describe these experiments, each once; a dataset within an experiment is part of it, not an experiment of its own.`
    : "";
  const sourceListText = sources.map((c, i) => `[${i + 1}] ${c.title}`).join("; ");
  const namedProductInstruction = product
    ? `The user specifically named ${product}; answer only about it. Do not include other experiments, routes, file formats, instruments, or data types unless the evidence assigns them to it.`
    : "";
  // How to get a platform's data: its site page leads, then only the OOI routes that serve that kind of data.
  const accessInstruction = access
    ? "The question asks how to get an OOI platform's or instrument's data. Lead with the platform's own site page: its Data Access links (the data on the platform and its subcomponents in Data Explorer) and its DOI for citing the data. When the platform has parts, such as a shallow profiler mooring's moving shallow profiler and fixed 200 m platform, name each part with the code this platform's own records give it (the site page and the instrument records' Mounted on lines; codes differ between sites) and the asked instruments on it, citing those records, so the user knows which part's data to open. Then give at most three other routes from the Data Access and M2M pages that serve this kind of instrument data (such as ERDDAP, THREDDS or the M2M API, with an M2M example for this platform if the evidence has one; for seismometer or hydrophone data, IRIS first, where the Data Access page says the RCA's seismic and hydrophone data are deposited), one line each. Leave out routes for other data, such as cruise data, community datasets, water samples, imagery and partner sites. Do not list the instrument records one by one."
    : "";
  // A download recipe: the easiest route for what was asked, then a script for this dataset and timeframe from the
  // recipe's tested code, changing only the timeframe and variables.
  const recipeInstruction = recipes
    ? `Records marked (download recipe) give, for one instrument, its tested routes to the data, easiest first, each with a Python script. Answer with the route that best fits what was asked: the one marked Easiest unless the question wants something it does not give (every sample or a variable only another route has; the original files; waveforms). Say in one sentence why that route. Then write one complete Python script for the asked instrument, variables and timeframe, in a single \`\`\`python fenced block: copy that route's script from the recipe and change only its START and END (and its VARIABLES or e.variables to the asked ones, using only variable names the recipe lists). Times are UTC, and today is ${today}; when the question gives no timeframe, use the last day before the recipe's coverage ends and say so. Never invent a dataset ID, stream, variable, URL or file name the recipe does not give, and never put a password, username or token in a script. After the script, one line each for at most two other routes the recipe gives. Cite the recipe. `
    + (typeOverview ? "The question names no place, and the record headed Where to download ... data: every ... lists every instrument of that type. Begin by saying how many there are and, in one hyphen bullet each, where each one is and what it is on (seafloor, the 200 m platform, or a profiler), with its dataset ID or other easiest route, as that record gives them. Then give the script from the example recipe for its instrument, saying which instrument it is for, and say in one sentence that for another instrument the script changes only the dataset ID (and the variable names, which that instrument's own recipe lists). Ask no question back. " : "")
    : "";
  const { span: asked, hints } = task ? settingHints(question, evidence.slice(evidence.search(/\(task recipe\) \| sources:/)), instruments, today) : { span: [], hints: "" };
  const spanLine = asked.length ? `The time the question asks for, worked out for this script (an END is the first moment after the span, so that its last day is whole), is ${asked.map((s) => `\`${s}\``).join(" and ")}: write exactly that. ` : "";
  // A task recipe: its tested script, changed only where its To change line says, every processing step kept.
  const taskInstruction = task
    ? `The record marked (task recipe) gives, for the asked task, its steps, the settings of a Python script that was run, what to change in them, its pitfalls and the instruments it works for; a record marked (download recipe), when there is one, gives the asked instrument's channels or dataset. Begin with two or three sentences on what the script does and why each processing step is there, as the recipe's steps say. Then write the script's settings for this question in a single \`\`\`python fenced block: only the settings lines that change, not the rest of the script, because the tested script is put around them before the user sees it (so do not mention that it is left out). Go through the names in its To change line one by one, and for each one that the question decides (the instrument, station or dataset and its place's latitude and longitude, the depths, the channel, the time, the averaging or sampling, the magnitude, the region, how many images) write its whole line as the script has it, NAME = value, with the asked value in the script's own form (a string stays a string, a list a list), and put above it a comment line with the question's own words that decide it, then give the value those words ask for, as in\n# asked: gaps over 3 days\nMIN_GAP_DAYS = 3\nLeave out a name the question has no words for: the script keeps its own value. The script's own values are only its example: one that does not fit the question's words must be changed. The block begins with a setting, not with an import. Use only station codes, channels, dataset IDs and variable names the evidence gives. When the question gives no time, keep the script's example time and say so. Never invent a station, channel, dataset ID, URL or parameter the evidence does not give, and never put a password, username or token in a script. Today is ${today} (UTC): a time such as yesterday or last week is counted from it. ${spanLine}${hints}After the script, at most three hyphen bullets from the recipe's pitfalls that matter for what was asked; end there, with no note on what the evidence lacks, as the script fetches the data itself. Cite the task recipe, and cite a paper where a value comes from it. `
    : "";
  const filledInstruction = task && filled
    ? `The record marked (task recipe) gives, for the asked task, its steps, the settings of a Python script that was run, its pitfalls and the instruments it works for. The script answers this question with these settings changed, already worked out:\n${codeBlock(filled)}\nBegin with two or three sentences on what the script does and why each processing step is there, as the recipe's steps say; the script's run gives the result, so do not look for it in the evidence or say that it is missing. Then write SCRIPT on a line of its own, where the script will be put (write no code yourself). After it, at most three hyphen bullets from the recipe's pitfalls that matter for what was asked; end there, with no note on what the evidence lacks, as the script fetches the data itself.${asked.length ? "" : " When the question gives no time, say that the script keeps its example's."} Cite the task recipe, and cite a paper where a value comes from it. `
    : "";
  const compactInstruction = task ? filledInstruction || taskInstruction : recipes ? recipeInstruction : access ? accessInstruction : mode === "compact"
    ? `This is a data-availability, download, or list question. ${namedProductInstruction} Give a one-sentence direct answer. Then, for each dataset or experiment, one plain line naming it by its source's title, with its years, coverage and file formats, cited with its source number; when one dataset has several numbered sources (download routes), add one hyphen bullet per source, giving its name and only what the evidence ties to that source itself. Sub-folders that the evidence names inside one source (such as the 2021 dataset's OptaSense and Silixa folders) are described in one bullet of that dataset, not bullets of their own. Add one bullet for the folder layout or a caveat (such as very many files per day) when the evidence gives one. Include every numbered download source; never drop one. Leave out evidence that is not a downloadable dataset (papers, methods, policies) entirely, without remarking on it. Use no capability descriptions, deployment background, or calibration details. Keep the whole answer under 230 words. The interface links each cited source.`
    : "Write a complete, useful research answer from the evidence, but do not pad it with loosely related instruments, background, or speculation. For an instrument inventory question, identify every matching named instrument record you can support, then describe its identity, site or location, capabilities or measurements, and where its data are available when the evidence provides that. Never infer that a sensor type is absent merely because it is not in a partial evidence set; say that the retrieved evidence is incomplete instead.";
  const formatInstruction = recipes || task
    ? `Use plain text outside the one \`\`\`python block, with no Markdown headings or asterisks. Keep the words outside the script under ${task ? 250 : typeOverview ? 400 : 150}.`
    : mode === "compact"
    ? "Use plain text, with no Markdown hashes or asterisks, and no URLs. Obey the 230-word limit."
    : "Structure the response as plain text: a brief direct answer, then section labels on their own lines and hyphen bullets where there are multiple locations, instruments, or findings. Do not use Markdown hashes or asterisks.";
  const citationInstruction = "Cite the evidence with the bracketed source numbers [n] from the evidence headers (for example [2] or [1, 3]), placed directly after the claim they support. Use only those numbers. Do not include chunk IDs, source IDs, database identifiers, URLs, titles in brackets, or any other provenance notation in the answer text; the interface renders the numbered source list separately below the answer.";
  return `Retrieved RCA Atlas evidence:\n\n${evidence}\n\n---\nQuestion: ${question}\n\nRCA Atlas defaults to the OOI Regional Cabled Array and COSZO. Unless the user explicitly asks for a global comparison, answer in that scope and exclude tangential sites or literature outside it. First compare the individual named records in the evidence against the question. Then answer the user's exact question directly. Do not lead with a generic instrument definition when the user asks which instruments exist or where they are. ${compactInstruction}${stationInstruction}${positionInstruction} ${overviewInstruction} ${watchInstruction} ${sensorWatch} ${liveInstruction} ${inventoryInstruction}${dateRangeInstruction} ${papersInstruction} ${formatInstruction} ${task ? "" : mode === "compact" ? "If a requested dataset is missing from the evidence, say so in one sentence." : "If the evidence leaves part of the question unanswered, say in one short closing section what is missing. When the evidence answers the question fully, add no such section and do not hedge a supported answer. A total, maximum, ranking or comparison over a period (a year, or since 2015) is complete only if the evidence covers every part of that period: when it covers some months of a year, give the figure for the months covered, name them, and say the others are missing; never present a partial sum as the total."} ${citationInstruction} Evidence headers mark scientific literature and websites. When sources disagree about a fact or number, give the scientific literature's value and cite it; a website, news post or blog that reports it differently does not override the paper. Answer each quantity the question asks for with the value a source states for that same quantity: do not substitute a related finding (a range where one effect is weak for the stated peak or best value, a total for a subset), and do not attach one study's sites, instruments or depths to another study. Do not invent live values or tool results. Evidence sources available to you: ${sourceListText}`;
}

// The map places a paper by the atlas sites its full text names most (the passage search returns them): they are
// added to the paper's hits, where the map looks for site names.
export function withPlaces(hits, passages) {
  const places = new Map();
  for (const p of passages || []) {
    const key = paperKey(p), names = p.metadata?.places;
    if (key && Array.isArray(names) && names.length && !places.has(key)) places.set(key, names);
  }
  return hits.map((hit) => {
    const names = places.get(paperKey(hit));
    return names ? { ...hit, metadata: { ...(hit.metadata || {}), places: names } } : hit;
  });
}

function runsOf(texts, n) {
  const runs = new Set();
  for (const text of texts) {
    const w = words(text);
    for (let i = 0; i + n <= w.length; i += 1) runs.add(w.slice(i, i + n).join(" "));
  }
  return runs;
}
const words = (text) => String(text || "").toLowerCase().replace(/[‐-–]/g, "-").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);

// "Which instruments are at Axial Base?", "what's connected to LJ03A?": every instrument at a place or on a node,
// from the designators the Worker knows (instrument_ids.json), not the search's best few (it returned 13 of Axial's 72).
// A site takes in its sub-sites and moorings (Axial Seamount: the calderas, ASHES, the International District and
// Axial Base with its profilers); a platform or node keeps to itself.
const PLACE_PREFIXES = [
  [/\b(?:LJ|MJ|LV|PC|SF|DP|PN)\d\d[A-Z]\b/, null],   // a node, by its code
  [/shallow profiler[^?]{0,40}slope base|slope base[^?]{0,40}shallow profiler/i, ["RS01SBPS"]],
  [/deep profiler[^?]{0,40}slope base|slope base[^?]{0,40}deep profiler/i, ["RS01SBPD"]],
  [/shallow profiler[^?]{0,40}axial base|axial base[^?]{0,40}shallow profiler/i, ["RS03AXPS"]],
  [/deep profiler[^?]{0,40}axial base|axial base[^?]{0,40}deep profiler/i, ["RS03AXPD"]],
  [/shallow profiler[^?]{0,40}oregon offshore|oregon offshore[^?]{0,40}shallow profiler/i, ["CE04OSPS"]],
  [/deep profiler[^?]{0,40}oregon offshore|oregon offshore[^?]{0,40}deep profiler/i, ["CE04OSPD"]],
  [/oregon offshore[^?]{0,40}(?:benthic|BEP)|(?:benthic|BEP)[^?]{0,40}oregon offshore/i, ["CE04OSBP"]],
  [/oregon shelf[^?]{0,40}(?:benthic|BEP)|(?:benthic|BEP)[^?]{0,40}oregon shelf/i, ["CE02SHBP"]],
  [/hydrate ridge[^?]{0,30}summit|summit of (?:southern )?hydrate ridge/i, ["RS01SUM2"]],
  [/hydrate ridge[^?]{0,30}flank|flank[^?]{0,30}hydrate ridge/i, ["RS01SUM1"]],
  [/(?:international district (?:hydrothermal )?field|IDF) ?1\b/i, ["RS03INT1"]],
  [/(?:international district (?:hydrothermal )?field|IDF) ?2\b/i, ["RS03INT2"]],
  [/\bASHES\b/i, ["RS03ASHS"]],
  [/international district/i, ["RS03INT"]],
  [/central caldera/i, ["RS03CCAL"]],
  [/eastern caldera/i, ["RS03ECAL"]],
  [/axial base/i, ["RS03AXBS", "RS03AXPS", "RS03AXPD"]],
  [/\baxial\b/i, ["RS03"]],
  [/southern hydrate ridge|hydrate ridge|\bSHR\b/i, ["RS01SUM"]],
  [/slope base/i, ["RS01SLBS", "RS01SBPS", "RS01SBPD"]],
  [/oregon offshore/i, ["CE04OS"]],
  [/oregon shelf/i, ["CE02SH"]],
];
const LISTS_INSTRUMENTS = /\b(?:which|what|list|how many|all|every)\b[^?]{0,50}\b(?:instruments|sensors|seismometers|hydrophones|CTDs|cameras|meters|gauges|devices|sonars|probes|samplers|profilers)\b|\bconnected to\b|\bwhat'?s (?:at|on)\b/i;
export function placeDesignators(question, instrumentIds) {
  const q = String(question || "");
  if (!LISTS_INSTRUMENTS.test(q)) return [];
  const designators = Object.keys(instrumentIds).filter((k) => /^(?:RS|CE)\d\d[A-Z0-9]{4}-[A-Z0-9]{5}-[A-Z0-9]{2}-[A-Z0-9]{9}$/.test(k));
  for (const [rx, prefixes] of PLACE_PREFIXES) {
    const m = q.match(rx);
    if (!m) continue;
    return prefixes ? designators.filter((d) => prefixes.some((p) => d.startsWith(p)))
      : designators.filter((d) => d.split("-")[1] === m[0].toUpperCase());
  }
  return [];
}

// HYS14's seismometer clock (Chronfix, coszo-hub/chronfix, examples/HYS14): wrong from 10 Aug 2022, where Chronfix's
// hourly record of it begins, to 8 May 2025, drifting and resynced 32 times, up to about 50 s either way (24 Oct 2022,
// May 2023); zero from then to the record's end (1 May 2026). Every channel of the seismometer shares that clock; the
// station's PREST (location 10) and VEL3D (location 20) keep their own time.
export const HYS14_CLOCK = { from: "2022-08-10", to: "2025-05-08", url: "https://github.com/coszo-hub/chronfix" };
const HYS14 = /\bHYS[\s-]?14\b/i;
const HYS14_OWN_CLOCK = /\b(?:prest|pressure|vel3d|current(?:s| meter)?|water velocity|LDO|UDO|LK1|UK1|LO[ENZ]|LKO)\b/i;
const CLOCK_WORDS = /\b(?:timing|clocks?|drift(?:s|ed|ing)?|resync\w*|chronfix|time (?:error|offset|shift|correction)s?|timestamps?)\b/i;

const TIMING_ERROR = /\b(?:timing|clock|time)\s+(?:errors?|problems?|issues?|offsets?|drifts?|faults?)\b|\bclock\s+(?:was|is|were)\s+(?:wrong|off)\b|\bclocks?\s+drift/i;
const SEISMIC_THING = /\b(?:seismometers?|seismographs?|OBS|seismic|stations?|instruments?|sensors?)\b/i;

// A question about HYS14's timing ("when was HYS14's clock wrong"), or about which seismometer or instrument has a
// timing error ("which seismometer has a timing error"): HYS14's is the one the corpus knows.
export function asksHys14Clock(question) {
  const q = String(question || "");
  return (HYS14.test(q) && CLOCK_WORDS.test(q)) || (TIMING_ERROR.test(q) && SEISMIC_THING.test(q));
}

// The record of HYS14's timing error, for the evidence of a question about it: the corpus's Chronfix records say
// "clock error" with no dates, and Gemma, asked about a timing error, said no seismometer had one.
export function hys14ClockRecord() {
  return {
    chunk_id: "hys14_clock_error", collection_id: "coszo_hub", collection_label: "coszo_hub", score: 1, metadata: {},
    title: "HYS14 seismometer timing (clock) error, corrected by Chronfix",
    text: "The HYS14 ocean-bottom seismometer (OO.HYS14, Southern Hydrate Ridge Summit) had a timing error: its clock was "
      + "wrong from 10 August 2022, where Chronfix's hourly record of it begins, to 8 May 2025. The clock drifted "
      + "continuously and was resynced 32 times; its timestamps were off by up to about 50 seconds, early or late "
      + "(24 October 2022, and May 2023). From 8 May 2025 to the end of the record (1 May 2026) the correction is zero. "
      + "The error affects every channel of the seismometer, which share its clock, and not the station's PREST "
      + "pressure (location 10) or VEL3D current meter (location 20), which keep their own time. Chronfix "
      + `(${HYS14_CLOCK.url}) holds the hourly correction and applies it to HYS14 MiniSEED: corrected time = apparent `
      + "time minus the clock error at that time, split at each resync. It was measured from ambient-noise "
      + "cross-correlation of HYS14 with HYS12, a nearby station with good timing.",
    citations: [{ source_id: "hys14_clock_error", title: "Chronfix: HYS14 clock correction (COSZO Hub)", url: HYS14_CLOCK.url }],
  };
}

// The days a question names, as [first, last] UTC days: dates with a year (2023-03-01, 1 March 2023, March 1st 2023,
// 2023 Mar 1), then months ("March 2023"), then years, each taken out of the question once read so a date's year is
// not also a year asked; with two or more, the span between them too ("from 2021 to 2026").
function namedSpans(question) {
  let q = String(question || "").toLowerCase();
  const spans = [], pad = (n) => String(n).padStart(2, "0"), month = (name) => MONTHS.indexOf(name.slice(0, 3)) + 1;
  const take = (re, toSpan) => { q = q.replace(re, (...m) => { const s = toSpan(m); if (s) spans.push(s); return " "; }); };
  const dayOf = (y, m, d) => { const iso = `${y}-${pad(m)}-${pad(d)}`; return [iso, iso]; };
  const Y = "(20\\d{2})", SEPY = "(?:,\\s*|\\s*[-/.]\\s*|\\s+)";
  take(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/g, ([, y, m, d]) => dayOf(y, m, d));
  take(new RegExp(`\\b${Y}${SEP}${MONTH}${SEP}${DAY}\\b`, "g"), ([, y, name, d]) => dayOf(y, month(name), d));
  take(new RegExp(`\\b${MONTH}${SEP}${DAY}\\b${SEPY}${Y}\\b`, "g"), ([, name, d, y]) => dayOf(y, month(name), d));
  take(new RegExp(`\\b${DAY}${SEP}(?:of\\s+)?${MONTH}${SEPY}${Y}\\b`, "g"), ([, d, name, y]) => dayOf(y, month(name), d));
  take(new RegExp(`\\b${MONTH}(?:\\s+|\\s*[-/.,]\\s*)${Y}\\b`, "g"), ([, name, y]) =>
    [`${y}-${pad(month(name))}-01`, new Date(Date.UTC(+y, month(name), 0)).toISOString().slice(0, 10)]);
  take(/\b(20\d{2})\b/g, ([, y]) => [`${y}-01-01`, `${y}-12-31`]);
  if (spans.length > 1) spans.push([spans.map((s) => s[0]).sort()[0], spans.map((s) => s[1]).sort().at(-1)]);
  return spans;
}

// The RCA's yearly maintenance cruises (VISIONS) whose plans and reports the cruise_documents collection holds
// (build_cruise_documents.py), by year.
export const RCA_CRUISES = { 2013: ["TN299"], 2014: ["TN313"], 2015: ["TN326"], 2016: ["SKQ201610S"], 2017: ["RR1713", "RR1714", "RR1715"],
  2018: ["RR1812"], 2019: ["AT42-12"], 2020: ["TN382"], 2021: ["TN393"], 2022: ["TN407"], 2023: ["TN422"], 2024: ["AT50-29"], 2025: ["AT50-41"] };
export const CRUISE_INDEX_CHUNK = "CRUISE-DOCUMENTS-INDEX";
const CRUISE_ID = /\b(TN\d{3}|SKQ201610S|RR1[78]\d{2}|AT42-?12|AT50-?\d{2})\b/gi;
const CRUISE_TALK = /\bcruises?\b|\bvisions\b|\bexpeditions?\b/i;
const CRUISE_DOCS = /\bcruise (?:plans?|reports?|summar(?:y|ies)|documents?)\b/i;

// The cruises a question names: by ID (TN407, AT50-29), by VISIONS year (VISIONS22, Visions '22) or by a year beside the
// word cruise, VISIONS or expedition ("the 2022 cruise"). Only the cruises the collection holds.
export function namedCruises(question) {
  const q = String(question || ""), known = new Set(Object.values(RCA_CRUISES).flat());
  const ids = [...q.matchAll(CRUISE_ID)].map((m) => m[1].toUpperCase().replace(/^AT(\d{2})-?(\d{2})$/, "AT$1-$2"));
  const years = [...q.matchAll(/\bvisions\s*['’]?\s*(\d\d)\b/gi)].map((m) => `20${m[1]}`)
    .concat(CRUISE_TALK.test(q) ? [...q.matchAll(/\b(20[12]\d)\b/g)].map((m) => m[1]) : []);
  return [...new Set([...ids, ...years.flatMap((year) => RCA_CRUISES[year] || [])])].filter((id) => known.has(id));
}

// A question about the cruise documents themselves, naming no cruise ("which cruises have a cruise report?").
export const asksCruiseDocuments = (question) => CRUISE_DOCS.test(String(question || "")) && !namedCruises(question).length;

// A question about which instruments a cruise deployed or recovered: OOI's asset records answer it first.
export const asksCruiseAssets = (question) => /\b(?:deploy\w*|recover\w*|install\w*|serial|swapp?\w*|replaced)\b/i.test(String(question || ""));

// The line a request for HYS14's seismometer data or code ends with when the time it names falls in the timing error.
export function hys14ClockNote(question) {
  const q = String(question || "");
  if (!HYS14.test(q) || HYS14_OWN_CLOCK.test(q)) return "";
  if (!namedSpans(q).some(([a, b]) => a <= HYS14_CLOCK.to && b >= HYS14_CLOCK.from)) return "";
  return "**Note: HYS14 timing error.** The HYS14 seismometer's clock was wrong from 10 August 2022 to 8 May 2025 "
    + "(drifting, resynced 32 times, off by up to about 50 s), so the timestamps of its data in that window are wrong. "
    + `Correct them with Chronfix (${HYS14_CLOCK.url}), which holds HYS14's hourly clock correction. It applies to every `
    + "channel of the seismometer, not to the station's PREST or VEL3D.";
}

// The tidal seafloor pressure gauges' (PREST's) known data problems, from COSZO's day-by-day diagnostics of each gauge
// (github.com/coszo-hub/absolute-seafloor-pressure, PREST-data-collection/output/temporal_anomaly, 2014 to 1 May 2026)
// and the PREST de-tiding recipe's checks: the corpus holds the diagnostics only as metrics tables, and Gemma, asked
// whether the PREST data have issues, had none to give. Not the BOTPTs inside Axial's caldera, another instrument.
export const PREST_ISSUES_URL = "https://github.com/coszo-hub/absolute-seafloor-pressure";
const PREST = /\bprest[ab]?\d*\b|\btid(?:al|e) (?:seafloor )?pressure\b|\b(?:seafloor|bottom|absolute) pressure (?:gauges?|sensors?|recorders?)\b|\bpressure (?:gauges?|sensors?)\b/i;
const NOT_PREST = /\bbotpt|\bnano-?bpr|\bbottom pressure and tilt|\btilt|\bscpr|\bcaldera\b/i;
const DATA_ISSUE = /\b(?:issues?|problems?|errors?|gaps?|outages?|missing|holes?|quality|reliab\w*|trust\w*|anomal\w*|glitch\w*|jumps?|offsets?|drifts?|timing|timestamps?|clock|sampl\w* (?:rate|interval)|caveats?|pitfalls?|known|wrong|bad|broken)\b/i;
export function asksPrestIssues(question) {
  const q = String(question || "");
  return PREST.test(q) && !NOT_PREST.test(q) && DATA_ISSUE.test(q);
}
export function prestIssuesRecord() {
  return {
    chunk_id: "prest_data_issues", collection_id: "coszo_hub", collection_label: "coszo_hub", score: 1, metadata: {},
    title: "PREST tidal seafloor pressure gauges: known data issues (outages, timing, jumps, drift)",
    text: "Known issues in the data of the RCA's three tidal seafloor pressure gauges (PREST), from COSZO's day-by-day "
      + "diagnostics of each gauge from 2014 to 1 May 2026. Each has data on most days, and each has about 290 to 350 "
      + "days with samples missing within the day (Hydrate Ridge 352, Slope Base 297, Axial Base 291).\n"
      + "- Southern Hydrate Ridge summit (RS01SUM1-LJ01B-09-PRESTB102, recorded at station HYS14): no data 19 August 2020 to "
      + "12 August 2022, 19 June 2023 to 9 April 2024, and 7 May to 20 August 2024 (with a gap on 5 July), and shorter "
      + "holes in May and July-August 2020. Irregular timestamps from 21 August to 3 October 2015: the apparent sample "
      + "interval fell from 15 s to under 1 s and the timestamps scattered by up to 817 s (12 September 2015), so data "
      + "from those weeks need checking before use. It sampled every 15 s until 10 August 2017 and every 1 s from 12 "
      + "August 2017. The gauge was redeployed across the gap of 11 August 2017, when the record changed from UDO to "
      + "LDO, and the de-tided depth jumped 25.7 cm there: a trend across it (June-September 2017) came out as 109 cm/yr.\n"
      + "- Oregon Slope Base (RS01SLBS-MJ01A-06-PRESTA101, station HYSB1): no data 22 December 2020 to 23 August 2021 "
      + "and 14 January to 9 August 2024, and shorter holes in May and July-August 2020, August-September 2022 and "
      + "late 2023. It sampled every 15 s until 26 June 2018 and every 1 s from 27 June 2018. Timestamp scatter "
      + "stayed under about 12 s.\n"
      + "- Axial Base (RS03AXBS-MJ03A-06-PRESTA301, station AXBA1): no data 17 February to 16 August 2020, and 27 "
      + "November to 13 December 2023. It samples every 15 s throughout. Timestamp scatter stayed under about 17 s. "
      + "Short gaps can carry jumps of a few centimetres (April 2024: -6.5 and +7.7 cm across gaps of two days and 14 "
      + "hours).\n"
      + "For every gauge: a quartz gauge drifts, fastest in the months after it is deployed, so a single gauge's trend "
      + "is partly drift (Slope Base, January-March 2025: 0.6 cm/yr); take a trend within one deployment, or remove "
      + "each jump across a gap first. EarthScope's copy (network OO, location 10, pascals) has the same long holes. "
      + "The PREST's timing is its own: HYS14's seismometer clock error (2022-2025) does not affect the Hydrate Ridge "
      + "PREST. The BOTPTs inside Axial's caldera are a different instrument.",
    citations: [{ source_id: "prest_data_issues", title: "Absolute seafloor pressure at the RCA: PREST data diagnostics (COSZO Hub)", url: PREST_ISSUES_URL }],
  };
}
