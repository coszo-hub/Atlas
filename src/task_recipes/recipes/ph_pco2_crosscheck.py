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
PCO2_DATASET = "ooi-ce04osps-pc01b-4d-pco2wa105"    # the pCO2 sensor (PCO2W) on the same platform
CTD_DATASET = None                                  # the CTD on the same platform; None finds it on ERDDAP when the pH dataset lacks temperature
START, END = "2025-09-01T00:00:00Z", "2026-07-01T00:00:00Z"   # the span, UTC
TA_PER_SALINITY = 65.7                              # µmol/kg of alkalinity per unit of salinity (2300 at salinity 35), for the second carbonate parameter
PH_RANGE = (7.2, 8.4)                               # pH outside this is a failed measurement, not seawater
PCO2_RANGE = (150, 3000)                            # µatm: pCO2 outside this is a failed measurement

SERVER = "https://erddap.dataexplorer.oceanobservatories.org/erddap"
PH = "sea_water_ph_reported_on_total_scale"
PCO2 = "partial_pressure_of_carbon_dioxide_in_sea_water"
TSP = {"temperature_c": "sea_water_temperature", "salinity": "sea_water_practical_salinity", "pressure_dbar": "sea_water_pressure"}


# 1. Hourly means (orderByMean on the server) of the pH, the pCO2 and the temperature, salinity and pressure they were
#    measured at, without QARTOD-failed (4) or missing (9) samples where a flag exists. The newer pH datasets (PHSENH, a Deep SeapHOx,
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
df = df.join(hourly(PCO2_DATASET, [PCO2], PCO2), how="inner")   # the two sensors sample at different minutes: hours pair them
df = df.rename(columns={PH: "ph_total", PCO2: "pco2_measured_uatm", **{v: k for k, v in TSP.items()}}).dropna()
bad_ph, bad_s = ~df["ph_total"].between(*PH_RANGE), ~df["salinity"].between(30, 35.5)
bad_c = ~df["pco2_measured_uatm"].between(*PCO2_RANGE)
print(f"{len(df)} hours with pH, pCO2 and CTD values; dropped: {int(bad_ph.sum())} with pH outside {PH_RANGE}, "
      f"{int((bad_c & ~bad_ph).sum())} more with pCO2 outside {PCO2_RANGE}, "
      f"{int((bad_s & ~bad_ph & ~bad_c).sum())} more with salinity outside 30-35.5 (a fouled conductivity cell)")
df = df[~bad_ph & ~bad_s & ~bad_c]
if df.empty:
    raise SystemExit("no hour with a usable pH and pCO2 together: one sensor reported values outside its range all span (see the pitfalls)")
# A working pH sensor changes by ~0.005 an hour (median); a failing one jumps by 0.1-0.25 between hours while its
# mean still looks like seawater (CE02SHBP-LJ01D-10-PHSEND103 from October 2024 to August 2025, CE04OSBP-LJ01C-10-PHSEND107
# in the first half of 2019 and 2022): what is computed from it is then noise.
jump = df["ph_total"].diff().abs()[df.index.to_series().diff() <= pd.Timedelta("1h")].median()
print(f"median change of pH from one hour to the next: {jump:.3f}"
      + (" -- the sensor was failing or noisy in this span: do not trust what follows" if jump > 0.03 else ""))


# 2. Each sensor against the other, through alkalinity estimated from salinity (PyCO2SYS, Lueker et al. 2000 constants,
#    total scale, at the sensors' temperature and pressure): the pCO2 the measured pH implies, and the pH the measured
#    pCO2 implies. Two working sensors agree to about 0.02 in pH (the PHSEN's accuracy) and 2-3% in pCO2; the
#    alkalinity's uncertainty (±50 µmol/kg) moves the pH implied by pCO2 by only ~0.003. The alkalinity the two
#    measurements imply together (the pH-pCO2 pair) is printed too: far from ~2200-2300 µmol/kg, one sensor is off.
ta = TA_PER_SALINITY * df["salinity"].to_numpy()
common = dict(salinity=df["salinity"].to_numpy(), temperature=df["temperature_c"].to_numpy(),
              pressure=df["pressure_dbar"].to_numpy(), opt_pH_scale=1)
from_ph = pyco2.sys(par1=df["ph_total"].to_numpy(), par1_type=3, par2=ta, par2_type=1, pressure_out=0,
                    temperature_out=df["temperature_c"].to_numpy(), **common)
