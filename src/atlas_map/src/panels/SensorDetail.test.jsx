import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SensorDetail from "./SensorDetail.jsx";
import { bundleFixture } from "../test/fixtures.js";

// These tests cover status and access routes; the live views have their own tests (live/LiveData.test.jsx)
// and would otherwise share these single-reply fetch stubs.
vi.mock("./live/LiveData.jsx", () => ({ default: () => <section className="live-data" /> }));
const b = bundleFixture();
afterEach(() => vi.unstubAllGlobals());

describe("SensorDetail", () => {
  it("Get this data lists no RCA QA/QC plots route, and a sensor with only OOI's routes points there", () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ variables: [], coverage: {} }) })));
    const obs = "RS01SUM1-LJ01B-05-OBSBBA101";
    const sensor = { ...b.sensorById["base-ctd"], refdes: null, access: [
      { kind: "qaqc", label: "RCA QA/QC plots", refdes: obs, url: "https://qaqc.ooi-rca.net/", how: `Pre-rendered charts of recent ground motion, filed as ${obs}.` },
      { kind: "ooi_explorer", label: "OOI Data Explorer", url: "https://dataexplorer.oceanobservatories.org/", how: "Browse it." }] };
    render(<SensorDetail sensor={sensor} bundle={b} onBack={() => {}} />);
    expect(screen.queryByText(/QA\/QC/)).toBeNull();
    expect(screen.getByRole("link", { name: "OOI Data Explorer" })).toBeInTheDocument();
    expect(screen.getByText(/Its data are on OOI's sites; see Get this data\./)).toBeInTheDocument();
  });
  it("a non-geophysical instrument's card has a box pointing to OOI's data page; a geophysical one's has none", () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ variables: [], coverage: {} }) })));
    const ctd = b.sensorById["base-ctd"];
    const { unmount } = render(<SensorDetail sensor={{ ...ctd, type: "dissolved_oxygen" }} bundle={b} onBack={() => {}} />);
    expect(screen.getByRole("note")).toHaveTextContent("Non-geophysical instrument. Please refer to the Ocean Observatories Initiative data page.");
    expect(screen.getByRole("link", { name: "Ocean Observatories Initiative data page" })).toHaveAttribute("href", "https://oceanobservatories.org/data-access/");
    unmount();
    render(<SensorDetail sensor={ctd} bundle={b} onBack={() => {}} />);
    expect(screen.queryByRole("note")).toBeNull();
  });
  it("shows live status from the gateway", async () => {
    vi.stubGlobal("fetch", vi.fn(async url => ({ ok: true, status: 200, json: async () =>
      String(url).includes("/status/") ? { refdes: "R", status: "OPERATIONAL", data: { code: "OK", checkedAt: "2026-09-23T11:58:00Z" }, evidenceMode: "live", source: "Nereus" }
        : { variables: [], coverage: {} } })));
    render(<SensorDetail sensor={b.sensorById["base-ctd"]} bundle={b} onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText("Operating, per Nereus · its data check was good at Sep 23, 2026, 11:58 UTC")).toBeInTheDocument());
  });
  it("a failed instrument whose data Nereus does not check says so, with no live data check claimed", async () => {
    vi.stubGlobal("fetch", vi.fn(async url => ({ ok: true, status: 200, json: async () =>
      String(url).includes("/status/") ? { refdes: "R", status: "FAILED", data: { code: "UNMONITORED", checkedAt: "2026-11-16T21:00:00Z" }, evidenceMode: "live", source: "Nereus" }
        : { variables: [], coverage: {} } })));
    render(<SensorDetail sensor={b.sensorById["base-ctd"]} bundle={b} onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText("Failed, per Nereus · Nereus does not check its data")).toBeInTheDocument());
    expect(screen.queryByText(/checked live|UNMONITORED/)).toBeNull();
  });
  it("a sensor Nereus does not track shows its newest ERDDAP reading instead of an unknown status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ refdes: "x", status: null, evidenceMode: "data_age",
      basis: "erddap", latestAt: new Date(Date.now() - 3600e3).toISOString(), source: "OOI ERDDAP" }) })));
    render(<SensorDetail sensor={b.sensorById["base-ctd"]} bundle={b} onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/^Data through .* UTC · OOI ERDDAP · not tracked by Nereus$/)).toBeInTheDocument());
  });
  it("recent ERDDAP readings make a sensor Nereus does not track read as operating", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ refdes: "x", status: "OPERATIONAL", evidenceMode: "data_age",
      basis: "erddap", latestAt: "2026-10-21T03:24:00Z", source: "OOI ERDDAP" }) })));
    render(<SensorDetail sensor={b.sensorById["base-ctd"]} bundle={b} onBack={() => {}} />);
    expect(await screen.findByText("Operating · data through Oct 21, 2026, 03:24 UTC · OOI ERDDAP")).toBeInTheDocument();
  });
  it("old QA/QC plots read as degraded", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ refdes: "x", status: null, evidenceMode: "data_age",
      basis: "qaqc", latestAt: "2024-06-17T13:05:00Z", source: "RCA QA/QC" }) })));
    render(<SensorDetail sensor={b.sensorById["base-ctd"]} bundle={b} onBack={() => {}} />);
    const line = await screen.findByText("QA/QC plots updated Jun 17, 2024 · not tracked by Nereus");
    expect(line).toHaveClass("degraded");
  });
  it("falls back to the snapshot when the gateway is down", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    render(<SensorDetail sensor={b.sensorById["base-ctd"]} bundle={b} onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText("Live data unavailable. Showing snapshot from Sep 19, 2026.")).toBeInTheDocument());
  });
  it("uses recent EarthScope waveform availability for station-based seismometers, not a Nereus status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ recording: true, station: "OO.AXCC1", channel: "HHZ" }) })));
    render(<SensorDetail sensor={b.sensorById["axcc1"]} bundle={b} onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText("Waveform available · EarthScope checked live")).toBeInTheDocument());
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/waveform/OO.AXCC1/health"), expect.anything());
  });
  it("names the lower-rate channel shown when the high-rate one is stalled", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ recording: true, station: "OO.AXCC1", channel: "MHZ", requestedChannel: "HHZ", rate: 8, delayMinutes: 2 }) })));
    render(<SensorDetail sensor={b.sensorById["axcc1"]} bundle={b} onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText("Waveform available on MHZ (8 samples/s); no recent HHZ at EarthScope · EarthScope checked live")).toBeInTheDocument());
  });
  it("says how far EarthScope's archive trails real time instead of reporting no waveform", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ recording: true, station: "OO.AXCC1", channel: "HHZ", delayMinutes: 83 }) })));
    render(<SensorDetail sensor={b.sensorById["axcc1"]} bundle={b} onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText("Waveform available · EarthScope archive 83 min behind · EarthScope checked live")).toBeInTheDocument());
  });
  it("lists every access route with its how-to", () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })));
    render(<SensorDetail sensor={b.sensorById["base-ctd"]} bundle={b} onBack={() => {}} />);
    expect(screen.getByRole("link", { name: /OOI ERDDAP/ })).toHaveAttribute("href", expect.stringContaining("erddap"));
    expect(screen.getByText("Download CSV.")).toBeInTheDocument();
  });
  it("no live feed for planned sensors", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<SensorDetail sensor={b.sensorById["shelf-bpr"]} bundle={b} onBack={() => {}} />);
    expect(screen.getByText(/No live feed/)).toBeInTheDocument();
    // Said under Live data and as the sensor's one route under Get this data.
    expect(screen.getAllByText(/available to download through EarthScope once all systems are operational/)).toHaveLength(2);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("points a benchmark's ROV visits to Get this data", () => {
    vi.stubGlobal("fetch", vi.fn());
    const bpr = { ...b.sensorById["shelf-bpr"], status: "UNKNOWN", statusGroup: "unknown",
      access: [{ kind: "ucsd_ascpr", label: "UC San Diego Library", url: "https://library.ucsd.edu/dc/object/bb6529640g",
        how: "Calibrated absolute seafloor pressure from ROV visits." }] };
    render(<SensorDetail sensor={bpr} bundle={b} onBack={() => {}} />);
    expect(screen.getByText(/short ROV visits, one file each/)).toBeInTheDocument();
    expect(screen.getByText("UC San Diego Library")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("names the failed upstream source and retries", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => (++calls === 1
      ? { ok: false, status: 504, json: async () => ({ error: { source: "Nereus", message: "Nereus did not answer in time." } }) }
      : { ok: true, status: 200, json: async () => ({ refdes: "R", status: "OPERATIONAL", data: null, evidenceMode: "live", source: "Nereus" }) })));
    render(<SensorDetail sensor={b.sensorById["base-ctd"]} bundle={b} onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/Nereus failed: Nereus did not answer in time\./)).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByText(/^Operating, per Nereus/)).toBeInTheDocument());
  });
  const statusReply = (status, body) => vi.fn(async () => ({ ok: status < 400, status, json: async () => body }));
  it("404 from Nereus: not tracked live", async () => {
    vi.stubGlobal("fetch", statusReply(404, { error: { source: "Nereus", message: "Nereus has no record of this sensor." } }));
    render(<SensorDetail sensor={b.sensorById["base-ctd"]} bundle={b} onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/not tracked live by Nereus/)).toBeInTheDocument());
  });
  it("404 from the atlas gateway: shows its message, not the Nereus wording", async () => {
    vi.stubGlobal("fetch", statusReply(404, { error: { source: "atlas", message: "unknown sensor" } }));
    render(<SensorDetail sensor={b.sensorById["base-ctd"]} bundle={b} onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/atlas: unknown sensor/)).toBeInTheDocument());
    expect(screen.queryByText(/not tracked live by Nereus/)).toBeNull();
  });
  it("live status without a status word reads Status unknown", async () => {
    vi.stubGlobal("fetch", statusReply(200, { refdes: "R", status: null, data: null, evidenceMode: "live", source: "Nereus" }));
    render(<SensorDetail sensor={b.sensorById["base-ctd"]} bundle={b} onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText(/^Status unknown, per Nereus/)).toBeInTheDocument());
  });
  it("a Nereus snapshot answer says so and does not claim a live check", async () => {
    vi.stubGlobal("fetch", statusReply(200, { refdes: "R", status: "OPERATIONAL", data: null, evidenceMode: "snapshot", source: "Nereus" }));
    render(<SensorDetail sensor={b.sensorById["base-ctd"]} bundle={b} onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText("Operating, from Nereus snapshot")).toBeInTheDocument());
    expect(screen.queryByText(/checked live/)).toBeNull();
  });
  it("works without a site: the back control names where it returns and calls back", () => {
    vi.stubGlobal("fetch", vi.fn());
    const onBack = vi.fn();
    render(<SensorDetail sensor={b.sensorById["pi-massp"]} bundle={b} onBack={onBack} backLabel="Unplaced sensors" />);
    fireEvent.click(screen.getByRole("button", { name: "← Unplaced sensors" }));
    expect(onBack).toHaveBeenCalled();
    expect(screen.getByText(/No live feed/)).toBeInTheDocument();
  });
  it("without a site or a back label, the back control reads Back", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<SensorDetail sensor={b.sensorById["pi-massp"]} bundle={b} onBack={() => {}} />);
    expect(screen.getByRole("button", { name: "← Back" })).toBeInTheDocument();
  });
});
