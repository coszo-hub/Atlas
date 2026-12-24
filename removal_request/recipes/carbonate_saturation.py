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

PH_DATASET = "ooi-ce04osps-pc01b-4c-phsenh109"      # a fixed OOI pH sensor (PHSEN) on ERDDAP: its download recipe gives the ID
CTD_DATASET = None                                  # the CTD on the same platform; None finds it on ERDDAP when the pH dataset lacks temperature
START, END = "2025-10-01T00:00:00Z", "2026-04-01T00:00:00Z"   # the span, UTC
TA_PER_SALINITY = 65.7                              # µmol/kg of alkalinity per unit of salinity (2300 at salinity 35), for the second carbonate parameter
PH_RANGE = (7.2, 8.4)                               # pH outside this is a failed measurement, not seawater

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

# 2. The carbonate system from pH and alkalinity (PyCO2SYS: Lueker et al. 2000 constants, pH on the total scale at the
#    sensor's own temperature and pressure). Alkalinity is estimated from salinity; with pH measured, the saturation
#    hardly depends on it, which the run reports.
ta = TA_PER_SALINITY * df["salinity"].to_numpy()
args = dict(par1=df["ph_total"].to_numpy(), par1_type=3, par2_type=1, salinity=df["salinity"].to_numpy(),
            temperature=df["temperature_c"].to_numpy(), pressure=df["pressure_dbar"].to_numpy(), opt_pH_scale=1)
r = pyco2.sys(par2=ta, **args)
df["alkalinity_umol_kg"] = ta
for k, label in (("saturation_aragonite", "omega_aragonite"), ("saturation_calcite", "omega_calcite"), ("dic", "dic_umol_kg"),
                 ("pCO2", "pco2_uatm"), ("carbonate", "carbonate_umol_kg")):
    df[label] = r[k]
low, high = (pyco2.sys(par2=ta + d, **args)["saturation_aragonite"] for d in (-50, 50))
ph_low, ph_high = (pyco2.sys(par2=ta, **{**args, "par1": args["par1"] + d})["saturation_aragonite"] for d in (-0.02, 0.02))
print(f"aragonite saturation {np.median(df['omega_aragonite']):.2f} (median; {df['omega_aragonite'].min():.2f} to "
      f"{df['omega_aragonite'].max():.2f}); calcite {np.median(df['omega_calcite']):.2f}; at {df['pressure_dbar'].median():.0f} dbar, "
      f"{df['temperature_c'].median():.1f} °C, salinity {df['salinity'].median():.2f}")
print(f"alkalinity ±50 µmol/kg moves the aragonite saturation by ±{np.median(high - low) / 2:.3f}; pH ±0.02 (the sensor's "
      f"accuracy) by ±{np.median(ph_high - ph_low) / 2:.3f}")
print(f"undersaturated in aragonite (Ω < 1) {100 * (df['omega_aragonite'] < 1).mean():.0f}% of the hours")

# 3. Plot and save: pH; the aragonite and calcite saturation with Ω = 1; DIC and the pCO2 the pH implies.
out = f"{PH_DATASET}_{START[:10]}_{END[:10]}_carbonate"
df.rename_axis("time_utc").to_csv(out + ".csv", float_format="%.4f")
h = df.asfreq("1h")   # a gap is left blank, not bridged
fig, axes = plt.subplots(3, 1, sharex=True, figsize=(11, 8))
axes[0].plot(h.index, h["ph_total"], "k", lw=0.6)
axes[0].set_ylabel("pH (total scale)")
axes[1].plot(h.index, h["omega_aragonite"], "tab:red", lw=0.7, label="aragonite")
axes[1].plot(h.index, h["omega_calcite"], "tab:blue", lw=0.7, label="calcite")
axes[1].axhline(1, color="k", ls="--", lw=1)
axes[1].set_ylabel("saturation state Ω")
axes[1].legend(loc="best", fontsize=8)
axes[2].plot(h.index, h["dic_umol_kg"], "k", lw=0.6)
axes[2].set_ylabel("DIC (µmol/kg)")
right = axes[2].twinx()
right.plot(h.index, h["pco2_uatm"], "tab:green", lw=0.6)
right.set_ylabel("pCO2 from pH (µatm)", color="tab:green")
axes[0].set_title(f"{PH_DATASET}: carbonate saturation from pH and alkalinity ({TA_PER_SALINITY:g} × salinity), {START[:10]} to {END[:10]}")
fig.autofmt_xdate()
fig.tight_layout()
fig.savefig(out + ".png", dpi=150)
