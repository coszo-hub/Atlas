import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { askedSpan, spanSettings, paperKey, assetChunkIds, dataAccessSites, dataAccessInstruments, typeOnlyInstruments, isOrientationQuestion, isOrientationIssueQuestion, placeStations, orientationForStations, isDataAccessQuestion, distinctiveWords, isAssetQuestion, questionCodes, askedPlace, isPaperUsageQuestion, instrumentSearch, instrumentCodes, typeInventory, statusSearch, askedType, liveTargetOf, isStatusQuestion, refdesOf, liveStatusHit, locatedUntil, magnitudeFloor, isDasOverview, DAS_EXPERIMENTS, answerPrompt, axialDayWindow, evidencePackage, eventsInWindow, excerpt, isInstrumentInventoryQuestion, namedDas, parseHypo71Events, publicHit, searchText, sourceKey, sourceKind, fullTextFor, paperKeys, withPlaces, withRouteCitations, questionParts, interleave, taskRecipeIds, chosenTask, codeModeAnswer, isNonGeophysicalRequest, NON_GEOPHYSICAL_ANSWER, withTestedScript, withoutOffRouteAccess, isAxialRecord, isCoszoRecord, isMarginQuestion, offMargin, marginAssets, asksHys14Clock, hys14ClockRecord, hys14ClockNote } from "../src/helpers.js";

const hypo71 = await readFile(new URL("./fixtures/hypo71_20260923.dat", import.meta.url), "utf8");

test("hypo71 events: one per catalog row, with UTC time, decimal degrees west, depth and magnitude", () => {
  const events = parseHypo71Events(hypo71, "20260923");
  assert.equal(events.length, 71);   // the header line is not an event
  assert.deepEqual(events[0], { time: "2026-09-23T00:08:50.930Z", lat: 45.940500, lon: -130.018833, depth_km: 0.63, mag: 0.2 });
  // "130  1.13" is 130° 1.13′ W; a negative magnitude survives
  const neg = events.find(e => e.time.startsWith("2026-09-23T02:02"));
  assert.equal(neg.mag, -0.02);
  assert.equal(neg.lon, -130.002333);
});

test("hypo71 events skip rows from another day and short lines, like the count does", () => {
  const text = `${hypo71.split("\n").slice(0, 3).join("\n")}\n20260922 2359 59.00 45 56.00 130  1.00   1.00   0.10 9 100 0.5 0.02 1.0 1.0 1 1e18 1e18\n20260923 0000 bad`;
  assert.equal(parseHypo71Events(text, "20260923").length, 2);
});

test("hypo71 seconds of 60.00 roll into the next minute", () => {
  const events = parseHypo71Events("20260923 1259 60.00 45 56.00 130  1.00   1.00   0.10 9 100 0.5 0.02 1.0 1.0 1 1e18 1e18", "20260923");
  assert.equal(events[0].time, "2026-09-23T13:00:00.000Z");
});

test("publicHit adds a whitespace-normalized excerpt of about 280 characters and keeps the old fields", () => {
  const text = `  Axial   Seamount\n\n inflation ${"is measured by bottom pressure tilt instruments ".repeat(10)}`;
  const hit = publicHit({ chunk_id: "C-1", collection_id: "c", collection_label: "C", title: "T", score: 0.5, text, citations: [{ source_id: "S" }], metadata: { a: 1 } });
  assert.equal(hit.chunk_id, "C-1");
  assert.deepEqual(hit.citations, [{ source_id: "S" }]);
  assert.deepEqual(hit.metadata, { a: 1 });
  assert.ok(hit.excerpt.startsWith("Axial Seamount inflation is measured"));
  assert.ok(hit.excerpt.length <= 281, hit.excerpt.length);
  assert.ok(hit.excerpt.endsWith("…"));
  assert.ok(!/\s{2}/.test(hit.excerpt));
  assert.equal("text" in hit, false);   // the full chunk text stays private
});

test("excerpt keeps short text whole and handles missing text", () => {
  assert.equal(excerpt("Short  text."), "Short text.");
  assert.equal(excerpt(undefined), "");
  assert.equal(publicHit({ chunk_id: "x" }).excerpt, "");
});

test("the answer prompt asks for bracketed source numbers after claims, and nothing else", () => {
  const sources = [{ id: "A", title: "First source" }, { id: "B", title: "Second source" }];
  const prompt = answerPrompt({ question: "What measures inflation?", evidence: "First source | sources: [1]\ntext", sources, mode: "research" });
  assert.match(prompt, /\[n\]/);
  assert.match(prompt, /\[1\] First source; \[2\] Second source/);
  assert.match(prompt, /after the claim/i);
  assert.doesNotMatch(prompt, /Do not include citations, bracketed numbers/);
  assert.match(prompt, /URLs/);   // still no ids or URLs in the text
  assert.match(prompt, /Question: What measures inflation\?/);
});

test("the compact prompt keeps a word limit, lists every route, and names the product", () => {
  const prompt = answerPrompt({ question: "How do I get the DAS data?", evidence: "e", sources: [], mode: "compact", product: "multidas" });
  assert.match(prompt, /under 230 words/);
  assert.match(prompt, /Include every numbered download source; never drop one/);
  assert.match(prompt, /specifically named multidas/);
  assert.match(prompt, /\[n\]/);
});

test("the Axial count answer carries its events and keeps the count", async (t) => {
  const { default: worker } = await import("../src/index.js");
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url) === "http://axial.ocean.washington.edu") return new Response("with locations up to 24-Sep-2026 21:00:00 UTC");
    assert.equal(String(url), "http://axial.ocean.washington.edu/hypo71/hypo71_20260923.dat");
    return new Response(hypo71, { status: 200 });
  });
  const res = await worker.fetch(new Request("https://w.example/v1/answer", {
    method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" },
    body: JSON.stringify({ query: "How many earthquakes at Axial on 2026-09-23?" }),
  }), {});
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.answer, "There were 71 Axial Seamount earthquakes in the live catalog for 2026-09-23 UTC.");
  assert.equal(data.events.length, 71);
  assert.deepEqual(Object.keys(data.events[0]), ["time", "lat", "lon", "depth_km", "mag"]);
  assert.equal(data.answer_citations[0].id, "axial-live-catalog");
});

test("evidence headers number sources that share an id by their URL", () => {
  const numbers = new Map([[sourceKey("PI", "http://p/das25/"), 1], [sourceKey("PI", "http://p/das24/"), 2], [sourceKey("C-3", ""), 3]]);
  const text = evidencePackage([
    { title: "DAS25", text: "a", citations: [{ source_id: "PI", url: "http://p/das25/" }] },
    { title: "DAS24", text: "b", citations: [{ source_id: "PI", url: "http://p/das24/" }] },
    { chunk_id: "C-3", title: "Guide", text: "c", citations: [{ url: null }] },
  ], numbers);
  assert.equal(text, "DAS25 | sources: [1]\na\n\nDAS24 | sources: [2]\nb\n\nGuide | sources: [3]\nc");
});

test("evidence headers mark papers and websites, and the prompt prefers the paper where they disagree", () => {
  assert.equal(sourceKind({ collection_id: "literature" }), "scientific literature");
  assert.equal(sourceKind({ collection_id: "arcada", metadata: { source_row_type: "paper" } }), "scientific literature");
  assert.equal(sourceKind({ collection_id: "websites" }), "website");
  assert.equal(sourceKind({ collection_id: "instruments" }), null);
  // A literature link's passage is its paper's, though the paper has no DOI (a thesis at its OpenAlex page).
  const link = { collection_id: "literature_links", chunk_id: "LINK-1", citations: [{ source_id: "RCA-LIT-100", url: "https://openalex.org/W1" }] };
  assert.equal(sourceKind(link), "scientific literature");
  assert.ok(paperKey(link));
  const numbers = new Map([[sourceKey("L", ""), 1], [sourceKey("W", ""), 2], [sourceKey("I", ""), 3]]);
  const text = evidencePackage([
    { chunk_id: "L", collection_id: "literature", title: "Stacked sills", text: "300–450 m", citations: [{ source_id: "L" }] },
    { chunk_id: "W", collection_id: "websites", title: "Roots of Axial", text: "400-500 m", citations: [{ source_id: "W" }] },
    { chunk_id: "I", collection_id: "instruments", title: "BOTPT", text: "x", citations: [{ source_id: "I" }] },
  ], numbers);
  assert.equal(text, "Stacked sills (scientific literature) | sources: [1]\n300–450 m\n\nRoots of Axial (website) | sources: [2]\n400-500 m\n\nBOTPT | sources: [3]\nx");
  assert.match(answerPrompt({ question: "q", evidence: text, sources: [], mode: "research" }), /disagree about a fact or number, give the scientific literature's value/);
  assert.match(answerPrompt({ question: "q", evidence: text, sources: [], mode: "research" }), /do not substitute a related finding/);
});

const day24 = await readFile(new URL("./fixtures/hypo71_20260924.dat", import.meta.url), "utf8");
const day25 = await readFile(new URL("./fixtures/hypo71_20260925.dat", import.meta.url), "utf8");
const evening = new Date("2026-09-25T02:18:00Z");   // 7:18 pm on Thursday 24 September in Seattle

test("today is the asker's calendar day: in Seattle that evening it spans two UTC catalog files", () => {
  const w = axialDayWindow("How many earthquakes at Axial today?", { tz: "America/Los_Angeles", now: evening });
  assert.equal(w.day, "2026-09-24");
  assert.equal(w.today, true);
  assert.equal(w.start.toISOString(), "2026-09-24T07:00:00.000Z");
  assert.equal(w.end.toISOString(), "2026-09-25T07:00:00.000Z");
  assert.deepEqual(w.stamps, ["20260924", "20260925"]);
  assert.equal(w.label, "Thursday, September 24");
});

test("without a time zone the day stays the UTC day, as the published page expects", () => {
  const w = axialDayWindow("How many earthquakes at Axial today?", { now: evening });
  assert.equal(w.day, "2026-09-25");
  assert.equal(w.tz, "UTC");
  assert.deepEqual(w.stamps, ["20260925"]);
  assert.equal(axialDayWindow("How many earthquakes at Axial today?", { tz: "Not/AZone", now: evening }).tz, "UTC");
});

test("yesterday and explicit dates are the asker's days too; other questions are not catalog counts", () => {
  assert.equal(axialDayWindow("How many earthquakes at Axial yesterday?", { tz: "America/Los_Angeles", now: evening }).day, "2026-09-23");
  const d = axialDayWindow("Count earthquakes at Axial on 2026-09-20", { tz: "America/Los_Angeles", now: evening });
  assert.equal(d.day, "2026-09-20");
  assert.equal(d.today, false);
  assert.equal(axialDayWindow("What instruments are at Axial?", { now: evening }), null);
});

test("a named day may separate a written month from its numbers with hyphens, slashes or dots", () => {
  const now = new Date("2026-11-15T22:45:00Z");
  for (const q of ["how many earthquakes at axial on 11-Nov-2026", "How many earthquakes at Axial on 11-nov-2026?",
    "how many earthquakes at axial on Nov-11-2026", "how many earthquakes at axial on 2026-Nov-11", "earthquakes at Axial, count 11/Nov/2026",
    "how many earthquakes at axial on 11.Nov.2026", "how many earthquakes at axial on 11 Nov 2026", "how many earthquakes at axial on November 11, 2026",
    "how many earthquakes at axial on 11-Nov", "how many earthquakes at axial on 2026-11-11", "how many earthquakes at axial on 11/11/2026"]) {
    assert.equal(axialDayWindow(q, { now })?.day, "2026-11-11", q);
  }
  assert.equal(axialDayWindow("how many earthquakes at axial on 31-Nov-2026", { now }), null);   // no such day
});

test("events in the window: the Seattle day so far counts rows from both files and no others", () => {
  const w = axialDayWindow("How many earthquakes at Axial today?", { tz: "America/Los_Angeles", now: evening });
  const events = eventsInWindow([[day24, "20260924"], [day25, "20260925"]], w);
  assert.equal(events.length, 65);
  assert.ok(events.every(e => e.time >= "2026-09-24T07:00:00Z" && e.time < "2026-09-25T07:00:00Z"));
  assert.ok(events[0].time < events[events.length - 1].time);
});

test("inventory questions name an instrument type or a generic word, with a place", () => {
  for (const q of ["what seismometers are available at axial seamount", "Which hydrophones are at the ASHES vent field?",
    "what sensors are at the southern hydrate ridge site", "list the instruments deployed at the Oregon Shelf",
    "which seismic stations are in the caldera"]) assert.equal(isInstrumentInventoryQuestion(q), true, q);
  for (const q of ["what is axial seamount?", "how do seismometers work?", "when did axial seamount last erupt?",
    "what instruments does COSZO use?"]) assert.equal(isInstrumentInventoryQuestion(q), false, q);
});

test("a PI portal record's download routes become sources: DAS routes as their dataset, other routes each under its own name", () => {
  const hit = {
    chunk_id: "PI-CHUNK-1",
    text: "Data for 2021 RCA Distributed Acoustic and Temperature Sensing experiment are available to download from OptaSense north cable receive fiber (http://piweb.ooirsn.uw.edu/das/data/Optasense/NorthCable/ReceiveFiber/); Silixa DAS (http://piweb.ooirsn.uw.edu/das/data/Silixa/DAS/); Silixa DTS (http://piweb.ooirsn.uw.edu/das/data/Silixa/DTS/). Physical site: RCA north and south backbone cables. Official OOI context: https://oceanobservatories.org/pi-instrument/x/",
    citations: [{ source_id: "SRC-1", title: "Shared RCA and COSZO Instruments corpus", url: "http://piweb.ooirsn.uw.edu/das/data/Optasense/NorthCable/ReceiveFiber/" }],
  };
  const out = withRouteCitations(hit);
  // The 2021 dataset's sub-folders are one dataset with one link: its parent folder.
  assert.deepEqual(out.citations.map((c) => [c.source_id, c.title, c.url]), [
    ["SRC-1", "2021 conventional DAS (OptaSense and Silixa)", "http://piweb.ooirsn.uw.edu/das/data/"],
  ]);
  const covis = withRouteCitations({ chunk_id: "C", citations: [{ source_id: "S", title: "Shared RCA and COSZO Instruments corpus", url: "http://piweb.ooirsn.uw.edu/covis/data/COVIS/" }],
    text: "Data for COVIS are available to download from COVIS raw survey archives (http://piweb.ooirsn.uw.edu/covis/data/COVIS/); COVIS browse products (http://piweb.ooirsn.uw.edu/covis/data/BROWSE/). Physical site: ASHES." });
  assert.deepEqual(covis.citations.map((c) => c.title), ["COVIS raw survey archives", "COVIS browse products"]);
  // Other hits pass through untouched.
  const paper = { chunk_id: "P", text: "DAS denoising without clean data", citations: [{ source_id: "D", url: "https://doi.org/x" }] };
  assert.equal(withRouteCitations(paper), paper);
});

test("a download question puts every routing record in front of the model, even ranked last by retrieval", async (t) => {
  const { default: worker } = await import("../src/index.js");
  const paper = (i) => ({ chunk_id: `P${i}`, collection_id: "arcada", title: `DAS paper ${i}`, text: "Distributed acoustic sensing (DAS) on the Regional Cabled Array: methods.",
    citations: [{ source_id: `P${i}`, title: `DAS paper ${i}`, url: `https://doi.org/${i}` }] });
  const routing = { chunk_id: "R21", collection_id: "pi_portal", title: "2021 RCA DAS experiment data availability and routing",
    text: "Data for the 2021 RCA Distributed Acoustic and Temperature Sensing experiment (DAS) are available to download from Silixa DAS (http://piweb.ooirsn.uw.edu/das/data/Silixa/DAS/); Silixa DTS (http://piweb.ooirsn.uw.edu/das/data/Silixa/DTS/). Physical site: RCA north and south backbone cables.",
    citations: [{ source_id: "PI", title: "Shared RCA and COSZO Instruments corpus", url: "http://piweb.ooirsn.uw.edu/das/data/Silixa/DAS/" }] };
  let prompt = "";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const covis = { chunk_id: "RC", collection_id: "pi_portal", title: "COVIS data availability and routing",
      text: "Data for COVIS are available to download from COVIS raw survey archives (http://piweb.ooirsn.uw.edu/covis/data/COVIS/). Physical site: ASHES.",
      citations: [{ source_id: "PI", title: "Shared RCA and COSZO Instruments corpus", url: "http://piweb.ooirsn.uw.edu/covis/data/COVIS/" }] };
    if (String(url).endsWith("/v1/context")) return Response.json({ hits: [covis, ...Array.from({ length: 9 }, (_, i) => paper(i)), routing], neighbors: [], tool_hints: [] });
    prompt = JSON.parse(init.body).contents[0].parts[0].text;
    return Response.json({ candidates: [{ content: { parts: [{ text: "2021 experiment\n- Silixa DAS [1]\n- Silixa DTS [2]" }] } }] });
  });
  const res = await worker.fetch(new Request("https://w.example/v1/answer", {
    method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" },
    body: JSON.stringify({ query: "How do I get the DAS data?" }),
  }), { ATLAS_API_KEY: "k", ATLAS_API_ORIGIN: "https://api.example", GEMINI_API_KEY: "g" });
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.match(prompt, /Silixa DTS \(http:\/\/piweb\.ooirsn\.uw\.edu\/das\/data\/Silixa\/DTS\/\)/);
  assert.match(prompt, /\[\d+\] 2021 conventional DAS \(OptaSense and Silixa\)/);   // the dataset is one numbered source
  assert.deepEqual(data.answer_citations.filter((c) => c.url.includes("/das/data/")).map((c) => [c.title, c.url]),
    [["2021 conventional DAS (OptaSense and Silixa)", "http://piweb.ooirsn.uw.edu/das/data/"]]);
  assert.doesNotMatch(prompt, /COVIS/);   // another instrument's downloads stay out of a DAS answer
  assert.ok(!data.answer_citations.some((c) => c.url.includes("/covis/")));
});

