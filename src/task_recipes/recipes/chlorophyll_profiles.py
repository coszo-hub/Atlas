# pip install erddapy pandas numpy matplotlib
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from erddapy import ERDDAP

# The RCA's shallow profiler fluorometers (FLORT: chlorophyll, CDOM and backscatter, about 200 m to near the surface,
# nine profiles a day), with each site's position:
#   ooi-ce04osps-sf01b-3a-flortd104 Oregon Offshore (44.37, -124.95; to 2026-08-03 on ERDDAP)
#   ooi-rs01sbps-sf01a-3a-flortd101 Oregon Slope Base (44.53, -125.39; to 2026-08-16)
#   ooi-rs03axps-sf03a-3a-flortd301 Axial Base (45.83, -129.75; to 2026-10-26)
DATASET = "ooi-ce04osps-sf01b-3a-flortd104"
LAT, LON = 44.37, -124.95                  # the site (for the sun's height: night profiles)
START, END = "2025-03-01T00:00:00Z", "2025-10-01T00:00:00Z"   # the span, UTC (requested a month at a time)
NIGHT_ONLY = True                          # keep profiles with the sun below the horizon (daylight quenches fluorescence)
BIN_M = 2                                  # depth bins of the profiles (m)
INTEGRATE_TO = 100                         # chlorophyll is summed from the top of the profile to this depth (m)
BLOOM_ABOVE_MEDIAN = 0.05                  # a bloom: the daily integrated chlorophyll this share above the span's median
                                           # (Siegel et al. 2002's threshold), for at least BLOOM_DAYS days in a row
BLOOM_DAYS = 3
BLOOM_GAP = 2                              # runs above the threshold this many days apart or less are one bloom
DROP = [4, 9]                              # QARTOD flags dropped: 4 FAIL, 9 MISSING (3 SUSPECT is kept)

CHL = "mass_concentration_of_chlorophyll_a_in_sea_water_profiler_depth_enabled"
P = "sea_water_pressure_profiler_depth_enabled"
e = ERDDAP(server="https://erddap.dataexplorer.oceanobservatories.org/erddap", protocol="tabledap", response="csv")
e.dataset_id = DATASET
e.variables = ["time", P, CHL, f"{CHL}_qc_agg"]


def sun_height(t, lat, lon):
    """The sun's elevation (degrees) at UTC times t (NOAA's approximation, good to about a degree)."""
    day = t.day_of_year.to_numpy() + (t.hour.to_numpy() + t.minute.to_numpy() / 60) / 24
    g = 2 * np.pi / 365 * (day - 1)
    decl = (0.006918 - 0.399912 * np.cos(g) + 0.070257 * np.sin(g) - 0.006758 * np.cos(2 * g) + 0.000907 * np.sin(2 * g)
            - 0.002697 * np.cos(3 * g) + 0.00148 * np.sin(3 * g))
    eqtime = 229.18 * (0.000075 + 0.001868 * np.cos(g) - 0.032077 * np.sin(g) - 0.014615 * np.cos(2 * g) - 0.040849 * np.sin(2 * g))
    solar_minutes = t.hour.to_numpy() * 60 + t.minute.to_numpy() + eqtime + 4 * lon
    hour_angle = np.radians(solar_minutes / 4 - 180)
    la = np.radians(lat)
    return np.degrees(np.arcsin(np.sin(la) * np.sin(decl) + np.cos(la) * np.cos(decl) * np.cos(hour_angle)))


# 1. The chlorophyll and pressure a month at a time (about a row a minute: a month is ~45,000 rows); a month with no
#    data (ERDDAP answers 404) is skipped. Samples flagged in DROP are dropped.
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
    raise SystemExit(f"no chlorophyll in {DATASET} between {START} and {END}")
df = pd.concat(parts).drop_duplicates("time").sort_values("time").reset_index(drop=True)
df.loc[df[f"{CHL}_qc_agg"].isin(DROP), CHL] = np.nan
month = df["time"].dt.strftime("%Y-%m")
usable = df[CHL].notna().groupby(month).mean()
if (usable < 0.5).any():   # the profiler can profile while its fluorometer fails (Slope Base, March to mid-August 2023)
    print("months with chlorophyll in under half the rows:", ", ".join(f"{m} ({s:.0%})" for m, s in usable[usable < 0.5].items()))
df = df.dropna(subset=[P, CHL])
if df.empty:
    raise SystemExit(f"{DATASET} has rows but no usable chlorophyll between {START} and {END}")
df["time"] = df["time"].dt.tz_localize(None)

# 2. Profiles: the profiler rests at its platform (~190 m) between climbs, so each run of samples shallower than
#    the platform's depth less 20 m is one profile (up and down); a profile must span at least 100 m. Its time is
#    the time of its top, and it is a night profile when the sun is below the horizon then.
platform = df[P].quantile(0.95)
away = df[P] < platform - 20
df["profile"] = (away != away.shift()).cumsum().where(away)
rows = []
for pid, g in df.dropna(subset=["profile"]).groupby("profile"):
    if g[P].max() - g[P].min() < 100:
        continue
    top = g.loc[g[P].idxmin()]
    rows.append({"profile": pid, "time": top["time"], "top_m": g[P].min()})
profiles = pd.DataFrame(rows)
if profiles.empty:
    raise SystemExit("the profiler made no profile in this span (parked at its platform?)")
