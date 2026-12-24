# pip install erddapy pandas numpy matplotlib requests
import io
import time
import numpy as np
import pandas as pd
import requests
from erddapy import ERDDAP
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

BENCHMARKS = ["O1", "O2"]   # COSZO's campaign benchmarks off Oregon (Cook et al., 2023): O1 at Slope Base, O2 and O2B
                            # between Slope Base and Hydrate Ridge, O3 by the Hydrate Ridge summit, O4 to O6 east of it
                            # towards the shelf; occupied 2014 to 2017
REFERENCE = None            # the continuous tidal gauge subtracted from each visit; None: the nearest of
                            # RS01SLBS-MJ01A-06-PRESTA101 (Slope Base) and RS01SUM1-LJ01B-09-PRESTB102 (Hydrate Ridge summit)
START, END = "2014-09-01", "2018-01-01"   # UTC: the visits within
TRIM_MINUTES = 10           # minutes left out at each end of a visit (the ROV settling the recorder, lifting it off)
ERDDAP_URL = "https://erddap.dataexplorer.oceanobservatories.org/erddap"
LIBRARY = "https://library.ucsd.edu/dc/object/"
# Each benchmark's place and its visits (first and last sample, UTC) with their files (UC San Diego Library,
# https://doi.org/10.6075/J0F18ZXJ): an ROV set an Absolute Self-Calibrating Pressure Recorder on it for 2 to 6 hours.
SITES = {"O1": (44.5099, -125.4056), "O2": (44.4670, -125.2636), "O2B": (44.4661, -125.2637), "O3": (44.4450, -125.1418),
         "O4": (44.3666, -124.9670), "O5": (44.2889, -124.6838), "O6": (44.4512, -124.3616)}
VISITS = {
    "O1": [("2014-10-01 22:43:55", "2014-10-02 00:33:39", "bb6529640g/_5_1.csv/download"), ("2014-10-02 06:15:30", "2014-10-02 08:06:38", "bb6529640g/_6_1.csv/download"),
           ("2014-10-03 21:25:31", "2014-10-04 03:28:48", "bb6529640g/_7_1.csv/download"), ("2015-10-21 05:05:30", "2015-10-21 07:08:14", "bb6529640g/_15_1.csv/download"),
           ("2016-06-04 15:57:15", "2016-06-04 18:22:44", "bb6529640g/_23_1.csv/download"), ("2017-09-06 10:58:00", "2017-09-06 12:56:44", "bb6529640g/_42_1.csv/download")],
    "O2": [("2014-10-02 19:09:00", "2014-10-02 20:58:54", "bb6529640g/_10_1.csv/download"), ("2014-10-03 01:21:06", "2014-10-03 03:17:09", "bb6529640g/_11_1.csv/download"),
           ("2014-10-03 09:31:35", "2014-10-03 11:20:58", "bb6529640g/_12_1.csv/download"), ("2015-10-19 23:56:00", "2015-10-20 01:46:04", "bb6529640g/_18_1.csv/download"),
           ("2015-10-20 06:50:50", "2015-10-20 08:40:54", "bb6529640g/_19_1.csv/download"), ("2016-06-05 21:44:45", "2016-06-05 23:30:13", "bb6529640g/_26_1.csv/download"),
           ("2017-09-05 20:47:30", "2017-09-05 22:39:24", "bb6529640g/_45_1.csv/download")],
    "O2B": [("2015-10-20 04:10:30", "2015-10-20 06:00:14", "bb6529640g/_20_1.csv/download"), ("2016-06-05 19:11:35", "2016-06-05 21:32:58", "bb6529640g/_27_1.csv/download")],
    "O3": [("2016-06-06 05:05:35", "2016-06-06 07:19:59", "bb6529640g/_30_1.csv/download"), ("2017-09-05 05:46:50", "2017-09-05 07:55:24", "bb6529640g/_48_1.csv/download")],
    "O4": [("2016-06-08 08:05:45", "2016-06-08 09:52:04", "bb6529640g/_33_1.csv/download"), ("2017-09-04 17:35:50", "2017-09-04 19:42:23", "bb6529640g/_51_1.csv/download")],
    "O5": [("2016-06-08 01:58:30", "2016-06-08 03:56:14", "bb6529640g/_36_1.csv/download"), ("2017-09-02 23:50:30", "2017-09-03 02:19:19", "bb6529640g/_54_1.csv/download"),
           ("2017-09-07 02:33:00", "2017-09-07 05:12:04", "bb6529640g/_55_1.csv/download")],
    "O6": [("2016-06-07 18:30:50", "2016-06-07 20:41:58", "bb6529640g/_39_1.csv/download"), ("2017-09-02 15:55:45", "2017-09-02 17:40:59", "bb6529640g/_58_1.csv/download"),
           ("2017-09-07 12:27:30", "2017-09-07 14:02:59", "bb6529640g/_59_1.csv/download")],
}
GAUGES = {"RS01SLBS-MJ01A-06-PRESTA101": (44.5101, -125.3899), "RS01SUM1-LJ01B-09-PRESTB102": (44.5664, -125.1467)}
NAMES = ["time1", "time2", "pressure1_kPa", "pressure2_kPa", "temperature1_C", "temperature2_C"]