test("DAS experiments are recognised by the map's labels, their years, and their interrogators", () => {
  const key = (q) => namedDas(q)?.key ?? null;
  assert.equal(key("where can i download DAS21 data"), "das21");
  assert.equal(key("where can i download DAS data from 2021"), "das21");
  assert.equal(key("Silixa DTS files?"), "das21");
  assert.equal(key("where can I get DAS24 data"), "das24");
  assert.equal(key("RAPID DAS download"), "das24");
  assert.equal(key("2025 DAS data"), "das25");
  assert.equal(key("DAS-25 routes"), "das25");
  assert.equal(key("MultiDAS 2025 files"), "multidas");   // a route before its experiment
  assert.equal(key("where is the OptoDAS data"), "optodas");
  assert.equal(key("what das data is available for download"), null);   // all experiments, not one
  assert.match(namedDas("DAS21").search, /2021 RCA Distributed Acoustic and Temperature Sensing experiment/);
  assert.ok(namedDas("DAS21").record.test("Data for 2021 RCA Distributed Acoustic and Temperature Sensing experiment are available"));
});

test("a DAS experiment named by the map's label (DAS21) reaches the model, cited as its one dataset", async (t) => {
  const { default: worker } = await import("../src/index.js");
  const paper = (i) => ({ chunk_id: `A${i}`, collection_id: "arcada", title: `RCA Distributed Acoustic Sensing paper ${i}`, text: "The Regional Cabled Array DAS deployment.",
    citations: [{ source_id: `A${i}`, title: `paper ${i}`, url: `https://doi.org/${i}` }] });
  const r21 = { chunk_id: "R21", collection_id: "pi_portal", title: "2021 RCA Distributed Acoustic and Temperature Sensing experiment data availability and routing",
    text: "Data for 2021 RCA Distributed Acoustic and Temperature Sensing experiment are available to download from OptaSense south cable receive fiber (http://piweb.ooirsn.uw.edu/das/data/Optasense/SouthCable/ReceiveFiber/); Silixa DTS (http://piweb.ooirsn.uw.edu/das/data/Silixa/DTS/). Physical site: RCA north and south backbone cables.",
    citations: [{ source_id: "PI", title: "Shared RCA and COSZO Instruments corpus", url: "http://piweb.ooirsn.uw.edu/das/data/Optasense/SouthCable/ReceiveFiber/" }] };
  const r25 = { ...r21, chunk_id: "R25", title: "2025–2026 RCA Distributed Acoustic Sensing experiment data availability and routing",
    text: "Data for 2025–2026 RCA Distributed Acoustic Sensing experiment are available to download from DAS25 MultiDAS (http://piweb.ooirsn.uw.edu/das25/data/MultiDAS/). Physical site: RCA.",
    citations: [{ source_id: "PI", title: "Shared RCA and COSZO Instruments corpus", url: "http://piweb.ooirsn.uw.edu/das25/data/MultiDAS/" }] };
  let query = "", prompt = "";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).endsWith("/v1/context")) { query = JSON.parse(init.body).query; return Response.json({ hits: [r21, r25, ...Array.from({ length: 8 }, (_, i) => paper(i))], neighbors: [], tool_hints: [] }); }
    prompt = JSON.parse(init.body).contents[0].parts[0].text;
    return Response.json({ candidates: [{ content: { parts: [{ text: "2021\n- OptaSense south cable receive fiber [1]\n- Silixa DTS [2]" }] } }] });
  });
  const res = await worker.fetch(new Request("https://w.example/v1/answer", {
    method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" },
    body: JSON.stringify({ query: "where can i download DAS21 data" }),
  }), { ATLAS_API_KEY: "k", ATLAS_API_ORIGIN: "https://api.example", GEMINI_API_KEY: "g" });
  const data = await res.json();
  assert.match(query, /2021 RCA Distributed Acoustic and Temperature Sensing experiment/);   // the search names it as the corpus does
  assert.match(prompt, /Silixa DTS \(http/);
  assert.match(prompt, /named DAS21, the 2021 conventional DAS experiment/);
  assert.doesNotMatch(prompt, /MultiDAS/);   // the named experiment only
  assert.deepEqual(data.answer_citations.map((c) => c.title), ["2021 conventional DAS (OptaSense and Silixa)"]);
});

test("shorthand and DAS labels are searched with the corpus's own words", () => {
  assert.match(searchText("which paper showcased the dv/v for cascadia subduction zone"), /seismic velocity change .*ambient seismic noise interferometry/);
  assert.match(searchText("δv/v at Slope Base"), /seismic velocity change/);
  assert.match(searchText("dv / v trends"), /seismic velocity change/);
  assert.match(searchText("where can i download DAS21 data"), /2021 RCA Distributed Acoustic and Temperature Sensing experiment/);
  assert.equal(searchText("what is axial seamount"), "what is axial seamount");
  assert.equal(searchText("the dvd archive"), "the dvd archive");
  assert.match(searchText("how deep is the AMC at axial"), /axial magma chamber/);
  assert.match(searchText("what instruments are at OSB"), /Oregon Slope Base/);
  assert.match(searchText("which study used CI OBS data"), /Cascadia Initiative .*ocean bottom seismometer|ocean bottom seismometer .*Cascadia Initiative/);
  assert.equal(searchText("the ci of the estimate"), "the ci of the estimate");   // lower-case ci is not the Cascadia Initiative
  assert.match(searchText("VLFEs offshore"), /very low frequency earthquakes/);
  assert.equal(searchText("which paper used DAS for seismic ocean thermometry"), "which paper used distributed acoustic sensing for seismic ocean thermometry");
  assert.equal(searchText("How do I get the DAS data?"), "How do I get the DAS data?");   // its download records match "DAS" itself
});

test("one long paper does not crowd out the others: at most two of its sections reach the model", async (t) => {
  const { default: worker } = await import("../src/index.js");
  const section = (title, i) => ({ chunk_id: `${title}-${i}`, collection_id: "arcada", title, text: `Distributed acoustic sensing on the Regional Cabled Array, part ${i}.`,
    citations: [{ source_id: title, title, url: `https://doi.org/${encodeURIComponent(title)}` }] });
  const hits = [...[1, 2, 3, 4, 5].map((i) => section("DAS-N2N denoising", i)), section("Seismic ocean thermometry with DAS", 1), section("DAS early warning", 1)];
  let prompt = "";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).endsWith("/v1/context")) return Response.json({ hits, neighbors: [], tool_hints: [] });
    prompt = JSON.parse(init.body).contents[0].parts[0].text;
    return Response.json({ candidates: [{ content: { parts: [{ text: "Thermometry [2]." }] } }] });
  });
  await worker.fetch(new Request("https://w.example/v1/answer", {
    method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" },
    body: JSON.stringify({ query: "which paper used DAS for seismic ocean thermometry" }),
  }), { ATLAS_API_KEY: "k", ATLAS_API_ORIGIN: "https://api.example", GEMINI_API_KEY: "g" });
  assert.equal((prompt.match(/^DAS-N2N denoising/gm) || []).length, 2);
  assert.match(prompt, /^Seismic ocean thermometry with DAS/m);
  assert.match(prompt, /^DAS early warning/m);
});

test("full text joins only papers already in the evidence, four passages a paper, eight in all, and is never excerpted", () => {
  const paper = (doi, n, collection = "literature_fulltext") => ({ chunk_id: `${doi}-${n}`, collection_id: collection, title: doi, text: `p${n}`,
    citations: [{ source_id: `REF-${doi}`, url: `https://doi.org/${doi}` }] });
  const evidence = [paper("10.1/a", 0, "literature"), { chunk_id: "W", collection_id: "websites", title: "W", citations: [{ source_id: "W", url: "https://x" }] },
    paper("10.1/b", 0, "arcada")];
  const passages = [paper("10.1/a", 1), paper("10.1/c", 1), paper("10.1/a", 2), paper("10.1/a", 3), paper("10.1/a", 4),
    paper("10.1/a", 5), paper("10.1/b", 1), paper("10.1/b", 2), paper("10.1/b", 3)];
  assert.deepEqual(fullTextFor(evidence, passages).map((p) => p.chunk_id), ["10.1/a-1", "10.1/a-2", "10.1/a-3", "10.1/a-4", "10.1/b-1", "10.1/b-2", "10.1/b-3"]);
  // A passage that mostly repeats the evidence (a first page restating the abstract) is skipped.
  const abstract = "seafloor pressure gauges monitor vertical deformation with time but inherent instrumental drift complicates and biases geodetic interpretation";
  const withAbstract = [{ ...evidence[0], text: abstract }];
  const page1 = { ...paper("10.1/a", 1), text: `Key points. ${abstract}. Introduction follows.` };
  assert.deepEqual(fullTextFor(withAbstract, [page1, paper("10.1/a", 2)]).map((p) => p.chunk_id), ["10.1/a-2"]);
  // A passage the search marks as layer counts whatever its collection (RCA Information's papers beyond their first chunk).
  assert.deepEqual(fullTextFor(evidence, [{ ...paper("10.1/b", 9, "arcada"), layer: true }]).map((p) => p.chunk_id), ["10.1/b-9"]);
  assert.deepEqual(fullTextFor(evidence, [paper("10.1/b", 9, "arcada")]), []);
  assert.deepEqual(paperKeys(evidence), ["10.1/a", "REF-10.1/a", "10.1/b", "REF-10.1/b"]);
  const placed = withPlaces(evidence, [{ ...paper("10.1/a", 1), metadata: { places: ["Oregon Slope Base"] } }]);
  assert.deepEqual(placed[0].metadata.places, ["Oregon Slope Base"]);
  assert.equal(placed[1].metadata, undefined);            // the website hit is left alone
  assert.deepEqual(fullTextFor([evidence[1]], passages), []);                   // no paper in the evidence, no full text
  assert.equal(sourceKey("REF-a", "https://doi.org/10.1/A"), sourceKey("ARCADA-PAPER-1", "http://doi.org/10.1/a"));
  assert.equal(publicHit(passages[0]).excerpt, "");
  assert.equal(publicHit(evidence[0]).excerpt, "");
  const numbers = new Map([[sourceKey("REF-10.1/a", "https://doi.org/10.1/a"), 1]]);
  assert.equal(evidencePackage([evidence[0], passages[0]], numbers),
    "10.1/a (scientific literature) | sources: [1]\np0\n\n10.1/a (scientific literature, full text) | sources: [1]\np1");
});

test("the Worker asks the paper's passages, and places the paper", async (t) => {
  const { default: worker } = await import("../src/index.js");
  const text = "Acoustic water column surveys were conducted using the hull-mounted Kongsberg EM302 multibeam echosounder operating around a center frequency of 30 kHz with 288 beams per swath.";
  const abstract = { chunk_id: "LIT-1", collection_id: "literature", title: "Bubble plumes above Southern Hydrate Ridge", text: "Time-series acoustic images of methane bubble plumes.",
    citations: [{ source_id: "COSZO-REF-145", title: "Bubble plumes", url: "https://doi.org/10.1002/2016gc006250" }] };
  const passage = { chunk_id: "FT-1", collection_id: "literature_fulltext", title: abstract.title, text,
    citations: abstract.citations, metadata: { node_local_id: "FT-1", places: ["Southern Hydrate Ridge"] } };
  const calls = [];
  const answer = "Surveys were conducted using the hull-mounted Kongsberg EM302 multibeam echosounder operating around a center frequency of 30 kHz [1].";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const u = String(url); calls.push(u);
    if (u.endsWith("/v1/context")) return Response.json({ hits: [abstract], neighbors: [], tool_hints: [] });
    if (u.endsWith("/v1/passages")) {
      assert.deepEqual(JSON.parse(init.body).paper_keys, ["10.1002/2016gc006250", "COSZO-REF-145"]);
      return Response.json({ hits: [passage] });
    }
    return Response.json({ candidates: [{ content: { parts: [{ text: answer }] } }] });
  });
  const res = await worker.fetch(new Request("https://w.example/v1/answer", {
    method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" },
    body: JSON.stringify({ query: "which multibeam echosounder mapped bubble plumes above southern hydrate ridge" }),
  }), { ATLAS_API_KEY: "k", ATLAS_API_ORIGIN: "https://api.example", GEMINI_API_KEY: "g" });
  const data = await res.json();
  assert.equal(data.answer, answer);                                                     // a cited answer may use the paper's words
  assert.equal(calls.filter((u) => u.includes("generativelanguage")).length, 1);
  assert.deepEqual(data.hits[0].metadata.places, ["Southern Hydrate Ridge"]);
  assert.equal(data.hits[0].excerpt, "");
  assert.ok(!JSON.stringify(data).includes("288 beams per swath"));                       // no passage text reaches the reader
  assert.equal(data.answer_citations.length, 1);                                         // abstract and passage: one source
});

test("a two-part question is searched part by part, and a summary's DOI brings in its paper", () => {
  assert.deepEqual(questionParts("How fast did the dike propagate during the 2015 eruption, and how many earthquakes were relocated before it?"),
    ["How fast did the dike propagate during the 2015 eruption", "how many earthquakes were relocated before it"]);
  assert.deepEqual(questionParts("What is the BOTPT and where is it?"), ["What is the BOTPT and where is it?"]);
  const a = [{ chunk_id: "1" }, { chunk_id: "2" }, { chunk_id: "3" }], b = [{ chunk_id: "9" }, { chunk_id: "2" }];
  assert.deepEqual(interleave([a, b]).map((h) => h.chunk_id), ["1", "9", "2", "3"]);
  const site = { chunk_id: "W", collection_id: "websites", title: "Pythias Oasis", text: "Adapted by OOI from Philip, et al., 2023, doi: 10.1126/sciadv.add6688.",
    citations: [{ source_id: "W", url: "https://oceanobservatories.org/x" }] };
  assert.deepEqual(paperKeys([site]), ["10.1126/sciadv.add6688"]);
  const passage = { chunk_id: "P1", collection_id: "literature_fulltext", title: "Fluid sources", text: "flow sustained for about 1500 years",
    citations: [{ source_id: "COSZO-REF-143", url: "https://doi.org/10.1126/sciadv.add6688" }] };
  assert.deepEqual(fullTextFor([site], [passage]).map((p) => p.chunk_id), ["P1"]);
});

test("long main evidence leaves the full-text passages their own room", () => {
  const main = Array.from({ length: 12 }, (_, i) => ({ chunk_id: `W${i}`, collection_id: "websites", title: `Page ${i}`, text: "w ".repeat(1500) }));
  const passage = { chunk_id: "P", collection_id: "literature_fulltext", title: "Paper", text: "the stated fact" };
  const evidence = evidencePackage([...main, passage], new Map());
  assert.ok(evidence.endsWith("Paper (scientific literature, full text)\nthe stated fact"));
  assert.ok(evidence.length < 12_000 + 200);                                            // with passages, 12,000 of main evidence
  assert.ok(evidencePackage(main, new Map()).length > 17_000);                           // without, 18,000
});

test("a question about the DAS experiments in general is given each experiment's record", async (t) => {
  assert.ok(isDasOverview("what DAS experiments were done here"));
  assert.ok(!isDasOverview("what did the 2021 DAS experiment record"));                   // names one
  assert.ok(!isDasOverview("How does DAS detect whales?"));
  assert.ok(!isDasOverview("From the 4-day OOI ocean-bottom DAS experiment, how many oceanic earthquakes per year could the DAS detect?"));
  assert.ok(isDasOverview("Which DAS datasets are available?"));
  assert.deepEqual(DAS_EXPERIMENTS.map((e) => e.key), ["das21", "das24", "das25"]);
  const { default: worker } = await import("../src/index.js");
  const record = (year) => ({ chunk_id: `PI-${year}`, collection_id: "pi_portal", title: `${year} RCA Distributed Acoustic Sensing experiment data availability and routing`,
    text: `${year} RCA Distributed Acoustic Sensing experiment`, citations: [{ source_id: `PI-${year}`, url: `http://piweb.ooirsn.uw.edu/${year}/` }] });
  const searched = [];
  let prompt = "";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const u = String(url);
    if (u.endsWith("/v1/context")) return Response.json({ hits: [{ chunk_id: "W", collection_id: "websites", title: "DAS on the RCA", text: "DAS page" }], neighbors: [], tool_hints: [] });
    if (u.endsWith("/v1/search")) {
      const query = JSON.parse(init.body).query; searched.push(query);
      return Response.json({ hits: [record(query.startsWith("2021") ? "2021" : query.startsWith("2024") ? "2024" : "2025–2026")] });
    }
    if (u.endsWith("/v1/passages")) throw new Error("an overview asks no full text");
    prompt = JSON.parse(init.body).contents[0].parts[0].text;
    return Response.json({ candidates: [{ content: { parts: [{ text: "Three [1, 2, 3]." }] } }] });
  });
  const res = await worker.fetch(new Request("https://w.example/v1/answer", {
    method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" },
    body: JSON.stringify({ query: "what DAS experiments were done here" }),
  }), { ATLAS_API_KEY: "k", ATLAS_API_ORIGIN: "https://api.example", GEMINI_API_KEY: "g" });
  assert.equal(res.status, 200);
  assert.equal(searched.length, 3);
  for (const year of ["2021", "2024", "2025–2026"]) assert.ok(prompt.includes(`${year} RCA Distributed Acoustic Sensing experiment data availability`));
});

test("an overview of the DAS experiments counts the 2025–26 datasets as one experiment", () => {
  const prompt = answerPrompt({ question: "what DAS experiments were done here", evidence: "e", sources: [], mode: "research" });
  assert.match(prompt, /DAS21, the 2021[\s\S]*DAS24, the 2024[\s\S]*DAS25, the 2025–2026[\s\S]*not an experiment of its own/);
  assert.doesNotMatch(answerPrompt({ question: "How does DAS detect whales?", evidence: "e", sources: [], mode: "research" }), /DAS experiments are/);
});

test("an Axial count understands a day as people write it", () => {
  const now = new Date("2026-10-22T18:00:00Z");
  for (const q of ["how many earthquakes occurs at axial seamount on October 1sr 2026", "How many earthquakes at Axial on Oct 1?",
    "number of earthquakes at Axial on 1 October 2026", "how many earthquakes at axial on 10/1/2026", "Count earthquakes at Axial on 2026-10-01"]) {
    assert.equal(axialDayWindow(q, { now }).day, "2026-10-01", q);
  }
  assert.equal(axialDayWindow("How many earthquakes at Axial on Nov 3?", { now }).day, "2025-11-03");   // the latest Nov 3 so far
  assert.equal(axialDayWindow("How many earthquakes at Axial on February 30 2026?", { now }), null);
  assert.equal(axialDayWindow("How many earthquakes at Axial since 2015?", { now }), null);
  assert.ok(axialDayWindow("How many earthquakes at Axial on December 1 2026?", { now }).future);
});

