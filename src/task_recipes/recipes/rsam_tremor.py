# pip install obspy pandas numpy matplotlib requests
from concurrent.futures import ThreadPoolExecutor
import numpy as np
import pandas as pd
import requests
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from obspy import UTCDateTime
from obspy.clients.fdsn import Client
from obspy.clients.fdsn.header import FDSNNoDataException

NETWORK = "OO"
STATIONS = ["AXCC1", "AXEC2"]          # the stations
CHANNEL = None                         # None: each station's fastest vertical seismometer channel (HHZ or EHZ)
START = UTCDateTime("2026-08-22")      # the first day, UTC
DAYS = 4                               # how many days, a request each per station
BANDS = [(2.0, 8.0), (8.0, 25.0)]      # Hz: the bands whose amplitude is tracked (RSAM's classic band is about 2-8 Hz)
WINDOW = 600                           # seconds in each RSAM value (10 minutes)
CATALOG = "http://axial.ocean.washington.edu/hypo71"   # the Axial Seamount Earthquake Catalog, counted for Axial stations

client = Client("https://service.earthscope.org", timeout=600)   # a day of 200 Hz data took 5-150 s in November 2026
end = START + DAYS * 86400


# 1. Each day at each station: the vertical, its sensitivity removed (ground velocity, m/s: the CMG-1T and CMG-6TF
#    responses are flat over 1-50 Hz), filtered to each band, then in each WINDOW its mean absolute velocity (RSAM)
#    and the median of its one-minute RMS values (which an earthquake or two in the window hardly moves: a steady
#    rise in it is tremor or a swarm's merged earthquakes, not one large event).
def day(job):
    station, t = job
    try:
        inv = client.get_stations(network=NETWORK, station=station, channel=CHANNEL or "?HZ", starttime=t, endtime=t + 86400,
                                  level="response")
        chan = CHANNEL or max(inv[0][0], key=lambda c: c.sample_rate).code
        st = client.get_waveforms(NETWORK, station, "*", chan, t, t + 86400)
    except FDSNNoDataException:
        print(f"{station} {t.date}: no data")
        return []
    for tr in st:   # records can give the rate a few ppm off (200.00006 Hz), which stops merging
        tr.stats.sampling_rate = round(tr.stats.sampling_rate, 3)
    st.merge(method=1, fill_value=None)
    st = st.split()   # gaps stay gaps: each piece is filtered on its own
    st.remove_sensitivity(inv)
    rows = []
    for lo, hi in BANDS:
        bandst = st.copy().detrend("demean").taper(max_percentage=None, max_length=5)
        bandst.filter("bandpass", freqmin=lo, freqmax=min(hi, 0.45 * bandst[0].stats.sampling_rate), corners=4, zerophase=True)
        for tr in bandst:   # whole minutes as rows of an array (a day of 200 Hz is 17 million samples)
            rate, m = tr.stats.sampling_rate, int(60 * tr.stats.sampling_rate)
            first = UTCDateTime(np.ceil(tr.stats.starttime.timestamp / 60) * 60)
            i0 = int(round((first - tr.stats.starttime) * rate))
            n = (len(tr.data) - i0) // m
            if n < 1:
                continue
            blocks = tr.data[i0:i0 + n * m].reshape(n, m)
            minutes = pd.DataFrame({"abs": np.abs(blocks).mean(axis=1), "rms": np.sqrt((blocks ** 2).mean(axis=1))},
                                   index=pd.to_datetime(first.timestamp + 60 * np.arange(n), unit="s"))
            w = minutes.resample(f"{WINDOW}s")
            agg = pd.DataFrame({"rsam_nm_s": w["abs"].mean() * 1e9, "median_1min_rms_nm_s": w["rms"].median() * 1e9,
                                "coverage": w["abs"].count() / (WINDOW / 60)})
            agg["station"], agg["channel"], agg["band"] = station, chan, f"{lo:g}-{hi:g} Hz"
            rows.append(agg)
    print(f"{station} {t.date}: {chan}", flush=True)
    return rows


