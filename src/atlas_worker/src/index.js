// Private Graph-RAG evidence -> Gemini synthesis boundary for RCA Atlas.
// Browser requests contain only a question. The Worker fetches evidence itself
// and returns stable corpus citations, never a Gemini key or Graph-RAG API key.

import { leftOut, whereMeasured, whereMeasuredRecords, withSummary } from "./sensors.js";
import { asksStationChannels, calibrationDates, RECIPE_COLLECTION, TASK_COLLECTION, taskRecipeIds, chosenTask, coszoSensorIds, withRangeNote, withoutOffRouteAccess, isAxialRecord, isCoszoRecord, isMarginQuestion, offMargin, marginAssets, codeModeAnswer, isNonGeophysicalRequest, NON_GEOPHYSICAL_ANSWER, withTestedScript, settingsFormPrompt, filledSettings, withFilledSettings, answerPrompt, axialDayWindow, evidencePackage, eventsInWindow, fullTextFor, interleave, isInstrumentInventoryQuestion, isDasOverview, DAS_EXPERIMENTS, locatedUntil, magnitudeFloor, isPaperUsageQuestion, asksForPapers, topicText, topicLeads, isAssetQuestion, assetChunkIds, stationDesignators, withStationName, isDataAccessQuestion, dataAccessSites, dataAccessInstruments, typeOnlyInstruments, isOrientationQuestion, orientationStations, placeStations, orientationForStations, distinctiveWords, instrumentSearch, instrumentCodes, questionCodes, askedPlace, placeDesignators, typeInventory, isStatusQuestion, statusSearch, askedType, instrumentKey, liveTargetOf, liveStatusHit, namedDas, paperKey, paperKeys, publicHit, questionParts, searchText, sourceKey, sourceKind, withPlaces, withRouteCitations, asksHys14Clock, hys14ClockRecord, hys14ClockNote, asksPrestIssues, prestIssuesRecord, namedCruises, asksCruiseDocuments, asksCruiseAssets, CRUISE_INDEX_CHUNK } from "./helpers.js";
// Which OOI asset-management chunk holds which instrument, site, type, cruise year and depth band (written by
// src/ooi_asset_management/build_asset_metadata.py).
import ASSET_DIRECTORY from "./asset_directory.json" with { type: "json" };
import INSTRUMENT_IDS from "./instrument_ids.json" with { type: "json" };
import RECIPE_IDS from "./recipe_ids.json" with { type: "json" };
import { watchLive, isWatchQuestion, watchRecords, watchSensorRecords } from "./watch.js";
import { featuresIn, instrumentAsked, linkAppendix, linkPlan, listRecord, pickPaper, profileRecord, recentPapers, withoutNamedTerms } from "./links.js";
import TASK_RECIPES from "./task_recipes.json" with { type: "json" };

const MAX_QUERY_LENGTH = 1_000;
const MAX_HITS = 10;
const MAX_GRAPH_HOPS = 2;
const AXIAL_CATALOG = "http://axial.ocean.washington.edu";

function corsHeaders(env, origin) {
  const allowed = env.ALLOWED_ORIGIN || "https://coszo.org";
  const allow = origin === allowed ? origin : allowed;
  return {
    "access-control-allow-origin": allow,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
    vary: "origin",
  };
}

function response(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" },
  });
}

async function readJson(request) {
  try { return await request.json(); } catch { return null; }
}

function validOrigin(origin, env) {
  return origin === (env.ALLOWED_ORIGIN || "https://coszo.org");
}

const LIVE_GATEWAY_PATH = /^\/(?:status\/[A-Z0-9-]+|series\/[A-Z0-9-]+(?:\/variables)?|waveform\/[A-Z0-9.]+(?:\/health)?|files\/[A-Za-z0-9_-]+)$/;

async function proxyLiveData(env, url, cors) {
  if (!env.ATLAS_MAP_GATEWAY_ORIGIN) return response({ error: "live data service is not configured" }, 503, cors);
  const upstreamPath = url.pathname.replace(/^\/v1\/live/, "");
  // The gateway itself validates identifiers, but retain a narrow Worker
  // allowlist so it can never become a general proxy into the private VM.
  if (!LIVE_GATEWAY_PATH.test(upstreamPath)) return response({ error: "not found" }, 404, cors);
  try {
    const upstream = await fetch(`${env.ATLAS_MAP_GATEWAY_ORIGIN.replace(/\/$/, "")}${upstreamPath}${url.search}`, {
      headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000),
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        ...cors,
        "content-type": upstream.headers.get("content-type") || "application/json",
        "cache-control": upstream.headers.get("cache-control") || "no-store",
      },
    });
  } catch {
    return response({ error: { source: "Atlas live data", message: "live data service is temporarily unavailable" } }, 503, cors);
  }
}