test("an Axial count says when the catalog has not located the day yet, or only part of it, and applies a magnitude floor", async (t) => {
  assert.equal(locatedUntil("Catalog last updated at 22-Oct-2026 22:32:06 UTC with locations up to 08-Oct-2026 11:00:00 UTC").toISOString(), "2026-10-08T11:00:00.000Z");
  assert.equal(locatedUntil("no such line"), null);
  assert.deepEqual(magnitudeFloor("How many earthquakes above magnitude 2 at Axial yesterday?"), { value: 2, inclusive: false });
  assert.deepEqual(magnitudeFloor("Axial earthquakes M2.5+ on 2026-09-23"), { value: 2.5, inclusive: true });
  assert.equal(magnitudeFloor("How many earthquakes at Axial yesterday?"), null);
  const { default: worker } = await import("../src/index.js");
  let reach = "08-Oct-2026 11:00:00";
  t.mock.method(globalThis, "fetch", async (url) => String(url) === "http://axial.ocean.washington.edu"
    ? new Response(`Catalog last updated at 22-Oct-2026 22:32:06 UTC with locations up to ${reach} UTC`)
    : new Response(hypo71, { status: 200 }));
  const ask = async (query) => (await worker.fetch(new Request("https://w.example/v1/answer", {
    method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" }, body: JSON.stringify({ query }),
  }), {})).json();
  const notYet = await ask("How many earthquakes at Axial on 2026-10-21?");
  assert.match(notYet.answer, /cannot count .* yet: its earthquake locations reach only 2026-10-08 11:00 UTC/);
  assert.equal(notYet.events.length, 0);
  reach = "23-Sep-2026 12:00:00";                                                         // the day only half located
  const partial = await ask("How many earthquakes at Axial on 2026-09-23?");
  assert.match(partial.answer, /^There were \d+ Axial Seamount earthquakes .* reach only 2026-09-23 12:00 UTC so far, so this counts the day only up to then\.$/);
  reach = "24-Sep-2026 21:00:00";
  const all = (await ask("How many earthquakes at Axial on 2026-09-23?")).events;
  const big = await ask("How many earthquakes above magnitude 1 at Axial on 2026-09-23?");
  assert.equal(big.events.length, all.filter((e) => e.mag > 1).length);
  assert.ok(big.events.length < all.length);
  assert.match(big.answer, new RegExp(`^There were ${big.events.length} Axial Seamount earthquakes of magnitude above 1 \\(of ${all.length} in all\\)`));
});

test("a catalog that has stopped updating has no file for the day, which is an answer, not a failure", async (t) => {
  const { default: worker } = await import("../src/index.js");
  let home = () => new Response("Catalog last updated at 12-Nov-2026 02:04:37 UTC with locations up to 12-Nov-2026 01:00:00 UTC");
  t.mock.method(globalThis, "fetch", async (url) => (String(url) === "http://axial.ocean.washington.edu" ? home() : new Response("", { status: 404 })));
  const ask = async (query, tz) => {
    const res = await worker.fetch(new Request("https://w.example/v1/answer", {
      method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" }, body: JSON.stringify({ query, tz }),
    }), {});
    return [res.status, await res.json()];
  };
  const [status, stale] = await ask("How many earthquakes at Axial on 2026-11-14?", "America/Los_Angeles");
  assert.equal(status, 200);
  assert.match(stale.answer, /cannot count .* yet: its earthquake locations reach only 2026-11-12 01:00 UTC/);
  assert.equal(stale.events.length, 0);
  home = () => new Response("", { status: 502 });                                        // nor can the coverage be read
  const [status2, unknown] = await ask("How many earthquakes at Axial on 2026-11-14?");
  assert.equal(status2, 200);
  assert.match(unknown.answer, /^The live Axial catalog has no file for .* yet, so it cannot count that day\./);
});

test("a status question is answered from the instrument's live check, cited as the instrument", async (t) => {
  assert.ok(isStatusQuestion("is the pressure gauge at slope base operational"));
  assert.ok(!isStatusQuestion("What does the pressure gauge at Slope Base measure?"));
  const record = { chunk_id: "I-1", collection_id: "instruments", title: "Oregon Slope Base Seafloor Pressure Sensor",
    text: "Reference designator RS01SLBS-MJ01A-06-PRESTA101.", citations: [{ source_id: "I-1", url: "https://ooinet.oceanobservatories.org/x" }] };
  assert.equal(refdesOf(record), "RS01SLBS-MJ01A-06-PRESTA101");
  assert.match(liveStatusHit(record, "RS01SLBS-MJ01A-06-PRESTA101", { untracked: true }).text, /does not track it/);
  const { default: worker } = await import("../src/index.js");
  let prompt = "";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const u = String(url);
    if (u.endsWith("/v1/context")) return Response.json({ hits: [record], neighbors: [], tool_hints: [] });
    if (u === "https://gw.example/status/RS01SLBS-MJ01A-06-PRESTA101") {
      return Response.json({ refdes: "RS01SLBS-MJ01A-06-PRESTA101", status: "OPERATIONAL", data: { code: "GOOD", checkedAt: "2026-10-22T23:00:10Z" }, evidenceMode: "live" });
    }
    prompt = JSON.parse(init.body).contents[0].parts[0].text;
    return Response.json({ candidates: [{ content: { parts: [{ text: "Yes, it is operating [1]." }] } }] });
  });
  const res = await worker.fetch(new Request("https://w.example/v1/answer", {
    method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" },
    body: JSON.stringify({ query: "is the pressure gauge at slope base operational" }),
  }), { ATLAS_API_KEY: "k", ATLAS_API_ORIGIN: "https://api.example", GEMINI_API_KEY: "g", ATLAS_MAP_GATEWAY_ORIGIN: "https://gw.example" });
  const data = await res.json();
  assert.match(prompt, /^Live status: Oregon Slope Base Seafloor Pressure Sensor \| sources: \[1\]\n.*is operating, checked live by Nereus.*2026-10-22 23:00 UTC\) is GOOD\./m);
  assert.match(prompt, /checked against the live monitor moments ago/);
  assert.equal(data.answer_citations.length, 1);                                       // the live check cites the instrument
});

test("a status question is searched for its instrument, and only that type's records are checked live", () => {
  assert.equal(searchText(statusSearch("Are the CTDs at Southern Hydrate Ridge online?")), "the CTD at Southern Hydrate Ridge");
  assert.equal(searchText("Where are the ADCPs?"), "Where are the ADCP?");
  assert.equal(searchText("What does DAS record?"), "What does distributed acoustic sensing record?");   // DAS is no plural
  const ctd = askedType("Is the CTD at Southern Hydrate Ridge online?");
  assert.ok(ctd.some((t) => t.test("MARUM CTD-DO instrument")) && !ctd.some((t) => t.test("Southern Hydrate Ridge Summit ADCP")));
  assert.deepEqual(liveTargetOf({ title: "Axial Seamount Eastern Caldera Seismic Station AXEC1 (description)" }), { kind: "waveform", id: "OO.AXEC1" });
  assert.deepEqual(liveTargetOf({ text: "CTD RS01SBPS-PC01A-4A-CTDPFA103" }), { kind: "status", id: "RS01SBPS-PC01A-4A-CTDPFA103" });
  assert.equal(liveTargetOf({ title: "AXIAL SEAMOUNT" }), null);
  const wave = liveStatusHit({ title: "Station AXEC1 (description)" }, "OO.AXEC1",
    { kind: "waveform", recording: true, channel: "EHZ", rate: 200, latestMs: Date.UTC(2026, 9, 22, 23, 12), delayMinutes: 2 });
  assert.equal(wave.text, "Station AXEC1 (OO.AXEC1) is recording, checked live at EarthScope: its newest waveform (EHZ, 200 samples/s) is from 2026-10-22 23:12 UTC, 2 min behind real time.");
});

test("Auto answers on the paid fallback only after Gemini and Groq refuse, and never asks OpenRouter", async (t) => {
  const { default: worker } = await import("../src/index.js");
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = String(url);
    if (u.endsWith("/v1/context")) return Response.json({ hits: [{ chunk_id: "I", collection_id: "instruments", title: "Gauge", text: "A gauge." }], neighbors: [], tool_hints: [] });
    if (u.endsWith("/v1/passages")) return Response.json({ hits: [] });
    asked.push(new URL(u).hostname);
    if (u.startsWith("https://api.openai.com/")) return Response.json({ output_text: "A gauge [1]." });
    return Response.json({ error: "rate limited" }, { status: 429 });
  });
  const env = { ATLAS_API_KEY: "k", ATLAS_API_ORIGIN: "https://api.example", GEMINI_API_KEY: "g", GROQ_API_KEY: "q",
    OPENROUTER_API_KEY: "o", OPENAI_API_KEY: "p", AUTO_FALLBACK_OPENAI_MODEL: "gpt-5.4-mini" };
  const res = await worker.fetch(new Request("https://w.example/v1/answer", {
    method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" }, body: JSON.stringify({ query: "What does the gauge measure?" }),
  }), env);
  const data = await res.json();
  assert.equal(data.answer_model, "OpenAI gpt-5.4-mini");
  assert.equal(asked.at(-1), "api.openai.com");
  assert.ok(asked.includes("generativelanguage.googleapis.com") && asked.includes("api.groq.com"));
  assert.ok(!asked.includes("openrouter.ai"));          // OpenRouter is no longer a route, even with a key
});

test("the OOI model answers through its relay with the relay token, picked or first in Auto", async (t) => {
  const { default: worker } = await import("../src/index.js");
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const u = String(url);
    if (u.endsWith("/v1/context")) return Response.json({ hits: [{ chunk_id: "I", collection_id: "instruments", title: "Gauge", text: "A gauge." }], neighbors: [], tool_hints: [] });
    if (u.endsWith("/v1/passages")) return Response.json({ hits: [] });
    asked.push(new URL(u).hostname);
    if (u === "https://relay.example/v1/chat/completions") {
      assert.equal(init.headers.authorization, "Bearer r");
      return Response.json({ choices: [{ message: { content: "A gauge [1]." } }] });
    }
    return Response.json({ error: "rate limited" }, { status: 429 });
  });
  const env = { ATLAS_API_KEY: "k", ATLAS_API_ORIGIN: "https://api.example", GEMINI_API_KEY: "g", GROQ_API_KEY: "q",
    OPENROUTER_API_KEY: "o", OOI_RELAY_ORIGIN: "https://relay.example/", OOI_RELAY_TOKEN: "r" };
  const ask = (model) => worker.fetch(new Request("https://w.example/v1/answer", {
    method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" },
    body: JSON.stringify({ query: "What does the gauge measure?", model }),
  }), env).then((res) => res.json());
  assert.equal((await ask("ooi-gemma-4-26b")).answer_model, "OOI Gemma 4 26B-A4B");
  assert.deepEqual(asked, ["relay.example"]);
  asked.length = 0;
  assert.equal((await ask("auto")).answer_model, "OOI Gemma 4 26B-A4B");
  assert.deepEqual(asked, ["relay.example"]);
});

test("the OOI model goes through the VPC binding when it answers, not the quick-tunnel URL", async (t) => {
  const { default: worker } = await import("../src/index.js");
  const asked = [];
  const relayed = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = String(url);
    if (u.endsWith("/v1/context")) return Response.json({ hits: [{ chunk_id: "I", collection_id: "instruments", title: "Gauge", text: "A gauge." }], neighbors: [], tool_hints: [] });
    if (u.endsWith("/v1/passages")) return Response.json({ hits: [] });
    asked.push(new URL(u).hostname);
    return Response.json({ error: "rate limited" }, { status: 429 });
  });
  const OOI_RELAY = { fetch: async (url, init) => {
    relayed.push([String(url), init.headers.authorization]);
    return Response.json({ choices: [{ message: { content: "A gauge [1]." } }] });
  } };
  const env = { ATLAS_API_KEY: "k", ATLAS_API_ORIGIN: "https://api.example", GEMINI_API_KEY: "g",
    OOI_RELAY, OOI_RELAY_ORIGIN: "https://old-quick-tunnel.example", OOI_RELAY_TOKEN: "r" };
  for (const model of ["ooi-gemma-4-26b", "auto"]) {
    const res = await worker.fetch(new Request("https://w.example/v1/answer", {
      method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" },
      body: JSON.stringify({ query: "What does the gauge measure?", model }),
    }), env).then((r) => r.json());
    assert.equal(res.answer_model, "OOI Gemma 4 26B-A4B");
  }
  assert.deepEqual(relayed, Array(2).fill(["http://127.0.0.1:8787/v1/chat/completions", "Bearer r"]));
  assert.deepEqual(asked, []);
});

test("a quick tunnel's URL answers when the named tunnel behind the VPC binding is down", async (t) => {
  const { default: worker } = await import("../src/index.js");
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = String(url);
    if (u.endsWith("/v1/context")) return Response.json({ hits: [{ chunk_id: "I", collection_id: "instruments", title: "Gauge", text: "A gauge." }], neighbors: [], tool_hints: [] });
    if (u.endsWith("/v1/passages")) return Response.json({ hits: [] });
    asked.push(u);
    return Response.json({ choices: [{ message: { content: "A gauge [1]." } }] });
  });
  const OOI_RELAY = { fetch: async () => { throw new Error("no tunnel connector"); } };
  const env = { ATLAS_API_KEY: "k", ATLAS_API_ORIGIN: "https://api.example", OOI_RELAY,
    OOI_RELAY_ORIGIN: "https://quick.example/", OOI_RELAY_TOKEN: "r" };
  const res = await worker.fetch(new Request("https://w.example/v1/answer", {
    method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" },
    body: JSON.stringify({ query: "What does the gauge measure?", model: "ooi-gemma-4-26b" }),
  }), env).then((r) => r.json());
  assert.equal(res.answer_model, "OOI Gemma 4 26B-A4B");
  assert.deepEqual(asked, ["https://quick.example/v1/chat/completions"]);
});

test("Auto moves on to Gemini when the OOI relay is down", async (t) => {
  const { default: worker } = await import("../src/index.js");
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = String(url);
    if (u.endsWith("/v1/context")) return Response.json({ hits: [{ chunk_id: "I", collection_id: "instruments", title: "Gauge", text: "A gauge." }], neighbors: [], tool_hints: [] });
    if (u.endsWith("/v1/passages")) return Response.json({ hits: [] });
    asked.push(new URL(u).hostname);
    if (u.startsWith("https://relay.example/")) return new Response("tunnel gone", { status: 530 });
    return Response.json({ candidates: [{ content: { parts: [{ text: "A gauge [1]." }] } }] });
  });
  const env = { ATLAS_API_KEY: "k", ATLAS_API_ORIGIN: "https://api.example", GEMINI_API_KEY: "g",
    OOI_RELAY_ORIGIN: "https://relay.example", OOI_RELAY_TOKEN: "r" };
  const res = await worker.fetch(new Request("https://w.example/v1/answer", {
    method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" },
    body: JSON.stringify({ query: "What does the gauge measure?", model: "auto" }),
  }), env).then((r) => r.json());
  assert.equal(res.answer_model, "gemini-2.5-flash");
  assert.deepEqual(asked, ["relay.example", "generativelanguage.googleapis.com"]);
});

test("a research answer names what is missing only when something is", () => {
  const prompt = answerPrompt({ question: "Which eruptions were on the south rift?", evidence: "e", sources: [], mode: "research" });
  assert.match(prompt, /If the evidence leaves part of the question unanswered, say in one short closing section what is missing/);
  assert.match(prompt, /When the evidence answers the question fully, add no such section/);
  assert.doesNotMatch(prompt, /State clearly what the evidence does not establish/);
  assert.match(prompt, /never present a partial sum as the total/);
});

test("a network-wide question about one instrument type is given every record of that type", () => {
  assert.equal(typeInventory("which CTD sensors are in the network").search, "CTD instrument");
  assert.equal(typeInventory("Which seismometers are on the RCA?").search, "seismometer seismic station instrument");
  assert.equal(typeInventory("which CTDs are at Axial?"), null);                 // a site: the inventory search keeps to it
  assert.equal(typeInventory("What does a CTD measure?"), null);                  // not a listing
  assert.equal(typeInventory("what DAS experiments were done here"), null);       // the DAS experiments have their own
  assert.equal(typeInventory("What is Pythia's Oasis, and which fault is thought to drain the overpressured reservoir?"), null);
  assert.equal(typeInventory("At about what temperature and pressure do subseafloor reactions buffer the fluid?"), null);
  assert.equal(typeInventory("At what depths were the hydrophones?"), null);
  assert.ok(typeInventory("which CTD sensors are in the network").record.test("Oregon Shelf Benthic Package CTD"));
});

test("a question about the papers that used a sensor finds the codes papers name it by", () => {
  assert.ok(isPaperUsageQuestion("What papers used AXEC2 and AXEC1?"));
  assert.ok(isPaperUsageQuestion("Which studies used the Slope Base pressure gauge?"));
  assert.ok(!isPaperUsageQuestion("What does the AXEC1 seismometer record?"));
  assert.ok(!isPaperUsageQuestion("Which multibeam echosounder was used to map bubble plumes in the 2016 time-series study?"));
  assert.equal(instrumentSearch("Which studies used the Slope Base pressure gauge?"), "Slope Base pressure gauge");
  assert.deepEqual(instrumentCodes(["What papers used AXEC2 and AXEC1?"]), ["AXEC2", "AXEC1"]);
  assert.deepEqual(instrumentCodes(["Axial Seamount Eastern Caldera Seismic Station AXEC2\ncanonical identifier EARTHSCOPE-OO-AXEC2"]), ["AXEC2"]);
  assert.deepEqual(instrumentCodes(["ASHES Hydrothermal Field CTD\nCanonical identifier: RS03ASHS-MJ03B-10-CTDPFB304"]), ["RS03ASHS-MJ03B-10-CTDPFB304", "CTDPFB304", "MJ03B"]);
  assert.deepEqual(instrumentCodes(["ASHES Cabled Observatory Vent Imaging Sonar (COVIS)\nsonar"]), ["COVIS"]);
  assert.deepEqual(instrumentCodes(["Canonical identifier: RS01SLBS-MJ01A-06-PRESTA101"]), ["RS01SLBS-MJ01A-06-PRESTA101", "PRESTA101", "MJ01A"]);
  assert.equal(askedPlace("Which studies used the Slope Base pressure gauge?"), "Slope Base");
  assert.equal(askedPlace("What papers used AXEC2 and AXEC1?"), "");
  assert.equal(askedPlace("What papers used COVIS data?"), "");
  assert.deepEqual(questionCodes("Which papers used the BOTPT at Axial?"), ["BOTPT"]);
  assert.deepEqual(questionCodes("Which OOI RCA papers used AXEC2?"), ["AXEC2"]);
  assert.equal(askedPlace("Which papers used the BOTPT at Axial?"), "Axial");
});

