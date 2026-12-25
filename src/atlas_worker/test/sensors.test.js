import assert from "node:assert/strict";
import { test } from "node:test";
import { leftOut, whereMeasured, whereMeasuredHit, withSummary } from "../src/sensors.js";

const count = (q, live = null) => whereMeasuredHit(whereMeasured(q), live).count;

test("where is X measured: every sensor of the type, narrowed to the place asked", () => {
  assert.equal(count("where are the dissolved oxygen measured"), 14);   // 13 and the MARUM CTD-DO
  assert.equal(count("Which instruments measure dissolved oxygen?"), 14);
  assert.equal(count("Where are the seismometers?"), 21);
  assert.equal(count("Where are the ADCPs?"), 12);
  assert.ok(count("Where is pressure measured?") > count("Where is absolute pressure measured?"));
  assert.equal(count("Where is salinity measured at Slope Base?"), 4);
  const margin = whereMeasuredHit(whereMeasured("Where on the Cascadia margin is temperature measured?"), null).text;
  assert.match(margin, /on the Cascadia margin/);
  assert.doesNotMatch(margin, /Axial/);
});

test("where is X measured: not a value, a time past, papers, data access or one instrument", () => {
  for (const q of ["Where was the highest temperature measured?", "Where can I download oxygen data?", "Which papers measured pressure at Axial?",
    "Where is AXCC1?", "Where beneath Axial's summit caldera is magma recharge focused between eruptions?", "How is pressure measured?", "Where are the sensors?",
    "Where is the serial number of the oxygen sensors recorded?"]) {
    assert.equal(whereMeasured(q), null, q);
  }
});

test("each sensor's status is Nereus's now, and the list's with its day when Nereus is out of reach", () => {
  const asked = whereMeasured("where is dissolved oxygen measured");
  const live = { fetchedAt: "2026-12-25T01:02:00Z", instruments: { "RS03AXBS-LJ03A-12-DOSTAD301": { operational: "FAILED", check: "BAD" },
    "CE02SHBP-LJ01D-06-DOSTAD106": { operational: "OPERATIONAL", check: "BAD" } } };
  const now = whereMeasuredHit(asked, live).text;
  assert.match(now, /live at 2026-12-25 01:02 UTC/);
  assert.match(now, /DOSTAD301\); 2607 m; failed\n/);
  assert.match(now, /DOSTAD106\); 80 m; operational, but no data arriving now/);
  assert.match(now, /DOSTAD101\); 2906 m; operational on \d{4}-/);
  assert.match(whereMeasuredHit(asked, null).text, /could not be reached just now: status is from the list of \d{4}-.*\n[^]*DOSTAD301\); 2607 m; operational\n/);
});

test("sensors an answer leaves out go after it", () => {
  const hit = whereMeasuredHit(whereMeasured("where is tilt measured"), null);
  assert.equal(leftOut(hit.text, hit), "");
  const rest = leftOut(hit.text.replace(/RS03ECAL-MJ03E-06-BOTPTA302/g, ""), hit);
  assert.match(rest, /^\*\*Also on the sensor list\*\*\n- .*BOTPTA302\).*Eastern Caldera$/);
  const seismic = whereMeasuredHit(whereMeasured("Where are the seismometers?"), null);
  const short = seismic.text.replace(/- Oregon (?:Mid Slope|Offshore|Outer Shelf|Shelf) /g, "- ");
  assert.equal(leftOut(short, seismic), "");
  assert.match(leftOut(short.replace("- COBSO broadband seismometer and strong-motion package; 81 m; planned", ""), seismic), /Oregon Shelf COBSO/);
});

test("acoustic ranging transponders are not hydrophones", () => {
  assert.deepEqual(whereMeasured("where are the acoustic ranging transponders at axial seamount").what, ["acoustic ranges"]);
  assert.deepEqual(whereMeasured("Where are the acoustic transponders?").what, ["acoustic ranges"]);
  assert.deepEqual(whereMeasured("Where are the acoustic sensors?").what, ["underwater sound (hydrophones)"]);
});

test("the listed sensors go with the answer, for the map", () => {
  const { rows, count } = whereMeasuredHit(whereMeasured("where are the acoustic ranging transponders at axial seamount"), null);
  assert.equal(count, 4);
  assert.ok(rows.every(({ sensor }) => sensor.name && sensor.id !== undefined));
});

test("the answer opens with the list's own counts, whatever the model wrote", () => {
  const live = { fetchedAt: "2026-12-25T07:26:00Z", instruments: { "RS03CCAL-MJ03F-08-FETCHA301": { operational: "RECOVERED" } } };
  const hit = whereMeasuredHit(whereMeasured("where are the acoustic ranging transponders at axial seamount"), live);
  const says = "There are 4 sensors at Axial Seamount that record acoustic ranges: 3 operational, 1 recovered. Status is from Nereus, checked at 2026-12-25 07:26 UTC; 3 of them are not on Nereus, and that status is from the operator [1].";
  assert.equal(hit.summary, says);
  const list = "Axial Seamount Central Caldera\n- Central Caldera Acoustic Transponders [1]";
  assert.equal(withSummary(`There are 4, 1 of which is live [1].\n\n${list}`, hit), `${says}\n\n${list}`);
  assert.equal(withSummary(`**${list.replace("\n", "**\n")}`, hit), `${says}\n\n**${list.replace("\n", "**\n")}`);
  assert.doesNotMatch(whereMeasuredHit(whereMeasured("where is tilt measured"), live).summary, /operator/);
  assert.match(hit.text, /\(2503\); depth not recorded; operational, data in real time through the Central Caldera dunker and the cable, but not in ERDDAP or Nereus/);
  assert.match(hit.text, /FETCHA301\); 1527 m; recovered[^\n]*, replaced by the Central Caldera dunker, which is not a FETCH/);
});
