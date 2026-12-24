# pip install pandas numpy gsw matplotlib requests
import io
import gsw
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import requests

DATASET = "ooi-rs01sbps-sf01a-4a-nutnra101"         # a shallow profiler's nitrate (NUTNR, a SUNA) on ERDDAP: Slope Base, Oregon Offshore or Axial Base
START, END = "2025-06-01T00:00:00Z", "2025-07-01T00:00:00Z"   # the span, UTC
RISE = 5.0                                          # µmol/L: the nitracline is the shallowest depth where nitrate is this much above the profile's top
DEPTH_BIN = 5                                       # m: each profile is averaged in bins this thick

SERVER = "https://erddap.dataexplorer.oceanobservatories.org/erddap"
N = "mole_concentration_of_nitrate_in_sea_water_profiler_depth_enabled"
P = "sea_water_pressure_profiler_depth_enabled"
T = "sea_water_temperature_profiler_depth_enabled"

# 1. The nitrate a month a request. The SUNA runs on two profiles a day (at Slope Base in June 2025: 07:22 and 20:42
#    UTC, ~95 one-minute rows from ~190 m to ~7 m each), so a month is ~6,000 rows.
info = pd.read_csv(f"{SERVER}/info/{DATASET}/index.csv")
have = set(info.loc[info["Row Type"] == "variable", "Variable Name"])
if N not in have:
    raise SystemExit(f"{DATASET} has no {N}: is it a shallow profiler's NUTNR dataset?")


def month(a, b):
    names = ",".join(v for v in ("latitude", P, T, N) if v in have)
    query = (f"time,{names}&time>={a:%Y-%m-%dT%H:%M:%SZ}&time<{b:%Y-%m-%dT%H:%M:%SZ}"
             + (f"&{N}_qc_agg%3C4" if N + "_qc_agg" in have else ""))
    r = requests.get(f"{SERVER}/tabledap/{DATASET}.csv?{query}", timeout=600)
    if r.status_code == 404:   # no data in the month
        print(f"{a:%Y-%m}: no data")
        return None
    r.raise_for_status()
    return pd.read_csv(io.StringIO(r.text), skiprows=[1], parse_dates=["time"])


edges = list(pd.date_range(pd.Timestamp(START), pd.Timestamp(END), freq="MS").union([pd.Timestamp(START), pd.Timestamp(END)]))
parts = [x for a, b in zip(edges[:-1], edges[1:]) if (x := month(a, b)) is not None]
if not parts:
    raise SystemExit(f"no nitrate in {DATASET} between {START} and {END}")
df = pd.concat(parts, ignore_index=True).rename(columns={N: "nitrate", P: "pressure", T: "temperature"})
df = df.dropna(subset=["nitrate", "pressure"]).sort_values("time")
df = df[df["nitrate"].between(-10, 60)]   # the SUNA's range; a lamp or spectrum failure reads far outside it
df["depth_m"] = -gsw.z_from_p(df["pressure"], df["latitude"])