jobs = [(s, START + d * 86400) for s in STATIONS for d in range(DAYS)]
with ThreadPoolExecutor(4) as pool:
    parts = [r for rows in pool.map(day, jobs) for r in rows]
if not parts:
    raise SystemExit(f"no data at {STATIONS} from {START.date} for {DAYS} days")
rsam = pd.concat(parts).rename_axis("time_utc").reset_index()
rsam = rsam[rsam["coverage"] >= 0.5]   # a window needs half its samples
rsam = rsam.groupby(["station", "channel", "band", "time_utc"], as_index=False).mean()   # a window split by a gap

# 2. For Axial's stations, the catalogue's earthquakes an hour: is a rise in amplitude earthquakes the catalogue
#    located, or something it did not (tremor, a distant event, noise)? On 22-26 August 2026 the swarm of 24-25 August
#    (430 earthquakes in an hour) raised AXEC2's 8-25 Hz median one-minute RMS from about 4 to 180 nm/s; the 2-8 Hz
#    level fell from about 15 to 3.5 nm/s at both stations on 23 August with no earthquakes: the ocean's noise.
counts = None
if any(s.startswith("AX") for s in STATIONS):
    times = []
    for d in range(DAYS):
        t = START + d * 86400
        text = requests.get(f"{CATALOG}/hypo71_{t.strftime('%Y%m%d')}.dat", timeout=120).text
        times += [pd.Timestamp(f"{p[0]}T{p[1].zfill(4)}") + pd.Timedelta(seconds=float(p[2]))
                  for p in (line.split() for line in text.splitlines()) if len(p) >= 18 and p[0] == t.strftime("%Y%m%d")]
    counts = pd.Series(1, index=pd.DatetimeIndex(times)).resample("1h").sum().reindex(
        pd.date_range(START.datetime, end.datetime, freq="1h", inclusive="left"), fill_value=0)
    print(f"{len(times)} catalogue earthquakes")

name = f"{NETWORK}_{'-'.join(STATIONS)}_rsam_{START.strftime('%Y%m%d')}_{DAYS}d"
rsam.to_csv(name + ".csv", index=False, float_format="%.4g")
for (station, band), g in rsam.groupby(["station", "band"]):
    print(f"{station} {band}: RSAM median {g['rsam_nm_s'].median():.3g} nm/s, max {g['rsam_nm_s'].max():.3g} nm/s "
          f"at {g.loc[g['rsam_nm_s'].idxmax(), 'time_utc']}")

# 3. Plot: each band's RSAM (thin) and median one-minute RMS (thick) at each station on a log scale, with the
#    catalogue's earthquakes an hour.
panels = len(BANDS) + (counts is not None)
fig, axes = plt.subplots(panels, 1, figsize=(12, 3.2 * panels), sharex=True, squeeze=False)
axes = axes[:, 0]
for a, (lo, hi) in zip(axes, BANDS):
    for k, station in enumerate(STATIONS):
        g = rsam[(rsam["station"] == station) & (rsam["band"] == f"{lo:g}-{hi:g} Hz")]
        a.semilogy(g["time_utc"], g["rsam_nm_s"], color=f"C{k}", lw=0.6, alpha=0.6, label=f"{station} RSAM")
        a.semilogy(g["time_utc"], g["median_1min_rms_nm_s"], color=f"C{k}", lw=1.6, label=f"{station} median 1-min RMS")
    a.set_ylabel(f"{lo:g}-{hi:g} Hz velocity (nm/s)")
    a.legend(fontsize=7, ncol=2, loc="upper left")
if counts is not None:
    axes[-1].bar(counts.index, counts.values, width=1 / 24, align="edge", color="k")
    axes[-1].set_ylabel("catalogue earthquakes an hour")
axes[0].set_title(f"{NETWORK} {', '.join(STATIONS)}: amplitude in {WINDOW // 60}-minute windows, {START.date} for {DAYS} days")
fig.autofmt_xdate()
fig.tight_layout()
fig.savefig(name + ".png", dpi=130)
