# pip install requests pandas numpy gsw matplotlib
import io
import gsw
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import requests

PROFILER = "ooi-rs01sbpd-dp01a-01-ctdpfl104"   # the profiler's CTD on ERDDAP: Slope Base deep profiler (its names end _profiler_depth_enabled)
FIXED = "ooi-rs01slbs-lj01a-12-ctdpfb101"      # the fixed CTD it passes: Slope Base seafloor CTD, 2,900 m
LAT = 44.52                                    # the site's latitude, for depth from pressure
START, END = "2023-10-01", "2024-02-01"        # the span, UTC: both must have data (each one's download recipe gives its years)
TOLERANCE = 15                                 # dbar: profiler samples within this of the fixed CTD's pressure are compared (the
                                               # Slope Base deep profiler stops at about 2,935 dbar, 12 dbar above the seafloor CTD)
MAX_LAG = "10min"                              # a profiler sample is paired with the fixed CTD's nearest sample within this
VARIABLES = {"sea_water_temperature": "temperature (°C)", "sea_water_practical_salinity": "practical salinity"}

E = "https://erddap.dataexplorer.oceanobservatories.org/erddap"


def rows(dataset, names, extra=""):
    """The dataset's rows for the span a month at a time, values flagged 4 (fail) or 9 (missing) by QARTOD dropped."""
    parts = []
    for a in pd.date_range(START, END, freq="MS").union([pd.Timestamp(START), pd.Timestamp(END)]).unique()[:-1]:
        b = min(a + pd.offsets.MonthBegin(1), pd.Timestamp(END))
        url = (f"{E}/tabledap/{dataset}.csv?time,{','.join(names)},{','.join(n + '_qc_agg' for n in names)}"
               f"&time>={a:%Y-%m-%dT%H:%M:%SZ}&time<{b:%Y-%m-%dT%H:%M:%SZ}{extra}")
        r = requests.get(url, timeout=600)
        if r.status_code == 404:   # no rows that month
            continue
        r.raise_for_status()
        parts.append(pd.read_csv(io.StringIO(r.text), skiprows=[1], parse_dates=["time"]))
    if not parts:
        if extra:   # say how deep the profiler went, so TOLERANCE can be set
            r = requests.get(f"{E}/tabledap/{dataset}.csv?{names[0]}&time>={START}&time<{END}&orderByMinMax(\"{names[0]}\")", timeout=600)
            reach = ", ".join(r.text.split("\n")[2:4]) if r.ok else "unknown"
            raise SystemExit(f"no {dataset} rows within {TOLERANCE} dbar of the fixed CTD between {START} and {END}: "
                             f"its pressure ranged {reach} dbar")
        raise SystemExit(f"no {dataset} rows between {START} and {END}")
    df = pd.concat(parts).sort_values("time")
    for n in names:
        df.loc[df[f"{n}_qc_agg"].isin([4, 9]), n] = np.nan
    return df.drop(columns=[n + "_qc_agg" for n in names]).dropna()


# 1. The fixed CTD over the span, and its median pressure: the depth where the two are compared.
fixed = rows(FIXED, ["sea_water_pressure", *VARIABLES])
p0 = fixed["sea_water_pressure"].median()
print(f"{FIXED}: {len(fixed)} rows, pressure {p0:.1f} dbar ({-gsw.z_from_p(p0, LAT):.0f} m)")

# 2. The profiler's samples within TOLERANCE of that pressure (asked of ERDDAP, so only those rows arrive), each paired
#    with the fixed CTD's nearest sample in time within MAX_LAG.
pv = {f"{n}_profiler_depth_enabled": n for n in ["sea_water_pressure", *VARIABLES]}
near = f"&sea_water_pressure_profiler_depth_enabled>={p0 - TOLERANCE:.1f}&sea_water_pressure_profiler_depth_enabled<={p0 + TOLERANCE:.1f}"
prof = rows(PROFILER, list(pv), near).rename(columns=pv)
print(f"{PROFILER}: {len(prof)} samples within {TOLERANCE} dbar of {p0:.0f} dbar")
pairs = pd.merge_asof(prof.sort_values("time"), fixed.sort_values("time"), on="time", direction="nearest",
                      tolerance=pd.Timedelta(MAX_LAG), suffixes=("_profiler", "_fixed")).dropna()
