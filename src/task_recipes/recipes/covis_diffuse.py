# pip install requests scipy numpy pandas matplotlib
import io
import re
import warnings
from datetime import datetime, timedelta
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import requests
import scipy.io

# COVIS, the Cabled Observatory Vent Imaging Sonar at the ASHES vent field, Axial Seamount (RS03ASHS-MJ03B-12-COVISA301):
# its diffuse-flow maps, processed by the COVIS team (post-processing v3.2) from each hour's 200 kHz diffuse-mode run.
# Each map is a 60 x 60 m grid at 0.5 m around the sonar; where warm water seeps through the seafloor, the turbulence
# blurs the seafloor's echo from ping to ping, so the decorrelation between pings is high. The processed maps run from
# July 2020 to 16 September 2023, one an hour (about 325 kB each); the raw sonar files are in data/BROWSE.
START, END = datetime(2023, 9, 13), datetime(2023, 9, 16)   # UTC; END is not included
STEP_HOURS = 1                     # one map every this many hours (1: all of them; a month is 720 maps, about 230 MB)
GRID = "decorrelation"             # one of the 7 grids: decorrelation intensity, decorrelation, intensity, Chi_var, SI,
                                   # Sig_phi2, Kp (OOI's COVIS_data_structure_description_diffuse_rev1.pdf)
THRESHOLD = 0.2                    # decorrelation above which a cell counts as diffuse flow (in the area series)
BASE = "http://piweb.ooirsn.uw.edu/covis/processed/latest"

# 1. The maps in the span: a folder a day, a sub-folder a run (COVIS-YYYYMMDDTHHMMSS-diffuse1/) holding its .mat.
runs = []
day = START.replace(hour=0, minute=0, second=0, microsecond=0)
while day < END:
    r = requests.get(f"{BASE}/{day:%Y/%m/%d}/", timeout=120)
    if r.ok:
        for name in re.findall(r'href="(COVIS-\d{8}T\d{6}-diffuse\d)/"', r.text):
            t = datetime.strptime(name[6:21], "%Y%m%dT%H%M%S")
            if START <= t < END:
                runs.append((t, f"{BASE}/{day:%Y/%m/%d}/{name}/{name}.mat"))
    day += timedelta(days=1)
runs = sorted(set(runs))
if STEP_HOURS > 1:
    runs = [r for r in runs if (r[0] - runs[0][0]).total_seconds() // 3600 % STEP_HOURS == 0]
if not runs:
    raise SystemExit(f"no COVIS diffuse maps between {START} and {END}: they run from July 2020 to 16 September 2023")
print(f"{len(runs)} maps, {runs[0][0]} to {runs[-1][0]}", flush=True)

# 2. Each map's GRID (the grids share one set of coordinates, metres from the sonar), the mean over the cells the
#    sonar saw (those with interpolation weight w > 0; a cell it did not see is 0) and the area above THRESHOLD.
def fetch(url):
    """The .mat file's bytes, or None: a run whose processing failed has only metadata.json and output.txt (3 of 72
    in 13-15 September 2023), and the server now and then answers with something else, so it is asked three times."""
    for _ in range(3):
        r = requests.get(url, timeout=120)
        if r.ok and r.content.startswith(b"MATLAB"):
            return r.content
    return None


maps, rows, missing = [], [], []
for t, url in runs:
    data = fetch(url)
    if data is None:
        missing.append(f"{t:%Y-%m-%d %H:%M}")
        continue
    covis = scipy.io.loadmat(io.BytesIO(data), squeeze_me=True, struct_as_record=False)["covis"]
    grid = {g.type: g for g in np.atleast_1d(covis.grid)}[GRID]
    v = np.asarray(grid.v, float)
    seen = np.asarray(grid.w, float) > 0
    maps.append(np.where(seen, v, np.nan))
    cell = float(grid.spacing.dx) * float(grid.spacing.dy)
    rows.append({"time_utc": t, f"mean_{GRID}": np.nanmean(v[seen]), "cells_seen": int(seen.sum()),
                 "area_above_threshold_m2": float(((v > THRESHOLD) & seen).sum() * cell) if GRID == "decorrelation" else np.nan})
if missing:
    print(f"{len(missing)} runs have no map (their processing failed: the run's output.txt says why): {', '.join(missing)}")
if not maps:
    raise SystemExit("no map could be read")
x, y = np.asarray(grid.x, float), np.asarray(grid.y, float)
series = pd.DataFrame(rows).set_index("time_utc")
with warnings.catch_warnings():
    warnings.simplefilter("ignore", RuntimeWarning)
    mean_map = np.nanmean(np.stack(maps), axis=0)   # a cell no map saw stays NaN

# 3. Plot the mean map and the hour-by-hour series, and write the series and the mean map (x, y, value) as CSV.
fig = plt.figure(figsize=(12, 5))
a = fig.add_axes([0.05, 0.12, 0.36, 0.78])
mesh = a.pcolormesh(x, y, mean_map, shading="nearest", cmap="magma")
a.plot(0, 0, "c^", ms=8, label="COVIS")
a.set_aspect("equal")
a.set_xlabel("x (m from COVIS)")
a.set_ylabel("y (m from COVIS)")
a.set_title(f"mean {GRID}, {len(maps)} maps")
a.legend(loc="lower left")
fig.colorbar(mesh, ax=a, shrink=0.8)
b = fig.add_axes([0.53, 0.55, 0.44, 0.35])
b.plot(series.index, series[f"mean_{GRID}"], "k.-", lw=0.6, ms=3)
b.set_ylabel(f"mean {GRID}")
c = fig.add_axes([0.53, 0.12, 0.44, 0.35], sharex=b)
if GRID == "decorrelation":
    c.plot(series.index, series["area_above_threshold_m2"], "C3.-", lw=0.6, ms=3)
    c.set_ylabel(f"area > {THRESHOLD} (m$^2$)")
fig.autofmt_xdate()
fig.suptitle(f"COVIS diffuse flow, ASHES (Axial), {START:%Y-%m-%d} to {END:%Y-%m-%d} UTC")
name = f"COVIS_diffuse_{START:%Y%m%d}_{END:%Y%m%d}"
fig.savefig(name + ".png", dpi=130)
series.to_csv(name + "_series.csv", float_format="%.5g")
pd.DataFrame({"x_m": x.ravel(), "y_m": y.ravel(), f"mean_{GRID}": mean_map.ravel()}).dropna().to_csv(name + "_map.csv", index=False, float_format="%.5g")
print(series.describe().round(4).to_string())
