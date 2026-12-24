# pip install erddapy pandas numpy matplotlib
import matplotlib
matplotlib.use("Agg")
import matplotlib.colors as mcolors
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from erddapy import ERDDAP

# The RCA's deep profiler backscatter fluorometers (FLNTU: particle backscatter bbp at 700 nm, m⁻¹, and chlorophyll;
# the wire-following profiler climbs and descends between ~150 m and the seafloor a few times a day). ERDDAP holds
# the recovered data, in spans of weeks to months between recoveries:
#   ooi-rs01sbpd-dp01a-04-flntua102 Oregon Slope Base (to ~2,930 m; 2018-07 to 2024-02)
#   ooi-rs03axpd-dp03a-03-flntua302 Axial Base (to ~2,640 m; 2014-08 to 2024-03)
#   ooi-ce04ospd-dp01b-04-flntua103 Oregon Offshore (to ~580 m; 2014-08 to 2025-08)
# The shallow profilers' FLORT (ooi-*-sf0*-3a-flortd*) carry the same backscatter variable from 200 m up.
DATASET = "ooi-rs01sbpd-dp01a-04-flntua102"
START, END = "2023-02-01T00:00:00Z", "2023-03-01T00:00:00Z"   # the span, UTC (a month is ~350,000 rows: a month a request)
BIN_M = 10                         # depth bins (m) of the mean profile
EXCESS = 0.2                       # the bottom nepheloid layer: where bbp is this share above the clear-water minimum
DROP = [9]                         # QARTOD flags dropped: 9 MISSING only. Most deep-water bbp is flagged 4 (FAIL) because
                                   # it is below the gross-range test's floor: 28,812 of 34,359 rows at Slope Base,
                                   # 1-3 Oct 2023, all between 0.0006 and 0.0012 m⁻¹, are clear water, not failures

BBP = "flubsct_profiler_depth_enabled"
CHL = "mass_concentration_of_chlorophyll_a_in_sea_water_profiler_depth_enabled"
P = "sea_water_pressure_profiler_depth_enabled"
e = ERDDAP(server="https://erddap.dataexplorer.oceanobservatories.org/erddap", protocol="tabledap", response="csv")
e.dataset_id = DATASET
e.variables = ["time", P, BBP, CHL, f"{BBP}_qc_agg"]

# 1. Backscatter, chlorophyll and pressure a month at a time; a month with no data (ERDDAP answers 404: the deep
#    profilers' records have gaps of months) is skipped.
parts = []
for month in pd.date_range(pd.Timestamp(START).normalize(), pd.Timestamp(END), freq="MS", inclusive="both").union([pd.Timestamp(START)]):
    a, b = max(month, pd.Timestamp(START)), min(month + pd.offsets.MonthBegin(1), pd.Timestamp(END))
    if a >= b:
        continue
    e.constraints = {"time>=": a.strftime("%Y-%m-%dT%H:%M:%SZ"), "time<": b.strftime("%Y-%m-%dT%H:%M:%SZ")}
    try:
        parts.append(pd.read_csv(e.get_download_url(), skiprows=[1], parse_dates=["time"]))
    except Exception as error:
        print(f"{a:%Y-%m}: no data ({type(error).__name__})")
if not parts:
    raise SystemExit(f"no backscatter in {DATASET} between {START} and {END} (see the dataset's coverage on ERDDAP)")
df = pd.concat(parts).sort_values("time").reset_index(drop=True)
df.loc[df[f"{BBP}_qc_agg"].isin(DROP), BBP] = np.nan
df = df.dropna(subset=[P, BBP])
df = df[df[BBP] > 0]
df["time"] = df["time"].dt.tz_localize(None)
print(f"{len(df)} samples, {df[P].min():.0f} to {df[P].max():.0f} dbar, {df['time'].dt.normalize().nunique()} days with data")

