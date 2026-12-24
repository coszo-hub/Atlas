# pip install echopype==0.11.1 requests numpy pandas xarray matplotlib
import gc
import os
import re
import warnings
from datetime import datetime, timedelta
import echopype as ep
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import requests
import xarray as xr

warnings.filterwarnings("ignore")   # echopype's notes on each file's missing NMEA position (the sonars are fixed)

# The RCA's two upward-looking bio-acoustic sonars (ZPLSC: Kongsberg EK80, 38, 120 and 200 kHz, a ping a second), in
# the OOI raw-data archive as .raw files, each a few hours long (October 2026):
#   CE02SHBP-MJ01C-07-ZPLSCB101 Oregon Shelf benthic package, on the seafloor at 80 m (three files a day, about 0.5 GB each)
#   CE04OSPS-PC01B-05-ZPLSCB102 Oregon Offshore shallow profiler mooring's 200 m platform (seven a day, 0.5 GB each)
SONAR = "CE02SHBP-MJ01C-07-ZPLSCB101"
START, END = datetime(2026, 10, 20, 0, 0), datetime(2026, 10, 21, 0, 0)   # UTC; END is not included
FREQ_KHZ = 120                 # 38, 120 or 200
TIME_BIN, RANGE_BIN = "5min", "1m"   # the mean volume backscatter (MVBS) grid
BANDS = None                   # depth bands (m) whose mean Sv is followed through time, e.g. [(10, 50), (50, 100)];
                               # None: three equal bands from TOP_M to 5 m above the sonar
TOP_M = 10                     # metres below the surface left out of the bands (bubbles, the surface echo)
DEPTH = {"ZPLSCB101": 80.0, "ZPLSCB102": 200.0}      # the transducer's depth, m
POSITION = {"ZPLSCB101": (44.637, -124.306), "ZPLSCB102": (44.374, -124.956)}

site, node, sensor = SONAR.split("-")[0], SONAR.split("-")[1], SONAR.split("-")[3]
BASE = f"https://rawdata.oceanobservatories.org/files/{site}/{node}/{sensor}"
depth0, (lat, lon) = DEPTH[sensor[:9]], POSITION[sensor[:9]]

# 1. The files covering the span: each name holds the time its file starts, so the file before START is taken too.
files = []
day = START.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=1)
while day < END:
    for folder in (f"{BASE}/{day:%Y/%m/%d}/", f"{BASE}/{day:%Y/%m/%d}/addendum/"):
        r = requests.get(folder, timeout=120)
        if r.ok:
            for name in re.findall(r'href="([^"/?]+-D\d{8}-T\d{6}\.raw)"', r.text):
                t = re.search(r"D(\d{8})-T(\d{6})", name)
                files.append((datetime.strptime(t.group(1) + t.group(2), "%Y%m%d%H%M%S"), folder + name))
    day += timedelta(days=1)
files = sorted(set(files))
files = [f for i, f in enumerate(files) if f[0] < END and (i + 1 == len(files) or files[i + 1][0] > START)]
if not files:
    raise SystemExit(f"no {SONAR} files between {START} and {END}: check {BASE}/")
print(f"{len(files)} files from {files[0][0]}", flush=True)

# 2. Each file in turn: download it, calibrate it to volume backscattering strength Sv (dB re 1/m, echopype's EK80 CW
#    power calibration from the file's own settings), average the chosen frequency onto the MVBS grid, delete it.
parts = []
for t, url in files:
    name = url.rsplit("/", 1)[-1]
    with requests.get(url, stream=True, timeout=600) as r, open(name, "wb") as out:
        for block in r.iter_content(1 << 20):
            out.write(block)
    ed = ep.open_raw(name, sonar_model="EK80")
    sv = ep.calibrate.compute_Sv(ed, waveform_mode="CW", encode_mode="power")
    channel = sv.channel[np.argmin(abs(sv.frequency_nominal.values - FREQ_KHZ * 1000))].item()
    mvbs = ep.commongrid.compute_MVBS(sv.sel(channel=[channel]), range_var="echo_range", range_bin=RANGE_BIN,
                                      ping_time_bin=TIME_BIN).Sv.isel(channel=0).load()
    parts.append(mvbs.sel(ping_time=slice(START, END - timedelta(seconds=1))))
    print(f"{name}: {os.path.getsize(name) / 1e6:.0f} MB, {sv.sizes['ping_time']} pings, {channel}", flush=True)
    del ed, sv, mvbs
    gc.collect()
    os.remove(name)
grid = xr.concat(parts, dim="ping_time").sortby("ping_time")
grid = grid.groupby("ping_time").mean()   # a bin split between two files