function citations(hits) {
  const known = new Set();
  return hits.flatMap((hit) => (hit.citations || []).map((citation) => ({
    id: citation.source_id || hit.chunk_id,
    // The PI portal importer preserves a shared corpus title for provenance,
    // but visitors need the dataset-specific route name beside the actual URL.
    title: /\/das25\/data\/multidas\/?$/i.test(citation.url || "")
      ? "2025–26 multi-span DAS (MultiDAS)"
      : (/\/das25\/data\/optodas\/?$/i.test(citation.url || "")
        ? "2025–26 OptoDAS"
        : (/shared rca and coszo instruments corpus/i.test(citation.title || "")
          ? hit.title
          : (citation.title || hit.title))),
    url: citation.url || "",
  }))).filter((citation) => {
    const key = sourceKey(citation.id, citation.url);   // a paper's abstract and full text share its DOI link
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
}

function cleanAnswer(answer) {
  // The interface uses plain text. Normalize occasional model-emitted Markdown
  // bullets so compact replies retain the same minimal visual language.
  // Groq's GPT-OSS writes its bullets with U+2011 (non-breaking hyphen) or an en dash, which the panel would not read as bullets.
  // It also cites with full-width brackets (【3】, 【1, 2】), which the panel would not read as citations.
  // A fenced code block (a download recipe's script) is left as written.
  return String(answer || "").split(/(```[\s\S]*?```)/).map((part, i) => (i % 2 ? part : part
    .replace(/^\s*[*•\u2010\u2011\u2012\u2013]\s+/gm, "- ")
    .replace(/【\s*(\d+(?:\s*[,，–\u2010-\u2012-]\s*\d+)*)\s*】/g, (_, inner) => `[${inner.replace(/，/g, ",")}]`))).join("").trim();
}

// Short words that say nothing about the record wanted; three-letter terms such as "das" or "ctd" still count.
const STOP_TERMS = new Set(["the", "and", "how", "get", "can", "for", "are", "any", "all", "its", "who", "why", "was", "has", "you", "what",
  "which", "where", "when", "with", "from", "this", "that", "there", "about", "data", "available", "download", "access"]);

function prioritizedHits(context, question, limit = 6) {
  const terms = [...new Set(searchText(question).toLowerCase().match(/[a-z0-9]{3,}/g) || [])].filter((t) => !STOP_TERMS.has(t));
  // A download or availability question wants the PI portal's routing records, which name every download route;
  // ranked only by title words, papers about the same instrument used to push them past the evidence cut.
  const routing = answerMode(question) === "compact" || isDownloadQuestion(question);
  // A named DAS experiment (DAS21) never appears in its records' words, which name it by year; its records rank
  // first by what identifies them.
  const named = namedDas(question);
  // A status question about one instrument type ("is the CTD at Southern Hydrate Ridge online") wants that type's
  // records, which the site's pages outranked by its name.
  const types = isStatusQuestion(question) ? askedType(question) : [];
  const scored = [...(context.hits || [])].map((hit, index) => {
    const title = String(hit.title || "").toLowerCase();
    const text = String(hit.text || "").toLowerCase();
    const collection = String(hit.collection_id || "").toLowerCase();
    // Whole words: "das" must not match inside another word and pull in an unrelated routing record.
    const relevance = terms.reduce((score, term) => {
      const word = new RegExp(`\\b${term}\\b`);
      return score + (word.test(title) ? 12 : 0) + (word.test(text) ? 2 : 0);
    }, 0);
    const rcaScope = /(regional cabled array|cabled array|coszo|axial|hydrate ridge|oregon shelf|oregon offshore)/.test(`${title}\n${text}`) ? 10 : 0;
    const primaryCorpus = /^(instruments|websites|arcada|coszo)/.test(collection) ? 4 : 0;
    const isRouting = /available to download from/.test(text);
    const ofNamed = named ? named.record.test(`${title}\n${text}`) : false;
    const relevant = relevance > 0 || ofNamed;
    const route = routing && isRouting && relevant ? 40 : 0;
    const ofType = types.some((type) => type.test(hit.title || "")) && !sourceKind(hit) ? 30 : 0;
    return { hit, index, isRouting, relevance: relevant ? Math.max(relevance, 1) : 0, score: relevance + rcaScope + primaryCorpus + route + (ofNamed ? 30 : 0) + ofType };
  });
  // Once a routing record matches the question, routing records for other instruments (COVIS for a DAS
  // question) are off topic: they would list another instrument's downloads beside the answer.
  const matched = routing && scored.some((x) => x.isRouting && x.relevance > 0);
  // At most two sections of one document: a long paper (DAS-N2N filled five of ten hits) otherwise crowds out the
  // other papers a literature question is choosing between.
  const perTitle = new Map();
  return scored.filter((x) => !(matched && x.isRouting && x.relevance === 0))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .filter(({ hit }) => {
      const key = String(hit.title || hit.chunk_id).replace(/\s*\((?:description|params)\)$/i, "").toLowerCase();
      perTitle.set(key, (perTitle.get(key) || 0) + 1);
      return perTitle.get(key) <= 2;
    })
    .slice(0, limit).map(({ hit }) => hit);
}

function answerMode(question) {
  const q = String(question || "").toLowerCase();
  // These questions need an inventory or a route to data, not a narrative
  // research synthesis. Keep the classifier deliberately narrow so broad
  // scientific questions retain the full evidence-first answer style.
  if (
    /\b(what|which)\b[^?]{0,80}\b(data|datasets?|files?)\b[^?]{0,80}\b(available|exist|download)/.test(q) ||
    /\b(where|how)\b[^?]{0,80}\b(download|get|access)\b/.test(q) ||
    /\b(list|show)\b[^?]{0,80}\b(data|datasets?|files?|sources?)\b/.test(q)
  ) return "compact";
  return "research";
}

function namedDataProduct(question) {
  return namedDas(question)?.key ?? null;
}

function isDownloadQuestion(question) {
  return /\b(download|get|access)\b/.test(String(question || "").toLowerCase());
}

function isMultiSpanQuestion(question) {
  return /\bmulti[\s-]?span\b/.test(String(question || "").toLowerCase());
}

function directDownloadSource(question, hits) {
  const product = namedDataProduct(question);
  const route = {
    multidas: "/das25/data/multidas/",
    optodas: "/das25/data/optodas/",
    das24: "/das24/data/",
  }[product];
  if (!route) return null;
  return citations(hits).find((source) => source.url.toLowerCase().includes(route)) || null;
}

function namedDatasetDownloadAnswer(product) {
  const details = {
    multidas: {
      label: "2025–26 multi-span DAS (MultiDAS)",
      format: "proprietary raw binary files",
      coverage: "the RCA north and south backbone cables",
      layout: "year/month/day/cable directories",
    },
    optodas: {
      label: "2025–26 OptoDAS",
      format: "HDF5 files",
      coverage: "the south cable's first span",
      layout: "year/month/day/cable directories",
    },
    das24: {
      label: "2024 multiplexed DAS (DAS24)",
      format: "ten-second HDF5 (dphi) files",
      coverage: "the south cable, from shore to the first repeater",
      layout: "one YYYYMMDD/dphi directory per day, each holding thousands of files, so download specific days",
    },
  }[product];
  if (!details) return `You can download the requested ${product} data through the direct link below.`;
  return `You can download the requested ${details.label} data through the direct link below.\n- Format: ${details.format}.\n- Coverage: ${details.coverage}.\n- Layout: ${details.layout}.`;
}

function multiSpanDownloadAnswer() {
  return "Multi-span DAS data for the 2025–2026 experiment can be downloaded from the 2025–26 multi-span DAS (MultiDAS) dataset.\n- Nokia multi-span DAS data are available as binary files.\n- OptoDAS data for the south cable are available as HDF5 files.\n- Data are organized by year, month, day, and cable.\n- Further reading and availability details are available through the linked documentation.";
}

function answerLinks(question, hits) {
  if (!isDownloadQuestion(question)) return [];
  const direct = directDownloadSource(question, hits);
  if (direct) return [direct];
  if (/\bmulti[\s-]?span\b/.test(String(question || "").toLowerCase())) {
    const multiDas = citations(hits).find((source) => /\/das25\/data\/multidas\/?$/i.test(source.url));
    if (multiDas) return [multiDas];
  }
  return citations(hits).filter((source) => source.url).slice(0, 2);
}

function selectedEvidenceHits(context, question) {
  const product = namedDataProduct(question);
  let hits = prioritizedHits(context, question, isInstrumentInventoryQuestion(question) ? 16 : answerMode(question) === "compact" ? 8 : 6);
  // Live status checks lead a status question; each DAS experiment's own record leads a question about them all.
  const lead = [...(context.clock || []), ...(context.prest || []), ...(context.watch || []), ...(context.orientation || []), ...(context.live || []), ...(context.experiments || []), ...(context.access || []),
    // A cruise's own passages come before its year's asset record, unless the question asks what it deployed or recovered.
    ...(asksCruiseAssets(question) ? [...(context.assets || []), ...(context.cruise || [])] : [...(context.cruise || []), ...(context.assets || [])]), ...(context.inventory || []),
    ...(context.papers || []), ...(context.links || [])];
  if (lead.length) {
    const ids = new Set(lead.map((hit) => hit.chunk_id));
    hits = [...lead, ...hits.filter((hit) => !ids.has(hit.chunk_id))];
  }
  // A named DAS dataset keeps only its own records when the question is about getting its data; a science question
  // about the recordings ("ship noise in the November 2021 DAS") keeps its papers.
  if (product && (isDownloadQuestion(question) || answerMode(question) === "compact")) {
    const record = namedDas(question).record;
    const productHits = hits.filter((hit) => record.test(`${hit.title || ""}\n${hit.text || ""}`));
    if (productHits.length) hits = productHits;
  }
  // Papers found for a question whose main evidence held none (literatureFallback) come after it, so their full text
  // is asked (fullTextFor) without their abstracts taking the main evidence's place.
  if (context.literature?.length) {
    const ids = new Set(hits.map((hit) => hit.chunk_id));
    hits = [...hits, ...context.literature.filter((hit) => !ids.has(hit.chunk_id))];
  }
  return [...hits, ...fullTextFor(hits, context.fulltext)];
}

// The papers for a research question whose main evidence holds none: web pages can outrank the paper that answers
// it ("How long was the 2021 upwelling season…", all VISIONS'21 pages). The question's distinctive words, OR'd,
// search the paper abstracts; the best three join the evidence and their full text is asked as usual. A failure
// (the search can time out) leaves the main evidence alone.
async function literatureFallback(question, env) {
  const words = distinctiveWords(question);
  if (words.length < 2) return [];
  try {
    const found = await postJson(`${env.ATLAS_API_ORIGIN.replace(/\/$/, "")}/v1/search`,
      { query: words.join(" or "), limit: 3, collection_ids: ["literature"] }, { "x-api-key": env.ATLAS_API_KEY });
    return (found.hits || []).map(withRouteCitations);
  } catch (error) {
    console.error("literature fallback failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

// The first record of each DAS experiment, from a search in that experiment's own words (isDasOverview). A failed
// search leaves the question to the main evidence.
async function dasExperimentRecords(env) {
  try {
    const found = await Promise.all(DAS_EXPERIMENTS.map((experiment) => postJson(`${env.ATLAS_API_ORIGIN.replace(/\/$/, "")}/v1/search`, {
      query: experiment.search, limit: 6,
    }, { "x-api-key": env.ATLAS_API_KEY }).then((result) => (result.hits || [])
      .find((hit) => experiment.record.test(`${hit.title || ""}\n${hit.text || ""}`)))));
    return found.filter(Boolean).map(withRouteCitations);
  } catch (error) {
    console.error("DAS experiment search failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

// The live state of the instruments a status question's evidence names (up to eight), as the map card checks it:
// Nereus's status by reference designator, or the EarthScope waveform of an OO seismic station. Without a gateway
// the question is left to the main evidence.
async function liveStatuses(hits, question, env, allHits = hits) {
  if (!env.ATLAS_MAP_GATEWAY_ORIGIN) return [];
  const seen = new Set(), types = askedType(question);
  // A record without the instrument's identifiers (an Arcada description) takes them from another record of that
  // instrument the search returned, kept or not (two per name are kept).
  const targets = new Map();
  for (const hit of allHits) {
    const target = !sourceKind(hit) && liveTargetOf(hit);
    if (target && !targets.has(instrumentKey(hit.title))) targets.set(instrumentKey(hit.title), target);
  }
  // Instrument records only: a web page or paper naming a station is not that station's record.
  const named = hits.filter((hit) => !sourceKind(hit) && hit.collection_id !== "coszo_documents")
    .filter((hit) => !types.length || types.some((type) => type.test(hit.title || "")))
    .map((hit) => [hit, liveTargetOf(hit) || targets.get(instrumentKey(hit.title))]);
  // Else a search by the instrument's own name, among instrument and PI portal records, finds its identifiers.
  for (const pair of named.filter(([, t]) => !t).slice(0, 4)) {
    const found = await postJson(`${env.ATLAS_API_ORIGIN.replace(/\/$/, "")}/v1/search`, { query: instrumentKey(pair[0].title), limit: 5, collection_ids: ["instruments", "pi_portal"] },
      { "x-api-key": env.ATLAS_API_KEY }).then((r) => r.hits || []).catch(() => []);
    const same = found.find((hit) => !sourceKind(hit) && instrumentKey(hit.title) === instrumentKey(pair[0].title) && liveTargetOf(hit));
    if (same) pair[1] = liveTargetOf(same);
  }
  const checks = named.filter(([, t]) => t && !seen.has(t.id) && seen.add(t.id)).slice(0, 8);
  const gateway = env.ATLAS_MAP_GATEWAY_ORIGIN.replace(/\/$/, "");
  return Promise.all(checks.map(async ([hit, target]) => {
    const path = target.kind === "status" ? `/status/${encodeURIComponent(target.id)}` : `/waveform/${target.id}/health`;
    try {
      const upstream = await fetch(`${gateway}${path}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
      const live = upstream.ok ? { ...(await upstream.json()), ...(target.kind === "waveform" ? { kind: "waveform" } : {}) }
        : upstream.status === 404 ? { untracked: true } : null;
      return liveStatusHit(hit, target.id, live);
    } catch {
      return liveStatusHit(hit, target.id, null);
    }
  }));
}

// Every instrument record of the type a network-wide question names (typeInventory), from a search among instrument
// records only. Records are kept by ID, not title: the two Axial shallow-profiler CTDs share one. A failed search
// leaves the question to the main evidence.
// Every instrument at a place or on a node (placeDesignators), of the kind asked when the question names one: the
// records by id, a few lines each so that a site's whole list (72 at Axial) fits.
async function placeRecords(designators, question, env) {
  const ids = [...new Set(designators.map((d) => INSTRUMENT_IDS[d]).filter(Boolean))];
  const batches = Array.from({ length: Math.ceil(ids.length / 12) }, (_, i) => ids.slice(i * 12, i * 12 + 12));
  try {
    const hits = (await Promise.all(batches.map((chunk_ids) => postJson(`${env.ATLAS_API_ORIGIN.replace(/\/$/, "")}/v1/chunks`,
      { collection_id: "instruments", chunk_ids }, { "x-api-key": env.ATLAS_API_KEY }).then((r) => r.hits || []).catch(() => [])))).flat();
    const types = askedType(question);
    const ofType = types.length ? hits.filter((hit) => types.some((type) => type.test(hit.title || ""))) : hits;
    return (ofType.length ? ofType : hits).map((hit) => ({ ...withRouteCitations(hit), text: String(hit.text || "").slice(0, 260), inventory: true }));
  } catch (error) {
    console.error("place inventory failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

async function typeRecords(inventory, env) {
  try {
    const found = await postJson(`${env.ATLAS_API_ORIGIN.replace(/\/$/, "")}/v1/search`,
      { query: inventory.search, limit: 50, collection_ids: ["instruments"] }, { "x-api-key": env.ATLAS_API_KEY });
    const seen = new Set();
    return (found.hits || []).filter((hit) => inventory.record.test(hit.title || "") && !(inventory.margin && isAxialRecord(hit)) && (!inventory.coszo || isCoszoRecord(hit))
      && !seen.has(hit.chunk_id) && seen.add(hit.chunk_id))
      .slice(0, 30).map((hit) => ({ ...withRouteCitations(hit), inventory: true }));
  } catch (error) {
    console.error("instrument type search failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

// OOI asset-management records for a question about serial numbers, deployments, cruises, calibrations or depth
// (isAssetQuestion), which the main search ranks below web pages on the same instrument: the chunks the directory
// names for it (assetChunkIds), by id. A question that names no instrument, type, place, cruise or depth ("what was
// seen near the end of the deployment?") gets none: a search of the collection would lead its evidence with
// unrelated instruments.
// An orientation question's evidence: the StationXML summary of every OO station's seismometer orientation (which
// are rotated from north, which have metadata issues), then the records of the stations it names or that are at the
// place it names when they are three at most (the summary has every station; Axial's eight would crowd it). The search
// ranked a place's instrument records above them ("how are the seismometers at Axial Seamount oriented?" found no
// azimuth). A failure returns none.
const ORIENTATION_CHUNK = "station_metadata_seismometer_orientation";
export function orientationChunkIds(question) {
  const stations = orientationStations(question, ASSET_DIRECTORY, INSTRUMENT_IDS);
  return [ORIENTATION_CHUNK, ...(stations.length <= 3 ? stations.map((s) => `station_metadata_OO_${s}`) : [])];
}

async function orientationRecords(question, env) {
  const ids = orientationChunkIds(question);
  try {
    const found = await postJson(`${env.ATLAS_API_ORIGIN.replace(/\/$/, "")}/v1/chunks`, { collection_id: "station_metadata", chunk_ids: ids },
      { "x-api-key": env.ATLAS_API_KEY });
    const stations = placeStations(question, ASSET_DIRECTORY, INSTRUMENT_IDS);
    return ids.map((id) => (found.hits || []).find((hit) => hit.chunk_id === id)).filter(Boolean)
      .map((hit) => hit.chunk_id === ORIENTATION_CHUNK ? { ...hit, text: orientationForStations(hit.text, stations) } : hit)
      .map(withRouteCitations);
  } catch (error) {
    console.error("orientation lookup failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

// "What channels are recorded at AXEC1?": the station metadata of the stations it names or that are at the
// place it names, three at most. The search found the inventory records and access pages, which list no channels.
async function channelRecords(question, env) {
  const ids = orientationStations(question, ASSET_DIRECTORY, INSTRUMENT_IDS).map((s) => `station_metadata_OO_${s}`);
  if (!ids.length || ids.length > 3) return [];
  try {
    const found = await postJson(`${env.ATLAS_API_ORIGIN.replace(/\/$/, "")}/v1/chunks`, { collection_id: "station_metadata", chunk_ids: ids },
      { "x-api-key": env.ATLAS_API_KEY });
    return (found.hits || []).map(withRouteCitations);
  } catch (error) {
    console.error("channel lookup failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

// A named cruise's own plan and report passages (cruise_documents): a search of the collection in the question's words
// and the cruise's ID, keeping that cruise's passages, four a cruise, two cruises at most. A question about the
// documents that names no cruise gets the record of which cruises have which. The asset-management record of a cruise
// year is long and led the evidence, so "what did the 2022 VISIONS cruise do at Axial?" got no passage of its report.
async function cruiseRecords(question, env) {
  const api = env.ATLAS_API_ORIGIN.replace(/\/$/, ""), headers = { "x-api-key": env.ATLAS_API_KEY };
  try {
    if (asksCruiseDocuments(question)) {
      const found = await postJson(`${api}/v1/chunks`, { collection_id: "cruise_documents", chunk_ids: [CRUISE_INDEX_CHUNK] }, headers);
      return (found.hits || []).map(withRouteCitations);
    }
    const found = await Promise.all(namedCruises(question).slice(0, 2).map((cruise) => postJson(`${api}/v1/search`,
      { query: `${cruise} ${question}`, limit: 12, collection_ids: ["cruise_documents"] }, headers)
      .then((result) => (result.hits || []).filter((hit) => String(hit.title || "").startsWith(`${cruise} `)).slice(0, 4))));
    return found.flat().map(withRouteCitations);
  } catch (error) {
    console.error("cruise documents search failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

async function assetRecords(question, env) {
  const api = env.ATLAS_API_ORIGIN.replace(/\/$/, ""), headers = { "x-api-key": env.ATLAS_API_KEY };
  try {
    const ids = assetChunkIds(question, ASSET_DIRECTORY, INSTRUMENT_IDS);
    if (!ids.length) return [];
    const found = await postJson(`${api}/v1/chunks`, { collection_id: "ooi_asset_management", chunk_ids: ids }, headers);
    const stations = stationDesignators(question, INSTRUMENT_IDS);
    return (found.hits || []).slice(0, ids.length).map((hit) => calibrationDates(withStationName(hit, stations), question)).map(withRouteCitations);
  } catch (error) {
    console.error("asset search failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

// How to get an instrument's data: the site page of each platform the question names, whose Data Access section
// points at its data, then OOI's Data Access page (Data Explorer, the Data Portal, ERDDAP, THREDDS, M2M) and the M2M
// page's examples, one of which requests a Slope Base shallow profiler CTD's data. The search finds only catalog
// records for such a question ("how to download data from the shallow profiler at Slope Base"). The Data Access
// page's direct downloads (community and cruise datasets, IRIS) are added only for seismic and hydrophone data, as
// its long sections otherwise filled the evidence ahead of the instrument records that say which part of a mooring
// holds the asked instrument. The pages' chunk ids are fixed by their URLs. A failure returns none.
const DATA_ACCESS_CHUNKS = ["PAGE-3a90d5527a31a30b-CHUNK-001", "PAGE-3a90d5527a31a30b-CHUNK-003", "PAGE-b958bdd26aa21ce3-CHUNK-002"];
const DIRECT_DOWNLOADS_CHUNK = "PAGE-3a90d5527a31a30b-CHUNK-002";

// Instrument inventory records by reference designator, through instrument_ids.json: every id a record goes by (the
// SCPR's SCPRAA301 though it is catalogued as SCPRAAA301, an OBS's designator on its EarthScope station) to its chunk.
async function instrumentRecords(refdes, env) {
  const ids = [...new Set(refdes.map((r) => INSTRUMENT_IDS[r]).filter(Boolean))];
  if (!ids.length) return [];
  const found = await postJson(`${env.ATLAS_API_ORIGIN.replace(/\/$/, "")}/v1/chunks`, { collection_id: "instruments", chunk_ids: ids },
    { "x-api-key": env.ATLAS_API_KEY });
  return ids.map((id) => (found.hits || []).find((hit) => hit.chunk_id === id)).filter(Boolean);
}

// The download recipes (data_recipes, build_data_recipes.py) of the instruments a data access question asks for: those
// dataAccessInstruments picks, and any reference designator or station it names (RS03CCAL-MJ03F-05-BOTPTA301, AXBA1).
// Two at most: one instrument's recipe runs to ~7,000 characters.
// A COSZO sensor with no OOI code is named by its benchmark (O1) or its planned site and type (coszoSensorIds); a
// planned one comes after the OOI instruments a question names, which share its site's name ("Oregon Offshore").
export function recipeChunkIds(question, picked) {
  const q = String(question || "");
  const coszo = coszoSensorIds(q);
  const named = [...(q.match(/\b(?:RS|CE)\d{2}[A-Z0-9]{4}-[A-Z0-9]{5}-[A-Z0-9]{2}-[A-Z0-9]{9}\b/gi) || []),
    ...(q.match(/\b[A-Z]{2,4}\d{1,2}\b/g) || []).map((code) => `EARTHSCOPE-OO-${code}`),
    ...coszo.filter((id) => id.startsWith("COSZO-BPR-"))].map((c) => c.toUpperCase());
  const ids = (list) => list.map((id) => RECIPE_IDS[id]).filter(Boolean);
  const planned = ids(named).length ? [] : coszo.filter((id) => id.startsWith("COSZO-OO-"));
  return [...new Set([...ids(named), ...ids(picked), ...ids(planned)])].slice(0, 2);
}

// A question naming a type and no place gets the type's overview (every instrument of it: where, its easiest route)
// and the recipe the overview of the most instruments gives as its example; five types at most ("pressure" is the
// BOTPT, the tidal gauges, the HPIES, A-0-A and SCPR).
export function typeRecipeIds(refdes) {
  const counts = new Map();
  for (const r of refdes) if (RECIPE_IDS[`TYPE:${r}`]) counts.set(RECIPE_IDS[`TYPE:${r}`], (counts.get(RECIPE_IDS[`TYPE:${r}`]) || 0) + 1);
  const overviews = [...counts].sort((a, b) => b[1] - a[1]).map(([id]) => id).slice(0, 5);
  const example = refdes.filter((r) => RECIPE_IDS[`TYPE:${r}`] === overviews[0]).map((r) => RECIPE_IDS[`EXAMPLE:${r}`]).find(Boolean);
  return [...overviews, ...(example ? [example] : [])];
}

// The task recipe a request asks for: the keywords' (taskRecipeIds), checked with the answering model (chosenTask). Outside
// code mode only a request the keywords match has one. If the model fails, the keywords' stands.
const namedInstruments = (question) => dataAccessInstruments(question, ASSET_DIRECTORY).slice(0, 2)
  .map((refdes) => ASSET_DIRECTORY.instruments.find((i) => i.refdes === refdes)).filter(Boolean);
async function taskAsked(question, env, code, requestedModel) {
  const [keyed = null] = taskRecipeIds(question, TASK_RECIPES, { code });
  if (!keyed && !code) return [];
  try {
    const id = await chosenTask(question, TASK_RECIPES, keyed, async (prompt) => (await completePrompt(prompt, "compact", env, requestedModel)).answer, namedInstruments(question));
    return id ? [id] : [];
  } catch (error) {
    console.warn("recipe choice failed", error instanceof Error ? error.message : "unknown");
    return keyed ? [keyed] : [];
  }
}

async function dataAccessRecords(question, env, code = false, requestedModel = "auto") {
  const api = env.ATLAS_API_ORIGIN.replace(/\/$/, ""), headers = { "x-api-key": env.ATLAS_API_KEY };
  // A task's recipe, and the download recipe of the instrument the question names (its channels or dataset), if any.
  // A task recipe that lists the instruments it works for (the seismometers) needs no more for a place alone; for
  // the others, the instrument the question describes ("the Axial Base seafloor CTD") gives its dataset and variables.
  const tasks = await taskAsked(question, env, code, requestedModel);
  if (tasks.length) {
    const listed = TASK_RECIPES.find((t) => t.chunk_id === tasks[0])?.instruments;
    const named = recipeChunkIds(question, listed ? [] : dataAccessInstruments(question, ASSET_DIRECTORY)).slice(0, 1);
    try {
      const [task, recipes] = await Promise.all([
        postJson(`${api}/v1/chunks`, { collection_id: TASK_COLLECTION, chunk_ids: tasks }, headers),
        named.length ? postJson(`${api}/v1/chunks`, { collection_id: "data_recipes", chunk_ids: named }, headers) : { hits: [] },
      ]);
      return [...(task.hits || []), ...(recipes.hits || [])].map(withRouteCitations);
    } catch (error) {
      console.error("task recipe lookup failed", error instanceof Error ? error.message : "unknown");
      return [];
    }
  }
  const sites = dataAccessSites(question, ASSET_DIRECTORY);
  const named = recipeChunkIds(question, []);
  const everywhere = named.length ? [] : typeOnlyInstruments(question, ASSET_DIRECTORY);
  const picked = everywhere.length ? [] : dataAccessInstruments(question, ASSET_DIRECTORY);
  const recipeIds = everywhere.length ? typeRecipeIds(everywhere) : recipeChunkIds(question, picked);
  try {
    const [recipes, pages, instruments, ...found] = await Promise.all([
      recipeIds.length ? postJson(`${api}/v1/chunks`, { collection_id: "data_recipes", chunk_ids: recipeIds }, headers) : { hits: [] },
      postJson(`${api}/v1/chunks`, { collection_id: "websites",
        chunk_ids: /\b(?:seism\w*|OBS|hydrophones?|ground motion)\b/i.test(question) ? [...DATA_ACCESS_CHUNKS, DIRECT_DOWNLOADS_CHUNK] : DATA_ACCESS_CHUNKS }, headers),
      instrumentRecords(picked, env),
      ...sites.map((site) => postJson(`${api}/v1/search`, { query: site, limit: 5, collection_ids: ["websites"] }, headers)),
    ]);
    const sitePages = found.flatMap((result, i) => (result.hits || []).filter((hit) => hit.title === sites[i]).slice(0, 1));
    // With recipes, OOI's general Data Access pages give way to them: the recipes name each route for this instrument.
    const foundRecipes = recipeIds.map((id) => (recipes.hits || []).find((hit) => hit.chunk_id === id)).filter(Boolean);
    return [...foundRecipes, ...sitePages, ...instruments, ...(foundRecipes.length ? [] : pages.hits || [])].map(withRouteCitations);
  } catch (error) {
    console.error("data access search failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

// The papers that used the instrument a question names (isPaperUsageQuestion): its records first (the codes the
// question gives, else a search among instrument records), then every paper the literature links tie to it
// (papers_linked: naming it by code, range or designator, or describing its site and kind, in abstract or full text,
// each with the link's evidence passage), then papers the full-text layer finds by its codes (papers_naming) and by its
// name's meaning, for any the links miss. One passage a paper, links first, 25 papers at most. A failure leaves the
// question to the main evidence.
async function papersFor(question, env, { withMethods = false } = {}) {
  const api = env.ATLAS_API_ORIGIN.replace(/\/$/, ""), headers = { "x-api-key": env.ATLAS_API_KEY };
  try {
    const asked = questionCodes(question);
    const found = (await postJson(`${api}/v1/search`, { query: searchText(instrumentSearch(question)) || question, limit: 8,
      collection_ids: ["instruments"] }, headers)).hits || [];
    const types = askedType(question);
    // Records the question's codes name (AXEC2; BOTPT in their text), else records of the type asked.
    const byCode = found.filter((hit) => asked.some((code) => new RegExp(`\\b${code}\\b`).test(`${hit.title || ""}\n${hit.text || ""}`)));
    // An instrument the question names in full ("the Central Caldera Acoustic Transponders") is that one record, not
    // the three best matches (which brought in the caldera's hydrophones).
    const namedInFull = (title) => {
      const want = String(title || "").replace(/\s*\((?:description|params)\)$/i, "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
      return want.length >= 2 && want.every((w) => String(question).toLowerCase().includes(w));
    };
    const exact = found.find((hit) => namedInFull(hit.title));
    const records = byCode.length ? byCode.slice(0, 3) : exact ? [exact]
      : found.filter((hit) => !types.length || types.some((type) => type.test(hit.title || ""))).slice(0, 3);
    const codes = [...new Set([...asked, ...instrumentCodes(records.map((hit) => `${hit.title}\n${hit.text}`))])].slice(0, 6);
    // The sensor's identities: the codes, and its records' nodes (INSTRUMENT-…), which reach the links through the
    // identifiers they share (its inventory ID, designators, station code).
    const identities = [...new Set([...codes, ...records.map((hit) => hit.metadata?.node_local_id).filter(Boolean)])]
      .filter((term) => /^[A-Za-z0-9._-]{3,60}$/.test(term)).slice(0, 12);
    const [linked, named] = await Promise.all([
      identities.length ? postJson(`${api}/v1/papers-linked`, { terms: identities, limit: 30 }, headers).then((r) => r.hits || []).catch(() => []) : [],
      codes.length ? postJson(`${api}/v1/papers-naming`, { terms: codes, limit: 12 }, headers).then((r) => r.hits || []) : [],
    ]);
    // By meaning: the question's own words for the instrument ("Slope Base pressure gauge") and each record's name.
    const descriptions = [searchText(instrumentSearch(question)), ...records.map((hit) => String(hit.title || "").replace(/\s*\((?:description|params)\)$/i, ""))];
    const described = (await Promise.all([...new Set(descriptions.filter(Boolean))].map((query) => postJson(`${api}/v1/search`, {
      query, limit: 12, collection_ids: ["literature_fulltext"],
    }, headers).then((r) => r.hits || [])))).flat();
    const place = askedPlace(question).toLowerCase();
    const seen = new Set();
    const papers = [...linked, ...named.map((hit) => withRangeNote(hit, codes)), ...described.filter((hit) => !place || String(hit.text || "").toLowerCase().includes(place))].filter((hit) => {
      const key = paperKey(hit);
      return key && !seen.has(key) && seen.add(key);
    }).slice(0, 25).map((hit) => hit.collection_id === "literature_links" ? listRecord(hit, { withMethods }) : { ...hit, layer: true });
    return [...records.map(withRouteCitations), ...papers];
  } catch (error) {
    console.error("paper lookup failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

// The paper a summary question names by its first author and year ("Summarize Chadwick et al. (2016)."): its abstract
// record, by the id the author lookup gives; its full text follows through the evidence's paper keys.
async function paperByAuthor(plan, env) {
  const api = env.ATLAS_API_ORIGIN.replace(/\/$/, ""), headers = { "x-api-key": env.ATLAS_API_KEY };
  try {
    const found = (await postJson(`${api}/v1/papers-by-author`, { surname: plan.surname, year: plan.year, limit: 5 }, headers)).papers || [];
    const ids = pickPaper(found, plan.hint).map((paper) => paper.abstract_chunk_id).filter(Boolean);
    if (!ids.length) return [];
    const hits = (await postJson(`${api}/v1/chunks`, { collection_id: "literature", chunk_ids: ids }, headers)).hits || [];
    return hits.map(withRouteCitations);
  } catch (error) {
    console.error("paper by author failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

async function featurePapers(question, env) {
  const features = featuresIn(question);
  if (!features.length) return [];
  try {
    const hits = (await postJson(`${env.ATLAS_API_ORIGIN.replace(/\/$/, "")}/v1/paper-links`, {
      terms: features.map((f) => f.id), predicates: ["NAMES_FEATURE"], limit: 2 * features.length,
    }, { "x-api-key": env.ATLAS_API_KEY })).hits || [];
    return hits.map(withRouteCitations);
  } catch (error) {
    console.error("feature papers failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

// The literature links a plan asks for (linkPlan): a paper's own links (found by its first author and year), the papers
// applying a method or studying a concept (with RCA data when asked), or the papers about a site; a long list keeps
// its most recent papers (recentPapers). records: one evidence record a paper; raw: the links, for the list after
// the answer (linkAppendix).
async function linkedRecords(plan, env) {
  const api = env.ATLAS_API_ORIGIN.replace(/\/$/, ""), headers = { "x-api-key": env.ATLAS_API_KEY };
  try {
    if (plan.kind === "profile") {
      const found = (await postJson(`${api}/v1/papers-by-author`, { surname: plan.surname, year: plan.year, limit: 5 }, headers)).papers || [];
      const papers = pickPaper(found, plan.hint);
      if (!papers.length) return { records: [], raw: [] };
      const hits = (await postJson(`${api}/v1/paper-links`, { paper_ids: papers.map((p) => p.paper_id), limit: 120 }, headers)).hits || [];
      return { records: papers.map((paper) => profileRecord(paper, hits)).filter(Boolean), raw: hits };
    }
    const terms = plan.terms.map((term) => term.id);
    const body = plan.kind === "topic"
      ? { terms, predicates: ["APPLIES_METHOD", "STUDIES_CONCEPT"], rca_only: Boolean(plan.rca), limit: 400 }
      : { terms, predicates: ["ABOUT_SITE"], limit: 400 };
    let hits = (await postJson(`${api}/v1/paper-links`, body, headers)).hits || [];
    // A topic at a site ("gas hydrates at Hydrate Ridge"): the papers also about that site, when there are any.
    const siteNames = (plan.sites || []).map((site) => site.name);
    const atSite = siteNames.length ? hits.filter((hit) => (hit.metadata?.link?.sites || []).some((name) => siteNames.includes(name))) : [];
    if (atSite.length) hits = atSite;
    return { records: recentPapers(hits).shown.map((hit) => listRecord(hit)), raw: hits };
  } catch (error) {
    console.error("paper links lookup failed", error instanceof Error ? error.message : "unknown");
    return { records: [], raw: [] };
  }
}

// The papers about a method or topic (asksForPapers): the topic searched in the abstracts and in the full text, as the
// question words it and as papers word it (topicPhrasings: "ambient noise interferometry" is also "ambient seismic
// noise cross-correlation" and "seismic velocity variations"), one passage a paper, interleaved so each phrasing's
// best come first, 25 papers at most.
async function papersOnTopic(question, env, requestedModel) {
  const api = env.ATLAS_API_ORIGIN.replace(/\/$/, ""), headers = { "x-api-key": env.ATLAS_API_KEY };
  const topic = topicText(question);
  if (!topic) return [];
  try {
    const phrasings = [topic, ...await topicPhrasings(topic, env, requestedModel)];
    const lists = await Promise.all(phrasings.flatMap((query) => ["literature", "literature_fulltext"].map((collection) =>
      postJson(`${api}/v1/search`, { query, limit: 15, collection_ids: [collection] }, headers).then((r) => r.hits || []).catch(() => []))));
    const seen = new Set();
    return interleave(lists).filter((hit) => {
      const key = paperKey(hit);
      return key && !seen.has(key) && seen.add(key);
    }).slice(0, 25).map((hit) => ({ ...hit, text: String(hit.text || "").slice(0, 900), layer: true, paperList: true }));
  } catch (error) {
    console.error("topic paper lookup failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

// Up to three other ways papers word a topic, from the answering model; none if it fails (the topic alone is searched).
async function topicPhrasings(topic, env, requestedModel) {
  const prompt = `List up to three other ways scientific papers word this research method or topic in their titles and abstracts, one per line, with no numbering, quotes or commentary. Keep each under eight words.\n\nTopic: ${topic}`;
  try {
    const { answer } = await completePrompt(prompt, "compact", env, requestedModel);
    return String(answer || "").split("\n").map((line) => line.replace(/^[-*\d.)\s]+/, "").replace(/["“”]/g, "").trim())
      .filter((line) => line.length >= 3 && line.length <= 80 && line.toLowerCase() !== topic.toLowerCase()).slice(0, 3);
  } catch (error) {
    console.warn("topic phrasings failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

// The full-text layer, asked only when the evidence already holds a paper, and only for that paper's passages
// (fullTextFor). A failure here leaves the answer to the main evidence.
async function fullTextPassages(context, query, env) {
  const keys = paperKeys(selectedEvidenceHits(context, query));
  if (!keys.length) return [];
  try {
    // Searched within those papers only, so another paper's passages never compete with theirs, and part by part
    // for a question asking two things.
    const lists = await Promise.all(questionParts(query).map((part) => postJson(`${env.ATLAS_API_ORIGIN.replace(/\/$/, "")}/v1/passages`, {
      query: searchText(part), paper_keys: keys, limit: 20,
    }, { "x-api-key": env.ATLAS_API_KEY }).then((layer) => layer.hits || [])));
    return interleave(lists).map((hit) => ({ ...hit, layer: true }));
  } catch (error) {
    console.error("full-text layer failed", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

function quickGraphAnswer(context, question) {
  const genericTerms = new Set(["what", "which", "where", "when", "purpose", "instrument", "instruments", "available", "about", "there"]);
  const terms = [...new Set(String(question || "").toLowerCase().match(/[a-z0-9]{4,}/g) || [])]
    .filter((term) => !genericTerms.has(term));
  const hits = [...selectedEvidenceHits(context, question)].sort((a, b) => {
    const titleScore = (hit) => terms.reduce((score, term) => score +
      (String(hit.title || "").toLowerCase().includes(term) ? 100 : 0), 0);
    return titleScore(b) - titleScore(a);
  }).slice(0, 3);
  if (!hits.length) throw new Error("no retrieved evidence");
  const excerpt = (text) => {
    const normalized = String(text || "").replace(/\s+/g, " ").trim();
    const sentenceEnd = normalized.slice(0, 420).search(/[.!?](?:\s|$)/);
    return (sentenceEnd >= 0 ? normalized.slice(0, sentenceEnd + 1) : normalized.slice(0, 420)).trim();
  };
  // A paper is named, not quoted: its link leads to the paper itself.
  const statements = hits.map((hit) => (sourceKind(hit) === "scientific literature"
    ? `- ${hit.title} (paper; read it at its link)` : `- ${hit.title}: ${excerpt(hit.text)}`))
    .filter((line, i, all) => !line.endsWith(": ") && all.indexOf(line) === i);   // two sections of one paper: one line
  const entities = [...new Set((context.neighbors || []).slice(0, 6)
    .map((node) => node.name || node.local_id).filter(Boolean))];
  return [
    "Quick answer from RCA Atlas evidence (no language model):",
    ...statements,
    ...(entities.length ? [`Related graph entities: ${entities.join(", ")}.`] : []),
  ].join("\n");
}

async function postJson(url, body, headers = {}, timeoutMs = 55_000, fetcher = (u, init) => fetch(u, init)) {
  const result = await fetcher(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    // The first local embedding request can warm the API model cache, and the
    // full evidence-to-answer path may cross a Cloudflare Tunnel. Keep a hard
    // ceiling, but allow that one bounded end-to-end request to complete.
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!result.ok) throw new Error(`upstream ${result.status}`);
  return result.json();
}

const OPENAI_MODELS = new Set([
  "gpt-5.6-sol",
  "gpt-5.5",
  "gpt-5.5-pro",
  "gpt-5.4-mini",
]);
const GROQ_MODELS = {
  "groq-gpt-oss-120b": { id: "openai/gpt-oss-120b", label: "Groq GPT-OSS 120B" },
  "groq-qwen3-8-27b": { id: "qwen/qwen3.8-27b", label: "Groq Qwen 3.8 27B" },
};
// The OOI JupyterHub LLM sits on OOI's private network. src/ooi_llm_relay on a JupyterHub server holds the OOI key,
// fixes the model and turns Gemma's thinking off; a named Cloudflare Tunnel from that server is reached through the
// Workers VPC binding OOI_RELAY (wrangler.toml), so the relay has no public address. OOI_RELAY_ORIGIN is a quick
// tunnel's URL, which start.sh opens when the server has no named-tunnel token; it is tried after the binding. The
// tunnel lives only while that server runs, so a down relay fails fast and Auto moves on.
const OOI_MODEL = "ooi-gemma-4-26b";

function ooiRelays(env) {
  if (!env.OOI_RELAY_TOKEN) return [];
  return [
    // The VPC service sends every request to the relay's 127.0.0.1:8787 on the JupyterHub server.
    env.OOI_RELAY && { url: "http://127.0.0.1:8787/v1/chat/completions", fetcher: (u, init) => env.OOI_RELAY.fetch(u, init) },
    env.OOI_RELAY_ORIGIN && { url: `${env.OOI_RELAY_ORIGIN.replace(/\/$/, "")}/v1/chat/completions` },
  ].filter(Boolean);
}

async function generateOoiAnswer(prompt, mode, env) {
  let lastError = new Error("OOI relay is not configured");
  for (const relay of ooiRelays(env)) {
    try {
      const upstream = await postJson(relay.url, {
        messages: [{ role: "user", content: prompt }],
        temperature: 0.15,
        max_tokens: mode === "compact" ? 1500 : 4000,
      }, { authorization: `Bearer ${env.OOI_RELAY_TOKEN}` }, undefined, relay.fetcher);
      const answer = upstream.choices?.[0]?.message?.content?.trim();
      if (!answer) throw new Error("OOI model returned no answer");
      return { answer: cleanAnswer(answer), model: "OOI Gemma 4 26B-A4B" };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function generateGroqAnswer(prompt, mode, env, selected = GROQ_MODELS["groq-gpt-oss-120b"]) {
  if (!env.GROQ_API_KEY) throw new Error("Groq is not configured");
  const upstream = await postJson("https://api.groq.com/openai/v1/chat/completions", {
    model: selected.id,
    messages: [{ role: "user", content: prompt }],
    temperature: 0.15,
    // GPT-OSS reasons before it answers, and its reasoning counts against max_tokens: a 1,000-token list answer
    // came back empty. Low effort and room to finish keep the answer.
    ...(selected.id.startsWith("openai/gpt-oss") ? { reasoning_effort: "low" } : {}),
    max_tokens: mode === "compact" ? 3000 : 6000,
  }, { authorization: `Bearer ${env.GROQ_API_KEY}` });
  const answer = upstream.choices?.[0]?.message?.content?.trim();
  if (!answer) throw new Error("Groq model returned no answer");
  return { answer: cleanAnswer(answer), model: selected.label };
}

async function generateOpenAIAnswer(prompt, requestedModel, mode, env) {
  if (!env.OPENAI_API_KEY) throw new Error("OpenAI is not configured");
  const upstream = await postJson("https://api.openai.com/v1/responses", {
    model: requestedModel,
    input: prompt,
    // Reasoning tokens count against max_output_tokens: a compact answer at medium effort spent all 400 on
    // reasoning and returned no text, so compact answers reason lightly within a larger budget (the prompt
    // still holds the answer to 120 words).
    reasoning: { effort: requestedModel === "gpt-5.6-sol" ? "high" : mode === "compact" ? "low" : "medium" },
    max_output_tokens: mode === "compact" ? 1600 : 4096,
    store: false,
  }, { authorization: `Bearer ${env.OPENAI_API_KEY}` });
  const answer = upstream.output_text || upstream.output?.flatMap((item) => item.content || [])
    .map((item) => item.text || "").join("").trim();
  if (!answer) throw new Error("OpenAI model returned no answer");
  return { answer: cleanAnswer(answer), model: `OpenAI ${requestedModel}` };
}

async function generateAnswer(question, context, env, requestedModel = "auto") {
  const product = namedDataProduct(question);
  const evidenceHits = selectedEvidenceHits(context, question);
  const sourceList = citations(evidenceHits);
  // Sources sharing an id (one PI portal record, several routes) are told apart by URL, as citations() dedupes them.
  const sourceNumbers = new Map(sourceList.map((source, index) => [sourceKey(source.id, source.url), index + 1]));
  const evidence = evidencePackage(evidenceHits, sourceNumbers);
  if (!evidence) throw new Error("no retrieved evidence");
  // A single-route product (MultiDAS, OptoDAS, DAS24) was answered from its route before this; DAS21 and DAS25
  // have several routes, which the model lists.
  const mode = answerMode(question);
  // A task's settings are filled in first, as a form; without one (the call failed, or no line of it could be read) the
  // model writes the changed lines with its answer.
  const recipeText = evidenceHits.find((hit) => hit.collection_id === TASK_COLLECTION)?.text, instruments = namedInstruments(question);
  const formPrompt = recipeText && settingsFormPrompt({ question, evidence, recipeText, instruments });
  let filled = null;
  if (formPrompt) {
    try {
      filled = filledSettings((await completePrompt(formPrompt, "compact", env, requestedModel)).answer, { question, recipeText, instruments, refdes: ASSET_DIRECTORY.instruments.map((i) => i.refdes) });
    } catch (error) {
      console.warn("settings form failed", error instanceof Error ? error.message : "unknown");
    }
  }
  const prompt = answerPrompt({ question, evidence, sources: sourceList, mode, filled, product: product && namedDas(question).about,
    access: Boolean(context.access?.length), instruments, stations: context.orientation?.length ? placeStations(question, ASSET_DIRECTORY, INSTRUMENT_IDS) : [] });
  const generated = await completePrompt(prompt, mode, env, requestedModel);
  return filled ? { ...generated, answer: withFilledSettings(generated.answer, filled) } : generated;
}

async function completePrompt(prompt, mode, env, requestedModel = "auto") {
  if (GROQ_MODELS[requestedModel]) return generateGroqAnswer(prompt, mode, env, GROQ_MODELS[requestedModel]);
  if (requestedModel === OOI_MODEL) return generateOoiAnswer(prompt, mode, env);
  if (OPENAI_MODELS.has(requestedModel)) return generateOpenAIAnswer(prompt, requestedModel, mode, env);
  // Auto answers with the OOI model first, the project's own: it answers in seconds when its relay is up. A down
  // relay (the JupyterHub server stopped, or a new tunnel URL not yet set) fails and Auto moves on to Gemini.
  let lastError;
  if (requestedModel === "auto" && ooiRelays(env).length) {
    try {
      return await generateOoiAnswer(prompt, mode, env);
    } catch (error) {
      lastError = error;
      console.warn("ooi answer failed", error instanceof Error ? error.message : "unknown");
    }
  }
  const model = ["gemini-2.5-flash", "gemini-3.5-flash-lite"].includes(requestedModel)
    ? requestedModel : (env.ANSWER_MODEL || "gemini-2.5-flash");
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;
  const request = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.15,
      maxOutputTokens: mode === "compact" ? 1000 : 4096,
      thinkingConfig: { thinkingBudget: mode === "compact" ? 128 : 1024 },
    },
  };

  // A temporary upstream 429/5xx must not discard an already-complete evidence
  // package. Retry once inside the Worker before returning an availability error.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const upstream = await postJson(endpoint, request);
      const answer = upstream.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("").trim();
      if (!answer) throw new Error("model returned no answer");
      return { answer: cleanAnswer(answer), model };
    } catch (error) {
      lastError = error;
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 750));
    }
  }
  console.warn("gemini answer failed; trying fallbacks", lastError instanceof Error ? lastError.message : "unknown");
  // After OOI, Auto tries Gemini for its native evidence handling. Each free route
  // is attempted independently: a temporary quota or capacity failure moves to
  // the next provider rather than ending the answer request.
  if (requestedModel === "auto" && env.GROQ_API_KEY) {
    try {
      return await generateGroqAnswer(prompt, mode, env);
    } catch (error) {
      lastError = error;
      console.warn("groq answer failed", error instanceof Error ? error.message : "unknown");
    }
  }
  // AUTO_FALLBACK_OPENAI_MODEL (wrangler.toml) lets Auto finish on a paid OpenAI model when OOI, Gemini and Groq
  // all refuse, so a visitor still gets an answer. Unset, Auto stays free.
  if (requestedModel === "auto" && env.AUTO_FALLBACK_OPENAI_MODEL && env.OPENAI_API_KEY) {
    try {
      return await generateOpenAIAnswer(prompt, env.AUTO_FALLBACK_OPENAI_MODEL, mode, env);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

const EARTHSCOPE_DATASELECT = "https://service.earthscope.org/fdsnws/dataselect/1/query";
const EARTHSCOPE_SOURCE = { id: "earthscope-oo-dataselect", title: "EarthScope FDSN dataselect, OOI cabled array seismometers (network OO)",
  url: "https://service.earthscope.org/fdsnws/dataselect/1/" };
const isoSeconds = (ms) => new Date(ms).toISOString().slice(0, 19);
const utcHour = (ms) => `${new Date(ms).toISOString().slice(0, 13).replace("T", " ")}:00 UTC`;

// Whether EarthScope holds any of a channel in the ten minutes from `t`: true, false, or null when it could not say.
async function seismicData(sta, cha, t) {
  const q = new URLSearchParams({ net: "OO", sta, loc: "*", cha, starttime: isoSeconds(t), endtime: isoSeconds(t + 600_000) });
  try {
    const r = await fetch(`${EARTHSCOPE_DATASELECT}?${q}`, { signal: AbortSignal.timeout(8_000) });
    if (r.status === 204 || r.status === 404) return false;
    return r.ok ? (await r.arrayBuffer()).byteLength > 0 : null;
  } catch {
    return null;
  }
}

// The catalog locates earthquakes from the seismometers' high-sample-rate channels. Those can stop reaching the
// public archive while the instruments keep recording (from 14 November 2026: every 40-200 samples/s channel of the
// cabled array missing at EarthScope, the 1 and 8 samples/s ones arriving), the intervals the catalog's site says
// are diverted by the Navy and later released. Checked at `at`; if withheld there, the hour they stopped is found
// among the times since `floor` (two rounds of twelve probes, about an hour's resolution over three days).
async function highRateWithheld(at, floor) {
  const [cc, as, low] = await Promise.all([seismicData("AXCC1", "HHZ", at), seismicData("AXAS1", "EHZ", at), seismicData("AXCC1", "LHZ", at)]);
  if (cc !== false || as !== false || low !== true) return null;
  const probe = async (lo, hi) => {
    const times = Array.from({ length: 12 }, (_, i) => lo + ((hi - lo) * i) / 11);
    const has = await Promise.all(times.map((t) => seismicData("AXCC1", "HHZ", t)));
    const last = has.lastIndexOf(true);
    return last < 0 ? null : [times[last], times[last + 1] ?? hi];
  };
  const lo = Math.max(floor, at - 7 * 86_400_000);
  const coarse = await probe(lo, at);
  if (!coarse) return { since: null, before: lo };
  const fine = await probe(coarse[0], coarse[1]);
  return { since: (fine ?? coarse)[1] };
}

function withheldText(feed) {
  const when = feed.since ? `since about ${utcHour(feed.since)}` : `since before ${utcHour(feed.before)}`;
  return `The seismometers are recording: their 1-sample-a-second channel still reaches the public archive (EarthScope). But ${when} their high-sample-rate data (40 to 200 samples a second), which earthquakes are detected and located from, have not reached it, at the central caldera (AXCC1) or the ASHES vent field (AXAS1).`;
}

async function liveAxialCount(question, tz) {
  const window = axialDayWindow(question, { tz });
  if (!window) return null;
  const home = { id: "axial-live-catalog", title: "Axial Seamount Earthquake Catalog", url: AXIAL_CATALOG };
  const notCounted = (answer) => ({ query: question, answer, answer_model: "axial_count_events (live catalog)",
    answer_citations: [home], hits: [], neighbors: [], events: [], tool_hints: [] });
  if (window.future) return notCounted(`${window.label}, ${window.day.slice(0, 4)} has not happened yet, so the live Axial catalog has no earthquakes for it.`);
  // How far the catalog's locations reach; a failed read leaves the count as the files give it.
  const coverage = fetch(AXIAL_CATALOG, { signal: AbortSignal.timeout(10_000) })
    .then((r) => (r.ok ? r.text() : "")).then(locatedUntil).catch(() => null);
  const urls = window.stamps.map((stamp) => `${AXIAL_CATALOG}/hypo71/hypo71_${stamp}.dat`);
  // A local day can reach into a UTC day the catalog has not started yet, and a catalog that has stopped updating
  // has no file for the days since (12 November 2026: no files from the 13th), so a missing file is not a failure.
  const [located, files] = await Promise.all([coverage, Promise.all(urls.map(async (url, i) => {
    const upstream = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (upstream.status === 404) return null;
    if (!upstream.ok) throw new Error(`Axial catalog ${upstream.status}`);
    return [await upstream.text(), window.stamps[i], url];
  })).then((all) => all.filter(Boolean))]);
  const reach = located && `${located.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  // When the catalog is behind, say why if the seismic archive shows it: checked inside the day, half an hour back
  // from now at most (the archive runs minutes behind).
  const behind = (located && located < window.end && Date.now() - located.getTime() > 3 * 3_600_000) || !files.length;
  const feed = behind ? await highRateWithheld(Math.min(window.end.getTime(), Date.now() - 1_800_000) - 600_000,
    located ? located.getTime() : window.start.getTime() - 3 * 86_400_000) : null;
  const backfill = "The catalog's site says efforts are made to backfill locations for intervals when the high-sample-rate data are diverted by the Navy and later released, so the count should appear then.";
  // The catalog can stop on its own before the data do (12 November 2026, two days before them); say so, so the
  // missing data are not read as the reason it stopped.
  const stoppedFirst = feed?.since && located && feed.since - located.getTime() > 86_400_000
    ? ", having stopped updating before the high-rate data stopped reaching EarthScope" : "";
  if ((located && located <= window.start) || !files.length) {
    const answer = feed
      ? `Axial earthquakes for ${window.label} cannot be counted from public data yet. ${withheldText(feed)} The live Axial catalog, which these counts come from, has located earthquakes only up to ${reach ?? "an earlier day"}${stoppedFirst}. ${backfill}`
      : located && located <= window.start
        ? `The live Axial catalog cannot count ${window.label} yet: its earthquake locations reach only ${reach}, and later hours are not located yet. ${backfill}`
        : `The live Axial catalog has no file for ${window.label} yet${reach ? ` (its earthquake locations reach ${reach})` : ""}, so it cannot count that day. ${backfill}`;
    return { ...notCounted(answer), answer_citations: feed ? [home, EARTHSCOPE_SOURCE] : [home] };
  }
  const all = eventsInWindow(files, window);
  const floor = magnitudeFloor(question);
  const events = floor ? all.filter((e) => e.mag != null && (floor.inclusive ? e.mag >= floor.value : e.mag > floor.value)) : all;
  const n = events.length;
  const one = n === 1, were = one ? "was" : "were", haveBeen = one ? "has been" : "have been";
  const what = `earthquake${one ? "" : "s"}${floor ? ` of magnitude ${floor.inclusive ? `${floor.value} or more` : `above ${floor.value}`} (of ${all.length} in all)` : ""}`;
  const utc = window.tz === "UTC";
  let answer = utc
    ? `There ${window.today ? haveBeen : were} ${n} Axial Seamount ${what} in the live catalog for ${window.day} UTC${window.today ? " so far" : ""}.`
    : window.today
      ? `There ${haveBeen} ${n} Axial Seamount ${what} so far today, ${window.label} (${window.zoneName}), in the live catalog.`
      : `There ${were} ${n} Axial Seamount ${what} on ${window.label} (${window.zoneName}) in the live catalog.`;
  // Locations an hour or two behind are the catalog's normal pace; further behind, the day is only partly counted.
  if (located && located < window.end && Date.now() - located.getTime() > 3 * 3_600_000) {
    answer += ` The catalog's locations reach only ${reach} so far, so this counts the day only up to then.`;
    if (feed) answer += ` ${withheldText(feed)}`;
  }
  return {
    query: question,
    answer,
    answer_model: "axial_count_events (live catalog)",
    answer_citations: files.map(([, stamp, url]) => ({ id: files.length > 1 ? `axial-live-catalog-${stamp}` : "axial-live-catalog",
      title: files.length > 1 ? `Axial Seamount Earthquake Catalog, ${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6)} UTC` : "Axial Seamount Earthquake Catalog", url }))
      .concat(feed ? [EARTHSCOPE_SOURCE] : []),
    hits: [], neighbors: [], events,
    tool_hints: [{ name: "axial_count_events", description: "Executed against the live daily Axial catalog", score: 1, required_arguments: ["day"],
      input_schema: { day: window.day, tz: window.tz, label: window.label, today: window.today, ...(floor ? { min_magnitude: floor.value, inclusive: floor.inclusive } : {}) } }],
  };
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("origin") || "";
    const cors = corsHeaders(env, origin);
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method === "GET" && url.pathname === "/health") return response({ status: "ok" }, 200, cors);
    if (request.method === "GET" && url.pathname.startsWith("/v1/live/")) return proxyLiveData(env, url, cors);
    if (request.method === "GET" && url.pathname === "/v1/watch/live") return watchLive(env, cors, ctx);
    if (request.method !== "POST" || url.pathname !== "/v1/answer") return response({ error: "not found" }, 404, cors);
    if (!validOrigin(origin, env)) return response({ error: "origin not allowed" }, 403, cors);
    const body = await readJson(request);
    const query = typeof body?.query === "string" ? body.query.trim() : "";
    const quick = body?.answer_mode === "quick";
    const code = body?.answer_mode === "code";   // the chat's Code toggle: answer with a script from a tested recipe
    const requestedModel = ["gemini-2.5-flash", "gemini-3.5-flash-lite", ...Object.keys(GROQ_MODELS), OOI_MODEL, ...OPENAI_MODELS].includes(body?.model)
      ? body.model : "auto";
    if (query.length < 2 || query.length > MAX_QUERY_LENGTH) return response({ error: "invalid query" }, 400, cors);
    try {
      if (isNonGeophysicalRequest(query, { code })) {
        return response({ query, answer: NON_GEOPHYSICAL_ANSWER, answer_model: "RCA Atlas", answer_citations: [],
          hits: [], neighbors: [], tool_hints: [] }, 200, cors);
      }
      // A request for code for a task ("write code to count Axial earthquakes on 15 October") gets the code, not the count.
      const liveToolResult = code || taskRecipeIds(query, TASK_RECIPES).length ? null
        : await liveAxialCount(query, typeof body?.tz === "string" ? body.tz.slice(0, 64) : undefined);
      if (liveToolResult) return response(liveToolResult, 200, cors);
      if (!env.ATLAS_API_KEY || !env.ATLAS_API_ORIGIN) {
        return response({ error: "service is not configured" }, 503, cors);
      }
      const context = await postJson(`${env.ATLAS_API_ORIGIN.replace(/\/$/, "")}/v1/context`, {
        // A DAS name such as DAS21, or shorthand such as dv/v, is searched with the words the corpus uses.
        query: searchText(isStatusQuestion(query) ? statusSearch(query) : query),
        // Room beyond the evidence kept, since repeated sections of one paper are dropped (prioritizedHits).
        limit: isInstrumentInventoryQuestion(query) ? 24 : MAX_HITS + 4,
        graph_hops: MAX_GRAPH_HOPS, neighbors_per_seed: isInstrumentInventoryQuestion(query) ? 16 : 8, tool_limit: 3,
      }, { "x-api-key": env.ATLAS_API_KEY });
      context.hits = (context.hits || []).map(withRouteCitations);
      // An overview of the DAS experiments is answered from their records; one paper's pages would crowd them.
      // Papers: an instrument's linked papers, and papers on the method or topic asked about, the topic first when the
      // question asks about more than an instrument.
      // The literature links answer what they can (linkPlan): the papers on a method, concept or site, the methods used
      // on an instrument's data; a paper's own links join the evidence of a question about it.
      const bare = withoutNamedTerms(query);   // a method named by its name is not an instrument
      const plan = linkPlan(query, { instrument: instrumentAsked({ types: askedType(bare), codes: questionCodes(bare) }) });
      let appendix = "";   // the papers' list from the links, added after the answer
      if (plan?.kind !== "paper" && (asksForPapers(query) || (plan && !["profile", "site_overview"].includes(plan.kind)))) {
        const leads = topicLeads(query);
        const sensorMethods = plan?.kind === "sensor_methods";
        const listed = plan && ["topic", "site"].includes(plan.kind);
        const [byInstrument, linked] = await Promise.all([
          sensorMethods || plan?.kind === "sensor_papers" || (isPaperUsageQuestion(query) && !(leads && !askedType(query).length && !questionCodes(query).length))
            ? papersFor(query, env, { withMethods: sensorMethods }) : [],
          listed ? linkedRecords(plan, env) : { records: [], raw: [] },
        ]);
        const byLinks = linked.records;
        appendix = linkAppendix(plan, listed ? linked.raw : byInstrument);
        // By meaning too, when the links found few papers on the topic (a topic the vocabulary does not have).
        const byTopic = leads && !sensorMethods && plan?.kind !== "site" && byLinks.length < 5 ? await papersOnTopic(query, env, requestedModel) : [];
        const seen = new Set();
        context.papers = [...byLinks, ...(leads ? [...byTopic, ...byInstrument] : [...byInstrument, ...byTopic])].filter((hit) => {
          const key = paperKey(hit) || hit.chunk_id;
          return !seen.has(key) && seen.add(key);
        });
      } else if (plan?.kind === "site_overview") {
        const linked = await linkedRecords({ ...plan, kind: "site" }, env);
        context.links = linked.records.slice(0, 10);
        appendix = linkAppendix(plan, linked.raw);
      } else if (plan?.kind === "paper") {
        context.links = await paperByAuthor(plan, env);   // the paper asked about leads the evidence
      } else if (plan?.kind === "profile") {
        const linked = await linkedRecords(plan, env);
        context.links = linked.records;
        appendix = linkAppendix(plan, linked.raw);
      }
      if (isAssetQuestion(query)) context.assets = await assetRecords(query, env);
      if (asksStationChannels(query) && !code && !isDataAccessQuestion(query)) context.assets = [...await channelRecords(query, env), ...(context.assets || [])];
      if (namedCruises(query).length || asksCruiseDocuments(query)) context.cruise = await cruiseRecords(query, env);
      if (isOrientationQuestion(query)) context.orientation = await orientationRecords(query, env);
      if (isWatchQuestion(query)) context.watch = await watchRecords(env, ctx);
      if (asksHys14Clock(query)) context.clock = [hys14ClockRecord()];   // HYS14's timing error, with its dates
      if (asksPrestIssues(query)) context.prest = [prestIssuesRecord()];   // the PREST gauges' outages, timing and jumps
      // Download recipes reach the evidence only through the data access lookup: in the general results they named
      // other instruments' routes beside an answer ("AXBA1" brought the HPIES and current meter recipes).
      context.hits = (context.hits || []).filter((hit) => hit.collection_id !== RECIPE_COLLECTION && hit.collection_id !== TASK_COLLECTION);
      if (code || isDataAccessQuestion(query) || taskRecipeIds(query, TASK_RECIPES).length) context.access = await dataAccessRecords(query, env, code, requestedModel);
      if (context.access?.length) context.hits = withoutOffRouteAccess(context.hits, context.access);
      if (code && !(context.access || []).some((hit) => [TASK_COLLECTION, RECIPE_COLLECTION].includes(hit.collection_id))) {
        return response({ query, answer: codeModeAnswer(TASK_RECIPES), answer_model: "RCA Atlas code recipes", answer_citations: [],
          hits: [], neighbors: [], tool_hints: [] }, 200, cors);
      }
      // "Where is dissolved oxygen measured?": the sensor list is the evidence, whole, with each sensor's status now. It
      // stands ahead of the asset records, which such a question also matches: they lack the status and the planned sensors.
      const where = !code && !context.access?.length && !context.cruise?.length && !context.orientation?.length && whereMeasured(query);
      const list = where ? await whereMeasuredRecords(where, env, ctx) : [];
      const listed = list.length > 0;
      if (listed) Object.assign(context, { inventory: list, hits: [], neighbors: [], links: [], papers: [], assets: [] });
      const placed = !listed && !context.papers?.length && !context.assets?.length && placeDesignators(query, INSTRUMENT_IDS);
      const inventory = !listed && !context.papers?.length && !placed?.length && typeInventory(query);
      if (placed?.length) context.inventory = await placeRecords(placed, query, env);
      else if (inventory) context.inventory = await typeRecords(inventory, env);
      // The Cascadia margin is not Axial Seamount: its records give way in the assets and the main results too.
      if (isMarginQuestion(query)) {
        context.hits = context.hits.filter((hit) => !offMargin(hit));
        if (context.assets) context.assets = context.assets.filter((hit) => !offMargin(hit)).map(marginAssets);
      }
      const routed = isDasOverview(query) || isStatusQuestion(query) || context.watch?.length || context.access?.length || context.assets?.length || context.cruise?.length || context.inventory?.length || context.papers?.length;
      if (!routed && answerMode(query) !== "compact") {
        // Evidence that already holds papers gets only the best one more: near-tied papers can fill the main search
        // (a dataset's DOI counts too) without the one that answers, and three more took the answering paper's passages.
        const found = await literatureFallback(query, env);
        context.literature = paperKeys(selectedEvidenceHits(context, query)).length ? found.slice(0, 1) : found;
        // A distinctive place the question names (Pythia's Oasis): the two papers naming it most, ahead of the rest,
        // since a broad search can rank papers about its region above them.
        context.literature = [...await featurePapers(query, env), ...context.literature];
      }
      if (isDasOverview(query)) context.experiments = await dasExperimentRecords(env);
      else if (!context.inventory?.length) context.fulltext = await fullTextPassages(context, query, env);
      if (isStatusQuestion(query)) context.live = await liveStatuses(selectedEvidenceHits(context, query), query, env, context.hits);
      // What the named instruments' data show over the 24 hours (the Watcher), before the live check's Nereus status.
      if (context.live?.length) context.watch = [...(context.watch || []), ...await watchSensorRecords(context.live, env, ctx)];
      context.hits = withPlaces(context.hits, context.fulltext);
      const evidenceHits = selectedEvidenceHits(context, query);
      const task = (context.access || []).find((hit) => hit.collection_id === TASK_COLLECTION);
      // A task's code is the answer to a request for it, not the link to the files ("code to get a minute of DAS strain").
      const downloadSource = !task && isDownloadQuestion(query) && directDownloadSource(query, evidenceHits);
      const multiSpanSource = !task && isDownloadQuestion(query) && isMultiSpanQuestion(query)
        ? citations(evidenceHits).find((source) => /\/das25\/data\/multidas\/?$/i.test(source.url))
        : null;
      if (multiSpanSource) {
        return response({
          query, answer: multiSpanDownloadAnswer(), answer_model: "RCA Atlas graph route",
          answer_citations: [multiSpanSource], answer_links: [multiSpanSource],
          hits: evidenceHits.map(publicHit), neighbors: context.neighbors || [], tool_hints: context.tool_hints || [],
        }, 200, cors);
      }
      if (downloadSource) {
        const product = namedDataProduct(query);
        return response({
          query,
          answer: namedDatasetDownloadAnswer(product),
          answer_model: "RCA Atlas graph route",
          answer_citations: [downloadSource], answer_links: [downloadSource],
          hits: evidenceHits.map(publicHit), neighbors: context.neighbors || [], tool_hints: context.tool_hints || [],
        }, 200, cors);
      }
      if (quick) {
        return response({
          query,
          answer: quickGraphAnswer(context, query),
          answer_model: "RCA Atlas graph evidence (no LLM)",
          answer_citations: citations(evidenceHits),
          answer_links: answerLinks(query, evidenceHits),
          hits: (context.hits || []).map(publicHit),
          neighbors: context.neighbors || [],
          tool_hints: context.tool_hints || [],
        }, 200, cors);
      }
      const generated = await generateAnswer(query, context, env, requestedModel);
      if (listed) {
        appendix = leftOut(generated.answer, list[0]);
        generated.answer = withSummary(generated.answer, list[0]);
      }
      const answer = task ? withTestedScript(generated.answer, task.text) : appendix ? `${generated.answer}\n\n${appendix}` : generated.answer;
      // Code or a route for HYS14's seismometer data in its timing error's window ends by saying so, and to use Chronfix.
      const clockNote = context.access?.length ? hys14ClockNote(query) : "";
      return response({
        query, answer: clockNote ? `${answer}\n\n${clockNote}` : answer,
        answer_model: generated.model,
        answer_citations: citations(evidenceHits),
        answer_links: answerLinks(query, evidenceHits),
        hits: (context.hits || []).map(publicHit),
        neighbors: context.neighbors || [],
        tool_hints: context.tool_hints || [],
        ...(listed ? { sensors: list[0].rows.map((row) => row.sensor) } : {}),   // the map draws them
      }, 200, cors);
    } catch (error) {
      console.error("atlas answer failed", error instanceof Error ? error.message : "unknown");
      return response({ error: "answer temporarily unavailable" }, 503, cors);
    }
  },
};
