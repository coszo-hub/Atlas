# pip install erddapy pandas numpy matplotlib requests
import io
import numpy as np
import pandas as pd
import requests
from erddapy import ERDDAP
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

CENTER = "ooi-rs03ccal-mj03f-05-botpta301"   # the caldera centre's bottom pressure (MJ03F), the most uplift
RIM = "ooi-rs03ecal-mj03e-06-botpta302"      # the eastern rim's (MJ03E), subtracted from the centre (the differential uplift
                                             # OSU's forecasts use: it takes away the ocean's slow changes); None: centre alone
START, END = "2015-01-22", "2015-07-01"      # UTC; the Axial catalogue begins on 22 January 2015
MIN_MAGNITUDE = None                         # e.g. 0.5: count only the events this large (the catalogue's smallest are
                                             # found only when the network is quiet)
REFERENCE_DAY = "2015-04-23"                 # the uplift is also given relative to this day (the day before the 2015
                                             # eruption); None to skip
CATALOG_URL = "http://axial.ocean.washington.edu/hypo71.dat"   # the Axial Seamount Earthquake Catalog, every event (40 MB)
ERDDAP_URL = "https://erddap.dataexplorer.oceanobservatories.org/erddap"


def daily_depth(dataset, a, b):
    """OOI's daily mean de-tided seafloor depth (botsflu_daydepth, m, negative below sea level), without the days its
    QARTOD flag fails or is missing."""
    e = ERDDAP(server=ERDDAP_URL, protocol="tabledap", response="csv")
    e.dataset_id = dataset
    e.variables = ["time", "botsflu_daydepth", "botsflu_daydepth_qc_agg"]
    e.constraints = {"time>=": f"{a}T00:00:00Z", "time<": f"{b}T00:00:00Z"}
    df = pd.read_csv(e.get_download_url() + "&botsflu_daydepth!=NaN", skiprows=[1], index_col="time", parse_dates=True)
    df = df[~df["botsflu_daydepth_qc_agg"].isin([4, 9])]
    s = df["botsflu_daydepth"].groupby(df.index.floor("D")).mean()
    s.index = s.index.tz_localize(None)
    return s


def uplift_depth(a, b):
    """The centre's daily depth, or the centre's minus the rim's."""
    d = daily_depth(CENTER, a, b)
    return (d - daily_depth(RIM, a, b)).dropna() if RIM else d


# 1. The uplift: daily de-tided depth in cm from the span's first day (up is positive).
depth = uplift_depth(START, END)
if len(depth) < 2:
    raise SystemExit(f"fewer than two days of BOTPT daily depth between {START} and {END}")
uplift = (depth - depth.iloc[0]) * 100

# 2. The earthquakes: the whole Axial catalogue (one line an event: date, time, latitude and longitude in degrees and
#    minutes (west), depth km, Mw, ...), cut to the span. Daily counts, the largest magnitude and the seismic moment
#    (M0 = 10^(1.5 Mw + 9.1) N m, summed).
text = requests.get(CATALOG_URL, timeout=300).text
cat = pd.read_csv(io.StringIO(text), sep=r"\s+", skiprows=1, header=None, usecols=range(9),
                  names=["date", "hhmm", "sec", "lat_d", "lat_m", "lon_d", "lon_m", "depth_km", "mw"],
                  dtype={"date": str, "hhmm": str})
cat["time"] = (pd.to_datetime(cat["date"] + cat["hhmm"].str.zfill(4), format="%Y%m%d%H%M")
               + pd.to_timedelta(cat["sec"], unit="s"))
cat = cat[(cat["time"] >= START) & (cat["time"] < END)]
if MIN_MAGNITUDE is not None:
    cat = cat[cat["mw"] >= MIN_MAGNITUDE]
print(f"{len(cat)} earthquakes in the Axial catalogue between {START} and {END}"
      + (f" of Mw {MIN_MAGNITUDE} or more" if MIN_MAGNITUDE is not None else ""))
days = pd.date_range(START, END, freq="D", inclusive="left")
day = cat["time"].dt.floor("D")
daily = pd.DataFrame({"uplift_cm": uplift.reindex(days),
                      "earthquakes": cat.groupby(day).size().reindex(days, fill_value=0),
                      "max_mw": cat.groupby(day)["mw"].max().reindex(days),
                      "moment_Nm": (10 ** (1.5 * cat["mw"] + 9.1)).groupby(day).sum().reindex(days, fill_value=0.0)})
daily["cumulative_moment_Nm"] = daily["moment_Nm"].cumsum()

# 3. How they go together: the rank correlation of the uplift with the daily count, and the mean count per day in
#    5-cm bins of uplift (Axial's earthquake rate rises as the caldera re-inflates towards its last peak).
both = daily.dropna(subset=["uplift_cm"])
rho = both["uplift_cm"].rank().corr(both["earthquakes"].rank())
print(f"rank correlation of uplift with daily earthquakes: {rho:.2f} ({len(both)} days with both)")
bins = (both["uplift_cm"] // 5 * 5).astype(int)
table = both.groupby(bins).agg(days=("earthquakes", "size"), earthquakes_per_day=("earthquakes", "mean"),
                               max_mw=("max_mw", "max")).rename_axis("uplift_bin_cm")
print(table.round(1).to_string())
top = daily.nlargest(5, "earthquakes")[["earthquakes", "max_mw", "uplift_cm"]]
print("busiest days:\n" + top.round(2).to_string())

# 4. The uplift relative to REFERENCE_DAY (its daily depth, three days either side if that day has none). Absolute
#    depths years apart also hold the gauges' drift and any offset at a redeployment: a few cm, not tens.
if REFERENCE_DAY:
    ref = pd.Timestamp(REFERENCE_DAY)
    near = uplift_depth(f"{ref - pd.Timedelta(days=3):%Y-%m-%d}", f"{ref + pd.Timedelta(days=4):%Y-%m-%d}")
    if len(near):
        level = near.iloc[np.argmin(abs((near.index - ref).days))]
        daily["uplift_vs_reference_cm"] = (depth.reindex(days) - level) * 100
        last = daily["uplift_vs_reference_cm"].dropna()
        print(f"on {last.index[-1]:%Y-%m-%d} the seafloor is {last.iloc[-1]:+.1f} cm from its level on {REFERENCE_DAY}")
    else:
        print(f"no daily depth near {REFERENCE_DAY}: the reference is skipped")

name = f"axial_uplift_seismicity_{START}_{END}"
daily.to_csv(name + ".csv", index_label="date", float_format="%.4g")

# 5. Plot: the uplift, the daily earthquakes (log scale) with the largest magnitude, and the cumulative moment.
fig, (a, b, c) = plt.subplots(3, 1, figsize=(11, 8.5), sharex=True)
a.plot(daily.index, daily["uplift_cm"], ".", ms=3, color="0.2")
a.set_ylabel("uplift since start (cm)")
a.set_title(("caldera centre minus rim" if RIM else "caldera centre") + f" uplift and the Axial catalogue, {START} to {END}")
b.bar(daily.index, daily["earthquakes"], width=1, color="tab:red")
b.set_yscale("log")
b.set_ylabel("earthquakes a day")
bb = b.twinx()
bb.plot(daily.index, daily["max_mw"], ".", ms=3, color="k")
bb.set_ylabel("largest Mw that day")
c.plot(daily.index, daily["cumulative_moment_Nm"], color="tab:purple")

c.set_ylabel("cumulative seismic moment (N m)")
fig.autofmt_xdate()
fig.tight_layout()
fig.savefig(name + ".png", dpi=150)
