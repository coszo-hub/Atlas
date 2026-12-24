# pip install xarray netCDF4 pandas numpy scipy utide matplotlib requests
from concurrent.futures import ThreadPoolExecutor
import copy
import re
import numpy as np
import pandas as pd
import requests
import xarray as xr
import utide
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from scipy.signal import hilbert

START, END = "2026-08-01", "2026-10-01"   # UTC; END is not included (a month or more: a fortnight holds one spring-neap cycle)
MIN_MAGNITUDE = None                     # None: every earthquake in the catalogue; or e.g. 0.5 to keep the larger ones
REFDES = "RS03CCAL-MJ03F-05-BOTPTA301"   # the bottom pressure the tide is taken from: Axial's caldera centre; or
                                         # RS03ECAL-MJ03E-06-BOTPTA302 eastern rim, RS03INT2-MJ03D-06-BOTPTA303 International District
PHASE_BINS = 12                          # 30-degree bins of tidal phase
CATALOG = "http://axial.ocean.washington.edu/hypo71"   # the Axial Seamount Earthquake Catalog (the caldera's earthquakes)
THREDDS = "https://thredds.dataexplorer.oceanobservatories.org/thredds"

start, end = pd.Timestamp(START), pd.Timestamp(END)


# 1. The earthquakes: the Axial catalogue's hypo71 file of each day (yyyymmdd HHMM SS.SS, latitude and longitude in
#    degrees and minutes, depth, magnitude ... ID), 100-300 a day in 2025-2026.
def day_events(day):
    text = requests.get(f"{CATALOG}/hypo71_{day:%Y%m%d}.dat", timeout=120).text
    out = []
    for p in (line.split() for line in text.splitlines()):
        if len(p) >= 18 and p[0] == f"{day:%Y%m%d}":
            t = pd.Timestamp(f"{p[0]}T{p[1].zfill(4)}") + pd.Timedelta(seconds=float(p[2]))
            out.append({"time": t, "latitude": float(p[3]) + float(p[4]) / 60, "longitude": -(float(p[5]) + float(p[6]) / 60),
                        "depth_km": float(p[7]), "magnitude": float(p[8]), "id": p[15]})
    return out


with ThreadPoolExecutor(8) as pool:
    eq = pd.DataFrame([e for day in pool.map(day_events, pd.date_range(start, end - pd.Timedelta(days=1), freq="1D")) for e in day])
if eq.empty:
    raise SystemExit(f"no earthquakes in the Axial catalogue from {START} to {END}")
if MIN_MAGNITUDE is not None:
    eq = eq[eq["magnitude"] >= MIN_MAGNITUDE]
eq = eq.sort_values("time").reset_index(drop=True)
print(f"{len(eq)} earthquakes, M{eq['magnitude'].min():.1f} to M{eq['magnitude'].max():.1f}")

# 2. The tide at the seafloor: the BOTPT's 15-second mean pressure (the Gold Copy's BOTSFLU product) over OPeNDAP,
#    hourly, with a harmonic fit (UTide, with a linear trend so uplift does not leak into it) of the daily and faster
#    tides; the ocean's pressure on the seafloor is what loads the faults.
folder = f"ooigoldcopy/public/{REFDES}-streamed-botpt_nano_sample_15sec"
listing = requests.get(f"{THREDDS}/catalog/{folder}/catalog.xml", timeout=120).text
parts = []
for path in sorted(set(re.findall(r'urlPath="([^"]+\.nc)"', listing))):
    a, b = (pd.Timestamp(x[:15]) for x in re.search(r"_(\d{8}T\d{6})[\d.]*-(\d{8}T\d{6})[\d.]*\.nc$", path).groups())
    if b < start or a >= end:
        continue
    ds = xr.open_dataset(f"{THREDDS}/dodsC/{path}")
    parts.append(ds["botsflu_meanpres"].swap_dims({"obs": "time"}).sel(time=slice(start, end)).to_series())
if not parts:
    raise SystemExit(f"no Gold Copy pressure for {REFDES} from {START} to {END}: try another BOTPT, or an earlier span")
p = pd.concat(parts).sort_index()
p = p[~p.index.duplicated() & (p > 0)] * 0.6894757   # psi to dbar (about a metre of water each)
hourly = p.resample("1h").mean()
hourly[p.resample("1h").count() < 120] = np.nan      # an hour needs half its 240 means
ok = hourly.notna()
coef = utide.solve(hourly.index[ok], hourly[ok].to_numpy(), lat=45.95, method="ols", conf_int="none", trend=True, verbose=False)
short = [n for n, f in zip(coef["name"], coef["aux"]["frq"]) if f * 24 > 0.5]   # cycles per hour -> per day
grid = pd.date_range(start, end, freq="10min")
bare = copy.deepcopy(coef)
bare["mean"], bare["slope"] = 0.0, 0.0
tide = pd.Series(utide.reconstruct(grid, bare, constit=short, verbose=False).h, index=grid)   # dbar about the mean
print(f"tide: {len(short)} constituents, range {tide.min():.2f} to {tide.max():.2f} dbar")

