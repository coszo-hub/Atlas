# pip install PyCO2SYS==1.8.3 pandas numpy matplotlib requests
import io
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import PyCO2SYS as pyco2
import requests
from urllib.parse import quote

PH_DATASET = "ooi-rs03axps-pc03a-4b-phsena302"      # a fixed OOI pH sensor (PHSEN) on ERDDAP: its download recipe gives the ID
CTD_DATASET = None                                  # the CTD on the same platform; None finds it on ERDDAP when the pH dataset lacks temperature
START, END = "2025-07-01T00:00:00Z", "2026-07-01T00:00:00Z"   # the span, UTC
TA_PER_SALINITY = 65.7                              # µmol/kg of alkalinity per unit of salinity (2300 at salinity 35), for the second carbonate parameter
PH_RANGE = (7.2, 8.4)                               # pH outside this is a failed measurement, not seawater
LIMIT = 1.0                                         # aragonite saturation below this is corrosive to shells (1.0; some studies use 1.5 or 1.2 for larvae)
DAY_RULE = "mean"                                   # a day counts as corrosive when its "mean" (or its "min") is below LIMIT

SERVER = "https://erddap.dataexplorer.oceanobservatories.org/erddap"
PH = "sea_water_ph_reported_on_total_scale"
TSP = {"temperature_c": "sea_water_temperature", "salinity": "sea_water_practical_salinity", "pressure_dbar": "sea_water_pressure"}


# 1. Hourly means (orderByMean on the server) of the pH and of the temperature, salinity and pressure it was measured
#    at, without QARTOD-failed (4) or missing (9) samples where a flag exists. The newer pH datasets (PHSENH, a Deep SeapHOx,
#    from 2025) carry their own CTD's values; the older ones (PHSEND, PHSENA) carry salinity at most, so CTD_DATASET gives them.
def variables(dataset):
    info = pd.read_csv(f"{SERVER}/info/{dataset}/index.csv")
    return set(info.loc[info["Row Type"] == "variable", "Variable Name"])


def hourly(dataset, names, flagged):
    have = variables(dataset)
    if any(n.endswith("_profiler_depth_enabled") for n in have):
        raise SystemExit(f"{dataset} is on a profiler: its pH samples are at many depths, and this task is for a fixed sensor")
    names = [n for n in names if n in have]
    query = (f"time,{','.join(names)}&time>={START}&time<{END}"
             + (f"&{flagged}_qc_agg%3C4" if flagged + "_qc_agg" in have else "") + '&orderByMean("time/1hour")')
    r = requests.get(f"{SERVER}/tabledap/{dataset}.csv?{query}", timeout=900)
    if r.status_code == 404:
        raise SystemExit(f"no data in {dataset} between {START} and {END}")
    r.raise_for_status()
    return pd.read_csv(io.StringIO(r.text), skiprows=[1], parse_dates=["time"], index_col="time")


def platform_ctd(dataset):
    """The CTD on the pH sensor's platform (the same site and node: ooi-ce04osbp-lj01c), from ERDDAP's list of datasets;
    when that CTD's data end before START, another dataset there that carries its values (the oxygen optode's does:
    the Slope Base 200 m platform's CTD ends on ERDDAP in July 2023, its optode's runs on)."""
    prefix = "-".join(dataset.split("-")[:3])
    r = requests.get(f"{SERVER}/tabledap/allDatasets.csv?datasetID,maxTime&datasetID=~" + quote(f'"{prefix}-.*"'), timeout=120)
    if not r.ok:
        return None
    rows = pd.read_csv(io.StringIO(r.text), skiprows=[1]).dropna()
    rows = rows[(rows["datasetID"] != dataset) & (pd.to_datetime(rows["maxTime"]) >= pd.Timestamp(START))]
    for candidate in sorted(rows["datasetID"], key=lambda d: "ctd" not in d):
        if set(TSP.values()) <= set(variables(candidate)):
            return candidate
    return None


ph = hourly(PH_DATASET, [PH, *TSP.values()], PH)
if not CTD_DATASET and not set(TSP.values()) <= set(ph.columns):
    CTD_DATASET = platform_ctd(PH_DATASET)
    print(f"{PH_DATASET} lacks temperature or pressure: taking them from {CTD_DATASET}, on the same platform")
if CTD_DATASET:
    df = ph[[PH]].join(hourly(CTD_DATASET, list(TSP.values()), TSP["salinity"]), how="inner")
else:
    df = ph
    if not set(TSP.values()) <= set(df.columns):
        raise SystemExit(f"{PH_DATASET} lacks {sorted(set(TSP.values()) - set(df.columns))}: give the platform's CTD as CTD_DATASET")
df = df.rename(columns={PH: "ph_total", **{v: k for k, v in TSP.items()}}).dropna()
bad_ph, bad_s = ~df["ph_total"].between(*PH_RANGE), ~df["salinity"].between(30, 35.5)
print(f"{len(df)} hours with pH and CTD values; dropped: {int(bad_ph.sum())} with pH outside {PH_RANGE}, "
      f"{int((bad_s & ~bad_ph).sum())} more with salinity outside 30-35.5 (a fouled conductivity cell)")