from_pco2 = pyco2.sys(par1=df["pco2_measured_uatm"].to_numpy(), par1_type=4, par2=ta, par2_type=1, **common)
pair = pyco2.sys(par1=df["ph_total"].to_numpy(), par1_type=3, par2=df["pco2_measured_uatm"].to_numpy(), par2_type=4, **common)
df["pco2_from_ph_uatm"] = from_ph["pCO2"]
df["ph_from_pco2"] = from_pco2["pH_total"]
df["ph_minus_ph_from_pco2"] = df["ph_total"] - df["ph_from_pco2"]
df["pco2_measured_over_from_ph"] = df["pco2_measured_uatm"] / df["pco2_from_ph_uatm"]
df["alkalinity_from_pair_umol_kg"] = pair["alkalinity"]
press = np.median(from_ph["pCO2_out"] / from_ph["pCO2"] - 1) * 100
d = df["ph_minus_ph_from_pco2"]
print(f"measured pH minus the pH from pCO2: {d.median():+.3f} (median; 10th-90th percentile {d.quantile(0.1):+.3f} to "
      f"{d.quantile(0.9):+.3f}); measured pCO2 / pCO2 from pH: {df['pco2_measured_over_from_ph'].median():.3f}")
print(f"alkalinity the pH-pCO2 pair implies: {df['alkalinity_from_pair_umol_kg'].median():.0f} µmol/kg (median), against "
      f"{np.median(ta):.0f} from salinity; at the surface pressure the pCO2 from pH would be {press:+.1f}% different")
print("the two sensors agree within the pH sensor's accuracy (0.02)" if abs(d.median()) <= 0.02 else
      "the two sensors disagree by more than the pH sensor's accuracy (0.02): one of them is off (see the pitfalls)")
monthly = df.groupby(df.index.strftime("%Y-%m")).agg(hours=("ph_total", "size"), ph_minus_ph_from_pco2=("ph_minus_ph_from_pco2", "median"),
                                                     pco2_ratio=("pco2_measured_over_from_ph", "median"))
print(monthly.round(3).to_string())

# 3. Plot and save: the measured pCO2 and the pCO2 from pH; the pH difference over time; measured against computed.
out = f"{PH_DATASET}_{START[:10]}_{END[:10]}_ph_pco2_check"
df.rename_axis("time_utc").to_csv(out + ".csv", float_format="%.4f")
h = df.asfreq("1h")   # a gap is left blank, not bridged
fig = plt.figure(figsize=(12, 8))
a = fig.add_subplot(2, 3, (1, 2))
a.plot(h.index, h["pco2_measured_uatm"], "k", lw=0.6, label=f"measured ({PCO2_DATASET})")
a.plot(h.index, h["pco2_from_ph_uatm"], "tab:green", lw=0.6, label="from the measured pH")
a.set_ylabel("pCO2 (µatm)")
a.legend(loc="best", fontsize=8)
a.set_title(f"{PH_DATASET} against {PCO2_DATASET}, {START[:10]} to {END[:10]}", fontsize=10)
b = fig.add_subplot(2, 3, (4, 5), sharex=a)
b.plot(h.index, h["ph_minus_ph_from_pco2"], "k", lw=0.6)
b.axhspan(-0.02, 0.02, color="tab:green", alpha=0.15, label="±0.02, the pH sensor's accuracy")
b.axhline(0, color="k", lw=0.5)
b.set_ylabel("pH measured − pH from pCO2")
b.legend(loc="best", fontsize=8)
fig.autofmt_xdate()
c = fig.add_subplot(1, 3, 3)
c.plot(df["pco2_from_ph_uatm"], df["pco2_measured_uatm"], ".", ms=2, color="0.3")
lim = [min(df["pco2_from_ph_uatm"].min(), df["pco2_measured_uatm"].min()), max(df["pco2_from_ph_uatm"].max(), df["pco2_measured_uatm"].max())]
c.plot(lim, lim, "tab:red", lw=1, label="1:1")
c.set_xlabel("pCO2 from pH (µatm)")
c.set_ylabel("pCO2 measured (µatm)")
c.legend(loc="best", fontsize=8)
fig.tight_layout()
fig.savefig(out + ".png", dpi=150)
