# pip install pandas numpy gsw matplotlib requests
import io
import gsw
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import requests

DATASET = "ooi-rs03axpd-dp03a-06-dostad304"         # a profiler's oxygen on ERDDAP: a deep profiler (DOSTA) reaches the oxygen minimum
START, END = "2024-09-01T00:00:00Z", "2025-03-01T00:00:00Z"   # the span, UTC
LIMITS = [60.0, 20.0]                               # µmol/kg: the depths where oxygen is below each (hypoxic ~1.4 mL/L; the OMZ core)
DEPTH_BIN = 10                                      # dbar: the profile is averaged in bins this thick, a day at a time

SERVER = "https://erddap.dataexplorer.oceanobservatories.org/erddap"
O2 = "moles_of_oxygen_per_unit_mass_in_sea_water_profiler_depth_enabled"
P = "sea_water_pressure_profiler_depth_enabled"

# 1. A day's profile in DEPTH_BIN dbar bins, averaged on the server (orderByMean "time/1day,P/DEPTH_BIN") three
#    months a request, without QARTOD-failed (4) or missing (9) samples. A deep profiler writes ~300,000 rows a month;
#    the bins are ~8,000 (Axial Base, October 2024: 0.8 s).
info = pd.read_csv(f"{SERVER}/info/{DATASET}/index.csv")
have = set(info.loc[info["Row Type"] == "variable", "Variable Name"])
if O2 not in have:
    raise SystemExit(f"{DATASET} has no {O2}: a fixed sensor's oxygen is the low_oxygen_days task's")


def get(a, b):
    query = (f"time,latitude,{P},{O2}&time>={a:%Y-%m-%dT%H:%M:%SZ}&time<{b:%Y-%m-%dT%H:%M:%SZ}"
             + (f"&{O2}_qc_agg%3C4" if O2 + "_qc_agg" in have else "") + f'&orderByMean("time/1day,{P}/{DEPTH_BIN}")')
    r = requests.get(f"{SERVER}/tabledap/{DATASET}.csv?{query}", timeout=600)
    if r.status_code == 404:   # no data in the span
        return None
    r.raise_for_status()
    return pd.read_csv(io.StringIO(r.text), skiprows=[1], parse_dates=["time"])


edges = list(pd.date_range(pd.Timestamp(START), pd.Timestamp(END), freq="3MS").union([pd.Timestamp(START), pd.Timestamp(END)]))
parts = [x for a, b in zip(edges[:-1], edges[1:]) if (x := get(a, b)) is not None]
if not parts:
    raise SystemExit(f"no profiler oxygen in {DATASET} between {START} and {END}")
df = pd.concat(parts, ignore_index=True).rename(columns={O2: "o2"}).dropna(subset=["o2"])
df["pressure_dbar"] = (df[P] + 0.5) * DEPTH_BIN    # orderByMean returns the bin's number for the binned column
df["depth_m"] = -gsw.z_from_p(df["pressure_dbar"], df["latitude"])
df = df[df["o2"].between(0, 400)]
grid = df.pivot_table(index="depth_m", columns="time", values="o2")   # depth down, day across

# 2. Each day: the depth and value of the minimum (in a 3-bin running mean, so one noisy bin does not set it), the depth
#    range profiled, and the shallowest and deepest depths below each limit. A limit the day's profile never reaches
#    below is left blank: Oregon Offshore's deep profiler stops at ~575 m, above the minimum (~800-900 m off Oregon).
rows = []
for t, prof in grid.items():
    prof = prof.dropna()
    if len(prof) < 10:
        continue
    smooth = prof.rolling(3, center=True, min_periods=1).mean()
    row = {"date": t.date(), "top_m": prof.index.min(), "bottom_m": prof.index.max(),
           "o2_min_umol_kg": smooth.min(), "o2_min_depth_m": smooth.idxmin()}
    for lim in LIMITS:
        below = prof.index[prof < lim]
        row[f"shallowest_below_{lim:g}_m"] = below.min() if len(below) else np.nan
        row[f"deepest_below_{lim:g}_m"] = below.max() if len(below) else np.nan
    rows.append(row)
day = pd.DataFrame(rows).set_index("date")
if day.empty:
    raise SystemExit(f"{DATASET}: no day had a profile of 10 bins or more between {START} and {END}")
print(f"{DATASET}: {len(day)} days profiled, from {day['top_m'].median():.0f} to {day['bottom_m'].median():.0f} m (median)")
print(f"oxygen minimum {day['o2_min_umol_kg'].median():.1f} µmol/kg (median; {day['o2_min_umol_kg'].min():.1f} to "
      f"{day['o2_min_umol_kg'].max():.1f}) at {day['o2_min_depth_m'].median():.0f} m ({day['o2_min_depth_m'].quantile(0.1):.0f} "
      f"to {day['o2_min_depth_m'].quantile(0.9):.0f} m, 10th-90th percentile)")
if (day["o2_min_depth_m"] > day["bottom_m"] - 2 * DEPTH_BIN).mean() > 0.5:
    print("the minimum is at the bottom of most profiles: the profiler stops above the oxygen minimum, so the minimum is a bound")
for lim in LIMITS:
    s = day[f"shallowest_below_{lim:g}_m"]
    print(f"below {lim:g} µmol/kg from {s.median():.0f} m (median) to {day[f'deepest_below_{lim:g}_m'].median():.0f} m, on "
          f"{int(s.notna().sum())} of {len(day)} days" if s.notna().any() else f"never below {lim:g} µmol/kg")
monthly = day.groupby(pd.to_datetime(day.index).strftime("%Y-%m"))[["o2_min_umol_kg", "o2_min_depth_m"]].median()
print(monthly.round(1).to_string())

# 3. Plot and save: the oxygen section with the minimum's depth and each limit's top; the minimum's value and depth.
out = f"{DATASET}_{START[:10]}_{END[:10]}_oxygen_minimum"
day.to_csv(out + "_daily.csv", float_format="%.1f")
fig, (a, b) = plt.subplots(2, 1, sharex=True, figsize=(11, 8), gridspec_kw={"height_ratios": [2, 1]})
mesh = a.pcolormesh(grid.columns, grid.index, grid.to_numpy(), shading="nearest", cmap="viridis", vmin=0, vmax=df["o2"].quantile(0.99))
fig.colorbar(mesh, ax=a, label="oxygen (µmol/kg)")
when = pd.to_datetime(day.index).tz_localize("UTC")
a.plot(when, day["o2_min_depth_m"], "w.", ms=3, label="depth of the minimum")
for lim, style in zip(LIMITS, ["--", ":"]):
    a.plot(when, day[f"shallowest_below_{lim:g}_m"], "w", ls=style, lw=1, label=f"top of < {lim:g} µmol/kg")
a.invert_yaxis()
a.set_ylabel("depth (m)")
a.legend(loc="lower left", fontsize=8, facecolor="0.3", labelcolor="w")
a.set_title(f"{DATASET}: the oxygen minimum, daily profiles, {START[:10]} to {END[:10]}")
b.plot(when, day["o2_min_umol_kg"], "k.", ms=3)
b.set_ylabel("minimum (µmol/kg)")
b2 = b.twinx()
b2.plot(when, day["o2_min_depth_m"], ".", color="tab:blue", ms=3)
b2.invert_yaxis()
b2.set_ylabel("its depth (m)", color="tab:blue")
fig.autofmt_xdate()
fig.tight_layout()
fig.savefig(out + ".png", dpi=150)
