# pip install erddapy pandas numpy matplotlib
import numpy as np
import pandas as pd
from erddapy import ERDDAP
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

DATASET = "ooi-rs03ccal-mj03f-05-botpta301"   # Axial's BOTPTs on ERDDAP: ooi-rs03ccal-mj03f-05-botpta301 caldera centre (from
                                              # Aug 2014), ooi-rs03ecal-mj03e-06-botpta302 eastern rim (Sep 2014),
                                              # ooi-rs03ashs-mj03b-09-botpta304 ASHES (Aug 2017); the International District
                                              # (ooi-rs03int2-mj03d-06-botpta303) has no daily depth on ERDDAP: use botpt_detide
REFERENCE = None                              # another BOTPT's dataset to subtract (the rim): leaves the volcano's own motion
                                              # and takes away the ocean's slow pressure changes the two share
START, END = "2014-09-01", "2026-11-01"       # UTC
WINDOW_DAYS = 90                              # the moving window for the uplift rate
EVENT_CM = 10                                 # a drop of at least this much counts as a deflation event
FALL_CM_PER_DAY = 2                           # a day falling faster than this belongs to an event (inflation is ~0.1 cm/day)
MIN_SEGMENT_DAYS = 365                        # the shortest span a rate change may split off
RATE_CHANGE = 5                               # cm/yr: two pieces whose rates differ by less stay one
ERDDAP_URL = "https://erddap.dataexplorer.oceanobservatories.org/erddap"


def daily_depth(dataset):
    """OOI's daily mean de-tided seafloor depth (botsflu_daydepth, m, negative below sea level): one row a day, without
    the days its QARTOD flag fails or is missing."""
    e = ERDDAP(server=ERDDAP_URL, protocol="tabledap", response="csv")
    e.dataset_id = dataset
    e.variables = ["time", "botsflu_daydepth", "botsflu_daydepth_qc_agg"]
    e.constraints = {"time>=": f"{START}T00:00:00Z", "time<": f"{END}T00:00:00Z"}
    # Only the rows that hold a daily depth (one a day of the 1,440): ERDDAP wants NaN unquoted, which erddapy quotes.
    df = pd.read_csv(e.get_download_url() + "&botsflu_daydepth!=NaN", skiprows=[1], index_col="time", parse_dates=True)
    df = df[~df["botsflu_daydepth_qc_agg"].isin([4, 9])]
    s = df["botsflu_daydepth"].groupby(df.index.floor("D")).mean()
    s.index = s.index.tz_localize(None)
    return s


# 1. The daily depths, as uplift in cm from the first day (up is positive); with REFERENCE, the difference.
depth = daily_depth(DATASET)
label = DATASET
if REFERENCE:
    depth = (depth - daily_depth(REFERENCE)).dropna()
    label = f"{DATASET} minus {REFERENCE}"
if len(depth) < WINDOW_DAYS:
    raise SystemExit(f"only {len(depth)} days of daily depth for {label} between {START} and {END}")
uplift = (depth - depth.iloc[0]) * 100
print(f"{len(uplift)} days, {uplift.index[0]:%Y-%m-%d} to {uplift.index[-1]:%Y-%m-%d}")

# 2. Days far off their neighbours (a spike of tens of cm) are left out: more than 6 robust standard deviations from the
#    15-day running median. A step (an eruption's deflation) is kept: a running median follows a step.
off = uplift - uplift.rolling(15, center=True, min_periods=5).median()
spike = off.abs() > 6 * 1.4826 * off.abs().median()
print(f"left out {int(spike.sum())} spike day(s)")
uplift = uplift[~spike]

# 3. Deflation events: runs of days each falling faster than FALL_CM_PER_DAY (a gap of a day or two is bridged), that
#    drop EVENT_CM or more in all. A drop across a gap of more than 2 days may be a recovery and redeployment (the gauge
#    set down at another depth), not the seafloor: it is marked.
step = uplift.diff()
gap = uplift.index.to_series().diff().dt.days
falling = step < -FALL_CM_PER_DAY * gap.clip(upper=3)
events, run = [], []
for day in uplift.index[falling.to_numpy()]:
    if run and (day - run[-1]).days > 3:
        events.append(run)
        run = []
    run.append(day)
if run:
    events.append(run)
rows = []
for run in events:
    before = uplift.index[uplift.index.get_loc(run[0]) - 1]
    size = uplift[run[-1]] - uplift[before]
    if size > -EVENT_CM:
        continue
    gaps = gap[run].max()
    rows.append({"start": before.date(), "end": run[-1].date(), "days": (run[-1] - before).days, "size_cm": round(size, 1),
                 "across_gap_days": int(gaps) if gaps > 2 else 0})
events = pd.DataFrame(rows, columns=["start", "end", "days", "size_cm", "across_gap_days"])
print("deflation events:" if len(events) else f"no deflation event of {EVENT_CM} cm or more")
if len(events):
    print(events.to_string(index=False))