def km(a, b):
    return 111.2 * np.hypot(a[0] - b[0], (a[1] - b[1]) * np.cos(np.radians(a[0])))


def gauge_pressure(refdes, a, b):
    """The tidal gauge's pressure (dbar, a row a minute) on ERDDAP from a to b."""
    e = ERDDAP(server=ERDDAP_URL, protocol="tabledap", response="csv")
    e.dataset_id = "ooi-" + refdes.lower()
    e.variables = ["time", "sea_water_pressure_at_sea_floor"]
    e.constraints = {"time>=": f"{a:%Y-%m-%dT%H:%M:%SZ}", "time<=": f"{b:%Y-%m-%dT%H:%M:%SZ}"}
    try:
        df = pd.read_csv(e.get_download_url(), skiprows=[1], index_col="time", parse_dates=True)
    except Exception:   # ERDDAP answers 404 when the gauge has no data then
        return pd.Series(dtype=float)
    df.index = df.index.tz_localize(None)
    return df["sea_water_pressure_at_sea_floor"].dropna()


# 1. Each visit in the span: the recorder's two calibrated gauges (kPa to dbar, their mean), less the tidal gauge's
#    pressure at the same times (interpolated from its one-minute rows). The tide, the ocean's weather and its seasons
#    are nearly the same tens of km apart, so the difference is nearly flat through a visit; its mean is the benchmark's
#    pressure relative to the gauge's. The other tidal gauge is subtracted too, as a check: a change seen against one
#    gauge and not the other is that gauge's drift or a step where it was replaced.
def versus(gauge, df, p):
    """The recorder's pressure less the gauge's at the recorder's times (no raw integer times: the two indexes can
    hold different resolutions)."""
    g = gauge_pressure(gauge, df.index[0] - pd.Timedelta("2min"), df.index[-1] + pd.Timedelta("2min"))
    if len(g) < 10:
        return None
    d = (p - g.reindex(g.index.union(df.index)).interpolate("time").reindex(df.index)).dropna()
    # Samples far off their neighbours (the recorder switching its valve to calibrate) are left out: more than 6
    # robust standard deviations from the 5-minute running median.
    off = d - d.rolling("5min", center=True).median()
    return d[off.abs() <= 6 * 1.4826 * off.abs().median()]


def library_csv(path):
    """A visit's CSV from the UC San Diego Library, retried when the library is busy (it answers 503 at times)."""
    for attempt in range(5):
        r = requests.get(LIBRARY + path, timeout=120)
        if r.status_code not in (429, 502, 503, 504):
            r.raise_for_status()
            return r.text
        time.sleep(10 * (attempt + 1))
    r.raise_for_status()