# 3. Range to depth (the sonar looks up from depth0): the first 3 m (the transducer's ringing) and everything above
#    the surface are masked. Each band's mean Sv (averaged in linear units) in each time bin: migrating animals move
#    backscatter from one band to another between day and night.
depth = depth0 - grid["echo_range"].values
keep = (grid["echo_range"].values >= 3) & (depth >= 0)
sv_db = grid.values[:, keep]
z = depth[keep]
times = pd.to_datetime(grid["ping_time"].values)
if BANDS is None:
    edges = np.linspace(TOP_M, depth0 - 5, 4).round()
    BANDS = list(zip(edges[:-1], edges[1:]))
with warnings.catch_warnings():
    warnings.simplefilter("ignore", RuntimeWarning)   # a time bin with no data
    bands = pd.DataFrame({f"Sv_{a:.0f}_{b:.0f}m": 10 * np.log10(np.nanmean(10 ** (sv_db[:, (z >= a) & (z < b)] / 10), axis=1))
                          for a, b in BANDS}, index=times.rename("time_utc"))


# 4. Day and night: the sun's elevation at the sonar (NOAA's approximate solar position); the median Sv profile of
#    the day's and of the night's time bins.
def sun_elevation(t):
    d = (t - pd.Timestamp("2000-01-01 12:00")).total_seconds() / 86400
    g = np.radians((357.529 + 0.98560028 * d) % 360)
    q = (280.459 + 0.98564736 * d) % 360
    lam = np.radians(q + 1.915 * np.sin(g) + 0.020 * np.sin(2 * g))
    eps = np.radians(23.439 - 0.00000036 * d)
    dec = np.arcsin(np.sin(eps) * np.sin(lam))
    ra = np.degrees(np.arctan2(np.cos(eps) * np.sin(lam), np.cos(lam))) % 360
    gmst = (280.46061837 + 360.98564736629 * d) % 360
    ha = np.radians((gmst + lon - ra + 180) % 360 - 180)
    return np.degrees(np.arcsin(np.sin(np.radians(lat)) * np.sin(dec) + np.cos(np.radians(lat)) * np.cos(dec) * np.cos(ha)))


night = np.asarray(sun_elevation(times) < -6)   # darker than civil twilight
bands["night"] = night
with warnings.catch_warnings():
    warnings.simplefilter("ignore", RuntimeWarning)
    day_profile, night_profile = np.nanmedian(sv_db[~night], axis=0), np.nanmedian(sv_db[night], axis=0)

# 5. The echogram (surface at the top), the bands through time with the nights shaded, and the day and night
#    profiles; the MVBS grid as NetCDF and the bands as CSV.
fig = plt.figure(figsize=(14, 7.5))
a = fig.add_axes([0.06, 0.40, 0.66, 0.52])
b = fig.add_axes([0.06, 0.07, 0.66, 0.26], sharex=a)
c = fig.add_axes([0.80, 0.40, 0.17, 0.52], sharey=a)
mesh = a.pcolormesh(times, z, sv_db.T, shading="nearest", cmap="viridis", vmin=-90, vmax=-50)
a.set_ylim(depth0, 0)
a.set_ylabel("depth (m)")
a.set_title(f"{SONAR}, {FREQ_KHZ} kHz, {START:%Y-%m-%d %H:%M} to {END:%Y-%m-%d %H:%M} UTC")
fig.colorbar(mesh, cax=fig.add_axes([0.73, 0.40, 0.01, 0.52]), label="Sv (dB re 1 m$^{-1}$)")
for col in bands.columns.drop("night"):
    b.plot(times, bands[col], lw=0.8, label=col.replace("Sv_", "").replace("_", "-").replace("m", " m"))
b.set_ylabel("mean Sv (dB)")
b.legend(loc="upper left", fontsize=7, ncol=len(BANDS))
for s, e in zip(times[np.diff(np.r_[0, night.astype(int)]) == 1], times[np.diff(np.r_[night.astype(int), 0]) == -1]):
    b.axvspan(s, e, color="0.3", alpha=0.15, lw=0)
b.set_title("shaded: night (sun below -6 degrees)", fontsize=8, loc="left")
below = z >= TOP_M   # not the surface echo (about 0 dB)
c.plot(day_profile[below], z[below], "C1", label="day")
c.plot(night_profile[below], z[below], "C0", label="night")
c.set_xlim(-90, -45)
c.set_xlabel("median Sv (dB)")
c.legend(loc="lower left", fontsize=8)
plt.setp(c.get_yticklabels(), visible=False)
name = f"{SONAR}_{FREQ_KHZ}kHz_{START:%Y%m%dT%H%M}_{END:%Y%m%dT%H%M}"
fig.savefig(name + ".png", dpi=130)
grid.assign_coords(depth=("echo_range", depth)).to_dataset(name="Sv").to_netcdf(name + "_MVBS.nc")
bands.to_csv(name + "_bands.csv", float_format="%.2f")
summary = bands.groupby("night").mean().rename(index={False: "day", True: "night"})
print("mean Sv in each band (dB), day and night:\n" + summary.round(1).to_string())