# 3. Each earthquake's tidal phase (the tide's analytic signal: 0 at high tide, +-180 at low tide, negative on the
#    rising tide) and the tide's height then.
analytic = hilbert(tide.to_numpy())
phase = pd.Series(np.degrees(np.angle(analytic)), index=grid)
x = (eq["time"] - grid[0]).dt.total_seconds().to_numpy()
xg = (grid - grid[0]).total_seconds().to_numpy()
eq["tide_dbar"] = np.interp(x, xg, tide.to_numpy())
angle = np.angle(analytic)   # interpolated as its cosine and sine, which do not jump at +-180
eq["tidal_phase_deg"] = np.degrees(np.angle(np.interp(x, xg, np.cos(angle)) + 1j * np.interp(x, xg, np.sin(angle))))

# 4. Schuster's test: with N earthquakes at phases phi, R = |sum exp(i phi)|; the chance of an R this large if they
#    came at random phases is p = exp(-R^2 / N). August-September 2026 at the caldera centre: 13,692 earthquakes,
#    p = 10^-876, most just after low tide (-146 deg), 2.35 times the mean rate there and 0.30 times it at high tide.
#    The rate in each phase bin is its count over the time the tide spent in that bin (the tide's phase does not run
#    evenly), relative to the mean rate.
phi = np.radians(eq["tidal_phase_deg"].to_numpy())
R = np.hypot(np.cos(phi).sum(), np.sin(phi).sum())
log10_p = -R ** 2 / len(phi) / np.log(10)   # log10 of p: thousands of earthquakes give p below 1e-300
preferred = np.degrees(np.arctan2(np.sin(phi).sum(), np.cos(phi).sum()))
edges = np.linspace(-180, 180, PHASE_BINS + 1)
counts, _ = np.histogram(eq["tidal_phase_deg"], edges)
time_in, _ = np.histogram(phase[(phase.index >= start) & (phase.index < end)], edges)
rate = counts / np.maximum(time_in, 1)
relative = rate / (counts.sum() / time_in.sum())
print(f"Schuster p = 10^{log10_p:.1f} for {len(phi)} earthquakes; preferred phase {preferred:.0f} deg "
      f"(0 high tide, +-180 low tide); rate {relative.min():.2f}-{relative.max():.2f} times the mean across phase bins")
# A swarm in a few days can dominate: the same test on each day's earthquakes, with each day's p.
eq["day"] = eq["time"].dt.floor("1D")
daily = eq.groupby("day").agg(earthquakes=("id", "size"), mean_magnitude=("magnitude", "mean"),
                              R=("tidal_phase_deg", lambda d: np.hypot(np.cos(np.radians(d)).sum(), np.sin(np.radians(d)).sum())))
daily["schuster_log10_p"] = -daily["R"] ** 2 / daily["earthquakes"] / np.log(10)

name = f"axial_seismicity_tide_{START}_{END}"
eq.drop(columns="day").to_csv(name + "_earthquakes.csv", index=False, float_format="%.5f")
pd.DataFrame({"phase_from_deg": edges[:-1], "phase_to_deg": edges[1:], "earthquakes": counts,
              "hours_in_bin": time_in / 6, "rate_relative_to_mean": relative}).to_csv(name + "_phase.csv", index=False, float_format="%.4f")
daily.to_csv(name + "_daily.csv", float_format="%.4g")

# 5. Plot: earthquakes a day with the tide; the rate by tidal phase; the rate by tidal height.
fig = plt.figure(figsize=(12, 8))
a = fig.add_subplot(2, 1, 1)
a.bar(daily.index, daily["earthquakes"], width=0.9, color="tab:gray", label="earthquakes a day")
a.set_ylabel("earthquakes a day")
a2 = a.twinx()
a2.plot(tide.index, tide, "tab:blue", lw=0.4, label="tide")
a2.set_ylabel("tide at the seafloor (dbar)", color="tab:blue")
a.set_title(f"Axial caldera earthquakes (Axial Seamount Earthquake Catalog) and the tide at {REFDES}")
b = fig.add_subplot(2, 2, 3)
b.bar((edges[:-1] + edges[1:]) / 2, relative, width=360 / PHASE_BINS * 0.9, color="k")
b.axhline(1, color="tab:red", lw=1)
b.set(xlabel="tidal phase (deg): 0 high tide, +-180 low tide, negative rising", ylabel="rate / mean rate",
      xticks=range(-180, 181, 90), title=f"Schuster p = 10^{log10_p:.0f} ({len(phi)} earthquakes; preferred phase {preferred:.0f} deg)")
c = fig.add_subplot(2, 2, 4)
hbins = np.linspace(tide.min(), tide.max(), 11)
n_eq, _ = np.histogram(eq["tide_dbar"], hbins)
n_t, _ = np.histogram(tide[(tide.index >= start) & (tide.index < end)], hbins)
c.bar((hbins[:-1] + hbins[1:]) / 2, (n_eq / np.maximum(n_t, 1)) / (n_eq.sum() / n_t.sum()), width=np.diff(hbins) * 0.9, color="k")
c.axhline(1, color="tab:red", lw=1)
c.set(xlabel="tide at the seafloor (dbar about the mean)", ylabel="rate / mean rate", title="rate by tidal height")
fig.tight_layout()
fig.savefig(name + ".png", dpi=130)