# 2. Profiles: samples more than 30 minutes apart start a new one. Each is averaged in DEPTH_BIN m bins; a profile that
#    spans less than 100 m is left out. The SUNA's nitrate is not corrected for temperature and salinity here and reads
#    a few µmol/L low near the surface (-4 to -5 µmol/L at Slope Base in June 2025, where the real value is ~0), so the
#    nitracline is a rise above the profile's own top 20 m, which that offset does not move.
df["profile"] = (df["time"].diff() > pd.Timedelta("30min")).cumsum()
df["bin_m"] = (df["depth_m"] // DEPTH_BIN + 0.5) * DEPTH_BIN
rows, bins = [], []
for k, g in df.groupby("profile"):
    prof = g.groupby("bin_m")["nitrate"].mean()
    if prof.index.max() - prof.index.min() < 100:
        continue
    top = prof[prof.index <= prof.index.min() + 20].median()
    above = prof.index[prof >= top + RISE]
    grad = prof.rolling(3, center=True, min_periods=2).mean().diff() / DEPTH_BIN   # µmol/L per m
    when = g["time"].iloc[0]
    rows.append({"time": when, "top_m": prof.index.min(), "bottom_m": prof.index.max(), "top_nitrate": top,
                 "bottom_nitrate": prof.iloc[-1], "nitracline_m": above.min() if len(above) else np.nan,
                 "steepest_m": grad.idxmax(), "steepest_umol_l_per_m": grad.max()})
    bins.append(prof.rename(when))
if not rows:
    raise SystemExit(f"{DATASET}: no profile spanning 100 m between {START} and {END}")
pro = pd.DataFrame(rows).set_index("time")
grid = pd.concat(bins, axis=1).sort_index()   # depth down, profile across
print(f"{DATASET}: {len(pro)} profiles, {pro['top_m'].median():.0f} to {pro['bottom_m'].median():.0f} m (median); "
      f"nitrate {pro['top_nitrate'].median():.1f} µmol/L in the top 20 m and {pro['bottom_nitrate'].median():.1f} at the bottom (medians)")
print(f"nitracline ({RISE:g} µmol/L above the top) at {pro['nitracline_m'].median():.0f} m (median; "
      f"{pro['nitracline_m'].quantile(0.1):.0f} to {pro['nitracline_m'].quantile(0.9):.0f} m, 10th-90th percentile); "
      f"steepest at {pro['steepest_m'].median():.0f} m ({pro['steepest_umol_l_per_m'].median():.2f} µmol/L per m)")
print(f"{int(pro['nitracline_m'].isna().sum())} profiles never rose {RISE:g} µmol/L above their top")

# 3. Plot and save: the section, the profiles with their median, the nitracline's depth through time.
out = f"{DATASET}_{START[:10]}_{END[:10]}_nitrate"
pro.rename_axis("time_utc").to_csv(out + "_profiles.csv", float_format="%.2f")
grid.T.rename_axis("time_utc").to_csv(out + "_binned.csv", float_format="%.2f")
fig = plt.figure(figsize=(12, 7.5))
a = fig.add_subplot(2, 3, (1, 2))
mesh = a.pcolormesh(grid.columns, grid.index, grid.to_numpy(), shading="nearest", cmap="viridis",
                    vmin=np.nanpercentile(grid, 1), vmax=np.nanpercentile(grid, 99))
fig.colorbar(mesh, ax=a, label="nitrate (µmol/L)")
a.plot(pro.index, pro["nitracline_m"], "w.", ms=4, label=f"nitracline (+{RISE:g} µmol/L)")
a.invert_yaxis()
a.set_ylabel("depth (m)")
a.legend(loc="lower left", fontsize=8, facecolor="0.3", labelcolor="w")
a.set_title(f"{DATASET}, {START[:10]} to {END[:10]}", fontsize=10)
b = fig.add_subplot(2, 3, (4, 5), sharex=a)
b.plot(pro.index, pro["nitracline_m"], "k.", ms=4, label="nitracline")
b.plot(pro.index, pro["steepest_m"], ".", color="tab:orange", ms=4, label="steepest gradient")
b.invert_yaxis()
b.set_ylabel("depth (m)")
b.legend(loc="best", fontsize=8)
fig.autofmt_xdate()
c = fig.add_subplot(1, 3, 3)
for col in grid.columns:
    c.plot(grid[col], grid.index, color="0.75", lw=0.4)
c.plot(grid.median(axis=1), grid.index, "k", lw=2, label="median")
c.axhline(pro["nitracline_m"].median(), color="tab:blue", ls="--", lw=1, label="median nitracline")
c.invert_yaxis()
c.set_xlabel("nitrate (µmol/L)")
c.set_ylabel("depth (m)")
c.legend(loc="lower left", fontsize=8)
fig.tight_layout()
fig.savefig(out + ".png", dpi=150)
