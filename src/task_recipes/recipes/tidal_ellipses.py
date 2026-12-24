# pip install requests xarray netCDF4 pandas numpy utide matplotlib
import re
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import requests
import utide
import xarray as xr

DATASET = "RS01SBPS-PC01A-05-ADCPTD102-streamed-adcp_velocity_beam"   # an ADCP's Gold Copy stream (its download recipe names it): Slope Base 200 m platform, looking up
LAT = 44.53                                   # the site's latitude (Axial Base 45.83, Oregon Shelf 44.64, Oregon Offshore 44.37)
START, END = "2025-06-01T00:00:00", "2025-07-01T00:00:00"   # the span, UTC: 29 days or more separate M2 from S2 and K1 from O1
CONSTITUENTS = ["M2", "S2", "N2", "K1", "O1"]  # the tides to report (each needs the span to resolve it from its neighbours)
ERROR_MAX = 0.1                               # m/s: a sample whose error velocity is larger is left out
MIN_GOOD = 0.5                                # an hour's bin needs this share of its samples left, else it is blank
MIN_COVER = 0.8                               # a bin is analysed only if this share of its hours have a mean

T = "https://thredds.dataexplorer.oceanobservatories.org/thredds"
stamp = lambda t: t.replace("-", "").replace(":", "")[:15]

# 1. The ADCP's files overlapping the span (its folder also holds the CTD files used to process it), read through
#    OPeNDAP: east, north and error velocity and the bins' depths. East and north are in Earth coordinates with the
#    magnetic variation accounted for (OOI's processing). A sample with a large error velocity (the four beams
#    disagree) is left out, and each file is averaged to hourly means at once: the ADCPs sample every 0.8-1.9 s.
xml = requests.get(f"{T}/catalog/ooigoldcopy/public/{DATASET}/catalog.xml", timeout=120).text
paths = [p for p in re.findall(r'urlPath="([^"]+\.nc)"', xml)
         if f"_{DATASET}_" in p and (s := re.search(r"_(\d{8}T\d{6})[.\d]*-(\d{8}T\d{6})[.\d]*\.nc$", p))
         and s.group(2) >= stamp(START) and s.group(1) <= stamp(END)]
U, V = "eastward_seawater_velocity", "northward_seawater_velocity"
parts, depths = [], []
for path in sorted(paths):
    ds = xr.open_dataset(f"{T}/dodsC/{path}").swap_dims({"obs": "time"})
    ds = ds[[U, V, "error_seawater_velocity", "bin_depths"]].sel(time=slice(START, END)).load()
    if not ds.sizes["time"]:
        continue
    bad = np.abs(ds["error_seawater_velocity"]) > ERROR_MAX
    hourly = ds[[U, V]].where(~bad).resample(time="1h").mean()
    good = ds[U].where(~bad).notnull().resample(time="1h").mean()
    parts.append(hourly.where(good >= MIN_GOOD))
    depths.append(ds["bin_depths"].median("time").values)
    print(f"{path.rsplit('_', 1)[-1]}: {ds.sizes['time']} samples", flush=True)
if not parts:
    raise SystemExit(f"no {DATASET} data between {START} and {END}")
data = xr.concat(parts, dim="time").sortby("time")
data = data.groupby("time").mean()   # an hour split between two files
depth = np.nanmedian(np.array(depths), axis=0)   # each bin's depth (m) from the ADCP's own pressure
u = data[U].to_pandas()   # time x bin
v = data[V].to_pandas()
hours = pd.date_range(u.index[0], u.index[-1], freq="1h")
u, v = u.reindex(hours), v.reindex(hours)
days = (hours[-1] - hours[0]).total_seconds() / 86400
print(f"{len(hours)} hours ({days:.1f} days), {u.shape[1]} bins from {depth.min():.0f} to {depth.max():.0f} m")
if days < 14:
    print("less than 14 days: M2 and S2 cannot be told apart, and the diurnal tides are poorly resolved")