df = df[~bad_ph & ~bad_s]
if df.empty:
    raise SystemExit("no hour with a usable pH: the sensor reported pH outside the range all span (see the pitfalls)")
# A working pH sensor changes by ~0.005 an hour (median); a failing one jumps by 0.1-0.25 between hours while its
# mean still looks like seawater (CE02SHBP-LJ01D-10-PHSEND103 from October 2024 to August 2025, CE04OSBP-LJ01C-10-PHSEND107
# in the first half of 2019 and 2022): what is computed from it is then noise.
jump = df["ph_total"].diff().abs()[df.index.to_series().diff() <= pd.Timedelta("1h")].median()
print(f"median change of pH from one hour to the next: {jump:.3f}"
      + (" -- the sensor was failing or noisy in this span: do not trust what follows" if jump > 0.03 else ""))

# 2. The aragonite saturation from pH and alkalinity (PyCO2SYS: Lueker et al. 2000 constants, pH on the total scale at
#    the sensor's own temperature and pressure). Alkalinity is estimated from salinity; with pH measured, the saturation
#    hardly depends on it (±50 µmol/kg moves it ±0.02 at 200 m off Oregon).
r = pyco2.sys(par1=df["ph_total"].to_numpy(), par1_type=3, par2=TA_PER_SALINITY * df["salinity"].to_numpy(), par2_type=1,
              salinity=df["salinity"].to_numpy(), temperature=df["temperature_c"].to_numpy(),
              pressure=df["pressure_dbar"].to_numpy(), opt_pH_scale=1)
om = pd.Series(r["saturation_aragonite"], index=df.index)

# 3. Each day: its mean and lowest saturation and the hours below LIMIT (a day with fewer than 12 hours of data is left
#    uncounted); then runs of consecutive corrosive days, and the share of each month's hours below LIMIT.
day = pd.DataFrame({"mean_omega_ar": om.resample("1D").mean(), "min_omega_ar": om.resample("1D").min(),
                    "hours_with_data": om.resample("1D").count(), "hours_below_limit": (om < LIMIT).resample("1D").sum()})
day.loc[day["hours_with_data"] < 12, ["mean_omega_ar", "min_omega_ar"]] = np.nan
day["corrosive"] = day[f"{DAY_RULE}_omega_ar"] < LIMIT
runs, start = [], None
for t, bad in day["corrosive"].items():
    if bad and start is None:
        start = t
    if not bad and start is not None:
        runs.append((start, t - pd.Timedelta(days=1)))
        start = None
if start is not None:
    runs.append((start, day.index[-1]))
counted = int(day["mean_omega_ar"].notna().sum())
print(f"{PH_DATASET}: {int(day['corrosive'].sum())} of {counted} days with data had a {DAY_RULE} aragonite saturation below "
      f"{LIMIT:g}; {int(day['hours_below_limit'].sum())} of {len(om)} hours; median Ω {om.median():.2f} ({om.min():.2f} to {om.max():.2f})")
for a, b in sorted(runs, key=lambda r: r[0] - r[1])[:5]:
    print(f"  longest runs: {a:%Y-%m-%d} to {b:%Y-%m-%d} ({(b - a).days + 1} days)")
for m, g in day.groupby(day.index.strftime("%Y-%m")):
    print(f"  {m}: {int(g['corrosive'].sum())} corrosive days of {int(g['mean_omega_ar'].notna().sum())}, "
          f"{100 * g['hours_below_limit'].sum() / max(g['hours_with_data'].sum(), 1):.0f}% of hours below {LIMIT:g}")

# 4. Plot and save: hourly saturation with LIMIT and the corrosive days shaded; the hours below each day.
out = f"{PH_DATASET}_{START[:10]}_{END[:10]}_corrosive_days"
day.rename_axis("date_utc").to_csv(out + "_daily.csv", float_format="%.3f")
pd.DataFrame([{"start": a.date(), "end": b.date(), "days": (b - a).days + 1} for a, b in runs]).to_csv(out + "_runs.csv", index=False)
fig, (a, b) = plt.subplots(2, 1, sharex=True, figsize=(11, 6.5), gridspec_kw={"height_ratios": [2, 1]})
for t in day.index[day["corrosive"]]:
    a.axvspan(t, t + pd.Timedelta(days=1), color="tab:red", alpha=0.12, lw=0)
h = om.asfreq("1h")   # a gap is left blank, not bridged
a.plot(h.index, h, "k", lw=0.5, label="hourly aragonite saturation")
a.axhline(LIMIT, color="tab:red", ls="--", lw=1, label=f"Ω = {LIMIT:g}")
a.set_ylabel("aragonite saturation Ω")
a.legend(loc="upper right", fontsize=8)
a.set_title(f"{PH_DATASET}: corrosive days (shaded: daily {DAY_RULE} Ω below {LIMIT:g}), {START[:10]} to {END[:10]}")
b.bar(day.index, day["hours_below_limit"], width=1, align="edge", color="tab:red")
b.set_ylabel(f"hours below {LIMIT:g}")
b.set_ylim(0, 24)
fig.autofmt_xdate()
fig.tight_layout()
fig.savefig(out + ".png", dpi=150)