rows, traces = [], {}
t1, t2 = pd.Timestamp(START), pd.Timestamp(END)
for bm in BENCHMARKS:
    ref = REFERENCE or min(GAUGES, key=lambda g: km(SITES[bm], GAUGES[g]))
    check = next(g for g in GAUGES if g != ref)
    for a, b, path in VISITS[bm]:
        if not (t1 <= pd.Timestamp(a) and pd.Timestamp(b) <= t2):
            continue
        df = pd.read_csv(io.StringIO(library_csv(path)), header=None, names=NAMES)
        df.index = pd.DatetimeIndex(pd.to_datetime((df["time1"] - 719529) * 86400, unit="s").dt.round("ms"))   # MATLAB datenumber
        trim = pd.Timedelta(minutes=TRIM_MINUTES)
        df = df[(df.index >= df.index[0] + trim) & (df.index <= df.index[-1] - trim)]
        p = (df["pressure1_kPa"] + df["pressure2_kPa"]) / 20
        diff, other = versus(ref, df, p), versus(check, df, p)
        if diff is None or not len(diff):
            print(f"{bm} {a}: {ref} has no data then; visit skipped")
            continue
        hours = (diff.index - diff.index[0]).total_seconds() / 3600
        slope = np.polyfit(hours, diff.to_numpy(), 1)[0]
        traces[(bm, a)] = (diff - diff.mean()) * 100
        rows.append({"benchmark": bm, "visit_start": df.index[0].floor("s"), "hours": round(hours[-1], 2), "reference": ref,
                     "distance_km": round(km(SITES[bm], GAUGES[ref]), 1), "samples": len(diff),
                     "mean_dbar": round(diff.mean(), 4), "std_cm": round(diff.std() * 100, 2),
                     "trend_cm_per_hour": round(slope * 100, 2),
                     "recorder_gauge1_minus_2_cm": round(((df["pressure1_kPa"] - df["pressure2_kPa"]) / 10).mean() * 100, 2),
                     "check": check, "check_mean_dbar": round(other.mean(), 4) if other is not None and len(other) else np.nan,
                     "check_std_cm": round(other.std() * 100, 2) if other is not None and len(other) else np.nan})
if not rows:
    raise SystemExit(f"no visit to {', '.join(BENCHMARKS)} between {START} and {END}")
visits = pd.DataFrame(rows)

# 2. Across visits: each benchmark's mean pressure difference relative to its first visit, as height (1 dbar is about
#    0.99 m at these depths: a pressure rise is the benchmark going down relative to the gauge, or the gauge drifting).
for col, out in (("mean_dbar", "height_change_cm"), ("check_mean_dbar", "check_height_change_cm")):
    visits[out] = visits.groupby("benchmark")[col].transform(lambda x: -(x - x.iloc[0]) * 99).round(1)
print(visits.drop(columns=["reference", "check", "mean_dbar", "check_mean_dbar"]).to_string(index=False))
for bm, v in visits.groupby("benchmark"):
    years = (v["visit_start"] - v["visit_start"].iloc[0]).dt.total_seconds() / (365.25 * 86400)
    if len(v) > 1 and years.iloc[-1] > 0.5:
        rates = [np.polyfit(years[v[c].notna()], v[c].dropna(), 1)[0] if v[c].notna().sum() > 1 else np.nan
                 for c in ("height_change_cm", "check_height_change_cm")]
        print(f"{bm} over {years.iloc[-1]:.1f} years: {rates[0]:+.1f} cm/yr relative to {v['reference'].iloc[0]}, "
              f"{rates[1]:+.1f} cm/yr relative to {v['check'].iloc[0]} (each is the benchmark's motion relative to the "
              f"gauge plus the gauge's drift and any step at its replacement)")

name = f"campaign_{'_'.join(BENCHMARKS)}_{START}_{END}"
visits.to_csv(name + ".csv", index=False)

# 3. Plot: each visit's difference about its own mean (flat if the tide cancels), and the visits' height changes.
fig, (a, b) = plt.subplots(1, 2, figsize=(12, 5))
for (bm, start), tr in traces.items():
    a.plot((tr.index - tr.index[0]).total_seconds() / 3600, tr, lw=0.6, label=f"{bm} {start[:10]}")
a.set_xlabel("hours into the visit")
a.set_ylabel("benchmark minus gauge, about the visit mean (cm of water)")
a.legend(fontsize=7, ncol=2)
for bm, v in visits.groupby("benchmark"):
    b.errorbar(v["visit_start"], v["height_change_cm"], yerr=v["std_cm"], fmt="o-", capsize=3, label=bm)
b.set_ylabel("height change since the first visit (cm)")
b.legend(fontsize=8)
b.set_title("relative to the nearest tidal gauge", fontsize=10)
fig.suptitle(f"COSZO campaign pressure benchmarks {', '.join(BENCHMARKS)}, {START} to {END}")
fig.autofmt_xdate()
fig.tight_layout()
fig.savefig(name + ".png", dpi=150)
