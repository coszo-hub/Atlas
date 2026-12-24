# pip install erddapy pandas numpy matplotlib
import numpy as np
import pandas as pd
from erddapy import ERDDAP
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

# The high-temperature vent sensors at the International District (Axial, junction box MJ03C) on ERDDAP:
#   RS03INT1-MJ03C-10-TRHPHA301 temperature-resistivity probe (TRHPH, from Sep 2014): vent fluid temperature and chloride
#   RS03INT1-MJ03C-09-TRHPHA302 a second TRHPH (from Sep 2023)
#   RS03INT1-MJ03C-07-D1000A301 three thermocouples (D1000, from Jun 2016)
#   RS03INT1-MJ03C-09-THSPHA301 the hydrogen-sulfide-pH probe's thermocouples (THSPH, Sep 2014 to Jul 2015 only)
INSTRUMENT = "RS03INT1-MJ03C-10-TRHPHA301"
START, END = "2014-09-01", "2026-11-01"   # UTC; END is not included
AVERAGE = "1day"                          # the averaging period ERDDAP returns (1h, 1day ...)
IN_VENT_C = 50                            # a probe reading less is out of the vent (seawater is about 2.5 C) or broken
EVENTS = {}                               # dates to compare the EVENT_DAYS before and after, e.g.
                                          # {"2015-04-24": "Axial eruption"}
EVENT_DAYS = 14
ERDDAP_URL = "https://erddap.dataexplorer.oceanobservatories.org/erddap"
SEAWATER_CL = 545                         # seawater chloride, mmol/kg: vent fluid below it is vapour-rich, above it brine

VARIABLES = {   # each instrument's temperatures (C) on ERDDAP, the main one first
    "TRHPH": ["trhphte_abs", "trhphte_ref"],
    "D1000": ["sea_water_temperature_01", "sea_water_temperature_02", "sea_water_temperature_03"],
    "THSPH": ["thsphte_th", "thsphte_tch", "thsphte_tl", "thsphte_tcl", "thsphte_ref"],
}
kind = INSTRUMENT.split("-")[3][:5]
if kind not in VARIABLES:
    raise SystemExit(f"{INSTRUMENT} is not a TRHPH, D1000 or THSPH")
temps = VARIABLES[kind]
chloride = ["trhphcc"] if kind == "TRHPH" else []

# 1. The hourly (AVERAGE) means from ERDDAP, a year a request; fill values (TRHPH's -2,500,000) are dropped.
e = ERDDAP(server=ERDDAP_URL, protocol="tabledap", response="csv")
e.dataset_id = "ooi-" + INSTRUMENT.lower()
e.variables = ["time"] + temps + chloride
parts = []
edges = list(pd.date_range(START, END, freq="YS").union([pd.Timestamp(START), pd.Timestamp(END)]))
for a, b in zip(edges[:-1], edges[1:]):
    e.constraints = {"time>=": f"{a:%Y-%m-%dT%H:%M:%SZ}", "time<": f"{b:%Y-%m-%dT%H:%M:%SZ}"}
    try:
        parts.append(pd.read_csv(e.get_download_url() + f'&orderByMean("time/{AVERAGE.replace("h", "hour")}")',
                                 skiprows=[1], index_col="time", parse_dates=True))
    except Exception as error:   # ERDDAP answers 404 for a span with no data
        print(f"{a:%Y-%m-%d} to {b:%Y-%m-%d}: no data ({type(error).__name__})")
if not parts:
    raise SystemExit(f"no {INSTRUMENT} data on ERDDAP between {START} and {END}")
df = pd.concat(parts).sort_index()
df.index = df.index.tz_localize(None)
df[temps] = df[temps].where((df[temps] > -5) & (df[temps] < 500))
if chloride:
    # ERDDAP's trhphcc is in umol/kg; OOI computes it only when the probe is hot enough for its resistivity to mean
    # anything, so most hours have none. Values outside 10-1,000 mmol/kg are left out.
    df["chloride_mmol_kg"] = (df["trhphcc"] / 1000).where(lambda x: (x > 10) & (x < 1000))
    df.loc[df[temps[0]] < IN_VENT_C, "chloride_mmol_kg"] = np.nan
print(f"{len(df)} {AVERAGE} means, {df.index[0]} to {df.index[-1]}")