const ASSETS = {
  instruments: [
    { refdes: "RS03CCAL-MJ03F-05-BOTPTA301", name: "Axial Seamount Central Caldera Seafloor Pressure", instrument: "Bottom Pressure and Tilt", site: "Central Caldera", codes: ["BOTPT", "BOTP"], calibration: false },
    { refdes: "RS03CCAL-MJ03F-09-SCPRAA301", name: "Central Caldera Self-Calibrating Pressure Recorder", instrument: "Self-Calibrating Pressure Recorder", site: "Central Caldera", codes: ["SCPRA", "SCPR"], calibration: false, sourced: ["ooi_assets_sourced_scpr_cabled_gauges", "ooi_assets_sourced_scpr_unit001_2013"], located: ["ooi_assets_sourced_scpr_cabled_gauges"] },
    { refdes: "RS03AXBS-LJ03A-12-CTDPFB301", name: "Axial Seamount Base Seafloor CTD", instrument: "CTD", site: "Axial Base Seafloor", codes: ["CTDPF", "CTDP"], calibration: true },
    { refdes: "RS03AXPD-DP03A-01-CTDPFL304", name: "Axial Seamount Deep Profiler CTD Profiler", instrument: "CTD", site: "Axial Base Deep Profiler Mooring", codes: ["CTDPF", "CTDP"], calibration: true },
    { refdes: "RS01SLBS-LJ01A-12-CTDPFB101", name: "Oregon Slope Base Seafloor CTD", instrument: "CTD", site: "Oregon Slope Base Seafloor", codes: ["CTDPF", "CTDP"], calibration: true },
    { refdes: "RS01SUM1-LJ01B-12-VEL3DB104", name: "Southern Hydrate Ridge Flank 3D Current Meter", instrument: "3-D Single Point Velocity Meter", site: "Southern Hydrate Summit 1 Seafloor", codes: ["VEL3D", "VEL3"], calibration: false },
  ],
  nodes: { "RS03AXBS-LJ03A": { id: "ooi_assets_node_RS03AXBS-LJ03A", name: "Low-Power JBox (LJ03A)", site: "Axial Base Seafloor", sourced: ["ooi_assets_sourced_lj03a_2017_swap"] },
    "RS03CCAL-MJ03F": { id: "ooi_assets_node_RS03CCAL-MJ03F", name: "Medium-Power JBox (MJ03F)", site: "Central Caldera", sourced: [] } },
  sites: { "Central Caldera": "ooi_assets_site_Central_Caldera", "Southern Hydrate Summit 1 Seafloor": "ooi_assets_site_Southern_Hydrate_Summit_1_Seafloor" },
  types: { CTD: "ooi_assets_type_CTD" },
  cruise_years: { 2025: "ooi_assets_cruises_2025" },
  depth_bands: [{ low: 2000, high: null, id: "deep" }, { low: 1000, high: 2000, id: "mid" }, { low: 200, high: 1000, id: "upper" }, { low: null, high: 200, id: "shallow" }],
};

test("an asset-metadata question asks for the records the directory names: the instrument, its calibrations, a type, cruise year or depth band", () => {
  // The instrument's record, then its components' serials from the papers, each cited to its paper.
  assert.deepEqual(assetChunkIds("what is the serial number of the SCPR at axial seamount?", ASSETS),
    ["ooi_assets_RS03CCAL-MJ03F-09-SCPRAA301", "ooi_assets_sourced_scpr_cabled_gauges", "ooi_assets_sourced_scpr_unit001_2013"]);
  // Where it is: its record, whose deployments give positions and depths, and the paper that gives its position,
  // without an earlier unit's.
  for (const q of ["Where is the SCPR at Axial Seamount?", "What is the location of the SCPR at Axial Seamount?", "What are the coordinates of the SCPR?"]) {
    assert.deepEqual(assetChunkIds(q, ASSETS), ["ooi_assets_RS03CCAL-MJ03F-09-SCPRAA301", "ooi_assets_sourced_scpr_cabled_gauges"], q);
  }
  assert.ok(assetChunkIds("Where was the SCPR deployed in 2013?", ASSETS).includes("ooi_assets_sourced_scpr_unit001_2013"));
  assert.deepEqual(assetChunkIds("Where is Axial Seamount?", ASSETS), []);
  assert.deepEqual(assetChunkIds("What is the serial number of the junction box at Axial Base?", ASSETS),
    ["ooi_assets_node_RS03AXBS-LJ03A", "ooi_assets_sourced_lj03a_2017_swap"]);
  assert.deepEqual(assetChunkIds("When was MJ03F replaced?", ASSETS), ["ooi_assets_node_RS03CCAL-MJ03F"]);
  assert.deepEqual(assetChunkIds("When was the BOTPT at Central Caldera last recovered?", ASSETS), ["ooi_assets_RS03CCAL-MJ03F-05-BOTPTA301"]);
  assert.deepEqual(assetChunkIds("What are the calibration coefficients of the Axial Base CTD?", ASSETS),
    ["ooi_assets_RS03AXBS-LJ03A-12-CTDPFB301", "ooi_assets_calibration_RS03AXBS-LJ03A-12-CTDPFB301"]);
  // Up to three instances, each one's record; more, the type's record (twelve CTDs in the real directory).
  assert.deepEqual(assetChunkIds("Which CTDs are Sea-Bird SBE 16plus?", ASSETS),
    ["ooi_assets_RS03AXBS-LJ03A-12-CTDPFB301", "ooi_assets_RS03AXPD-DP03A-01-CTDPFL304", "ooi_assets_RS01SLBS-LJ01A-12-CTDPFB101"]);
  assert.deepEqual(assetChunkIds("How many deployments has the Axial Base deep profiler CTD had?", ASSETS), ["ooi_assets_RS03AXPD-DP03A-01-CTDPFL304"]);
  const many = { ...ASSETS, instruments: [...ASSETS.instruments, ...["A", "B"].map((x) => ({ ...ASSETS.instruments[2], refdes: `RS03ECAL-MJ03E-12-CTDPFB30${x}`, site: "Eastern Caldera" }))] };
  assert.deepEqual(assetChunkIds("Which CTDs are Sea-Bird SBE 16plus?", many), ["ooi_assets_type_CTD"]);
  assert.deepEqual(assetChunkIds("Which instruments were deployed on Visions 25?", ASSETS), ["ooi_assets_cruises_2025"]);
  assert.deepEqual(assetChunkIds("Which instruments are deeper than 2500 m?", ASSETS), ["deep"]);
  assert.deepEqual(assetChunkIds("Which instruments are deeper than 1500 m?", ASSETS), ["deep", "mid"]);
  assert.deepEqual(assetChunkIds("Which instruments at Southern Hydrate Ridge have been redeployed most often?", ASSETS),
    ["ooi_assets_site_Southern_Hydrate_Summit_1_Seafloor"]);
  assert.deepEqual(assetChunkIds("serial number of RS01SLBS-LJ01A-12-CTDPFB101", ASSETS), ["ooi_assets_RS01SLBS-LJ01A-12-CTDPFB101"]);
});

test("the most specific instrument a question names wins: a code, a plural code, an instrument on a profiler", () => {
  const dir = { ...ASSETS, instruments: [...ASSETS.instruments,
    { refdes: "RS03ASHS-PN03B-06-CAMHDA301", name: "ASHES HD Camera", instrument: "HD Digital Video Camera", site: "ASHES Vent Field", codes: ["CAMHD", "CAMH"], calibration: false },
    { refdes: "RS03ASHS-MJ03B-07-CAMDSB303", name: "ASHES Still Camera", instrument: "Digital Still Camera", site: "ASHES Vent Field", codes: ["CAMDS", "CAMD"], calibration: false },
    { refdes: "RS01SBPD-DP01A-00-ENG000000", name: "Slope Base Deep Profiler", instrument: "Profiler vehicle (engineering)", site: "Oregon Slope Base Deep Profiler Mooring", codes: ["ENG00", "ENG0"], calibration: false },
    { refdes: "RS01SBPD-DP01A-02-VEL3DA103", name: "Slope Base Deep Profiler 3D Current Meter", instrument: "3-D Single Point Velocity Meter", site: "Oregon Slope Base Deep Profiler Mooring", codes: ["VEL3D", "VEL3"], calibration: false }] };
  assert.deepEqual(assetChunkIds("What serial numbers has the CAMHD camera had?", dir), ["ooi_assets_RS03ASHS-PN03B-06-CAMHDA301"]);
  assert.deepEqual(assetChunkIds("What changed between deployments of the Slope Base deep profiler VEL3D?", dir), ["ooi_assets_RS01SBPD-DP01A-02-VEL3DA103"]);
  assert.deepEqual(assetChunkIds("When was the deep profiler at Slope Base last recovered?", dir), ["ooi_assets_RS01SBPD-DP01A-00-ENG000000"]);
  assert.deepEqual(assetChunkIds("Which VEL3Ds are there and who makes them?", dir),
    ["ooi_assets_RS01SUM1-LJ01B-12-VEL3DB104", "ooi_assets_RS01SBPD-DP01A-02-VEL3DA103"]);
});

test("other questions ask for no asset records", () => {
  for (const q of ["which seismometers doesnt have 0 degree azimuth orientation", "what is the model of the 2015 eruption", "how many earthquakes today"]) {
    assert.deepEqual(assetChunkIds(q, ASSETS), [], q);
  }
  assert.equal(isAssetQuestion("When was the BOTPT last recovered?"), true);
  assert.equal(isAssetQuestion("Which CTDs are Sea-Bird?"), true);
  // "self-calibrating" names the SCPR, and the absolute SCPR (ASCPR) is a campaign instrument, not the cabled one
  assert.equal(isAssetQuestion("How accurate are the absolute self-calibrating pressure recorder (ASCPR) campaign measurements off Newport?"), false);
  assert.deepEqual(assetChunkIds("How accurate are the absolute self-calibrating pressure recorder (ASCPR) campaign measurements off Newport, Oregon, and where were they made?", ASSETS), []);
});

test("an asset question fetches the directory's records by id and leads the evidence with them", async (t) => {
  const { default: worker } = await import("../src/index.js");
  let asked;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const u = String(url);
    if (u.endsWith("/v1/context")) return Response.json({ hits: [{ chunk_id: "W", collection_id: "websites", title: "Central Caldera", text: "A page." }], neighbors: [], tool_hints: [] });
    if (u.endsWith("/v1/passages")) return Response.json({ hits: [] });
    if (u.endsWith("/v1/chunks")) {
      asked = JSON.parse(init.body);
      return Response.json({ hits: [{ chunk_id: asked.chunk_ids[0], collection_id: "ooi_asset_management", title: "SCPR", text: "serial number 001/C",
        citations: [{ source_id: "S", title: "Deploy", url: "https://github.com/oceanobservatories/asset-management" }] }] });
    }
    return Response.json({ candidates: [{ content: { parts: [{ text: "Serial 001/C [1]." }] } }] });
  });
  const env = { ATLAS_API_KEY: "k", ATLAS_API_ORIGIN: "https://api.example", GEMINI_API_KEY: "g" };
  const res = await worker.fetch(new Request("https://w.example/v1/answer", {
    method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" },
    body: JSON.stringify({ query: "What is the serial number of the SCPR at Axial Seamount?", model: "gemini-2.5-flash" }),
  }), env).then((r) => r.json());
  assert.equal(asked.collection_id, "ooi_asset_management");
  assert.equal(asked.chunk_ids[0], "ooi_assets_RS03CCAL-MJ03F-09-SCPRAA301");
  assert.ok(asked.chunk_ids.includes("ooi_assets_sourced_scpr_cabled_gauges"));   // the gauges' serials, cited to the 2023 paper
  assert.equal(res.answer_citations[0].url, "https://github.com/oceanobservatories/asset-management");
});

test("a paper search with no paper in the evidence keys on the question's numbers, names and long words", () => {
  assert.deepEqual(distinctiveWords("How long was the 2021 upwelling season off the US Pacific Northwest, and between which dates?"),
    ["2021", "US", "Pacific", "Northwest", "upwelling"]);
  assert.deepEqual(distinctiveWords("What is it?"), []);
});

test("a research question whose evidence holds no paper asks the paper abstracts, then those papers' full text", async (t) => {
  const { default: worker } = await import("../src/index.js");
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const u = String(url), body = init?.body ? JSON.parse(init.body) : {};
    calls.push([new URL(u).pathname, body]);
    if (u.endsWith("/v1/context")) return Response.json({ hits: [{ chunk_id: "W", collection_id: "websites", title: "VISIONS'21 Live Video", text: "Live video from 2021." }], neighbors: [], tool_hints: [] });
    if (u.endsWith("/v1/search")) return Response.json({ hits: [{ chunk_id: "L", collection_id: "literature", title: "Widespread and increasing near-bottom hypoxia",
      text: "The 2021 summer upwelling season was unusually strong.", citations: [{ source_id: "OOI-ZOT-129", title: "Barth et al.", url: "https://doi.org/10.1038/s41598-024-54476-0" }] }] });
    if (u.endsWith("/v1/passages")) return Response.json({ hits: [{ chunk_id: "P", collection_id: "literature_fulltext", title: "Widespread and increasing near-bottom hypoxia",
      text: "The 2021 upwelling season lasted 189 days, from March 22 to September 16.", citations: [{ source_id: "OOI-ZOT-129", title: "Barth et al.", url: "https://doi.org/10.1038/s41598-024-54476-0" }] }] });
    return Response.json({ candidates: [{ content: { parts: [{ text: "189 days, March 22 to September 16 [1]." }] } }] });
  });
  const env = { ATLAS_API_KEY: "k", ATLAS_API_ORIGIN: "https://api.example", GEMINI_API_KEY: "g" };
  await worker.fetch(new Request("https://w.example/v1/answer", {
    method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" },
    body: JSON.stringify({ query: "How long was the 2021 upwelling season off the US Pacific Northwest, and between which dates?", model: "gemini-2.5-flash" }),
  }), env);
  const search = calls.find(([path, body]) => path === "/v1/search" && body.collection_ids?.includes("literature"));
  assert.equal(search[1].query, "2021 or US or Pacific or Northwest or upwelling");
  const passages = calls.find(([path]) => path === "/v1/passages");
  assert.ok(passages[1].paper_keys.includes("10.1038/s41598-024-54476-0"));
  const prompt = calls.find(([path]) => path.includes("generateContent"))[1].contents[0].parts[0].text;
  assert.match(prompt, /189 days/);
});

test("a question about getting an instrument's data names the OOI sites whose pages say how", () => {
  assert.equal(isDataAccessQuestion("How to download data from shallow profiler at slope base"), true);
  assert.equal(isDataAccessQuestion("how do I download the DAS24 data"), false);   // a named DAS dataset has its own routes
  assert.equal(isDataAccessQuestion("how do I get to Axial seamount"), false);
  const sites = { ...ASSETS, instruments: [...ASSETS.instruments,
    { refdes: "RS01SBPS-SF01A-2A-CTDPFA102", name: "Oregon Slope Base Shallow Profiler CTD Profiler", instrument: "CTD", site: "Oregon Slope Base Shallow Profiler Mooring", codes: ["CTDPF", "CTDP"], calibration: true }] };
  assert.deepEqual(dataAccessSites("How to download data from shallow profiler at slope base", sites), ["RS01SBPS"]);
  assert.deepEqual(dataAccessSites("how do I get the CTD data at Axial Base", sites), ["RS03AXBS"]);   // the seafloor one
  assert.deepEqual(dataAccessSites("how do I download OOI data", sites), []);
});

