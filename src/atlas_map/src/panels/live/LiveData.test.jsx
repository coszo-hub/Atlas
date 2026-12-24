import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import LiveData from "./LiveData.jsx";
import { bundleFixture } from "../../test/fixtures.js";

vi.mock("./Chart.jsx", () => ({ default: ({ points, unit }) => <div data-testid="chart">{points.length} points {unit}</div> }));
const b = bundleFixture();
afterEach(() => vi.unstubAllGlobals());

const routes = handlers => vi.fn(async url => {
  const u = String(url);
  for (const [prefix, body, status = 200] of handlers) if (u.startsWith(prefix)) return { ok: status < 400, status, json: async () => body };
  return { ok: false, status: 404, json: async () => ({ error: { source: "atlas", message: "no" } }) };
});

describe("LiveData", () => {
  it("series: variables, then 24h of points", async () => {
    vi.stubGlobal("fetch", routes([
      ["/api/series/RS03AXBS-LJ03A-12-CTDPFB301/variables", { variables: [{ name: "sea_water_temperature", units: "degree_Celsius", longName: "Water Temperature" }], coverage: { end: "2026-09-23T10:48:00Z" } }],
      ["/api/series/RS03AXBS-LJ03A-12-CTDPFB301?", { points: [[1, 7.3], [2, 7.4]], units: "degree_Celsius", rawCount: 2, downloadUrl: "https://erddap.dataexplorer.oceanobservatories.org/x.csv", message: null }],
    ]));
    render(<LiveData sensor={b.sensorById["base-ctd"]} />);
    await waitFor(() => expect(screen.getByTestId("chart")).toHaveTextContent("2 points degree_Celsius"));
    expect(screen.getByRole("link", { name: /Download this range/ })).toHaveAttribute("href", "https://erddap.dataexplorer.oceanobservatories.org/x.csv");
  });
  it("empty range shows the message and the dataset coverage", async () => {
    vi.stubGlobal("fetch", routes([
      ["/api/series/RS03AXBS-LJ03A-12-CTDPFB301/variables", { variables: [{ name: "t", units: "C", longName: "T" }], coverage: { start: "2014-10-02T20:42:00Z", end: "2026-09-01T00:00:00Z" } }],
      ["/api/series/RS03AXBS-LJ03A-12-CTDPFB301?", { points: [], units: null, rawCount: 0, downloadUrl: "x", message: "No readings in this range." }],
    ]));
    render(<LiveData sensor={b.sensorById["base-ctd"]} />);
    await waitFor(() => expect(screen.getByText(/No readings in the last 24 hours/)).toBeInTheDocument());
    expect(screen.getByText(/data run to Sep 1, 2026, 00:00 UTC/)).toBeInTheDocument();
  });
  it("presets are the last 24 hours, 7 or 30 days to now; a stopped measurement shows none, and its newest reading", async () => {
    const fetchMock = vi.fn(async url => {
      const u = String(url);
      if (u.includes("/variables")) return { ok: true, status: 200, json: async () => ({ variables: [{ name: "t", units: "C", longName: "T" }], coverage: { end: "2026-09-23T10:48:00Z" } }) };
      return { ok: true, status: 200, json: async () => ({ points: [], units: null, rawCount: 0, downloadUrl: "x", latest: "2026-09-18T06:41:00Z", message: "No readings in this range." }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<LiveData sensor={b.sensorById["base-ctd"]} />);
    await waitFor(() => expect(screen.getByText(/No readings in the last 24 hours\. The newest T reading is from Sep 18, 2026, 06:41 UTC\./)).toBeInTheDocument());
    const series = fetchMock.mock.calls.map(([u]) => String(u)).filter(u => !u.includes("/variables"));
    expect(series).toHaveLength(1);   // no second request for an older window
    const p = new URL(series[0], "http://x").searchParams;
    expect(Math.abs(Date.parse(p.get("end")) - Date.now())).toBeLessThan(120e3);
    expect(Date.parse(p.get("end")) - Date.parse(p.get("start"))).toBe(864e5);
  });
  it("an ERDDAP copy that stopped says so, and no QA/QC plots are shown even when the sensor has a QA/QC route", async () => {
    const fetchMock = vi.fn(async url => {
      const u = String(url);
      if (u.includes("/variables")) return { ok: true, status: 200, json: async () => ({ variables: [{ name: "t", units: "C", longName: "T" }], coverage: { end: "2026-10-01T03:27:00Z" } }) };
      return { ok: true, status: 200, json: async () => ({ points: [], units: null, rawCount: 0, downloadUrl: "x", latest: "2026-10-01T03:27:00Z" }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    const sensor = { ...b.sensorById["base-ctd"], access: [...b.sensorById["base-ctd"].access.filter(a => a.kind !== "qaqc"), { kind: "qaqc", refdes: b.sensorById["base-ctd"].refdes, url: "https://qaqc.ooi-rca.net/" }] };
    const { container } = render(<LiveData sensor={sensor} />);
    await waitFor(() => expect(screen.getByText(/OOI ERDDAP has this sensor's data only to Oct 1, 2026, 03:27 UTC\. Its recent data are not on ERDDAP/)).toBeInTheDocument());
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/plots/"))).toBe(false);
    expect(screen.queryByText(/QA\/QC plots/)).toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });
  it("a stopped ERDDAP copy gives way to OOI's Gold Copy, named with the plot and its files link", async () => {
    vi.stubGlobal("fetch", routes([
      ["/api/series/RS03AXBS-LJ03A-12-CTDPFB301/variables", { variables: [{ name: "t", units: "C", longName: "T" }], coverage: { start: "2014-10-02T00:00:00Z", end: "2026-12-24T12:06:00Z" }, source: "OOI Gold Copy", erddapEnd: "2026-09-30T10:58:00Z" }],
      ["/api/series/RS03AXBS-LJ03A-12-CTDPFB301?", { points: [[1, 7.3], [2, 7.4]], units: "C", rawCount: 2, every: 73, source: "OOI Gold Copy", downloadUrl: "https://thredds.dataexplorer.oceanobservatories.org/x", message: null }],
    ]));
    render(<LiveData sensor={b.sensorById["base-ctd"]} />);
    await waitFor(() => expect(screen.getByText(/only to Sep 30, 2026, 10:58 UTC\. This plot reads OOI Gold Copy, which has data to Dec 24, 2026, 12:06 UTC/)).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("link", { name: /OOI Gold Copy files/ })).toBeInTheDocument());
    expect(screen.getByText(/2 readings \(1 in 73\)/)).toBeInTheDocument();
  });
  it("custom range longer than 31 days is blocked without a request", async () => {
    const f = routes([["/api/series/RS03AXBS-LJ03A-12-CTDPFB301/variables", { variables: [{ name: "t", units: "C" }], coverage: {} }],
                      ["/api/series/RS03AXBS-LJ03A-12-CTDPFB301?", { points: [], rawCount: 0, message: null }]]);
    vi.stubGlobal("fetch", f);
    render(<LiveData sensor={b.sensorById["base-ctd"]} />);
    await waitFor(() => screen.getByRole("button", { name: "Custom" }));
    fireEvent.click(screen.getByRole("button", { name: "Custom" }));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-07-01T00:00" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-09-01T00:00" } });
    const before = f.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByText(/31 days/)).toBeInTheDocument();
    expect(f.mock.calls.length).toBe(before);
  });
  it("upstream failure names the source and retries", async () => {
    const f = routes([["/api/series/RS03AXBS-LJ03A-12-CTDPFB301/variables", { error: { source: "ERDDAP", message: "ERDDAP returned HTTP 500" } }, 502]]);
    vi.stubGlobal("fetch", f);
    render(<LiveData sensor={b.sensorById["base-ctd"]} />);
    await waitFor(() => expect(screen.getByText(/ERDDAP returned HTTP 500/)).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(f.mock.calls.length).toBeGreaterThan(1));
  });
  it("OSU Axial plots open below the series: plot and span pick one figure, credited to its OSU page", async () => {
    vi.stubGlobal("fetch", routes([
      ["/api/series/RS03AXBS-LJ03A-12-CTDPFB301/variables", { variables: [{ name: "t", units: "C" }], coverage: {} }],
      ["/api/series/RS03AXBS-LJ03A-12-CTDPFB301?", { points: [[1, 7.3]], units: "C", rawCount: 1, downloadUrl: "x", message: null }],
    ]));
    const g = "https://axial.ceoas.oregonstate.edu/graphs/";
    const osu = { kind: "osu_axial", label: "OSU Axial monitoring plots", url: "https://axial.ceoas.oregonstate.edu/mj03f.html", how: "", figures: [
      { group: "Depth (de-tided pressure)", span: "7 days", url: `${g}MJ03F7DaysDET.png`, caption: "De-tided depth, last 7 days." },
      { group: "Depth (de-tided pressure)", span: "6 months", url: `${g}MJ03FLast6MonthsDET.png`, caption: "De-tided depth, last 6 months." },
      { group: "Tilt rate", span: "12 months", url: `${g}MJ03F-RTM-12MO.png`, caption: null },
    ] };
    const base = b.sensorById["base-ctd"];
    const { container } = render(<LiveData sensor={{ ...base, access: [...base.access, osu] }} />);
    await waitFor(() => expect(screen.getByTestId("chart")).toBeInTheDocument());
    const details = [...container.querySelectorAll("details")].find(d => d.textContent.includes("OSU Axial monitoring plots"));
    expect(details.querySelector("img")).toBeNull();
    details.open = true;
    fireEvent(details, new Event("toggle"));
    const img = await screen.findByAltText("De-tided depth, last 7 days.");
    expect(img.getAttribute("src")).toMatch(/^https:\/\/axial\.ceoas\.oregonstate\.edu\/graphs\/MJ03F7DaysDET\.png\?t=\d+$/);
    fireEvent.click(screen.getByRole("button", { name: "6 months" }));
    expect(screen.getByAltText("De-tided depth, last 6 months.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("OSU plot"), { target: { value: "Tilt rate" } });
    expect(screen.getByAltText("Tilt rate, 12 months")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "axial.ceoas.oregonstate.edu/mj03f.html" })).toHaveAttribute("href", "https://axial.ceoas.oregonstate.edu/mj03f.html");
    fireEvent.error(screen.getByAltText("Tilt rate, 12 months"));
    expect(screen.getByText("OSU's server did not return this plot.")).toBeInTheDocument();
  });
  it("defaults to sea water temperature when the dataset has it", async () => {
    const f = routes([
      ["/api/series/RS03AXBS-LJ03A-12-CTDPFB301/variables", { variables: [
        { name: "sea_water_pressure", units: "dbar", longName: "Pressure" },
        { name: "sea_water_temperature", units: "degree_Celsius", longName: "Water Temperature" }], coverage: {} }],
      ["/api/series/RS03AXBS-LJ03A-12-CTDPFB301?", { points: [[1, 7.3]], units: "degree_Celsius", rawCount: 1, downloadUrl: "x", message: null }],
    ]);
    vi.stubGlobal("fetch", f);
    render(<LiveData sensor={b.sensorById["base-ctd"]} />);
    await waitFor(() => expect(screen.getByTestId("chart")).toBeInTheDocument());
    expect(screen.getByRole("combobox", { name: "Measurement" })).toHaveValue("sea_water_temperature");
    const seriesUrl = f.mock.calls.map(([u]) => String(u)).find(u => u.startsWith("/api/series/RS03AXBS-LJ03A-12-CTDPFB301?"));
    expect(seriesUrl).toContain("var=sea_water_temperature");
  });
  it("otherwise defaults to the first variable", async () => {
    const f = routes([
      ["/api/series/RS03AXBS-LJ03A-12-CTDPFB301/variables", { variables: [
        { name: "sea_water_pressure", units: "dbar", longName: "Pressure" }, { name: "salinity", units: "1", longName: "Salinity" }], coverage: {} }],
      ["/api/series/RS03AXBS-LJ03A-12-CTDPFB301?", { points: [[1, 7.3]], units: "dbar", rawCount: 1, downloadUrl: "x", message: null }],
    ]);
    vi.stubGlobal("fetch", f);
    render(<LiveData sensor={b.sensorById["base-ctd"]} />);
    await waitFor(() => expect(screen.getByTestId("chart")).toBeInTheDocument());
    expect(screen.getByRole("combobox", { name: "Measurement" })).toHaveValue("sea_water_pressure");
  });
  it("seismic sensors get a waveform", async () => {
    vi.stubGlobal("fetch", routes([["/api/waveform/OO.AXCC1", { points: [[1, 5], [2, 6], [3, 4]], rate: 200, channel: "HHZ", message: null }]]));
    render(<LiveData sensor={b.sensorById.axcc1} />);
    await waitFor(() => expect(screen.getByTestId("chart")).toHaveTextContent("3 points"));
    expect(screen.getByText(/HHZ · 200 samples\/s/)).toBeInTheDocument();
  });
  it("the earthquake filter asks the gateway for 3-20 Hz and shows the band, or why it could not apply it", async () => {
    const fetchMock = vi.fn(async url => {
      const filtered = String(url).includes("bandpass=3-20");
      return { ok: true, status: 200, json: async () => (filtered
        ? { points: [[1, 0.5], [2, -0.4]], rate: 200, channel: "HHZ", bandpass: { low: 3, high: 20 }, filterNote: null, message: null }
        : { points: [[1, 5], [2, 6], [3, 4]], rate: 200, channel: "HHZ", bandpass: null, filterNote: null, message: null }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<LiveData sensor={b.sensorById.axcc1} />);
    await waitFor(() => expect(screen.getByTestId("chart")).toHaveTextContent("3 points"));
    fireEvent.click(screen.getByRole("button", { name: "Earthquakes 3–20 Hz" }));
    await waitFor(() => expect(screen.getByText(/bandpass 3–20 Hz/)).toBeInTheDocument());
    expect(screen.getByTestId("chart")).toHaveTextContent("2 points counts (filtered)");
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("bandpass=3-20"))).toBe(true);
  });
  it("a channel too slow for the band says so", async () => {
    vi.stubGlobal("fetch", routes([["/api/waveform/OO.AXCC1", { points: [[1, 5], [2, 6]], rate: 8, channel: "MHZ", requestedChannel: "HHZ", bandpass: null,
      filterNote: "A 3–20 Hz bandpass needs 50 samples/s or more; MHZ has 8, so this is unfiltered.", message: null }]]));
    render(<LiveData sensor={b.sensorById.axcc1} />);
    fireEvent.click(await screen.findByRole("button", { name: "Earthquakes 3–20 Hz" }));
    await waitFor(() => expect(screen.getByText(/MHZ has 8, so this is unfiltered/)).toBeInTheDocument());
  });
});
