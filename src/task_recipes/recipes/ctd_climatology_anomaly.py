# pip install requests pandas numpy matplotlib
import io
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import requests

DATASET = "ooi-rs03axps-pc03a-4a-ctdpfa303"   # a fixed CTD's ERDDAP dataset (its download recipe names it): Axial Base 200 m platform
VARIABLE = "sea_water_temperature"            # the variable (a fixed CTD's names have no _profiler_depth_enabled ending)
START, END = "2014-10-01", "2026-11-01"       # the years to read, UTC; the climatology is built from CLIMATOLOGY's years
CLIMATOLOGY = ("2014-10-01", "2026-11-01")    # the base period of the climatology (at least 3 years with data)
WINDOW = 5                                    # days either side of a day of the year pooled into its climatology (Hobday: 5)
SMOOTH = 31                                   # days: the running mean that smooths the climatology and its percentiles
PERCENTILE = 90                               # a warm event is above this percentile (a cold one below 100 - PERCENTILE)
MIN_DAYS = 5                                  # an event lasts at least this many days; gaps of 2 days or less join two
MIN_SAMPLES = 360                             # a day needs this many good samples (ERDDAP has about one a minute, 1,440)

E = "https://erddap.dataexplorer.oceanobservatories.org/erddap"

# 1. Daily means and counts computed by ERDDAP itself (orderByMean, orderByCount): ten years arrive in seconds instead of
#    five million rows. Samples flagged 4 (fail) or 9 (missing) by QARTOD are left out by the constraint.
def daily(how):
    url = (f"{E}/tabledap/{DATASET}.csv?time,{VARIABLE}&{VARIABLE}_qc_agg<4&time>={START}&time<{END}"
           f'&orderBy{how}("time/1day")')
    r = requests.get(url, timeout=600)
    if r.status_code == 404:   # ERDDAP's answer to a span with no rows
        raise SystemExit(f"no {VARIABLE} in {DATASET} between {START} and {END}")
    r.raise_for_status()
    return pd.read_csv(io.StringIO(r.text), skiprows=[1], parse_dates=["time"]).set_index("time")[VARIABLE], r.text.split("\n")[1].split(",")[1]


(mean, units), (count, _) = daily("Mean"), daily("Count")
day = pd.DataFrame({"value": mean, "samples": count})
day.index = day.index.tz_localize(None).normalize()
day = day.asfreq("D")
day.loc[day["samples"] < MIN_SAMPLES, "value"] = np.nan
print(f"{day['value'].notna().sum()} days with data of {len(day)} ({day.index[0]:%Y-%m-%d} to {day.index[-1]:%Y-%m-%d})")

# 2. The climatology for each day of the year: every value within WINDOW days of it (across the base years), its mean
#    and percentiles, then a SMOOTH-day running mean around the year (Hobday et al. 2016's marine heatwave method).
base = day.loc[CLIMATOLOGY[0]:CLIMATOLOGY[1], "value"].dropna()
doy = np.minimum(base.index.day_of_year, 365)   # 31 December of a leap year joins the 365th day
years = len(set(base.index.year))
if years < 3:
    raise SystemExit(f"only {years} years with data in the base period {CLIMATOLOGY}: a climatology needs at least 3")
rows = []
for d in range(1, 366):
    near = np.abs((doy - d + 182) % 365 - 182) <= WINDOW
    v = base.values[near]
    rows.append((d, v.mean(), np.percentile(v, PERCENTILE), np.percentile(v, 100 - PERCENTILE), len(v)) if len(v) else (d, np.nan, np.nan, np.nan, 0))
clim = pd.DataFrame(rows, columns=["doy", "mean", "high", "low", "n"]).set_index("doy")
wrap = pd.concat([clim.iloc[-SMOOTH:], clim, clim.iloc[:SMOOTH]])   # a running mean around the year, not across its ends
clim[["mean", "high", "low"]] = wrap[["mean", "high", "low"]].rolling(SMOOTH, center=True, min_periods=1).mean().iloc[SMOOTH:-SMOOTH].values
d = np.minimum(day.index.day_of_year, 365)
for c in ("mean", "high", "low"):
    day[c] = clim.loc[d, c].values
day["anomaly"] = day["value"] - day["mean"]


# 3. Events: runs of MIN_DAYS or more days above the high percentile (warm) or below the low one (cold), a gap of two
#    days or less joining two runs.
def events(above, sign):
    out, run = [], []
    days = day.index[above.fillna(False).values]
    for t in days:
        if run and (t - run[-1]).days > 3:
            out.append(run)
            run = []
        run.append(t)
    if run:
        out.append(run)
    rows = []
    for r in out:
        if (r[-1] - r[0]).days + 1 >= MIN_DAYS:
            a = day.loc[r[0]:r[-1], "anomaly"]
            peak = a.idxmax() if sign > 0 else a.idxmin()
            rows.append({"kind": "warm" if sign > 0 else "cold", "start": r[0].date(), "end": r[-1].date(),
                         "days": (r[-1] - r[0]).days + 1, "peak_day": peak.date(), "peak_anomaly": round(a[peak], 4),
                         "mean_anomaly": round(a.mean(), 4)})
    return rows


found = pd.DataFrame(events(day["value"] > day["high"], 1) + events(day["value"] < day["low"], -1))
print(f"climatology from {years} years; {len(found)} events of {MIN_DAYS} days or more beyond the {PERCENTILE}th/"
      f"{100 - PERCENTILE}th percentiles")
if len(found):
    print(found.sort_values("days", ascending=False).head(8).to_string(index=False))

# 4. Plot: the daily values over the climatology and its percentile band; the anomaly with the events shaded.
fig, (a, b) = plt.subplots(2, 1, figsize=(12, 7), sharex=True)
a.fill_between(day.index, day["low"], day["high"], color="0.85", label=f"{100 - PERCENTILE}th-{PERCENTILE}th percentile")
a.plot(day.index, day["mean"], color="0.4", lw=0.8, label="climatology")
a.plot(day.index, day["value"], "k", lw=0.6, label="daily mean")
a.set_ylabel(f"{VARIABLE.replace('sea_water_', '').replace('_', ' ')} ({units})")
a.legend(loc="upper left", fontsize=8)
b.axhline(0, color="0.5", lw=0.6)
b.plot(day.index, day["anomaly"], "k", lw=0.6)
for _, e in found.iterrows():
    b.axvspan(pd.Timestamp(e["start"]), pd.Timestamp(e["end"]) + pd.Timedelta(days=1),
              color="tab:red" if e["kind"] == "warm" else "tab:blue", alpha=0.3, lw=0)
b.set_ylabel(f"anomaly ({units})")
a.set_title(f"{DATASET} {VARIABLE}: daily means, climatology {CLIMATOLOGY[0][:4]}-{CLIMATOLOGY[1][:4]}; "
            f"events of {MIN_DAYS}+ days (red warm, blue cold)", fontsize=10)
fig.tight_layout()
name = f"{DATASET}_{VARIABLE}_{START}_{END}"
fig.savefig(name + "_anomaly.png", dpi=150)
day.rename_axis("date").to_csv(name + "_daily.csv", float_format="%.5f")
found.to_csv(name + "_events.csv", index=False)