test("a data access answer leads with the platform's site page, names its parts, and leaves out other data's routes", () => {
  const prompt = answerPrompt({ question: "How to download data from shallow profiler at slope base", evidence: "e", sources: [], mode: "compact", access: true });
  assert.match(prompt, /Lead with the platform's own site page/);
  assert.match(prompt, /Mounted on lines/);
  assert.match(prompt, /Leave out routes for other data/);
  assert.doesNotMatch(prompt, /for each dataset or experiment/);   // not the DAS datasets' layout
  assert.doesNotMatch(answerPrompt({ question: "How do I get the DAS data?", evidence: "e", sources: [], mode: "compact" }), /site page/);
});

test("a data access question names its site's instruments of the type it asks for, both a mooring's parts", () => {
  const sites = { ...ASSETS, instruments: [...ASSETS.instruments,
    { refdes: "RS03AXPS-SF03A-2A-CTDPFA302", name: "Axial Seamount Shallow Profiler CTD Profiler", instrument: "CTD", site: "Axial Base Shallow Profiler Mooring", codes: ["CTDPF"] },
    { refdes: "RS03AXPS-PC03A-4A-CTDPFA303", name: "Axial Seamount Shallow Profiler CTD Profiler", instrument: "CTD", site: "Axial Base Shallow Profiler Mooring", codes: ["CTDPF"] }] };
  // The part asked for first: the 200 m platform (PC) or the profiler vehicle (SF).
  assert.deepEqual(dataAccessInstruments("How do I get the CTD data from the 200 m platform at Axial Base shallow profiler", sites),
    ["RS03AXPS-PC03A-4A-CTDPFA303", "RS03AXPS-SF03A-2A-CTDPFA302"]);
  assert.deepEqual(dataAccessInstruments("Write code for the mixed layer depth from the Axial Base shallow profiler CTD", sites),
    ["RS03AXPS-SF03A-2A-CTDPFA302", "RS03AXPS-PC03A-4A-CTDPFA303"]);
  assert.deepEqual(dataAccessInstruments("Axial Base 200 m CTD data", sites)[0], "RS03AXPS-PC03A-4A-CTDPFA303");   // "200 m" alone
  assert.deepEqual(dataAccessInstruments("How to download data from shallow profiler at axial base", sites), []);   // no type named
});

test("a download recipe in the evidence: the easiest route, one script from its code, nothing invented, no credentials", () => {
  const evidence = "How to download X (RS03CCAL-MJ03F-05-BOTPTA301) data: recipes (download recipe) | sources: [1]\nEasiest: OOI ERDDAP ...";
  const prompt = answerPrompt({ question: "Download bottom pressure at the Central Caldera for March 2025", evidence, sources: [], mode: "compact", access: true });
  assert.match(prompt, /single ```python fenced block/);
  assert.match(prompt, /change only its START and END/);
  assert.match(prompt, /Never invent a dataset ID/);
  assert.match(prompt, /never put a password, username or token/);
  assert.doesNotMatch(prompt, /Lead with the platform's own site page/);   // not the platform-level answer
  assert.doesNotMatch(prompt, /no Markdown hashes/);                          // a script's comments are hashes
  // without a recipe, the platform answer stands
  assert.match(answerPrompt({ question: "q", evidence: "e", sources: [], mode: "compact", access: true }), /Lead with the platform's own site page/);
});

test("a recipe is found by the instrument a question picks, the designator or station it names, two at most", async () => {
  const { recipeChunkIds } = await import("../src/index.js");
  assert.deepEqual(recipeChunkIds("download RS03CCAL-MJ03F-05-BOTPTA301 data", []), ["recipe_RS03CCAL-MJ03F-05-BOTPTA301"]);
  assert.deepEqual(recipeChunkIds("a script for AXBA1 waveforms", []), ["recipe_EARTHSCOPE-OO-AXBA1"]);
  // the SCPR is catalogued as SCPRAAA301; OOI's designator reaches it
  assert.deepEqual(recipeChunkIds("pressure at MJ03F", ["RS03CCAL-MJ03F-09-SCPRAA301"]), ["recipe_SCPRAAA301"]);
  assert.equal(recipeChunkIds("x", ["RS03CCAL-MJ03F-05-BOTPTA301", "RS03CCAL-MJ03F-07-A0ABPA301", "RS03CCAL-MJ03F-09-SCPRAA301"]).length, 2);
  // COSZO sensors with no OOI code: a pressure benchmark by its station, a planned sensor by its site and type.
  assert.deepEqual(recipeChunkIds("where do I download the O1 pressure sensor data", []), ["recipe_COSZO-BPR-O1"]);
  assert.deepEqual(recipeChunkIds("O2B and O3 bottom pressure recorder data", []), ["recipe_COSZO-BPR-O2B", "recipe_COSZO-BPR-O3"]);
  assert.deepEqual(recipeChunkIds("download O2 sensor data from the shallow profiler", []), []);   // oxygen, not O2
  assert.deepEqual(recipeChunkIds("How do I download data from the Oregon Mid Slope absolute pressure gauge?", []),
    ["recipe_COSZO-OO-CZMID-APG"]);
  assert.deepEqual(recipeChunkIds("Oregon Outer Shelf current meter data", []), ["recipe_COSZO-OO-CZOSH-VEL3D"]);
  assert.deepEqual(recipeChunkIds("Oregon Shelf differential pressure gauge data", []), ["recipe_COSZO-OO-CZSHF-DPG"]);
  // An OOI instrument the question names comes first, and keeps a planned namesake out.
  assert.deepEqual(recipeChunkIds("download Oregon Offshore Benthic Package 3D Current Meter (CE04OSBP-LJ01C-07-VEL3DC107) data", []),
    ["recipe_CE04OSBP-LJ01C-07-VEL3DC107"]);
  assert.deepEqual(recipeChunkIds("Oregon Offshore current meter data", ["CE04OSBP-LJ01C-07-VEL3DC107"]),
    ["recipe_CE04OSBP-LJ01C-07-VEL3DC107", "recipe_COSZO-OO-CZOFF-VEL3D"]);
});

test("a download question naming a type and no place gets every instrument of it: the type's overview and its example", async () => {
  const { typeRecipeIds } = await import("../src/index.js");
  const DIRECTORY = (await import("../src/asset_directory.json", { with: { type: "json" } })).default;
  const oxygen = typeOnlyInstruments("How to download the oxygen sensor data", DIRECTORY);
  assert.equal(oxygen.length, 13);
  assert.deepEqual(typeRecipeIds(oxygen), []);   // its recipes were taken out on request (removed_recipes.json)
  assert.deepEqual(typeRecipeIds(typeOnlyInstruments("How to download the CTD data", DIRECTORY)), ["recipe_type_ctd", "recipe_RS03ASHS-MJ03B-10-CTDPFB304"]);
  // no type word: the classes its words name; "pressure" is the BOTPT, the tidal gauges, the HPIES, A-0-A and SCPR
  const pressure = typeRecipeIds(typeOnlyInstruments("how can I download pressure data", DIRECTORY));
  assert.ok(pressure.includes("recipe_type_self_calibrating_pressure_recorder") && pressure.includes("recipe_type_pressure"));
  // a place, node or designator keeps the question to its instruments
  assert.deepEqual(typeOnlyInstruments("download oxygen data at Axial Base", DIRECTORY), []);
  assert.deepEqual(typeOnlyInstruments("download oxygen data from MJ03F", DIRECTORY), []);
  assert.deepEqual(typeOnlyInstruments("how do I download data", DIRECTORY), []);
  const evidence = "Where to download dissolved oxygen data: every dissolved oxygen instrument (download recipe) | sources: [1]\n- ...";
  const prompt = answerPrompt({ question: "How to download the oxygen sensor data", evidence, sources: [], mode: "compact", access: true });
  assert.match(prompt, /how many there are/);
  assert.match(prompt, /under 400/);
  assert.doesNotMatch(answerPrompt({ question: "q", evidence: "X data: recipes (download recipe) | sources: [1]", sources: [], mode: "compact", access: true }), /how many there are/);
});

test("an orientation question gets every station's orientation summary, and the records of the few stations it means", async () => {
  const { orientationChunkIds } = await import("../src/index.js");
  for (const q of ["What is the azimuth of AXEC3?", "What seismometers have orientation issues?", "How are the seismometers at Axial Seamount oriented?",
    "What is the orientation of the seismometer at Southern Hydrate Ridge?", "Which way is the Slope Base OBS pointing? what is its orientation",
    "which axial seismic stations have disoriented components", "Are any OBS horizontals misaligned?"]) {
    assert.ok(isOrientationQuestion(q), q);
    assert.equal(orientationChunkIds(q)[0], "station_metadata_seismometer_orientation");
  }
  assert.ok(!isOrientationQuestion("What is the orientation of the ADCP at Axial Base?"));
  assert.ok(!isOrientationQuestion("What seismometers are at Axial?"));
  assert.deepEqual(orientationChunkIds("What is the azimuth of AXEC3?"), ["station_metadata_seismometer_orientation", "station_metadata_OO_AXEC3"]);
  assert.deepEqual(orientationChunkIds("Which way is the Slope Base OBS pointing? what is its orientation"), ["station_metadata_seismometer_orientation", "station_metadata_OO_HYSB1"]);
  // Axial's eight stations are in the summary; their own records would crowd it
  assert.deepEqual(orientationChunkIds("How are the seismometers at Axial Seamount oriented?"), ["station_metadata_seismometer_orientation"]);
});

test("an orientation question about a place is answered for that place's stations only", async () => {
  const DIRECTORY = (await import("../src/asset_directory.json", { with: { type: "json" } })).default;
  const IDS = (await import("../src/instrument_ids.json", { with: { type: "json" } })).default;
  assert.deepEqual(placeStations("What is the orientation of the seismometer at Southern Hydrate Ridge?", DIRECTORY, IDS), ["HYS11", "HYS12", "HYS13", "HYS14"]);
  assert.deepEqual(placeStations("How are the seismometers at Axial Seamount oriented?", DIRECTORY, IDS),
    ["AXAS1", "AXAS2", "AXBA1", "AXCC1", "AXEC1", "AXEC2", "AXEC3", "AXID1"]);
  assert.deepEqual(placeStations("What seismometers have orientation issues?", DIRECTORY, IDS), []);
  assert.deepEqual(placeStations("What seismometers are at Axial?", DIRECTORY, IDS), []);   // not about orientation
  const prompt = answerPrompt({ question: "q", evidence: "e", sources: [], mode: "full", stations: ["HYS11", "HYS12"] });
  assert.match(prompt, /stations are HYS11, HYS12\. Answer for those stations only/);
  assert.doesNotMatch(answerPrompt({ question: "q", evidence: "e", sources: [], mode: "full" }), /Answer for those stations only/);
});

test("a place's orientation summary keeps only its stations", () => {
  const text = ["Seismometer orientation of every OO network station.",
    "Seismometers whose orientation metadata is inconsistent now: AXID1 (its north channels disagree: EHN at 0°; LHN, MHN, SHN at 35°), HYS11 (EHN at 0°; LHN at 35°).",
    "Earlier seismometer epochs with inconsistent orientation metadata: none.",
    "Seismometers misoriented now (not aligned with north): AXEC1 (128°), HYS12 (35°).",
    "- OO.AXEC1 (RSN Axial East Caldera 1), 2014-08-01 to present: north component EHN at 128°.",
    "- OO.HYS12 (RSN Hydrate Summit 1-2), 2014-08-01 to present: north component EHN at 35°."].join("\n");
  const axial = orientationForStations(text, ["AXEC1", "AXID1"]);
  assert.match(axial, /inconsistent now: AXID1 \(its north channels disagree: EHN at 0°; LHN, MHN, SHN at 35°\)\./);
  assert.match(axial, /not aligned with north\): AXEC1 \(128°\)\./);
  assert.match(axial, /- OO\.AXEC1 /);
  assert.doesNotMatch(axial, /HYS1/);
  assert.match(orientationForStations(text, ["HYS12"]), /inconsistent now: none\./);
  assert.equal(orientationForStations(text, []), text);
});

test("an orientation issue question names only the stations with an issue", () => {
  for (const q of ["which axial seismic stations have disoriented components", "which seismic stations have misoriented components", "What seismometers have orientation issues?",
    "Which seismometers are not oriented to north?", "Are any OBS components misrotated?", "Which stations have alignment issues?", "Which seismometers are not correctly oriented?"]) {
    assert.ok(isOrientationIssueQuestion(q), q);
    assert.match(answerPrompt({ question: q, evidence: "e", sources: [], mode: "compact", stations: ["AXID1"] }), /Name each station the evidence gives as misoriented/);
  }
  assert.ok(!isOrientationIssueQuestion("How are the seismometers at Axial Seamount oriented?"));
  assert.match(answerPrompt({ question: "How are the seismometers at Axial Seamount oriented?", evidence: "e", sources: [], mode: "compact", stations: ["AXID1"] }), /each with its azimuth/);
});

test("a location question gives an instrument's position from each source that has one", () => {
  assert.match(answerPrompt({ question: "What is the location of the SCPR at Axial Seamount?", evidence: "e", sources: [], mode: "compact" }), /give each position with its depth and its own citation/);
  assert.doesNotMatch(answerPrompt({ question: "What is the serial number of the SCPR?", evidence: "e", sources: [], mode: "compact" }), /give each position/);
});

test("a request for code for a task gets that task's recipe: its task and instrument words, the most task words", async () => {
  const TASKS = (await import("../src/task_recipes.json", { with: { type: "json" } })).default;
  const wave = ["task_earthquake_waveform"];
  assert.deepEqual(taskRecipeIds("Give me Python code to download Oregon Slope Base Seafloor Pressure Sensor (Tidal Pressure Gauge) "
    + "(RS01SLBS-MJ01A-06-PRESTA101) data from 2025-03-01 00:00 to 2025-03-02 00:00 UTC", TASKS), []);   // its name, not a task
  const gauge = ["task_prest_detide"];   // a tidal pressure gauge is not a BOTPT
  assert.deepEqual(taskRecipeIds("Write code to remove the tides from the Slope Base tidal pressure gauge", TASKS), gauge);
  assert.deepEqual(taskRecipeIds("Write code to remove the tides from the Axial Base tidal pressure gauge", TASKS), gauge);
  assert.deepEqual(taskRecipeIds("python script to detide the PRESTB102 pressure at Southern Hydrate Ridge", TASKS), gauge);
  assert.deepEqual(taskRecipeIds("How do I remove the tides from the HYSB1 seafloor pressure?", TASKS), gauge);
  assert.deepEqual(taskRecipeIds("Write code to remove the tides from the eastern caldera BOTPT pressure for August 2026", TASKS), ["task_botpt_detide"]);
  for (const name of ["Oregon Shelf Benthic Package 3D Current Meter (CE02SHBP-LJ01D-07-VEL3DC108)",
    "Axial Seamount Base Spectrophotometer (AC-S) (RS03AXBS-LJ03A-11-OPTAAC303)",
    "Oregon Offshore Benthic Package Broadband Hydrophone (CE04OSBP-LJ01C-11-HYDBBA105)",
    "ASHES Hydrothermal Field Thermistor Array (RS03ASHS-MJ03B-07-TMPSFA301)",
    "Axial Seamount Central Caldera Tiltmeter/Accelerometer Station AXCC2 (EARTHSCOPE-OO-AXCC2)"]) {
    assert.deepEqual(taskRecipeIds(`Give me Python code to download ${name} data from 2025-03-01 00:00 to 2025-03-02 00:00 UTC`, TASKS), [], name);
  }
  assert.deepEqual(taskRecipeIds("Plot the ASHES thermistor array temperatures for a week", TASKS), ["task_tmpsf_vent_temperature"]);
  assert.deepEqual(taskRecipeIds("Write a script to plot the waveform of an Axial earthquake at AXCC1", TASKS), wave);
  assert.deepEqual(taskRecipeIds("how do I remove the instrument response from a seismometer and bandpass it?", TASKS), wave);
  assert.deepEqual(taskRecipeIds("Plot yesterday's biggest earthquake at AXEC2", TASKS), wave);
  assert.deepEqual(taskRecipeIds("python code for the seismogram of the 2015 eruption's largest quake at AXCC1", TASKS), wave);
  assert.deepEqual(taskRecipeIds("What does the waveform of an Axial earthquake look like?", TASKS), []);   // no request for code
  assert.deepEqual(taskRecipeIds("Write a script to download CTD temperature at Axial Base", TASKS), []);   // no task of it
  assert.deepEqual(taskRecipeIds("a script for AXBA1 waveforms", TASKS), []);   // getting the data: its download recipe
  const psd = ["task_seismic_noise_psd"];
  assert.deepEqual(taskRecipeIds("Write code to compute the PPSD of AXCC1 for a week", TASKS), psd);
  assert.deepEqual(taskRecipeIds("plot the noise at AXCC1", TASKS), psd);   // plot is any task's; noise is this one's
  assert.deepEqual(taskRecipeIds("How do I make a power spectral density of the HYSB1 seismometer compared with Peterson's noise models?", TASKS), psd);
  const sta = ["task_sta_lta_detection"];
  assert.deepEqual(taskRecipeIds("Write a script to detect earthquakes at Axial yesterday with STA/LTA", TASKS), sta);
  assert.deepEqual(taskRecipeIds("Write code to count Axial earthquakes on 15 October 2025", TASKS), sta);   // code, not the live count
  assert.deepEqual(taskRecipeIds("How many earthquakes were there at Axial yesterday?", TASKS), []);   // the live count
  const hyd = ["task_hydrophone_spectrogram"];
  assert.deepEqual(taskRecipeIds("Write code for a spectrogram of the Axial Base broadband hydrophone", TASKS), hyd);
  assert.deepEqual(taskRecipeIds("How do I plot fin whale calls on the AXCC1 hydrophone?", TASKS), hyd);
  assert.deepEqual(taskRecipeIds("Python code for the noise PSD of the AXCC1 hydrophone", TASKS), hyd);   // the hydrophone's
  assert.deepEqual(taskRecipeIds("Python code for the noise PSD of AXCC1", TASKS), psd);                  // the seismometer's
  const up = ["task_axial_uplift"];
  assert.deepEqual(taskRecipeIds("Write code to plot Axial Seamount's inflation over the last year", TASKS), up);
  assert.deepEqual(taskRecipeIds("How do I compute the uplift rate from the BOTPT bottom pressure at the caldera center?", TASKS), up);
  assert.deepEqual(taskRecipeIds("python script for the differential uplift between MJ03F and MJ03E", TASKS), up);
  assert.deepEqual(taskRecipeIds("Write code for a T-S diagram from the Slope Base shallow profiler", TASKS), ["task_profiler_ctd_section"]);
  assert.deepEqual(taskRecipeIds("How do I plot a depth-time section of oxygen from the Axial Base shallow profiler?", TASKS), ["task_profiler_ctd_section"]);
  assert.deepEqual(taskRecipeIds("Write a script for daily mean temperature at the ASHES CTD without QARTOD failed data", TASKS), ["task_qc_time_series"]);
  assert.deepEqual(taskRecipeIds("How do I plot the current speed and direction from the Axial Base ADCP?", TASKS), ["task_adcp_currents"]);
  assert.deepEqual(taskRecipeIds("Plot yesterday's biggest earthquake at AXEC2", TASKS), wave);
  const avail = ["task_earthscope_availability"], cover = ["task_erddap_coverage"];
  assert.deepEqual(taskRecipeIds("Write code to check which Axial seismometers had data in 2023 and their gaps", TASKS), avail);
  assert.deepEqual(taskRecipeIds("python script for the daily availability of the AXCC1 hydrophone (HDH) last month", TASKS), avail);
  assert.deepEqual(taskRecipeIds("How do I find outages at the Hydrate Ridge stations HYS11-HYS14?", TASKS), avail);
  assert.deepEqual(taskRecipeIds("Write code to find when the caldera BOTPT pressure has data on ERDDAP", TASKS), cover);
  assert.deepEqual(taskRecipeIds("how do I check which days the Axial Base CTD oxygen is missing?", TASKS), cover);
  assert.deepEqual(taskRecipeIds("script for the data coverage of RS03CCAL-MJ03F-05-BOTPTA301", TASKS), cover);
  assert.deepEqual(taskRecipeIds("Write code to plot the waveform of the 2015 eruption's largest quake at AXCC1", TASKS), wave);   // not availability
  assert.deepEqual(taskRecipeIds("Write a script for daily mean temperature at the ASHES CTD without QARTOD failed data", TASKS), ["task_qc_time_series"]);
  assert.deepEqual(taskRecipeIds("data availability of AXEC2's seismometer", TASKS, { code: true }), avail);
  const tide = ["task_botpt_detide"];
  assert.deepEqual(taskRecipeIds("Write code to detide the caldera center BOTPT bottom pressure", TASKS), tide);
  assert.deepEqual(taskRecipeIds("How do I remove the tides from the MJ03D pressure with UTide?", TASKS), tide);
  assert.deepEqual(taskRecipeIds("python script for hourly seafloor depth at ASHES without tides", TASKS), tide);
  assert.deepEqual(taskRecipeIds("Write code to plot Axial Seamount's inflation over the last year", TASKS), up);   // still the uplift's
  assert.deepEqual(taskRecipeIds("How do I compute the uplift rate from the BOTPT bottom pressure at the caldera center?", TASKS), up);
  const meta = ["task_station_response"];
  assert.deepEqual(taskRecipeIds("Write code to list the channel epochs and sensitivities of the OO short-period stations", TASKS), meta);
  assert.deepEqual(taskRecipeIds("python script to get AXEC1's orientation and azimuths from StationXML", TASKS), meta);
  assert.deepEqual(taskRecipeIds("How do I convert HYS13 counts to physical units with its sensitivity?", TASKS), meta);
  assert.deepEqual(taskRecipeIds("how do I remove the instrument response from a seismometer and bandpass it?", TASKS), wave);   // still the waveform's
  const pack = ["task_event_waveform_package"];
  assert.deepEqual(taskRecipeIds("Write code for a record section of the Kamchatka M8.8 at the OO broadbands", TASKS), pack);
  assert.deepEqual(taskRecipeIds("python script to save SAC files of every M2+ Axial earthquake last week at AXCC1 and AXEC2", TASKS), pack);
  assert.deepEqual(taskRecipeIds("How do I cut teleseismic P windows rotated to radial and transverse at HYSB1?", TASKS), pack);
  assert.deepEqual(taskRecipeIds("Write code to save the waveforms of M4.5 or larger earthquakes within 500 km of Axial in September 2026 at AXCC1 and AXAS1, response removed, as MiniSEED", TASKS), pack);   // not one waveform's
  assert.deepEqual(taskRecipeIds("Write code to plot the waveform at AXCC1 from 2026-10-20 03:10 to 03:14 UTC with the instrument response removed and a 4-30 Hz bandpass", TASKS), wave);
  assert.deepEqual(taskRecipeIds("Write a script to detect Axial earthquakes with STA/LTA and compare with the catalog", TASKS), sta);   // detection's
  assert.deepEqual(taskRecipeIds("Plot the waveform of the 2015 eruption's largest earthquake at AXCC1", TASKS), wave);   // one event: the waveform's
  const das = ["task_das_strain"];
  assert.deepEqual(taskRecipeIds("How do I open one of the 2021 OptaSense minute files from the South cable and convert the raw phase to strain?", TASKS), das);
  assert.deepEqual(taskRecipeIds("Write code to turn a minute of the May 2024 OptoDAS strain rate into strain and plot it", TASKS), das);
  assert.deepEqual(taskRecipeIds("python script to plot fin whale calls on the RCA south cable DAS in November 2021", TASKS), das);   // not the hydrophone's
  assert.deepEqual(taskRecipeIds("das25 OptoDAS header: dataScale, sensitivities, true dx and gauge length", TASKS, { code: true }), das);
  const tilt = ["task_botpt_tilt"];
  assert.deepEqual(taskRecipeIds("Write code to get hourly LILY tilt from the eastern caldera BOTPT with the relevels stitched", TASKS), tilt);
  assert.deepEqual(taskRecipeIds("How do I remove the jumps in the x and y tilt of the Axial caldera BOTPT?", TASKS), tilt);
  assert.deepEqual(taskRecipeIds("python script for the hourly tilt at MJ03D since 2023", TASKS), tilt);   // not the detide's hourly
  assert.deepEqual(taskRecipeIds("Write code to plot Axial Seamount's inflation over the last year", TASKS), up);   // still the uplift's
  const vel = ["task_vel3d_currents"];
  assert.deepEqual(taskRecipeIds("Write code for hourly currents from the MAVS point current meter at International District", TASKS), vel);
  assert.deepEqual(taskRecipeIds("How do I get a QC'd week of Axial Base bottom currents from the VEL3D?", TASKS), vel);
  assert.deepEqual(taskRecipeIds("python script for 15-min mean speed from the Oregon Offshore Vector current meter", TASKS), vel);
  assert.deepEqual(taskRecipeIds("How do I plot the current speed and direction from the Axial Base ADCP?", TASKS), ["task_adcp_currents"]);   // still the ADCP's
  const vent = ["task_tmpsf_vent_temperature"];
  assert.deepEqual(taskRecipeIds("Write code to find which TMPSF thermistors at ASHES are warm and which read ambient", TASKS), vent);
  assert.deepEqual(taskRecipeIds("How do I check whether the diffuse-flow temperatures at ASHES breathe with the tide?", TASKS), vent);
  assert.deepEqual(taskRecipeIds("python code for hourly means of the 24 vent thermistors in March 2019", TASKS), vent);
  assert.deepEqual(taskRecipeIds("python script for hourly seafloor depth at ASHES without tides", TASKS), tide);   // still the detide's
  assert.deepEqual(taskRecipeIds("script for the data coverage of the ASHES TMPSF", TASKS), cover);   // coverage, not the thermistors' task
  // two tasks that match: the one with more of its task words
  const two = [{ chunk_id: "a", about: "seism", task: "\\b(?:plot)\\b" }, { chunk_id: "b", about: "seism", task: "\\b(?:plot|psd|noise)\\b" }];
  assert.deepEqual(taskRecipeIds("plot the noise PSD of a seismometer", two), ["b"]);
});

test("a task recipe's Sources line is one citation each; its header says task recipe; it shares the recipes' room", () => {
  const hit = { chunk_id: "task_x", collection_id: "task_recipes", title: "Task recipe: X",
    text: "How to x (task recipe).\nSources: ObsPy: Trace.remove_response (https://docs.obspy.org/a.html); Waldhauser et al. 2020, Precision Seismic Monitoring (https://doi.org/10.1029/2019jb018796).",
    citations: [{ source_id: "TASK-SOURCE-x", title: "Task recipe: X", url: "https://docs.obspy.org/a.html" }] };
  const cited = withRouteCitations(hit).citations;
  assert.deepEqual(cited.map((c) => c.url), ["https://docs.obspy.org/a.html", "https://doi.org/10.1029/2019jb018796"]);
  assert.equal(cited[0].title, "Task recipe: X");
  assert.equal(cited[1].title, "Waldhauser et al. 2020, Precision Seismic Monitoring");
  // only a task recipe's Sources line counts
  assert.equal(withRouteCitations({ ...hit, collection_id: "websites" }).citations.length, 1);
  const numbers = new Map(cited.map((c, i) => [sourceKey(c.source_id, c.url), i + 1]));
  assert.match(evidencePackage([withRouteCitations(hit)], numbers), /^Task recipe: X \(task recipe\) \| sources: \[1\] \[2\]/);
});

test("a task recipe in the evidence: the settings that change and no more, nothing invented", () => {
  const evidence = "Task recipe: Plot X (task recipe) | sources: [1]\n...\n\nHow to download AXCC1 data (download recipe) | sources: [2]\n...";
  const prompt = answerPrompt({ question: "write code to plot an earthquake at AXCC1", evidence, sources: [], mode: "compact", access: true });
  assert.match(prompt, /only the settings lines that change, not the rest of the script/);
  assert.match(prompt, /never put a password, username or token/);
  assert.doesNotMatch(prompt, /change only its START and END/);   // not the download recipe's answer
  assert.match(prompt, /under 250/);
  assert.match(answerPrompt({ question: "q", evidence, sources: [], mode: "compact", access: true, today: "2026-11-02" }), /Today is 2026-11-02 \(UTC\): a time such as yesterday/);
  assert.doesNotMatch(prompt, /If a requested dataset is missing|say in one short closing section what is missing/);   // no missing-evidence note
});

test("code mode (the chat's Code toggle): any question about a task gets its recipe; none matching lists the tasks", async () => {
  const TASKS = (await import("../src/task_recipes.json", { with: { type: "json" } })).default;
  assert.deepEqual(taskRecipeIds("Axial's noise at AXCC1 last week", TASKS), []);                       // not asked for code
  assert.deepEqual(taskRecipeIds("Axial's noise at AXCC1 last week", TASKS, { code: true }), ["task_seismic_noise_psd"]);
  assert.deepEqual(taskRecipeIds("fin whale calls on the AXEC2 hydrophone", TASKS, { code: true }), ["task_hydrophone_spectrogram"]);
  assert.deepEqual(taskRecipeIds("What is Axial Seamount?", TASKS, { code: true }), []);
  const answer = codeModeAnswer(TASKS);
  assert.match(answer, /none matches this question/);
  assert.equal(answer.split("\n").filter((line) => line.startsWith("- ")).length, TASKS.length);
  assert.ok(TASKS.every((t) => t.title));
});

test("a task answer's script is the tested script with the model's settings; a broken setting keeps the recipe's", () => {
  const recipe = "Steps.\n```python\nimport x\nSTATION = \"AXCC1\"   # the station\nSTART, END = \"2025-01-01\", \"2025-01-02\"\nVARS = {\n    \"a\": 1,\n}\ne = x.E(server=\"s\", protocol=\"tabledap\", response=\"csv\")\n```\nPitfalls.";
  const answer = "Why.\n\n```python\nimport x\nSTATION = \"AXEC2\"   # the station\nSTART, END = \"2025-03-01, \"2025-03-02\"\nVARS = {\n    \"a\": 1,\n    \"b\": 2,\n}\nNEW = 3\ne = x.E(server=\"s\", protocol=\"tabledap, response=\"csv\")\n```\n- A pitfall [1].";
  const out = withTestedScript(answer, recipe);
  assert.match(out, /STATION = "AXEC2"/);                                   // the model's setting
  assert.match(out, /START, END = "2025-01-01", "2025-01-02"/);            // its broken one: the recipe's
  assert.match(out, /VARS = \{\n {4}"a": 1,\n {4}"b": 2,\n\}/);           // a setting over several lines
  assert.match(out, /protocol="tabledap", response="csv"/);                // every other line is the recipe's
  assert.doesNotMatch(out, /NEW = 3/);
  assert.match(out, /^Why\./);
  assert.match(out, /- A pitfall \[1\]\.$/);
  assert.match(withTestedScript("No script.", recipe), /^No script\.\n\n```python\n[\s\S]*STATION = "AXCC1"/);   // nothing to change
  assert.match(withTestedScript('Why.\n\n```python\nVARS = {\n    "a": 9,\nSTATION = "AXEC2"\n```', recipe), /STATION = "AXEC2"[\s\S]*VARS = \{\n {4}"a": 1,\n\}/);   // a bracket left open
  // Cut off at the token limit inside the script: the whole script, with the settings written before the last line.
  const cut = withTestedScript("Why.\n\n```python\nimport x\nSTATION = \"AXEC2\"   # the station\nSTART, END = \"2025-03-01\", \"2025-03", recipe);
  assert.match(cut, /STATION = "AXEC2"/);
  assert.match(cut, /START, END = "2025-01-01", "2025-01-02"/);
  assert.match(cut, /response="csv"\)\n```$/);
});

test("the span a question asks for ends after its last day, month or year, and is written as the recipe's own settings", () => {
  const span = (q) => askedSpan(q, "2026-12-25")?.map((t) => t.toISOString().slice(0, 16).replace("T00:00", "")).join(" ") ?? null;
  assert.equal(span("Axial's uplift from March to October 2026"), "2026-03-01 2026-11-01");
  assert.equal(span("the CTD for 10-14 August 2026"), "2026-08-10 2026-08-15");
  assert.equal(span("April and May 2024"), "2024-04-01 2024-06-01");
  assert.equal(span("offsets from September to December 2024"), "2024-09-01 2025-01-01");
  assert.equal(span("November to February 2026"), "2025-11-01 2026-03-01");
  assert.equal(span("the climatology, 2015 to 2026"), "2015-01-01 2027-01-01");
  assert.equal(span("earthquakes from 2025"), "2025-01-01 2026-01-01");
  assert.equal(span("RSAM over 3 days from 15 September 2026, one map every 6 hours"), "2026-09-15 2026-09-18");
  assert.equal(span("on 5 October 2026 from 02:00 to 04:00 UTC"), "2026-10-05T02:00 2026-10-05T04:00");
  assert.equal(span("for 30 minutes from 2026-11-01 06:00 UTC"), "2026-11-01T06:00 2026-11-01T06:30");
  assert.equal(span("the first 2 weeks of August 2026"), "2026-08-01 2026-08-15");
  assert.equal(span("since May 2024"), "2024-05-01 2026-12-26");
  // No span, one clock time, another zone's time, part of a month, or spans to compare: left to the model.
  for (const q of ["the 2015 eruption", "the M5.6 of 1 August 2026 at 12:31:05", "5 October 2026 from 7:00 to 9:00 pm Pacific", "early March 2025",
    "March 2024 compared with March 2025", "before June 2024", "30 February 2026", "last week"]) assert.equal(span(q), null, q);
  const set = (script, q) => spanSettings(script, askedSpan(q, "2026-12-25")), month = "for August 2026";
  assert.deepEqual(set('START, END = "2025-01-01T00:00:00Z", "2025-02-01T00:00:00Z"   # the span', month), ['START, END = "2026-08-01T00:00:00Z", "2026-09-01T00:00:00Z"']);
  assert.deepEqual(set('START, END = "2014-08-01", None   # days', month), ['START, END = "2026-08-01", "2026-09-01"']);
  assert.deepEqual(set("START, END = datetime(2023, 9, 13), datetime(2023, 9, 16)", month), ["START, END = datetime(2026, 8, 1, 0, 0), datetime(2026, 9, 1, 0, 0)"]);
  assert.deepEqual(set('START = UTCDateTime("2026-08-22")\nDAYS = 4', month), ['START = UTCDateTime("2026-08-01")', "DAYS = 31"]);
  assert.deepEqual(set('ORIGIN = UTCDateTime("2025-10-15T04:43:15.86")\nBEFORE, AFTER = 5, 25', "2026-10-20 03:10 to 03:14 UTC"),
    ['ORIGIN = UTCDateTime("2026-10-20T03:10:00")', "BEFORE, AFTER = 0, 240"]);
  assert.deepEqual(set('CLIMATOLOGY = 2015, 2024\nSTART, END = "2014-10-01", "2026-11-01"', month), []);
});

test("a constant the recipe's To change line does not name keeps the recipe's value", () => {
  const recipe = "To change: START for the span.\n\n```python\nSTART = 1\nVISITS = {\n    2014: 3,\n}\n```";
  const out = withTestedScript("```python\nSTART = 2\nVISITS = [2016]\n```", recipe);
  assert.match(out, /START = 2\nVISITS = \{\n {4}2014: 3,\n\}/);
});

test("when the high-rate seismic data stop reaching EarthScope, the count says so and since when", async (t) => {
  const { default: worker } = await import("../src/index.js");
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-15T22:45:00Z") });
  const cutoff = Date.parse("2026-11-14T08:00:00Z");
  const probes = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = new URL(String(url));
    if (u.host === "axial.ocean.washington.edu" && u.pathname === "/") {
      return new Response("Catalog last updated at 12-Nov-2026 02:04:37 UTC with locations up to 12-Nov-2026 01:00:00 UTC");
    }
    if (u.host === "service.earthscope.org") {
      const cha = u.searchParams.get("cha"), start = Date.parse(`${u.searchParams.get("starttime")}Z`);
      probes.push(cha);
      const has = cha === "LHZ" || (u.searchParams.get("sta") === "AXCC1" && start < cutoff);   // AXAS1 is withheld too
      return has ? new Response(new Uint8Array(512)) : new Response(null, { status: 204 });
    }
    return new Response("", { status: 404 });
  });
  const res = await worker.fetch(new Request("https://w.example/v1/answer", {
    method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" },
    body: JSON.stringify({ query: "How many earthquakes at Axial today?", tz: "America/Los_Angeles" }),
  }), {});
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.match(data.answer, /^Axial earthquakes for Sunday, November 15 cannot be counted from public data yet\. The seismometers are recording/);
  assert.match(data.answer, /since about 2026-11-14 08:00 UTC their high-sample-rate data .* have not reached it/);
  assert.match(data.answer, /has located earthquakes only up to 2026-11-12 01:00 UTC, having stopped updating before the high-rate data stopped reaching EarthScope\./);
  assert.match(data.answer, /efforts are made to backfill .* so the count should appear then\.$/);
  assert.deepEqual(data.answer_citations.map((c) => c.id), ["axial-live-catalog", "earthscope-oo-dataselect"]);
  assert.ok(probes.length <= 27, `${probes.length} EarthScope requests`);
});

test("a day the catalog has not reached, with the seismic data flowing, keeps the catalog's own explanation", async (t) => {
  const { default: worker } = await import("../src/index.js");
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-15T22:45:00Z") });
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = new URL(String(url));
    if (u.host === "axial.ocean.washington.edu" && u.pathname === "/") return new Response("with locations up to 12-Nov-2026 01:00:00 UTC");
    if (u.host === "service.earthscope.org") return new Response(new Uint8Array(512));
    return new Response("", { status: 404 });
  });
  const data = await (await worker.fetch(new Request("https://w.example/v1/answer", {
    method: "POST", headers: { origin: "https://coszo.org", "content-type": "application/json" },
    body: JSON.stringify({ query: "How many earthquakes at Axial on 2026-11-14?" }),
  }), {})).json();
  assert.match(data.answer, /^The live Axial catalog cannot count .* yet: its earthquake locations reach only 2026-11-12 01:00 UTC/);
  assert.doesNotMatch(data.answer, /EarthScope/);
});

test("general pages on getting OOI data give way to a recipe with no OOI route", () => {
  const m2m = { chunk_id: "A", collection_id: "arcada", title: "Accessing OOI M2M API data (Python)", text: "How to download OOI Regional Cabled Array data via the M2M REST API." };
  const coszo = { chunk_id: "B", collection_id: "websites", title: "Data · COSZO", text: "Each data product is served as a continuous real-time stream and as archived records, accessible through the OOI data portal." };
  const botpt = { chunk_id: "C", collection_id: "websites", title: "OOI Bottom Pressure Preliminary Data Now Available Online", text: "bottom pressure sensor data from the OOI BOTPT instruments" };
  const science = { chunk_id: "D", collection_id: "websites", title: "Axial inflation", text: "OOI pressure records show Axial Seamount inflating." };
  const paper = { chunk_id: "E", collection_id: "literature", title: "Cook et al. 2023", text: "Data are available through the OOI data portal." };
  const hits = [m2m, coszo, botpt, science, paper];
  const ucsd = { chunk_id: "recipe_COSZO-BPR-O1", collection_id: "data_recipes", text: "Easiest: UC San Diego Library ... https://library.ucsd.edu/dc/object/bb6529640g" };
  assert.deepEqual(withoutOffRouteAccess(hits, [ucsd]).map((hit) => hit.chunk_id), ["D", "E"]);
  // An OOI instrument's recipe, a type overview or no recipe leaves them.
  const ctd = { chunk_id: "recipe_RS03AXBS-LJ03A-12-CTDPFB301", collection_id: "data_recipes", text: "https://erddap.dataexplorer.oceanobservatories.org/erddap/" };
  assert.equal(withoutOffRouteAccess(hits, [ucsd, ctd]).length, 5);
  assert.equal(withoutOffRouteAccess(hits, [{ ...ucsd, chunk_id: "recipe_type_bottom_pressure_recorder" }]).length, 5);
  assert.equal(withoutOffRouteAccess(hits, [{ chunk_id: "S", collection_id: "websites", title: "Slope Base" }]).length, 5);
});

test("a type's records have room of their own: all 29 pressure records reach the evidence", () => {
  const records = Array.from({ length: 29 }, (_, i) => ({ chunk_id: `R${i}`, collection_id: "instruments", title: `Pressure record ${i}`,
    text: "x".repeat(530), inventory: true }));
  const page = { chunk_id: "P", collection_id: "websites", title: "A page", text: "q".repeat(9_000) };
  const evidence = evidencePackage([...records, page], new Map());
  assert.ok(evidence.includes("Pressure record 28 (instrument inventory)\n"));
  assert.ok(evidence.length <= 26_100);
  // the main evidence keeps the rest of the prompt
  assert.equal((evidence.match(/q/g) || []).length, 6_000 - "A page (website)\n".length);
  // without them, a page has the main room it had
  assert.equal((evidencePackage([page], new Map()).match(/q/g) || []).length, 9_000);
});

test("a list of the Cascadia margin's instruments leaves out Axial Seamount's", () => {
  assert.equal(typeInventory("what bottom pressure gauges are present in the cascadia region?").margin, true);
  assert.equal(typeInventory("list all the pressure sensors on the Cascadia margin").margin, true);
  assert.equal(typeInventory("which pressure gauges are on the RCA?").margin, false);
  const record = (title, location) => ({ title, text: `Instrument: ${title}\nLocation: ${location}\nStatus: x` });
  assert.ok(isAxialRecord(record("International District Hydrothermal Field 2 Seafloor Pressure", "Axial Seamount International District")));
  assert.ok(isAxialRecord(record("ASHES Hydrothermal Field Seafloor Pressure", "ASHES Hydrothermal Field, Axial Seamount")));
  assert.ok(isAxialRecord(record("Axial Self-Calibrating Pressure Recorder unit 001 (2013-2015 short mooring)", "summit caldera")));
  assert.ok(!isAxialRecord(record("Southern Hydrate Ridge Flank Seafloor Pressure (Tidal Pressure Gauge)", "Southern Hydrate Ridge")));
  assert.ok(!isAxialRecord(record("Bottom pressure recorder O1", "O1")));
  assert.ok(!isAxialRecord(record("Oregon Mid Slope cabled Self-Calibrating Pressure Recorder (SCPR)", "Oregon Mid Slope")));
});

test("a list of COSZO's instruments keeps the records COSZO names among their projects", () => {
  assert.equal(typeInventory("what bottom pressure gauges are part of coszo?").coszo, true);
  assert.equal(typeInventory("which pressure gauges are on the RCA?").coszo, false);
  const record = (title, projects) => ({ title, text: `Instrument: ${title}\nProjects: ${projects}\nLocation: x` });
  assert.ok(isCoszoRecord(record("Oregon Slope Base Seafloor Pressure Sensor (Tidal Pressure Gauge)", "Regional Cabled Array, COSZO")));
  assert.ok(isCoszoRecord(record("Bottom pressure recorder O1", "COSZO")));
  assert.ok(!isCoszoRecord(record("Axial Seamount Base Seafloor Pressure Sensor (Tidal Pressure Gauge)", "Regional Cabled Array")));
  assert.ok(!isCoszoRecord({ title: "Data · COSZO", text: "COSZO data" }));
});

test("a Cascadia margin question leaves out Axial's records, and Axial's lines of a type summary", () => {
  assert.ok(isMarginQuestion("where are the vel3d sensors at cascadia slope"));
  assert.ok(!isMarginQuestion("is Axial part of the Cascadia margin?"));
  assert.ok(!isMarginQuestion("where are the VEL3D sensors?"));
  assert.ok(typeInventory("where are the vel3d sensors at cascadia slope").record.test("Oregon Mid Slope three-dimensional current meter"));
  assert.ok(!typeInventory("where are the vel3d sensors at cascadia slope").record.test("Oregon Offshore Benthic Package ADCP (75 kHz)"));
  assert.equal(typeInventory("which current meters are on the RCA?").search, "ADCP current instrument");
  assert.ok(offMargin({ collection_id: "ooi_asset_management", title: "Axial Seamount Base Seafloor 3D Current Meter (RS03AXBS-MJ03A-12-VEL3DB301)", text: "" }));
  assert.ok(!offMargin({ collection_id: "literature", title: "Axial Seamount inflation", text: "" }));
  const summary = { chunk_id: "ooi_assets_type_3_D_Single_Point_Velocity_Meter", collection_id: "ooi_asset_management", title: "Every RCA 3-D Single Point Velocity Meter instrument",
    text: "Every RCA 3-D Single Point Velocity Meter instrument\nThe RCA has 3 cabled 3-D Single Point Velocity Meter instruments in OOI asset-management. By make and model: Nobska MAVS-4: RS01SLBS-MJ01A-12-VEL3DB101, RS03AXBS-MJ03A-12-VEL3DB301; Nortek VECTOR: CE02SHBP-LJ01D-07-VEL3DC108.\n- CE02SHBP-LJ01D-07-VEL3DC108 (Oregon Shelf Benthic Package 3D Current Meter), Nortek VECTOR: deployed now.\n- RS01SLBS-MJ01A-12-VEL3DB101 (Oregon Slope Base Seafloor 3D Current Meter), Nobska MAVS-4: deployed now.\n- RS03AXBS-MJ03A-12-VEL3DB301 (Axial Seamount Base Seafloor 3D Current Meter), Nobska MAVS-4: deployed now." };
  const text = marginAssets(summary).text;
  assert.ok(!/RS03|Axial Seamount Base/.test(text));
  assert.match(text, /The RCA has 2 cabled 3-D Single Point Velocity Meter instruments on the Cascadia margin/);
  assert.match(text, /- RS01SLBS-MJ01A-12-VEL3DB101/);
});

test("a type list is marked in the evidence and listed whole, the planned ones as planned", () => {
  const record = { chunk_id: "R", collection_id: "instruments", title: "Oregon Mid Slope three-dimensional current meter", text: "Planned: a COSZO sensor not yet operating.", inventory: true };
  const evidence = evidencePackage([record], new Map());
  assert.match(evidence, /^Oregon Mid Slope three-dimensional current meter \(instrument inventory\)/);
  const margin = answerPrompt({ question: "where are the vel3d sensors at cascadia slope", evidence, sources: [], mode: "research" });
  assert.match(margin, /List every one of them/);
  assert.match(margin, /the Oregon Shelf, Outer Shelf, Offshore, Mid Slope, Slope Base and Southern Hydrate Ridge sites/);
  const network = answerPrompt({ question: "which 3D current meters are in the network?", evidence, sources: [], mode: "research" });
  assert.match(network, /List every one of them/);
  assert.doesNotMatch(network, /Cascadia margin/);
  assert.doesNotMatch(answerPrompt({ question: "where are the vel3d sensors at cascadia slope", evidence: "A page\nx", sources: [], mode: "research" }), /List every one of them/);
});

test("a passage found by a range of station codes says which code it names", async () => {
  const { withRangeNote } = await import("../src/helpers.js");
  const hit = { text: "four located at the ridge summit at a water depth of ∼800 m (HYS11‐14) and one at the slope base (HYSB1)." };
  assert.match(withRangeNote(hit, ["HYS14"]).text, /^\(This passage names HYS14 within the range "HYS11‐14"\.\)\n/);
  assert.equal(withRangeNote(hit, ["HYSB1"]), hit);                   // named as it is
  assert.equal(withRangeNote(hit, ["HYS15"]), hit);                   // outside the range
  assert.equal(withRangeNote({ text: "AXEC1–AXEC3 recorded it" }, ["AXEC2"]).text.split("\n")[0], '(This passage names AXEC2 within the range "AXEC1–AXEC3".)');
});

test("every instrument at a place or on a node, from the designators", async () => {
  const { placeDesignators } = await import("../src/helpers.js");
  const ids = { "RS03AXBS-LJ03A-09-HYDBBA302": "a", "RS03AXPS-PC03A-4A-CTDPFA303": "b", "RS03CCAL-MJ03F-05-BOTPTA301": "c",
    "RS01SLBS-LJ01A-05-HPIESA101": "d", "CE04OSPS-PC01B-05-ZPLSCB102": "e", "AXCC1": "f" };
  assert.deepEqual(placeDesignators("Which instruments are at Axial Base?", ids).sort(), ["RS03AXBS-LJ03A-09-HYDBBA302", "RS03AXPS-PC03A-4A-CTDPFA303"]);
  assert.equal(placeDesignators("what sensors are deployed at axial", ids).length, 3);
  assert.deepEqual(placeDesignators("Which instruments are connected to PC01B?", ids), ["CE04OSPS-PC01B-05-ZPLSCB102"]);
  assert.deepEqual(placeDesignators("What is the depth of the CTD at Axial Base?", ids), []);
});

test("an asset record asked for by its station code says which station it is", async () => {
  const { stationDesignators, withStationName } = await import("../src/helpers.js");
  const ids = JSON.parse(await readFile(new URL("../src/instrument_ids.json", import.meta.url), "utf8"));
  for (const [station, refdes] of [["AXAS1", "RS03ASHS-MJ03B-06-OBSSPA301"], ["HYS12", "RS01SUM1-LJ01B-07-OBSSPA102"]]) {
    const named = stationDesignators(`What is the serial number of ${station.toLowerCase()}?`, ids);
    assert.equal(named.get(refdes), station, station);
    const hit = withStationName({ chunk_id: `ooi_assets_${refdes}`, text: `${refdes} is the seismometer.` }, named);
    assert.match(hit.text, new RegExp(`^\\(This is the record of station ${station}, OO\\.${station} on EarthScope: ${refdes}\\.\\)\\n${refdes} is`));
    assert.equal(withStationName({ chunk_id: `ooi_assets_calibration_${refdes}`, text: "c" }, named).text.split("\n")[1], "c");
  }
  const other = { chunk_id: "ooi_assets_RS03CCAL-MJ03F-05-BOTPTA301", text: "t" };
  assert.equal(withStationName(other, stationDesignators("serial of AXAS1", ids)), other);   // not the station's record
  assert.equal(stationDesignators("serial of the BOTPT at Central Caldera", ids).size, 0);
});

test("HYS14 timing error: a request for its seismometer data in the window ends with the Chronfix note", () => {
  for (const q of ["Give me code to download HYS14 seismometer data for 1 March 2023", "HYS14 waveforms from 2021 to 2026",
    "download HYS14 data for March 2025", "code for HYS14 HHZ on 2022-09-05", "HYS14 from 1 Jan 2025 to 2 June 2025"]) {
    assert.match(hys14ClockNote(q), /10 August 2022 to 8 May 2025.*Chronfix \(https:\/\/github\.com\/coszo-hub\/chronfix\)/s, q);
  }
  // After the clock was right again (a date's year is not read as the whole year), with no date, or PREST/VEL3D data.
  for (const q of ["download HYS14 data for 1 June 2025", "download HYS14 data for June 1st, 2025", "HYS14 data 2025 Jun 1",
    "HYS14 data from 1 June 2025 to 3 June 2025", "download HYS14 data", "HYS14 PREST pressure data in 2023",
    "HYS14 VEL3D currents in March 2023", "AXCC1 waveforms on 1 March 2023"]) {
    assert.equal(hys14ClockNote(q), "", q);
  }
});

test("HYS14 timing error: a question about it gets the record with its dates", () => {
  for (const q of ["Which seismometer has a timing error?", "Which instruments have a timing problem?",
    "When did HYS14 have a timing error?", "Was the HYS14 clock wrong?"]) assert.ok(asksHys14Clock(q), q);
  for (const q of ["What time is it at Axial?", "download HYS14 data", "How deep is HYS14?"]) assert.ok(!asksHys14Clock(q), q);
  assert.match(hys14ClockRecord().text, /10 August 2022.*8 May 2025.*not the station's PREST/s);
});

test("a question about the PREST gauges' data problems gets their known issues; the BOTPT and plain PREST questions do not", async () => {
  const { asksPrestIssues, prestIssuesRecord } = await import("../src/helpers.js");
  for (const q of ["are there issues in prest data", "Is the tidal pressure data at Slope Base reliable?", "What gaps are in the seafloor pressure gauge records?", "PRESTB102 timestamps problem 2015"])
    assert.ok(asksPrestIssues(q), q);
  for (const q of ["Are there gaps in the BOTPT data?", "What does the PREST measure?", "HYS14 timing error", "pressure gaps at the central caldera"])
    assert.ok(!asksPrestIssues(q), q);
  const r = prestIssuesRecord();
  assert.match(r.text, /19 August 2020 to 12 August 2022/);
  assert.match(r.text, /25\.7 cm/);
  assert.match(r.text, /does not affect the Hydrate Ridge PREST/);
  assert.equal(r.citations[0].url, "https://github.com/coszo-hub/absolute-seafloor-pressure");
});

test("a question about gaps or outages in a sensor's data is a status question; how to fill or handle gaps is not", async () => {
  const { isStatusQuestion } = await import("../src/helpers.js");
  for (const q of ["Are there gaps in the BOTPT data at the central caldera?", "Has the CTD at Slope Base stopped?", "Any outages at Axial?"]) assert.ok(isStatusQuestion(q), q);
  for (const q of ["How do I fill gaps in CTD data?", "How does the script handle gaps?", "What is the PREST?"]) assert.ok(!isStatusQuestion(q), q);
});

test("a cruise named by ID, VISIONS year or a year beside cruise words", async () => {
  const { namedCruises, asksCruiseDocuments, asksCruiseAssets } = await import("../src/helpers.js");
  assert.deepEqual(namedCruises("What did the 2022 VISIONS cruise do at Axial Seamount?"), ["TN407"]);
  assert.deepEqual(namedCruises("problems on AT5029?"), ["AT50-29"]);
  assert.deepEqual(namedCruises("What happened on Visions '17?"), ["RR1713", "RR1714", "RR1715"]);
  assert.deepEqual(namedCruises("How did the 2024 expedition go?"), ["AT50-29"]);
  assert.deepEqual(namedCruises("seismicity at Axial in 2022"), []);   // a year without cruise words
  assert.deepEqual(namedCruises("the 2008 cruise"), []);               // not in the collection
  assert.equal(asksCruiseDocuments("Which cruises have a cruise report?"), true);
  assert.equal(asksCruiseDocuments("What does the TN407 cruise report say?"), false);
  assert.equal(asksCruiseAssets("Which instruments were recovered on the 2022 cruise?"), true);
  assert.equal(asksCruiseAssets("What did the 2022 VISIONS cruise do at Axial?"), false);
});

test("code and task requests about non-geophysical sensors get the fixed answer; questions about them do not", () => {
  assert.equal(NON_GEOPHYSICAL_ANSWER, "We currently do not provide any information related to non geophysical tasks.");
  for (const q of ["give me the code to do oxygen saturation at the Oregon Shelf", "Give me code to plot pH at Slope Base",
    "Write a Python script to download pCO2 data from the Oregon Offshore shallow profiler", "code for nitrate profiles",
    "How do I calculate oxygen saturation from the optode?", "Plot chlorophyll at the Axial shallow profiler for August",
    "can you compute aragonite saturation at the shelf", "make me an echogram from the ZPLSC", "Show me a plot of PAR against depth",
    "write code for RS03AXBS-LJ03A-12-DOSTAD301", "I want to compare pCO2 and pH", "How do I process AC-S data?",
    "matlab code for the spectral irradiance sensor", "write code to plot the fluorometer data", "How can I estimate the euphotic depth?",
    "script to plot DO concentration at Axial Base", "python for O2 at the shelf", "write a function to correct the SUNA nitrate"]) {
    assert.equal(isNonGeophysicalRequest(q), true, q);
  }
  for (const q of ["What dissolved oxygen sensors are at Axial Base?", "Is the Axial Base oxygen sensor working?", "Which instruments measure dissolved oxygen?",
    "Show me the oxygen sensors at Slope Base", "How does the pH sensor work?", "What is the reference code of the oxygen sensor?",
    "What is the code for the Axial Base oxygen sensor?", "How do I download data from the Axial Base dissolved oxygen sensor?",
    "How do we measure oxygen on the seafloor?", "Find the oxygen sensor at Slope Base", "How do I calibrate a pH sensor?",
    "Find papers on hypoxia on the Oregon Shelf", "What are the calibration coefficients of the nitrate sensor?",
    "Write code to remove the tides from the eastern caldera BOTPT pressure", "Write code to download the CTD data at Axial Base",
    "write code to plot the pressure at benchmark O2", "Write code for ADCP backscatter at Slope Base", "How do I estimate seismic attenuation at Axial?",
    "Write code to plot the vent temperature at ASHES", "Write code to read the par file for the seismometer"]) {
    assert.equal(isNonGeophysicalRequest(q), false, q);
  }
  assert.equal(isNonGeophysicalRequest("oxygen at Axial Base in March", { code: true }), true);   // the chat's Code toggle
  assert.equal(isNonGeophysicalRequest("tides at the eastern caldera", { code: true }), false);
});

test("records by the words people use: PAR, irradiance, nitrate, the profiler's current meter, a place's pressure", async () => {
  const directory = JSON.parse(await readFile(new URL("../src/asset_directory.json", import.meta.url)));
  const ids = (q) => assetChunkIds(q, directory);
  assert.deepEqual(ids("What instrument changes has the Oregon Offshore shallow profiler PAR sensor had?"), ["ooi_assets_CE04OSPS-SF01B-3C-PARADA102"]);
  assert.deepEqual(ids("since when is there irradiance at the Slope Base site, and with which serial numbers?"), ["ooi_assets_RS01SBPS-SF01A-3D-SPKIRA101"]);
  assert.deepEqual(ids("since when is there nitrate at the Slope Base site, and with which serial numbers?"), ["ooi_assets_RS01SBPS-SF01A-4A-NUTNRA101"]);
  assert.deepEqual(ids("What changes has the Axial shallow profiler current meter had?"), ["ooi_assets_RS03AXPS-SF03A-4B-VELPTD302"]);
  assert.deepEqual(ids("since when is there pressure at Central Caldera, and with which serial numbers?"), ["ooi_assets_RS03CCAL-MJ03F-05-BOTPTA301"]);
});

test("a station's channels; a calibration record keeps its coefficients only when they are asked for", async () => {
  const { asksStationChannels, calibrationDates } = await import("../src/helpers.js");
  assert.equal(asksStationChannels("What channels are recorded at AXEC1?"), true);
  assert.equal(asksStationChannels("Which channel does the lava flow in?"), false);
  assert.equal(asksStationChannels("Which way does AXEC3's HH1 channel point?"), false);
  const hit = { chunk_id: "ooi_assets_calibration_X", text: "Calibration coefficients of X.\nCalibration 2024-10-29 of serial number 16-50115 (file a/b__20241029.csv), used for deployment 9: CC_a0 = 1.2; CC_a1 = 3." };
  assert.match(calibrationDates(hit, "Which calibration is it using?").text, /used for deployment 9\.$/);
  assert.equal(calibrationDates(hit, "What are its calibration coefficients?"), hit);
});

test("an averaging period is written in the form the script reads", () => {
  const recipe = (own) => `To change: AVERAGE.\n\`\`\`python\nAVERAGE = "${own}"   # the period\n\`\`\``;
  const run = (own, written) => /AVERAGE = "([^"]*)"/.exec(withTestedScript("```python\nAVERAGE = \"" + written + "\"\n```", recipe(own)))[1];
  assert.equal(run("1h", "1hour"), "1h");
  assert.equal(run("1h", "3 hours"), "3h");
  assert.equal(run("1h", "1 day"), "1D");
  assert.equal(run("1day", "1 day"), "1day");
  assert.equal(run("1D", "7D"), "7D");
});

test("the model checks the keywords' recipe, and chooses between the two when they differ", async () => {
  const tasks = [["task_tide", "Remove the tide"], ["task_tide_gauge", "Compare two gauges"], ["task_noise", "Plot noise"]].map(([chunk_id, title]) => ({ chunk_id, title }));
  const asked = [], run = (keyed, ...answers) => chosenTask("Compare the gauges", tasks, keyed, async (prompt) => { asked.push(prompt); return answers.shift(); });
  assert.equal(await run("task_tide", "tide_gauge", "tide_gauge"), "task_tide_gauge");
  assert.doesNotMatch(asked[1], /Plot noise/);   // the second time only the two are offered
  assert.equal(await run("task_tide", "tide_gauge", "tide"), "task_tide");
  assert.equal(await run("task_tide", "none"), "task_tide");
  assert.equal(await run(null, "noise"), "task_noise");
  assert.equal(await run(null, "none"), null);
  assert.equal(await chosenTask("Download the gauge's data", tasks, null, async () => "tide"), null);
});

test("the site's latitude follows the dataset, and a year before 'earthquakes' is a span", () => {
  const recipe = "```python\nDATASET = \"ooi-rs01sbps-sf01a-2a-ctdpfa102\"\nLAT, LON = 44.53, -125.39   # the site\n```\nTo change: DATASET, LAT and LON.";
  const out = withTestedScript("```python\nDATASET = \"ooi-rs03axps-sf03a-2a-ctdpfa302\"\n```", recipe);
  assert.match(out, /LAT, LON = 45\.83, -129\.75   # the site/);
  const days = (q) => askedSpan(q, "2026-12-25")?.map((t) => t.toISOString().slice(0, 10));
  assert.deepEqual(days("which way HYSB1 points using 2023 earthquakes"), ["2023-01-01", "2024-01-01"]);
  assert.equal(askedSpan("strain from the DAS 2024 data", "2026-12-25"), null);
});

test("a quoted line above a setting is no setting; minutes of each hour are no span", () => {
  const recipe = "To change: FMIN, MINUTES.\n```python\nFMIN = 5   # Hz\nMINUTES = 1\nprint(FMIN)\n```";
  const out = withTestedScript("```python\n# asked: from 1 kHz, MINUTES = 9\nFMIN = 1000\n```", recipe);
  assert.match(out, /FMIN = 1000/);
  assert.match(out, /MINUTES = 1\nprint\(FMIN\)/);
  const span = askedSpan("sound levels on 8 October 2026, using two minutes of each hour", "2026-12-25").map((t) => t.toISOString().slice(0, 10));
  assert.deepEqual(span, ["2026-10-08", "2026-10-09"]);
});

test("beside a task recipe the download recipe's script is left out, and the instrument and band asked are named", () => {
  const task = { chunk_id: "task_x", title: "Task", collection_id: "task_recipes", text: "Steps.\n```python\nFMIN, FMAX = 5, 50\nprint(FMIN)\n```\nTo change: FMIN, FMAX." };
  const download = { chunk_id: "recipe_y", title: "Download", collection_id: "data_recipes", text: "Dataset ooi-y.\n```python\nSTART = 1\n```\n" };
  const shown = (hits) => JSON.stringify(evidencePackage(hits, new Map()));
  assert.match(shown([task, download]), /Dataset ooi-y/);
  assert.doesNotMatch(shown([task, download]), /START = 1/);
  assert.match(shown([download]), /START = 1/);
  const prompt = answerPrompt({ question: "Levels from 1 to 30 kHz", mode: "compact", sources: [], instruments: [{ name: "X CTD", refdes: "RS01-AB" }], evidence: "X (task recipe) | sources: [1]\nFMIN, FMAX = 5, 6\n" });
  assert.match(prompt, /1000 to 30000 Hz/);
  assert.match(prompt, /X CTD, RS01-AB/);
});

test("a task's settings are taken from a form: only those the question has words for, in the script's form, with the Worker's span", async () => {
  const { settingsFormPrompt, filledSettings, withFilledSettings } = await import("../src/helpers.js");
  const recipeText = "To change: EVENT, QUERY, REGION, STATIONS, CHANNEL, T_SPEED.\n```python\nEVENT = None\nQUERY = dict(starttime=\"2026-09-28\", endtime=\"2026-09-29\", minmagnitude=4.5)\nREGION = (45.95, -130.0, 10.0)   # degrees\nSTATIONS = \"AXBA1,HYSB1\"\nCHANNEL = \"HDH\"\nT_SPEED = 1.485\nprint(QUERY)\n```";
  const question = "Code for the T-wave of the M5.6 earthquake of 1 August 2026 within 500 km of 44 N 128 W at the AXAS1 and AXEC2 verticals", today = "2026-12-25";
  const prompt = settingsFormPrompt({ question, evidence: "E", recipeText, today });
  assert.match(prompt, /REGION = \(45\.95, -130\.0, 10\.0\)   # degrees\n/);
  assert.match(prompt, /line[s]?, for EVENT; QUERY; REGION; STATIONS; CHANNEL; T_SPEED\.$/);
  assert.match(prompt, /500 km is 4\.5 degrees/);
  const lines = filledSettings("EVENT | the M5.6 earthquake | {\"time\": \"2026-08-01\", \"latitude\": 39.0}\nQUERY | none | keep\nREGION | within 500 km | (44.0, 128.0, 4.5)\n`STATIONS` | AXAS1 and AXEC2 | [\"AXAS1\", \"AXEC2\"]\nCHANNEL | verticals | ?HZ\nT_SPEED | none | 1.5\nPRINT | x | 1", { question, recipeText, today });
  const script = withTestedScript(withFilledSettings("It finds the wave [1].\n\nSCRIPT\n\n- A caveat [1].", lines), recipeText);
  assert.match(script, /^EVENT = None$/m);
  assert.match(script, /^QUERY = dict\(starttime="2026-08-01", endtime="2026-08-02", minmagnitude=5\.3\)/m);
  assert.match(script, /^REGION = \(44\.0, -128\.0, 4\.5\)   # asked: within 500 km$/m);
  assert.match(script, /^STATIONS = "AXAS1,AXEC2"/m);
  assert.match(script, /^CHANNEL = "\?HZ"/m);
  assert.match(script, /^T_SPEED = 1\.485$/m);
  assert.match(script, /^print\(QUERY\)\n```\n+- A caveat/m);
  assert.doesNotMatch(script, /^SCRIPT/m);
  assert.equal(filledSettings("I cannot fill this in.", { question, recipeText, today }), null);
  assert.match(withFilledSettings("First.\n\n- Then.", ["A = 1"]), /^First\.\n\n```python\nA = 1\n```\n\n- Then\.$/);
});

test("the form's values are read in the script's form: half of a pair, a date, a number in quotes, one band, a bare name", async () => {
  const { filledSettings } = await import("../src/helpers.js"), today = "2026-12-25";
  const recipe = (body) => `To change: ${[...body.matchAll(/^([A-Z_, ]+) =/gm)].map((m) => m[1]).join(", ")}.\n\`\`\`python\n${body}\n\`\`\``;
  const fill = (question, body, form) => filledSettings(form, { question, recipeText: recipe(body), today });
  assert.deepEqual(fill("AXEC3 at 05:41:30 on 12 November 2026, 10 seconds before to 50 after, as acceleration, 5 to 40 Hz",
    'NETWORK, STATION = "OO", "AXCC1"   # the station\nCHANNELS = None   # None: the fastest\nORIGIN = UTCDateTime("2025-10-15T04:43:15.86")   # UTC\nBEFORE, AFTER = 5, 25\nOUTPUT = "VEL"   # (m/s); "DISP" (m) or "ACC" (m/s²)\nFREQMIN, FREQMAX = 4.0, 50.0',
    'NETWORK | the station | "OO"\nSTATION | AXEC3 | AXEC3\nCHANNELS | AXEC3 | None\nORIGIN | 05:41:30 on 12 November 2026 | "2026-11-12T05:41:30"\nBEFORE, AFTER | 10 seconds before to 50 after | (10, 50)\nOUTPUT | acceleration | ACC\nFREQMIN, FREQMAX | 5 to 40 Hz | "5.0", "40.0"'),
  ['NETWORK, STATION = "OO", "AXEC3"   # asked: AXEC3', 'ORIGIN = UTCDateTime("2026-11-12T05:41:30")   # asked: 05:41:30 on 12 November 2026', "BEFORE, AFTER = 10, 50   # asked: 10 seconds before to 50 after", 'OUTPUT = "ACC"   # asked: acceleration', "FREQMIN, FREQMAX = 5.0, 40.0   # asked: 5 to 40 Hz"]);
  const tremor = 'STATIONS = ["AXCC1", "AXEC2"]   # the stations\nBANDS = [(2.0, 8.0), (8.0, 25.0)]   # Hz\nWINDOW = 600   # seconds\nLAT = 44.5\nOUTPUT = "VEL"   # or "DISP"';
  assert.deepEqual(fill("tremor at HYSB1 in the 3-12 Hz band", tremor, "STATIONS | HYSB1 | HYSB1\nBANDS | 3.0 12.0 | 3.0 12.0\nWINDOW | 600 | 300\nLAT | tremor | \"45.8\"\nOUTPUT | tremor | MSEED"),
    ['STATIONS = ["HYSB1"]   # asked: HYSB1', "BANDS = [(3.0, 12.0)]   # asked: 3.0 12.0", "LAT = 45.8   # asked: tremor"]);
  // Rows that give the words but not the names are read in order.
  assert.deepEqual(fill("gaps over 10 seconds at AXCC1", 'STATIONS = "AX*"\nMIN_GAP = 1.0', "AXCC1 | at AXCC1 | [\"AXCC1\"]\n10 | over 10 seconds | 10"),
    ['STATIONS = "AXCC1"   # asked: at AXCC1', "MIN_GAP = 10   # asked: over 10 seconds"]);
  assert.deepEqual(fill("a spectrogram from 1 to 30 kHz", "FMIN, FMAX = 5, 32000", "FMIN, FMAX | 1 to 30 kHz | 1, 30"), ["FMIN, FMAX = 1000, 30000   # asked: 1 to 30 kHz"]);
  // What the Worker knows it puts in itself: the radius in degrees, and which CTD is the profiler's.
  assert.deepEqual(fill("earthquakes within 300 km of Axial", "REGION = None   # None: anywhere", "REGION | 300 km of Axial | (45.95, -130.0, 4.5)"), ["REGION = (45.95, -130.0, 2.7)   # asked: 300 km of Axial"]);
  const pair = 'PROFILER = "ooi-a"\nFIXED = "ooi-b"';
  assert.deepEqual(filledSettings('PROFILER | shallow profiler CTD | "ooi-x"\nFIXED | none | keep', { question: "the shallow profiler CTD against the platform's", recipeText: recipe(pair), today,
    instruments: [{ refdes: "CE04OSPS-PC01B-4A-CTDPFA109" }, { refdes: "CE04OSPS-SF01B-2A-CTDPFA107" }] }),
  ['PROFILER = "ooi-ce04osps-sf01b-2a-ctdpfa107"   # asked: shallow profiler CTD', 'FIXED = "ooi-ce04osps-pc01b-4a-ctdpfa109"']);
  // The span's words set the span only; a number for a setting whose example is None is a number.
  const spec = 'START = datetime.datetime(2025, 10, 15, 3, 18)\nMINUTES = 5\nAVERAGE = None   # seconds; None: 1\nHYDROPHONE = "LJ03A"', half = "a spectrogram at LJ01A for 30 minutes from 2026-11-01 06:00 UTC";
  assert.deepEqual(fill(half, spec, 'AVERAGE | 30 minutes | 1800\nHYDROPHONE | LJ01A | LJ01A'),
    ["START = datetime.datetime(2026, 11, 1, 6, 0)", "MINUTES = 30", 'HYDROPHONE = "LJ01A"   # asked: LJ01A']);
  assert.ok(fill(`${half}, 5-second averages`, spec, 'AVERAGE | 5-second averages | "5"').includes("AVERAGE = 5   # asked: 5-second averages"));
  // Quotes around a whole value come off, and the smallest magnitude is the question's own.
  const psd = 'CHANNEL = None   # None: its fastest vertical; or "BHZ"\nDEPTHS = (40, 180)   # m\nLAT = 45.8', noise = "spectra from the seafloor ADCP, fastest channel";
  assert.deepEqual(fill(noise, psd, 'CHANNEL | fastest channel | "None"\nDEPTHS | the seafloor ADCP | "(100, 400)"\nLAT | seafloor ADCP | "44.37"').map((l) => l.split("   #")[0]), ["DEPTHS = (100, 400)", "LAT = 44.37"]);
  const events = 'QUERY = dict(starttime="2025-07-29", endtime="2025-07-30", minmagnitude=8)   # the catalogue search\nMIN_RATE = 20', ask = (m) => fill(`waveforms of ${m} in September 2026`, events, "QUERY | x | None\nMIN_RATE | x | 20").join();
  for (const m of ["M4.5 or larger earthquakes", "earthquakes of magnitude 4.5 and up", "M4.5+ earthquakes", "earthquakes above M4.5"]) assert.match(ask(m), /2026-09-01.*minmagnitude=4\.5\)/);
  assert.match(ask("the M5.8 earthquake"), /minmagnitude=5\.5\)/);   // one earthquake: a little under its magnitude
  // A station the question names is the script's, though the form gives it alone or not at all.
  const site = 'NETWORK, STATION = "OO", "AXCC1"   # the station\nPPSD_LENGTH = 3600', two = 'STATIONS = ["AXCC1", "AXEC2"]   # the stations\nPPSD_LENGTH = 3600';
  for (const form of ['NETWORK, STATION | the station | "AXEC2"', "PPSD_LENGTH | x | 3600"]) assert.match(fill("noise PSD of the AXEC2 seismometer", site, form).join(), /^NETWORK, STATION = "OO", "AXEC2"/);
  assert.match(fill("tremor at HYS14 and HYSB1", two, "PPSD_LENGTH | x | 3600").join(), /^STATIONS = \["HYS14", "HYSB1"\]/);
  assert.deepEqual(fill("noise PSD at AXCC1", site, "PPSD_LENGTH | x | 3600"), []);
  // Found in the final test: a quote in the question's words lost the line, and with it the earthquake asked for.
  const quake = 'EVENT = None\nQUERY = dict(starttime="2026-09-28T04:00:00", endtime="2026-09-28T05:00:00", minmagnitude=4.5)\nREGION = (45.95, -130.0, 10.0)   # where\nCHANNEL = "HDH"';
  const T = "T-wave of the M5.6 earthquake on 20 July 2026 at the Axial hydrophones";
  const got = fill(T, quake, 'QUERY | starttime="2026-07-20", endtime="2026-07-21" | dict(starttime="2026-07-20", endtime="2026-07-21", minmagnitude=5.6)\nREGION | the M5.6 earthquake on 20 July 2026 at the Axial | (43.9, -128.3, 10.0)').join("\n");
  assert.match(got, /QUERY = dict\(starttime="2026-07-20", endtime="2026-07-21", minmagnitude=5\.3\)/);
  assert.doesNotMatch(got, /REGION|asked: [^\n]*["']/);
  assert.match(fill("earthquakes off Blanco, 20 July 2026", quake, "REGION | off Blanco | (43.9, -128.3, 3.0)").join(), /REGION = \(43\.9/);
  assert.match(fill("waveforms of earthquakes on the Blanco fracture zone at Axial", quake, "REGION | the Blanco fracture zone, or Axial's caldera | (43.9, -128.6, 2.0)").join(), /REGION = \(43\.9/);
  const flow = 'DATASET = "RS01SBPS-PC01A-05-ADCPTD102-streamed-adcp_velocity_beam"   # an ADCP\nDEPTHS = (40, 180)   # m: the bins';
  assert.match(fill("inertial peak in the Slope Base seafloor ADCP currents", flow, 'DATASET | Slope Base seafloor ADCP | "RS01SLBS-LJ01A-10-ADCPTE101-streamed-adcp_velocity_beam"\nDEPTHS | seafloor ADCP | (100, 400)').join("\n"), /DEPTHS = \(0, 3000\)/);
});

test("lengths, halves and quarters in a question's span", () => {
  const span = (q) => askedSpan(q, "2026-12-25")?.map((t) => t.toISOString().slice(0, 10)).join(" ");
  assert.equal(span("10-minute RSAM at AXID1 for the week from 1 November 2026"), "2026-11-01 2026-11-08");
  assert.equal(span("Give me code for 10-minute RSAM at AXAS2 over the week from 8 November 2026"), "2026-11-08 2026-11-15");
  assert.equal(span("seismicity in the second half of 2023"), "2023-07-01 2024-01-01");
  assert.equal(span("the third quarter of 2024"), "2024-07-01 2024-10-01");
  assert.equal(span("the first half of October 2026"), "2026-10-01 2026-10-16");
});