# 2. The mean profile in BIN_M bins (the median of all samples: a passing particle or fish spikes a sample), the
#    clear-water minimum below 500 m, and the bottom nepheloid layer: the bins from the deepest up to the first one
#    less than EXCESS above that minimum. 1 dbar is about 1 m.
z = (df[P] // BIN_M) * BIN_M + BIN_M / 2
mean = df.groupby(z)[[BBP, CHL]].median()
mean["samples"] = df.groupby(z).size()
mean = mean[mean["samples"] >= 20]
deep = mean.loc[500:, BBP] if mean.index.max() > 700 else mean[BBP]
clear = deep.min()
turbid = mean[BBP] > clear * (1 + EXCESS)
bottom = mean.index.max()
above = turbid[::-1].cumprod().astype(bool)[::-1]   # turbid from this bin all the way down
layer_top = mean.index[above].min() if above.any() else np.nan
print(f"clear water: bbp {clear:.5f} /m at {deep.idxmin():.0f} m; deepest bin {bottom:.0f} m: bbp {mean[BBP].iloc[-1]:.5f} /m")
if np.isfinite(layer_top):
    print(f"bottom nepheloid layer: from {layer_top:.0f} m down ({bottom - layer_top + BIN_M:.0f} m thick above the deepest bin), "
          f"bbp up to {mean.loc[layer_top:, BBP].max() / clear:.1f}x the clear water")
else:
    print(f"no bottom nepheloid layer: the deepest bin is within {EXCESS:.0%} of the clear water")

# 3. The layer day by day: the median bbp of the bottom 100 m against the clear water's depth band.
band = df[(df[P] > deep.idxmin() - 100) & (df[P] < deep.idxmin() + 100)]
near_bottom = df[df[P] > df[P].quantile(0.99) - 100]
daily = pd.DataFrame({"bbp_bottom_100m": near_bottom.set_index("time")[BBP].resample("1D").median(),
                      "bbp_clear_band": band.set_index("time")[BBP].resample("1D").median()}).dropna(how="all")
daily["ratio"] = daily["bbp_bottom_100m"] / daily["bbp_clear_band"]

name = f"{DATASET}_{START[:10]}_{END[:10]}"
mean.to_csv(name + "_profile.csv", float_format="%.6f", index_label="depth_m")
daily.to_csv(name + "_daily.csv", float_format="%.6f")

# 4. Plot: every sample at its time and depth coloured by bbp (log scale); the mean profile with the clear water and
#    the layer; the bottom 100 m's bbp over time against the clear water's.
fig = plt.figure(figsize=(12, 8))
a = fig.add_subplot(2, 3, (1, 2))
pts = a.scatter(df["time"], df[P], c=df[BBP], s=1, cmap="cividis",
                norm=mcolors.LogNorm(df[BBP].quantile(0.01), df[BBP].quantile(0.995)))
fig.colorbar(pts, ax=a, label="bbp (1/m)")
a.invert_yaxis()
a.set_ylabel("depth (m)")
a.set_title(f"{DATASET}, {START[:10]} to {END[:10]}")
b = fig.add_subplot(1, 3, 3)
b.semilogx(mean[BBP], mean.index, "k")
b.axvline(clear, color="0.5", ls=":", label="clear water")
b.axvline(clear * (1 + EXCESS), color="tab:orange", ls="--", lw=0.8, label=f"clear + {EXCESS:.0%}")
if np.isfinite(layer_top):
    b.axhspan(layer_top - BIN_M / 2, bottom + BIN_M / 2, color="tab:orange", alpha=0.15, label="bottom nepheloid layer")
b.invert_yaxis()
b.set_xlabel("bbp, median (1/m)")
b.legend(fontsize=7, loc="lower left")
twin = b.twiny()
twin.plot(mean[CHL], mean.index, color="tab:green", lw=0.8)
twin.set_xlabel("chlorophyll (µg/L)", color="tab:green")
c = fig.add_subplot(2, 3, (4, 5), sharex=a)
c.plot(daily.index, daily["bbp_bottom_100m"], "o-", ms=3, color="tab:brown", label="bottom 100 m")
c.plot(daily.index, daily["bbp_clear_band"], "o-", ms=3, color="0.5", label=f"clear water ({deep.idxmin():.0f} ± 100 m)")
c.set_ylabel("bbp, daily median (1/m)")
c.legend(fontsize=8)
fig.autofmt_xdate()
fig.tight_layout()
fig.savefig(name + ".png", dpi=150)
