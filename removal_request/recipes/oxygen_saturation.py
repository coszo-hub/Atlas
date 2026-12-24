# pip install erddapy pandas numpy gsw matplotlib requests
import io
import gsw
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import requests

DATASET = "ooi-rs01sbps-pc01a-4a-dostad103"         # an OOI oxygen dataset on ERDDAP (DOSTA or a profiler's DOFST: its download recipe gives the ID)
START, END = "2025-01-01T00:00:00Z", "2025-07-01T00:00:00Z"   # the span, UTC
AVERAGE = "1h"                                      # a fixed sensor's samples are averaged on the server: "1h" hourly, "1day" daily
PROFILE_TIME, DEPTH_BIN = "1day", 5                 # a profiler's samples are averaged by this period and this many dbar instead

SERVER = "https://erddap.dataexplorer.oceanobservatories.org/erddap"
BASE = {"o2": "moles_of_oxygen_per_unit_mass_in_sea_water", "t": "sea_water_temperature",
        "s": "sea_water_practical_salinity", "p": "sea_water_pressure"}

# 1. The dataset's own names: a profiler's end in _profiler_depth_enabled. Every OOI oxygen dataset on ERDDAP carries the
#    temperature, salinity and pressure it was computed with, so no second dataset is needed.
info = pd.read_csv(f"{SERVER}/info/{DATASET}/index.csv")
have = set(info.loc[info["Row Type"] == "variable", "Variable Name"])
name = {k: next((v for v in (b, b + "_profiler_depth_enabled") if v in have), None) for k, b in BASE.items()}
if None in name.values():
    raise SystemExit(f"{DATASET} lacks {[BASE[k] for k, v in name.items() if v is None]}: is it an oxygen dataset?")
profiler = name["o2"].endswith("_profiler_depth_enabled")


# 2. The samples, averaged on the server (orderByMean), a month a request, with QARTOD-failed oxygen (flag 4) and
#    missing (9) left out where the dataset has a flag. A fixed sensor writes a row a minute (~44,000 a month); a
#    profiler's oxygen is averaged by PROFILE_TIME and DEPTH_BIN dbar, so a month of daily bins is ~1,200 rows (a shallow
#    profiler climbs from ~200 m nine times a day: "3hours" keeps the profiles apart, for a span of days).
def get(a, b):
    by = f"time/{PROFILE_TIME},{name['p']}/{DEPTH_BIN}" if profiler else f"time/{AVERAGE}"
    query = (f"time,latitude,longitude,{','.join(name.values())}&time>={a:%Y-%m-%dT%H:%M:%SZ}&time<{b:%Y-%m-%dT%H:%M:%SZ}"
             + (f"&{name['o2']}_qc_agg%3C4" if name["o2"] + "_qc_agg" in have else "") + f'&orderByMean("{by}")')
    r = requests.get(f"{SERVER}/tabledap/{DATASET}.csv?{query}", timeout=600)
    if r.status_code == 404:   # ERDDAP's answer for no data in the span
        return None
    r.raise_for_status()
    return pd.read_csv(io.StringIO(r.text), skiprows=[1], parse_dates=["time"])


edges = list(pd.date_range(pd.Timestamp(START), pd.Timestamp(END), freq="MS").union([pd.Timestamp(START), pd.Timestamp(END)]))
parts = [x for a, b in zip(edges[:-1], edges[1:]) if (x := get(a, b)) is not None]
if not parts:
    raise SystemExit(f"no oxygen in {DATASET} between {START} and {END}")
df = pd.concat(parts, ignore_index=True).rename(columns={v: k for k, v in name.items()})
if profiler:   # orderByMean returns the bin's number for the binned column: bin k is k*DEPTH_BIN to (k+1)*DEPTH_BIN dbar
    df["p"] = (df["p"] + 0.5) * DEPTH_BIN
df = df.dropna(subset=["o2", "t", "s", "p"])
df = df[df["s"].between(25, 36) & df["o2"].between(0, 500)]   # a CTD's bad salinity (seen down to 30 at 580 m) ruins solubility

# 3. Solubility (TEOS-10, Garcia and Gordon 1992 as in gsw.O2sol): the oxygen the water would hold in equilibrium with
#    the atmosphere at its own temperature and salinity; saturation is the oxygen as a share of it, and the apparent
#    oxygen utilization (AOU) the difference, the oxygen used up by respiration since the water left the surface.
SA = gsw.SA_from_SP(df["s"], df["p"], df["longitude"], df["latitude"])
CT = gsw.CT_from_t(SA, df["t"], df["p"])
df["o2_solubility"] = gsw.O2sol(SA, CT, df["p"], df["longitude"], df["latitude"])   # µmol/kg
df["saturation_pct"] = 100 * df["o2"] / df["o2_solubility"]
df["aou"] = df["o2_solubility"] - df["o2"]
df["depth_m"] = -gsw.z_from_p(df["p"], df["latitude"])
print(f"{len(df)} {"time x depth bins" if profiler else AVERAGE + ' means'}; oxygen {df['o2'].median():.1f} µmol/kg, "
      f"saturation {df['saturation_pct'].median():.1f}% and AOU {df['aou'].median():.1f} µmol/kg (medians), "
      f"at {df['depth_m'].median():.0f} m")

# 4. Plot and save: a fixed sensor's three series; a profiler's three depth-time sections.
out = f"{DATASET}_{START[:10]}_{END[:10]}_oxygen_saturation"
df.rename(columns={"o2": "oxygen_umol_kg", "o2_solubility": "o2_solubility_umol_kg", "aou": "aou_umol_kg",
                   "t": "temperature_c", "s": "practical_salinity", "p": "pressure_dbar"}).to_csv(out + ".csv", index=False, float_format="%.3f")
panels = [("o2", "oxygen (µmol/kg)"), ("saturation_pct", "saturation (%)"), ("aou", "AOU (µmol/kg)")]
fig, axes = plt.subplots(3, 1, sharex=True, figsize=(11, 8))
for ax, (k, label) in zip(axes, panels):
    if profiler:   # the bins as a grid: time across, depth down
        grid = df.pivot_table(index="p", columns="time", values=k)
        depth = -gsw.z_from_p(grid.index.to_numpy(), df["latitude"].median())
        mesh = ax.pcolormesh(grid.columns, depth, grid.to_numpy(), shading="nearest", cmap="viridis",
                             vmin=df[k].quantile(0.01), vmax=df[k].quantile(0.99))
        fig.colorbar(mesh, ax=ax, label=label)
        ax.invert_yaxis()
        ax.set_ylabel("depth (m)")
    else:
        s = df.set_index("time").asfreq(AVERAGE.replace("day", "D"))   # a gap is left blank, not bridged
        ax.plot(s.index, s[k], "k", lw=0.6)
        if k == "o2":
            ax.plot(s.index, s["o2_solubility"], "tab:blue", lw=0.6, label="solubility (100% saturation)")
            ax.legend(loc="best", fontsize=8)
        ax.set_ylabel(label)
axes[0].set_title(f"{DATASET}: oxygen, saturation and apparent oxygen utilization, {START[:10]} to {END[:10]}")
fig.autofmt_xdate()
fig.tight_layout()
fig.savefig(out + ".png", dpi=150)
