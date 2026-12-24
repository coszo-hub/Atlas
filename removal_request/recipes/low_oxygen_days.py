# pip install pandas numpy matplotlib requests
import io
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import requests

DATASET = "ooi-ce02shbp-lj01d-06-dostad106"         # a fixed OOI oxygen dataset on ERDDAP (DOSTA, or a CTDBP that carries oxygen)
START, END = "2025-05-01T00:00:00Z", "2025-11-01T00:00:00Z"   # the span, UTC
THRESHOLD = 61.0                                    # µmol/kg: hypoxia, 1.4 mL/L (the Oregon shelf convention) at seawater density
SEVERE = 22.0                                       # µmol/kg: severe hypoxia, 0.5 mL/L
DAY_RULE = "mean"                                   # a day counts as low when its "mean" (or its "min") is below THRESHOLD

SERVER = "https://erddap.dataexplorer.oceanobservatories.org/erddap"
O2 = "moles_of_oxygen_per_unit_mass_in_sea_water"

# 1. Hourly means of oxygen, made on the server (orderByMean) a month a request, without QARTOD-failed (4) or missing
#    (9) samples where the dataset has a flag. The sensor writes a row a minute: ~44,000 a month, ~730 hourly means.
info = pd.read_csv(f"{SERVER}/info/{DATASET}/index.csv")
have = set(info.loc[info["Row Type"] == "variable", "Variable Name"])
if O2 not in have:
    raise SystemExit(f"{DATASET} has no {O2}: a profiler's oxygen is the oxygen_minimum_depth task's, not this one's")


def month(a, b):
    query = (f"time,{O2}&time>={a:%Y-%m-%dT%H:%M:%SZ}&time<{b:%Y-%m-%dT%H:%M:%SZ}"
             + (f"&{O2}_qc_agg%3C4" if O2 + "_qc_agg" in have else "") + '&orderByMean("time/1hour")')
    r = requests.get(f"{SERVER}/tabledap/{DATASET}.csv?{query}", timeout=600)
    if r.status_code == 404:   # no data in the month
        print(f"{a:%Y-%m}: no data")
        return None
    r.raise_for_status()
    return pd.read_csv(io.StringIO(r.text), skiprows=[1], parse_dates=["time"], index_col="time")[O2]


edges = list(pd.date_range(pd.Timestamp(START), pd.Timestamp(END), freq="MS").union([pd.Timestamp(START), pd.Timestamp(END)]))
parts = [x for a, b in zip(edges[:-1], edges[1:]) if (x := month(a, b)) is not None]
if not parts:
    raise SystemExit(f"no oxygen in {DATASET} between {START} and {END}")
o2 = pd.concat(parts).sort_index()
o2 = o2[(o2 >= 0) & (o2 < 500)]   # an optode stuck at a bad value; 0 is real in severe hypoxia

# 2. Each day: its mean and minimum, the hours below THRESHOLD and below SEVERE, and how many of its 24 hours have data
#    (a day with fewer than 12 is left uncounted).
day = pd.DataFrame({"mean_umol_kg": o2.resample("1D").mean(), "min_umol_kg": o2.resample("1D").min(),
                    "hours_with_data": o2.resample("1D").count(),
                    "hours_below_threshold": (o2 < THRESHOLD).resample("1D").sum(),
                    "hours_below_severe": (o2 < SEVERE).resample("1D").sum()})
day.loc[day["hours_with_data"] < 12, ["mean_umol_kg", "min_umol_kg"]] = np.nan
day["low"] = day[f"{DAY_RULE}_umol_kg"] < THRESHOLD
day["severe"] = day[f"{DAY_RULE}_umol_kg"] < SEVERE

# 3. Runs: consecutive low days (a day with no data ends a run).
runs, start = [], None
for t, low in day["low"].items():
    if low and start is None:
        start = t
    if not low and start is not None:
        runs.append((start, t - pd.Timedelta(days=1)))
        start = None
if start is not None:
    runs.append((start, day.index[-1]))
counted = int(day["mean_umol_kg"].notna().sum())
print(f"{DATASET}: {int(day['low'].sum())} of {counted} days with data had a {DAY_RULE} below {THRESHOLD:g} µmol/kg; "
      f"{int(day['severe'].sum())} below {SEVERE:g}; {int(day['hours_below_threshold'].sum())} hours below {THRESHOLD:g}")
for a, b in sorted(runs, key=lambda r: r[0] - r[1])[:5]:
    print(f"  longest runs: {a:%Y-%m-%d} to {b:%Y-%m-%d} ({(b - a).days + 1} days)")
for m, g in day.groupby(day.index.strftime("%Y-%m")):
    print(f"  {m}: {int(g['low'].sum())} low days of {int(g['mean_umol_kg'].notna().sum())}, lowest hour {o2[m].min():.1f} µmol/kg")

# 4. Plot and save: the hourly oxygen with the thresholds and the low days shaded; the hours below each day.
out = f"{DATASET}_{START[:10]}_{END[:10]}_low_oxygen"
day.rename_axis("date_utc").to_csv(out + "_daily.csv", float_format="%.2f")
pd.DataFrame([{"start": a.date(), "end": b.date(), "days": (b - a).days + 1} for a, b in runs]).to_csv(out + "_runs.csv", index=False)
fig, (a, b) = plt.subplots(2, 1, sharex=True, figsize=(11, 6.5), gridspec_kw={"height_ratios": [2, 1]})
for t in day.index[day["low"]]:
    a.axvspan(t, t + pd.Timedelta(days=1), color="tab:red", alpha=0.12, lw=0)
h = o2.asfreq("1h")   # a gap is left blank, not bridged
a.plot(h.index, h, "k", lw=0.5, label="hourly mean")
a.axhline(THRESHOLD, color="tab:red", ls="--", lw=1, label=f"hypoxic, {THRESHOLD:g} µmol/kg")
a.axhline(SEVERE, color="darkred", ls=":", lw=1, label=f"severe, {SEVERE:g} µmol/kg")
a.set_ylabel("oxygen (µmol/kg)")
a.legend(loc="upper right", fontsize=8)
a.set_title(f"{DATASET}: low-oxygen days (shaded: daily {DAY_RULE} below {THRESHOLD:g}), {START[:10]} to {END[:10]}")
b.bar(day.index, day["hours_below_threshold"], width=1, align="edge", color="tab:red", label=f"below {THRESHOLD:g}")
b.bar(day.index, day["hours_below_severe"], width=1, align="edge", color="darkred", label=f"below {SEVERE:g}")
b.set_ylabel("hours a day")
b.set_ylim(0, 24)
b.legend(loc="upper right", fontsize=8)
fig.autofmt_xdate()
fig.tight_layout()
fig.savefig(out + ".png", dpi=150)