if pairs.empty:
    raise SystemExit(f"no profiler sample within {MAX_LAG} of a {FIXED} sample: the two may not overlap in time")
# A profile visits the depth for a few minutes: each visit (samples less than an hour apart) is one comparison.
pairs["time"] = pairs["time"].dt.tz_localize(None)
pairs["visit"] = (pairs["time"].diff() > pd.Timedelta("1h")).cumsum()
visit = pairs.groupby("visit").agg(time=("time", "median"), samples=("time", "size"),
                                  **{f"{n}_{w}": (f"{n}_{w}", "mean") for n in VARIABLES for w in ("profiler", "fixed")})
for n in VARIABLES:
    visit[f"{n}_difference"] = visit[f"{n}_profiler"] - visit[f"{n}_fixed"]

# 3. The offset (profiler minus fixed): its median and spread over all visits, and its drift (a straight line through
#    the visits' differences, per 30 days), month by month.
dp = pairs["sea_water_pressure_profiler"] - pairs["sea_water_pressure_fixed"]
print(f"{len(visit)} visits paired ({pairs.shape[0]} samples); profiler minus fixed pressure: median {dp.median():+.1f} dbar, "
      f"{dp.min():+.1f} to {dp.max():+.1f}")
if dp.abs().median() > 3:   # near 200 m in summer the water changes by tenths of a degree over a few dbar
    print("  the profiler samples are several dbar from the fixed CTD: part of the difference is the water's own gradient; "
          "a smaller TOLERANCE compares nearer samples")
for n in VARIABLES:
    d = visit[f"{n}_difference"]
    days = (visit["time"] - visit["time"].iloc[0]).dt.total_seconds() / 86400
    drift = np.polyfit(days, d, 1)[0] * 30 if len(d) > 2 and days.iloc[-1] > 7 else np.nan
    print(f"{n}: profiler - fixed median {d.median():+.4f}, IQR {d.quantile(0.25):+.4f} to {d.quantile(0.75):+.4f}, "
          f"drift {drift:+.4f} per 30 days")
    print("   monthly median:", ", ".join(f"{t:%Y-%m} {v:+.4f}" for t, v in d.groupby(visit["time"].dt.to_period("M")).median().items()))

# 4. Plot: each variable from both CTDs at the visits, and their difference over time.
fig, axes = plt.subplots(2, len(VARIABLES), figsize=(6 * len(VARIABLES), 7), sharex=True, squeeze=False)
for k, (n, label) in enumerate(VARIABLES.items()):
    a, b = axes[0, k], axes[1, k]
    a.plot(visit["time"], visit[f"{n}_fixed"], ".", ms=3, label=FIXED)
    a.plot(visit["time"], visit[f"{n}_profiler"], ".", ms=3, label=PROFILER)
    both = pd.concat([visit[f"{n}_fixed"], visit[f"{n}_profiler"]])
    lo, hi = both.quantile(0.005), both.quantile(0.995)   # a few spikes would flatten the rest
    a.set_ylim(lo - 0.1 * (hi - lo), hi + 0.1 * (hi - lo))
    a.set_ylabel(label)
    a.legend(fontsize=7)
    d = visit[f"{n}_difference"]
    b.axhline(0, color="0.6", lw=0.6)
    b.plot(visit["time"], d, "k.", ms=3)
    run = d.rolling(15, center=True, min_periods=5).median()
    run[visit["time"].diff() > pd.Timedelta("2D")] = np.nan   # no line across a gap
    b.plot(visit["time"], run, "r", lw=1, label="running median of 15 visits")
    lo, hi = d.quantile(0.005), d.quantile(0.995)
    b.set_ylim(min(lo, 0) - 0.1 * (hi - lo), max(hi, 0) + 0.1 * (hi - lo))
    b.legend(fontsize=7)
    b.set_ylabel(f"profiler - fixed ({label.split(' (')[-1].rstrip(')') if '(' in label else label})")
axes[0, 0].set_title(f"at {p0:.0f} dbar: {PROFILER} vs {FIXED}", fontsize=9)
fig.autofmt_xdate()
fig.tight_layout()
name = f"{PROFILER}_vs_{FIXED}_{START}_{END}"
fig.savefig(name + ".png", dpi=150)
visit.to_csv(name + ".csv", index=False, float_format="%.5f")
