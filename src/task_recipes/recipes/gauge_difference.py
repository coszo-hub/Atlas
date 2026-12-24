# pip install erddapy pandas numpy gsw matplotlib
import numpy as np
import pandas as pd
import gsw
from erddapy import ERDDAP
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

# The RCA's seafloor pressure gauges on ERDDAP (one row a minute), by reference designator:
#   tidal gauges (PREST, Paroscientific quartz): RS01SLBS-MJ01A-06-PRESTA101 Oregon Slope Base (2,906 m),
#     RS01SUM1-LJ01B-09-PRESTB102 Southern Hydrate Ridge summit (780 m), RS03AXBS-MJ03A-06-PRESTA301 Axial Base (2,607 m)
#   Axial's BOTPTs: RS03CCAL-MJ03F-05-BOTPTA301 caldera centre, RS03ECAL-MJ03E-06-BOTPTA302 eastern rim,
#     RS03ASHS-MJ03B-09-BOTPTA304 ASHES (RS03INT2-MJ03D-06-BOTPTA303 ends on ERDDAP in July 2023)
GAUGES = ["RS03CCAL-MJ03F-05-BOTPTA301", "RS03AXBS-MJ03A-06-PRESTA301"]   # the first minus each of the others
START, END = "2022-01-01", "2025-01-01"   # UTC; END is not included
STEP_GAP_HOURS = 2                        # a gap at least this long may be a recovery and redeployment (the ROV unplugs
STEP_CM = 2                               # the gauge for hours): a level step of at least STEP_CM across it is a step
REMOVE_STEPS = True                       # take the steps out of the difference (a new gauge sits at another depth)
ERDDAP_URL = "https://erddap.dataexplorer.oceanobservatories.org/erddap"
PSI_TO_DBAR = 0.6894757
ATMOSPHERE_DBAR = 10.1325                 # both kinds read absolute pressure: sea pressure is this much less


def hourly_pressure(refdes):
    """A gauge's hourly mean pressure (dbar) from ERDDAP, a year a request, and its latitude. A BOTPT's is its 15-s
    mean pressure (botsflu_meanpres, psi): its botpres column is empty on ERDDAP before 2025."""
    dataset = "ooi-" + refdes.lower()
    variable, scale = ("botsflu_meanpres", PSI_TO_DBAR) if "BOTPT" in refdes else ("sea_water_pressure_at_sea_floor", 1.0)
    e = ERDDAP(server=ERDDAP_URL, protocol="tabledap", response="csv")
    e.dataset_id = dataset
    e.variables = ["time", "latitude", variable]
    parts = []
    edges = list(pd.date_range(START, END, freq="YS").union([pd.Timestamp(START), pd.Timestamp(END)]))
    for a, b in zip(edges[:-1], edges[1:]):
        e.constraints = {"time>=": f"{a:%Y-%m-%dT%H:%M:%SZ}", "time<": f"{b:%Y-%m-%dT%H:%M:%SZ}"}
        try:
            parts.append(pd.read_csv(e.get_download_url() + '&orderByMean("time/1hour")', skiprows=[1],
                                     index_col="time", parse_dates=True))
        except Exception as error:   # ERDDAP answers 404 for a span with no data
            print(f"{refdes} {a:%Y-%m-%d} to {b:%Y-%m-%d}: no data ({type(error).__name__})")
    if not parts:
        raise SystemExit(f"no pressure from {dataset} between {START} and {END}")
    df = pd.concat(parts)
    df.index = df.index.tz_localize(None)
    p = df[variable] * scale
    return p[p > 0] - ATMOSPHERE_DBAR, float(df["latitude"].median())


def godin(x):
    """The Godin low-pass (24, 24 and 25-hour running means) of an hourly series: takes the daily and twice-daily
    tides out (they are nearly the same at gauges tens of km apart, but not exactly)."""
    x = x.asfreq("1h")
    return x.rolling(24, center=True).mean().rolling(24, center=True).mean().rolling(25, center=True).mean()


# 1. Each gauge's hourly mean pressure, as depth (TEOS-10 at its latitude), and its low-passed change in cm.
depth = {}
for g in GAUGES:
    p, lat = hourly_pressure(g)
    depth[g] = pd.Series(-gsw.z_from_p(p.to_numpy(), lat), index=p.index)
    print(f"{g}: {len(p)} hours, {p.index[0]:%Y-%m-%d} to {p.index[-1]:%Y-%m-%d}, mean depth {depth[g].mean():.1f} m")