# 2. Each temperature: how much of the time it was in the vent (above IN_VENT_C), and its spread when it was.
rows = []
for v in temps:
    x = df[v].dropna()
    hot = x[x > IN_VENT_C]
    rows.append({"variable": v, "values": len(x), "in_vent_%": round(100 * len(hot) / max(len(x), 1), 1),
                 "median_C": round(hot.median(), 1) if len(hot) else np.nan,
                 "p95_C": round(hot.quantile(0.95), 1) if len(hot) else np.nan, "max_C": round(x.max(), 1)})
print(pd.DataFrame(rows).to_string(index=False))

# 3. The main temperature's spans out of the vent: runs of at least a day below IN_VENT_C after being in it (the probe
#    pulled out or moved by a dive, the vent dying, or the sensor failing).
main = df[temps[0]]
cold = (main < IN_VENT_C).astype(int)
runs = (cold.diff() != 0).cumsum()
for _, run in main[cold == 1].groupby(runs[cold == 1]):
    if len(run) and run.index[-1] - run.index[0] >= pd.Timedelta("1D") and (main[:run.index[0]] > IN_VENT_C).any():
        print(f"{temps[0]} below {IN_VENT_C} C from {run.index[0]} to {run.index[-1]} (median {run.median():.1f} C)")
if chloride:
    cl = df["chloride_mmol_kg"].dropna()
    if len(cl):
        print(f"chloride: {len(cl)} {AVERAGE} means, median {cl.median():.0f} mmol/kg (seawater {SEAWATER_CL}); "
              f"{100 * (cl < SEAWATER_CL).mean():.0f}% below seawater (vapour-rich fluid)")
    else:
        print("chloride: none computed in this span")

# 4. Before and after each event: the main temperature's mean and spread over EVENT_DAYS either side.
for day, what in EVENTS.items():
    t = pd.Timestamp(day)
    if not (df.index[0] < t < df.index[-1]):
        continue
    before = main[(main.index >= t - pd.Timedelta(days=EVENT_DAYS)) & (main.index < t)]
    after = main[(main.index >= t) & (main.index < t + pd.Timedelta(days=EVENT_DAYS))]
    print(f"{what} ({day}): {temps[0]} {before.mean():.1f} +- {before.std():.1f} C in the {EVENT_DAYS} days before, "
          f"{after.mean():.1f} +- {after.std():.1f} C after")

name = f"{INSTRUMENT}_{START}_{END}"
df.drop(columns=["trhphcc"], errors="ignore").to_csv(name + f"_{AVERAGE}.csv", index_label="time_utc", float_format="%.3f")

# 5. Plot: the temperatures, and the chloride (TRHPH), with the events.
chloride = chloride if chloride and df["chloride_mmol_kg"].notna().any() else []   # no panel without any
n = 2 if chloride else 1
fig, axes = plt.subplots(n, 1, figsize=(11, 3.5 + 2.5 * n), sharex=True, squeeze=False)
a = axes[0, 0]
for v in temps:
    a.plot(df.index, df[v], lw=0.6, label=v)
a.axhline(IN_VENT_C, color="0.5", lw=0.5, ls="--")
a.set_ylabel("temperature (C)")
a.legend(fontsize=8, ncol=3)
a.set_title(f"{INSTRUMENT}, {AVERAGE} means from ERDDAP, {START} to {END}")
if chloride:
    b = axes[1, 0]
    b.plot(df.index, df["chloride_mmol_kg"], ".", ms=2, color="tab:green")
    b.axhline(SEAWATER_CL, color="tab:blue", lw=0.8, ls="--", label=f"seawater ({SEAWATER_CL})")
    b.set_ylabel("vent fluid chloride (mmol/kg)")
    b.legend(fontsize=8)
for day, what in EVENTS.items():
    if not (df.index[0] < pd.Timestamp(day) < df.index[-1]):
        continue
    for ax in axes[:, 0]:
        ax.axvline(pd.Timestamp(day), color="red", lw=0.8)
    axes[0, 0].annotate(what, (pd.Timestamp(day), axes[0, 0].get_ylim()[1]), color="red", fontsize=8, va="top")
fig.autofmt_xdate()
fig.tight_layout()
fig.savefig(name + ".png", dpi=150)