# 4. The uplift rate in a moving window (the least-squares slope over the WINDOW_DAYS before each day, cm/yr), left out
#    where the window holds an event.
def slope(s):
    days = (s.index - s.index[0]).days.to_numpy()
    return np.polyfit(days, s.to_numpy(), 1)[0] * 365.25 if len(s) >= 2 and days[-1] > 0 else np.nan


in_event = pd.Series(False, index=uplift.index)
for e in events.itertuples():
    in_event[(uplift.index >= pd.Timestamp(e.start)) & (uplift.index <= pd.Timestamp(e.end))] = True
rate = pd.Series(np.nan, index=uplift.index)
for i, day in enumerate(uplift.index):
    w = uplift[(uplift.index > day - pd.Timedelta(days=WINDOW_DAYS)) & (uplift.index <= day)]
    if len(w) >= WINDOW_DAYS // 2 and not in_event[w.index].any():
        rate.iloc[i] = slope(w)


# 5. Rate changes: between events, the record is split where one straight line becomes two (binary segmentation; a
#    split must leave MIN_SEGMENT_DAYS each side, lower the BIC by 10 and change the rate by RATE_CHANGE), and each
#    piece's rate is reported. The ocean's seasonal pressure changes (+-5 cm) make shorter pieces' rates unreliable.
def fit(s):
    days = (s.index - s.index[0]).days.to_numpy().astype(float)
    p = np.polyfit(days, s.to_numpy(), 1)
    return p, float(np.sum((s.to_numpy() - np.polyval(p, days)) ** 2))


def split(s):
    n = len(s)
    _, whole = fit(s)
    best = None
    for k in range(MIN_SEGMENT_DAYS, n - MIN_SEGMENT_DAYS, 5):
        if (s.index[k] - s.index[0]).days < MIN_SEGMENT_DAYS or (s.index[-1] - s.index[k]).days < MIN_SEGMENT_DAYS:
            continue
        (p1, r1), (p2, r2) = fit(s.iloc[:k]), fit(s.iloc[k:])
        if abs(p1[0] - p2[0]) * 365.25 >= RATE_CHANGE and (best is None or r1 + r2 < best[1]):
            best = (k, r1 + r2)
    if best is None or n * np.log(best[1] / n) + 4 * np.log(n) > n * np.log(whole / n) + 2 * np.log(n) - 10:
        return [s]
    return split(s.iloc[:best[0]]) + split(s.iloc[best[0]:])


edges = [uplift.index[0]] + [pd.Timestamp(e.end) + pd.Timedelta(days=1) for e in events.itertuples()] + [uplift.index[-1] + pd.Timedelta(days=1)]
pieces = []
for a, b in zip(edges[:-1], edges[1:]):
    part = uplift[(uplift.index >= a) & (uplift.index < b) & ~in_event]
    if len(part) >= 30:
        pieces += split(part)
segments = pd.DataFrame([{"from": p.index[0].date(), "to": p.index[-1].date(), "days": len(p),
                          "rate_cm_per_yr": round(slope(p), 1)} for p in pieces])
print("uplift rate between events and rate changes:")
print(segments.to_string(index=False))

name = f"{DATASET}{'_minus_' + REFERENCE if REFERENCE else ''}_{START}_{END}"
pd.DataFrame({"uplift_cm": uplift.round(2), f"rate_{WINDOW_DAYS}d_cm_per_yr": rate.round(1)}).to_csv(
    name + "_daily.csv", index_label="date")
events.to_csv(name + "_events.csv", index=False)
segments.to_csv(name + "_rates.csv", index=False)

# 6. Plot: the uplift with the events and the pieces' rates; the moving-window rate.
fig, (a, b) = plt.subplots(2, 1, figsize=(11, 7), sharex=True, gridspec_kw={"height_ratios": [3, 2]})
a.plot(uplift.index, uplift, ".", ms=2, color="0.3")
for p in pieces:
    days = (p.index - p.index[0]).days.to_numpy()
    a.plot(p.index, np.polyval(np.polyfit(days, p.to_numpy(), 1), days), lw=1.5, label=f"{p.index[0]:%Y-%m}: {slope(p):.0f} cm/yr")
for e in events.itertuples():
    a.axvspan(pd.Timestamp(e.start), pd.Timestamp(e.end) + pd.Timedelta(days=1), color="red", alpha=0.3)
    a.annotate(f"{e.size_cm:.0f} cm" + (" (gap)" if e.across_gap_days else ""), (pd.Timestamp(e.end), uplift[pd.Timestamp(e.end)]),
               color="red", fontsize=8, xytext=(4, -10), textcoords="offset points")
a.set_ylabel("uplift since start (cm)")
a.legend(fontsize=7, ncol=2, title="rate of each piece")
a.set_title(f"{label}: daily de-tided depth as uplift; deflation events in red", fontsize=10)
b.plot(rate.index, rate, color="tab:blue", lw=1)
b.axhline(0, color="0.5", lw=0.5)
b.set_ylabel(f"uplift rate, {WINDOW_DAYS}-day window (cm/yr)")
fig.tight_layout()
fig.savefig(name + ".png", dpi=150)