profiles["sun_deg"] = sun_height(pd.DatetimeIndex(profiles["time"]), LAT, LON)
print(f"{len(profiles)} profiles, {int((profiles['sun_deg'] < 0).sum())} at night; tops at {profiles['top_m'].median():.0f} m (median)")
if NIGHT_ONLY:
    profiles = profiles[profiles["sun_deg"] < 0]

# 3. Each profile in BIN_M bins (1 dbar is about 1 m here): the deepest chlorophyll maximum and its depth, the
#    chlorophyll summed to INTEGRATE_TO m (the bins above the profile's top take its top bin's value), in mg/m²
#    (µg/L × m).
binned = df[df["profile"].isin(profiles["profile"])].assign(z=lambda d: (d[P] // BIN_M) * BIN_M + BIN_M / 2)
grid = binned.groupby(["profile", "z"])[CHL].median().unstack("profile")
grid = grid.reindex(np.arange(BIN_M / 2, grid.index.max() + BIN_M, BIN_M))
grid = grid.interpolate(limit=2, limit_area="inside")   # a missing bin or two inside a profile
grid = grid.bfill(limit=int(30 / BIN_M))   # up to 30 m above a profile's top takes its top bin's value
upper = grid.loc[:INTEGRATE_TO]
profiles = profiles.set_index("profile")
profiles["chl_max_ugL"] = grid.max()
profiles["chl_max_depth_m"] = grid.idxmax()
profiles["chl_integrated_mg_m2"] = upper.sum(min_count=int(0.8 * len(upper))) * BIN_M
profiles["chl_surface_ugL"] = grid.loc[:10].mean()

# 4. Daily means of the night profiles, and the blooms: days whose integrated chlorophyll is BLOOM_ABOVE_MEDIAN above
#    the span's median, BLOOM_DAYS days or more in a row once dips of BLOOM_GAP days or less are bridged.
daily = profiles.set_index("time")[["chl_max_ugL", "chl_max_depth_m", "chl_integrated_mg_m2", "chl_surface_ugL"]].resample("1D").mean()
daily["profiles"] = profiles.set_index("time")["top_m"].resample("1D").count()
threshold = daily["chl_integrated_mg_m2"].median() * (1 + BLOOM_ABOVE_MEDIAN)
above = daily["chl_integrated_mg_m2"] > threshold
below_run = (above != above.shift()).cumsum()
dips = ~above & above.groupby(below_run).transform("size").le(BLOOM_GAP)   # short runs of days below
inside = dips & above.where(above).ffill().fillna(False).astype(bool) & above.where(above).bfill().fillna(False).astype(bool)
above = above | inside
run = (above != above.shift()).cumsum()
blooms = [(g.index[0], g.index[-1], g["chl_integrated_mg_m2"].idxmax(), g["chl_integrated_mg_m2"].max())
          for _, g in daily[above].groupby(run[above]) if len(g) >= BLOOM_DAYS]
print(f"integrated chlorophyll (0-{INTEGRATE_TO} m): median {daily['chl_integrated_mg_m2'].median():.1f} mg/m², "
      f"bloom threshold {threshold:.1f} mg/m²")
for a, b, peak, value in blooms:
    print(f"bloom {a:%Y-%m-%d} to {b:%Y-%m-%d}: peak {value:.1f} mg/m² on {peak:%Y-%m-%d}")
if not blooms:
    print("no bloom: no run of days above the threshold")

name = f"{DATASET}_{START[:10]}_{END[:10]}"
profiles.to_csv(name + "_profiles.csv", float_format="%.4f")
daily.to_csv(name + "_daily.csv", float_format="%.4f")

# 5. Plot: the night profiles as a depth-time section; the integrated chlorophyll with the threshold and the blooms;
#    the depth of the chlorophyll maximum.
fig, (a, b, c) = plt.subplots(3, 1, figsize=(11, 9), sharex=True, gridspec_kw={"height_ratios": [2, 1.2, 1]})
t = profiles.loc[grid.columns, "time"]
mesh = a.pcolormesh(t, grid.index, grid.to_numpy(), cmap="viridis", shading="nearest",
                    vmin=0, vmax=np.nanpercentile(grid.to_numpy(), 99))
fig.colorbar(mesh, cax=a.inset_axes([1.01, 0, 0.012, 1]), label="chlorophyll a (µg/L)")
a.set_ylim(min(grid.index.max(), 200), 0)
a.set_ylabel("depth (m)")
a.set_title(f"{DATASET}: {'night ' if NIGHT_ONLY else ''}profiles, {START[:10]} to {END[:10]}")
b.plot(daily.index, daily["chl_integrated_mg_m2"], "g", lw=1)
b.axhline(threshold, color="0.4", ls="--", lw=0.8, label=f"bloom threshold (median + {BLOOM_ABOVE_MEDIAN:.0%})")
for a_, b_, _, _ in blooms:
    b.axvspan(a_, b_ + pd.Timedelta(days=1), color="tab:green", alpha=0.15)
b.set_ylabel(f"chlorophyll\n0-{INTEGRATE_TO} m (mg/m²)")
b.legend(loc="upper right", fontsize=8)
c.plot(daily.index, daily["chl_max_depth_m"], ".", color="tab:green", ms=3)
c.invert_yaxis()
c.set_ylabel("depth of the\nmaximum (m)")
fig.autofmt_xdate()
fig.tight_layout()
fig.savefig(name + ".png", dpi=150)