# 2. The difference, first gauge minus each other, hour by hour (the hours both have), low-passed. What the two share
#    (the ocean's tides, its weather and seasonal pressure changes) cancels; what is left is their relative vertical
#    motion, their drift and the steps where a gauge was replaced. Depth difference up is the first gauge rising.
rows, diffs, steps = [], {}, []
for other in GAUGES[1:]:
    d = (depth[GAUGES[0]] - depth[other]).dropna()
    # Steps: across each gap of STEP_GAP_HOURS or more, the difference's median over the 24 hours after less the 24
    #    hours before; one of STEP_CM or more is a step. A step with no gap (an eruption's deflation) is the seafloor and
    #    is kept.
    gap_ends = d.index[1:][np.diff(d.index.to_numpy()) >= np.timedelta64(STEP_GAP_HOURS, "h")]
    for t in gap_ends:
        before = d[d.index < t].iloc[-24:]
        after = d[d.index >= t].iloc[:24]
        jump = (after.median() - before.median()) * 100
        if abs(jump) < STEP_CM:
            continue
        steps.append({"pair": f"{GAUGES[0]} - {other}", "gap_from": before.index[-1], "gap_to": t,
                      "gap_hours": int((t - before.index[-1]) / pd.Timedelta("1h")), "step_cm": round(-jump, 1)})
        print(f"gap {before.index[-1]} to {t}: the difference steps {-jump:+.1f} cm (up is the first gauge rising)")
        if REMOVE_STEPS:
            d[d.index >= t] -= jump / 100
    low = -godin(d) * 100   # depth difference to height difference, cm
    low = low - low.dropna().iloc[0] if low.notna().any() else low
    diffs[other] = low
    ok = low.dropna()
    years = (ok.index - ok.index[0]).total_seconds() / (365.25 * 86400)
    rate = np.polyfit(years, ok.to_numpy(), 1)[0] if len(ok) > 48 else np.nan
    resid = ok - np.polyval(np.polyfit(years, ok.to_numpy(), 1), years) if len(ok) > 48 else ok
    rows.append({"pair": f"{GAUGES[0]} minus {other}", "hours": len(ok), "rate_cm_per_yr": round(rate, 2),
                 "scatter_cm": round(float(resid.std()), 2), "steps": sum(s["pair"].endswith(other) for s in steps)})
summary = pd.DataFrame(rows)
print(summary.to_string(index=False))
print("A quartz gauge drifts (often cm a year, fastest in its first months after a deployment), and a rate between "
      "two gauges is their relative motion plus their drifts: see the pitfalls.")

name = f"{'_'.join(g.split('-')[0] + g.split('-')[-1][:5] for g in GAUGES)}_{START}_{END}"
out = pd.DataFrame({f"{g}_height_cm": -godin(depth[g] - depth[g].mean()) * 100 for g in GAUGES})
for other, low in diffs.items():
    out[f"difference_vs_{other}_cm"] = low
out.resample("1D").mean().dropna(how="all").to_csv(name + "_daily.csv", index_label="date", float_format="%.2f")
summary.to_csv(name + "_rates.csv", index=False)
pd.DataFrame(steps, columns=["pair", "gap_from", "gap_to", "gap_hours", "step_cm"]).to_csv(name + "_steps.csv", index=False)

# 3. Plot: each gauge's low-passed height (the ocean's signal dominates: tens of cm a year) and the difference(s).
fig, (a, b) = plt.subplots(2, 1, figsize=(11, 7), sharex=True)
for g in GAUGES:
    h = -godin(depth[g] - depth[g].mean()) * 100
    a.plot(h.index, h, lw=0.8, label=g)
a.set_ylabel("low-passed height (cm)\nup is shallower")
a.legend(fontsize=8)
a.set_title(f"seafloor pressure gauges, {START} to {END}: each alone, and the difference")
for (other, low), r in zip(diffs.items(), rows):
    b.plot(low.index, low, lw=0.8, label=f"{r['pair']}: {r['rate_cm_per_yr']:+.1f} cm/yr")
for s in steps:
    b.axvline(s["gap_to"], color="red", lw=0.6, ls=":")
b.set_ylabel("height difference (cm)\n" + ("steps at gaps removed" if REMOVE_STEPS else "steps kept"))
b.legend(fontsize=8)
fig.tight_layout()
fig.savefig(name + ".png", dpi=150)