# 2. A harmonic fit (UTide, ordinary least squares) to each bin's east and north velocity together: for each tide the
#    current ellipse, its semi-major and semi-minor axes (a negative minor axis turns clockwise), the inclination of the
#    major axis (degrees counter-clockwise from east) and the phase (Greenwich, degrees).
rows = []
for b in u.columns:
    ok = u[b].notna() & v[b].notna()
    if ok.mean() < MIN_COVER:
        continue
    coef = utide.solve(hours[ok], u[b][ok].to_numpy(), v[b][ok].to_numpy(), lat=LAT, method="ols",
                       conf_int="linear", trend=False, verbose=False)
    names = list(coef["name"])
    for c in CONSTITUENTS:
        if c in names:
            i = names.index(c)
            rows.append({"bin": int(b), "depth_m": round(float(depth[b]), 1), "constituent": c,
                         "major_cm_s": coef["Lsmaj"][i] * 100, "minor_cm_s": coef["Lsmin"][i] * 100,
                         "inclination_deg": coef["theta"][i], "phase_deg": coef["g"][i],
                         "major_ci_cm_s": coef["Lsmaj_ci"][i] * 100})
ell = pd.DataFrame(rows)
if ell.empty:
    raise SystemExit(f"no bin has {MIN_COVER:.0%} of its hours: lower MIN_COVER or MIN_GOOD, or choose another span")
missing = [c for c in CONSTITUENTS if c not in set(ell["constituent"])]
if missing:
    print("not resolved in this span:", ", ".join(missing))
for c, g in ell.groupby("constituent", sort=False):
    turn = "clockwise" if (g["minor_cm_s"] < 0).mean() > 0.5 else "counter-clockwise"
    print(f"{c}: semi-major {g['major_cm_s'].median():.1f} cm/s (median of {len(g)} bins, {g['major_cm_s'].min():.1f}-"
          f"{g['major_cm_s'].max():.1f}), inclination {g['inclination_deg'].median():.0f} deg, mostly {turn}")

# 3. Plot: each tide's semi-major axis, ellipticity (minor/major), inclination and phase against depth, and the M2 (or
#    first) tide's ellipses at three depths.
fig = plt.figure(figsize=(13, 8))
grid = fig.add_gridspec(2, 4)
panels = [("major_cm_s", "semi-major axis (cm/s)"), ("ellipticity", "ellipticity (minor/major; < 0 clockwise)"),
          ("inclination_deg", "inclination (° ccw from east)"), ("phase_deg", "phase (° Greenwich)")]
ell["ellipticity"] = ell["minor_cm_s"] / ell["major_cm_s"]
for k, (col, label) in enumerate(panels):
    ax = fig.add_subplot(grid[0, k])
    for c, g in ell.groupby("constituent", sort=False):   # angles wrap (180° and 360°): points, not lines
        ax.plot(g[col], g["depth_m"], ".-" if k < 2 else ".", ms=3 if k < 2 else 5, label=c)
    ax.invert_yaxis()
    ax.set_xlabel(label, fontsize=8)
    if k == 0:
        ax.set_ylabel("depth (m)")
        ax.legend(fontsize=8)
first = next(c for c in CONSTITUENTS if c in set(ell["constituent"]))
g = ell[ell["constituent"] == first].sort_values("depth_m")
picks = g.iloc[[0, len(g) // 2, -1]]
phi = np.linspace(0, 2 * np.pi, 200)
for k, (_, r) in enumerate(picks.iterrows()):
    ax = fig.add_subplot(grid[1, k])
    th = np.radians(r["inclination_deg"])
    x, y = r["major_cm_s"] * np.cos(phi), r["minor_cm_s"] * np.sin(phi)
    ax.plot(x * np.cos(th) - y * np.sin(th), x * np.sin(th) + y * np.cos(th), "k")
    lim = max(picks["major_cm_s"]) * 1.1
    ax.set_xlim(-lim, lim)
    ax.set_ylim(-lim, lim)
    ax.set_aspect("equal")
    ax.axhline(0, color="0.8", lw=0.5)
    ax.axvline(0, color="0.8", lw=0.5)
    ax.set_title(f"{first} at {r['depth_m']:.0f} m ({'cw' if r['minor_cm_s'] < 0 else 'ccw'})", fontsize=9)
    ax.set_xlabel("east (cm/s)", fontsize=8)
    ax.set_ylabel("north (cm/s)", fontsize=8)
fig.suptitle(f"{DATASET.split('-streamed')[0]}: tidal current ellipses (UTide), {START[:10]} to {END[:10]}", fontsize=11)
fig.tight_layout()
name = f"{DATASET.split('-streamed')[0]}_{START[:10]}_{END[:10]}_tidal_ellipses"
fig.savefig(name + ".png", dpi=150)
ell.to_csv(name + ".csv", index=False, float_format="%.4f")
