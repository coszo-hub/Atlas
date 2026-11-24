import { describe, expect, it } from "vitest";
import { currentState, siteProblem, watchCounts, watchStates } from "./watch.js";

const NOW = Date.parse("2026-11-16T19:00:00Z");
const row = (over = {}) => ({ id: "S", refdes: "RS01SLBS-LJ01A-12-CTDPFB101", state: "ok", since: "2026-11-15", gap: 60, source: "Nereus (data check)", ...over });
const live = (check, delayMin, extra = {}) => ({ instruments: { "RS01SLBS-LJ01A-12-CTDPFB101": { check, delayMin, checkedAt: "2026-11-16T18:30:00Z", ...extra } } });

describe("the Watcher's state now: the day's report, with Nereus's live check laid over it", () => {
  it("keeps the report's state while Nereus agrees", () => {
    expect(currentState(row(), live("GOOD", 7), NOW)).toMatchObject({ state: "ok", day: true });
    expect(currentState(row({ state: "gaps" }), null, NOW).state).toBe("gaps");
  });
  it("turns a sensor that stopped since the report red, from its last data in the report", () => {
    // Nereus's delay for the broadband hydrophones read 148 days; the report has them good until 11:00 on the 15th
    const hydbb = row({ state: "gaps", lastData: "2026-11-15T11:00:00Z" });
    expect(currentState(hydbb, live("BAD", 213690), NOW, "2026-11-15")).toMatchObject({ state: "no_data", since: "2026-11-15", day: false,
      detail: "Nereus finds no data now; the last was 2026-11-15 11:00 UTC" });
    // without a last data time, the delay; never before the day the report saw it recording
    expect(currentState(row(), live("BAD", 213690), NOW, "2026-11-15").since).toBe("2026-11-15");
    expect(currentState(row(), live("BAD", 2 * 1440), NOW).since).toBe("2026-11-14");
  });
  it("turns one stopped for longer than its normal gap yellow", () => {
    expect(currentState(row({ lastData: "2026-11-16T14:00:00Z" }), live("BAD", 300), NOW, "2026-11-15")).toMatchObject({ state: "gaps", day: false });
    expect(currentState(row({ lastData: "2026-11-16T18:40:00Z" }), live("BAD", 20), NOW, "2026-11-15").state).toBe("ok");
  });
  it("shows a red day Nereus graded as recording again once Nereus is good", () => {
    expect(currentState(row({ state: "no_data" }), live("GOOD", 5), NOW)).toMatchObject({ state: "ok", day: false });
    // nor one that ERDDAP's check made yellow against Nereus
    expect(currentState(row({ state: "gaps", agree: false }), live("GOOD", 5), NOW).state).toBe("gaps");
    // a red ERDDAP-checked sensor is not cleared by Nereus
    expect(currentState(row({ state: "no_data", source: "OOI ERDDAP" }), live("GOOD", 5), NOW).state).toBe("no_data");
  });
  it("leaves the Navy diversion and an unmonitored instrument to the report", () => {
    expect(currentState(row({ state: "diverted" }), live("BAD", 5000), NOW).state).toBe("diverted");
    expect(currentState(row(), live("UNMONITORED", null), NOW).state).toBe("ok");
  });
});

describe("sites and counts", () => {
  const states = watchStates({ sensors: [row({ id: "a" }), row({ id: "b", state: "gaps", refdes: null }), row({ id: "c", state: "diverted", refdes: null }),
    row({ id: "d", state: "no_data", refdes: null }), row({ id: "e", state: "unchecked", refdes: null })] }, null, NOW);
  it("a site takes its worst problem; a site with none is not highlighted", () => {
    expect(siteProblem({ sensorIds: ["a", "b", "c"] }, states)).toBe("diverted");
    expect(siteProblem({ sensorIds: ["a", "b"] }, states)).toBe("gaps");
    expect(siteProblem({ sensorIds: ["a", "d", "c"] }, states)).toBe("no_data");
    expect(siteProblem({ sensorIds: ["a", "e", "x"] }, states)).toBe(null);
  });
  it("counts the sensors recording (normal, gaps or diverted) and each problem", () => {
    expect(watchCounts(states)).toEqual({ recording: 3, no_data: 1, diverted: 1, gaps: 1, watched: 5 });
  });
});

describe("the live high-rate check", () => {
  const row = { id: "EARTHSCOPE-OO-AXAS1", refdes: null, state: "diverted", since: "2026-11-15", method: "earthscope" };
  const live = arriving => ({ instruments: {}, highRate: { checkedAt: "2026-11-24T05:10:00Z", sensors: { [row.id]: { arriving, source: "EarthScope" } } } });
  it("clears the daily report's diversion when the 200 Hz data are arriving now", () => {
    expect(currentState(row, live(true))).toMatchObject({ state: "ok", day: false, liveBy: "EarthScope", dailyState: "diverted", detail: "200 Hz data arriving now" });
  });
  it("keeps it, with a note, when they are not", () => {
    expect(currentState(row, live(false))).toMatchObject({ state: "diverted", day: true, liveNote: "No 200 Hz data now either (live check, EarthScope)" });
  });
  it("leaves a sensor the check did not reach as the report has it", () => {
    expect(currentState(row, { highRate: { checkedAt: "2026-11-24T05:10:00Z", sensors: {} } }).state).toBe("diverted");
  });
});
