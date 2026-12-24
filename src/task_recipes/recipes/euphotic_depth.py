# pip install erddapy pandas numpy matplotlib
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from erddapy import ERDDAP

# The RCA's shallow profiler PAR sensors (PARAD: photosynthetically available radiation, 400-700 nm, µmol photons
# m⁻² s⁻¹, about 200 m to near the surface, nine profiles a day), with each site's position:
#   ooi-ce04osps-sf01b-3c-parada102 Oregon Offshore (44.37, -124.95; 2015-08-03 to 2026-08-03 on ERDDAP)
#   ooi-rs01sbps-sf01a-3c-parada101 Oregon Slope Base (44.53, -125.39; 2014-10-07 to 2026-08-16)
#   ooi-rs03axps-sf03a-3c-parada301 Axial Base (45.83, -129.75; 2014-10-07 to 2026-10-25)
DATASET = "ooi-rs01sbps-sf01a-3c-parada101"
LAT, LON = 44.53, -125.39                  # the site (for the sun's height)
START, END = "2025-05-01T00:00:00Z", "2025-08-01T00:00:00Z"   # the span, UTC (requested a month at a time)
SUN_MIN = 30                               # degrees: only profiles with the sun at least this high (around local noon)
BIN_M = 1                                  # depth bins (m) of each profile
NEAR_SURFACE_M = 15                        # the light just below the surface is extrapolated from the top this many m
MIN_PAR = 0.05                             # µmol m⁻² s⁻¹: bins with less light are the sensor's noise, not light
DROP = [4, 9]                              # QARTOD flags dropped: 4 FAIL, 9 MISSING

PAR = "downwelling_photosynthetic_photon_flux_in_sea_water_profiler_depth_enabled"
P = "sea_water_pressure_profiler_depth_enabled"
e = ERDDAP(server="https://erddap.dataexplorer.oceanobservatories.org/erddap", protocol="tabledap", response="csv")
e.dataset_id = DATASET
e.variables = ["time", P, PAR, f"{PAR}_qc_agg"]


def sun_height(t, lat, lon):
    """The sun's elevation (degrees) at UTC times t (NOAA's approximation, good to about a degree)."""
    day = t.day_of_year.to_numpy() + (t.hour.to_numpy() + t.minute.to_numpy() / 60) / 24
    g = 2 * np.pi / 365 * (day - 1)
    decl = (0.006918 - 0.399912 * np.cos(g) + 0.070257 * np.sin(g) - 0.006758 * np.cos(2 * g) + 0.000907 * np.sin(2 * g)
            - 0.002697 * np.cos(3 * g) + 0.00148 * np.sin(3 * g))
    eqtime = 229.18 * (0.000075 + 0.001868 * np.cos(g) - 0.032077 * np.sin(g) - 0.014615 * np.cos(2 * g) - 0.040849 * np.sin(2 * g))
    hour_angle = np.radians((t.hour.to_numpy() * 60 + t.minute.to_numpy() + eqtime + 4 * lon) / 4 - 180)
    la = np.radians(lat)
    return np.degrees(np.arcsin(np.sin(la) * np.sin(decl) + np.cos(la) * np.cos(decl) * np.cos(hour_angle)))


# 1. PAR and pressure a month at a time (about a row a minute); a month with no data (ERDDAP answers 404) is skipped.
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
    raise SystemExit(f"no PAR in {DATASET} between {START} and {END}")
df = pd.concat(parts).drop_duplicates("time").sort_values("time").reset_index(drop=True)
df.loc[df[f"{PAR}_qc_agg"].isin(DROP), PAR] = np.nan
df = df.dropna(subset=[P, PAR])
df["time"] = df["time"].dt.tz_localize(None)

# 2. Profiles: each run of samples shallower than the platform (~190 m) less 20 m, spanning at least 100 m. Its time
#    is the time of its top; the sun's height then picks the profiles near noon.
platform = df[P].quantile(0.95)
away = df[P] < platform - 20
df["profile"] = (away != away.shift()).cumsum().where(away)
groups = {pid: g for pid, g in df.dropna(subset=["profile"]).groupby("profile") if g[P].max() - g[P].min() >= 100}
if not groups:
    raise SystemExit("the profiler made no profile in this span (parked at its platform?)")
tops = pd.Series({pid: g.loc[g[P].idxmin(), "time"] for pid, g in groups.items()})
sun = pd.Series(sun_height(pd.DatetimeIndex(tops), LAT, LON), index=tops.index)
print(f"{len(groups)} profiles, {int((sun >= SUN_MIN).sum())} with the sun {SUN_MIN}° or more above the horizon")

# 3. Each noon profile: PAR in BIN_M bins (the median: waves and clouds flicker the light), the light just below the
#    surface E0 from a straight-line fit of ln(PAR) to depth over the top NEAR_SURFACE_M m, the near-surface Kd (the
#    fit's slope), and the euphotic depth: the first bin below the top where PAR falls under 1% of E0 (no single Kd is
#    assumed: the deeper chlorophyll layer darkens the water faster). The euphotic zone's mean Kd is ln(100)/Zeu.
rows, shown = [], {}
for pid in sun.index[sun >= SUN_MIN]:
    g = groups[pid]
    prof = g.groupby((g[P] // BIN_M) * BIN_M + BIN_M / 2)[PAR].median()
    prof = prof[prof > MIN_PAR]
    top = prof.index.min() if len(prof) else np.nan
    near = prof.loc[:top + NEAR_SURFACE_M] if len(prof) else prof
    if len(near) < 5 or top > 20:
        continue
    slope, intercept = np.polyfit(near.index, np.log(near.to_numpy()), 1)
    e0 = np.exp(intercept)
    below = prof[(prof.index > top) & (prof < 0.01 * e0)]
    zeu = below.index[0] if len(below) else np.nan
    rows.append({"time": tops[pid], "sun_deg": sun[pid], "top_m": top, "E0_umol_m2_s": e0, "Kd_near_surface_per_m": -slope,
                 "euphotic_depth_m": zeu, "Kd_euphotic_per_m": np.log(100) / zeu if zeu else np.nan,
                 "deepest_light_m": prof.index.max()})
    shown[tops[pid]] = (prof, e0)
res = pd.DataFrame(rows).set_index("time")
if res.empty:
    raise SystemExit(f"no profile reached within 20 m of the surface with the sun above {SUN_MIN}°")
print(f"{len(res)} profiles used; euphotic depth found in {res['euphotic_depth_m'].notna().sum()} "
      f"(the others' light reached the sensor's noise before 1%)")
print(f"euphotic depth: median {res['euphotic_depth_m'].median():.0f} m, range {res['euphotic_depth_m'].min():.0f}-"
      f"{res['euphotic_depth_m'].max():.0f} m; near-surface Kd median {res['Kd_near_surface_per_m'].median():.3f} /m")
daily = res.resample("1D").median()

name = f"{DATASET}_{START[:10]}_{END[:10]}"
res.to_csv(name + "_profiles.csv", float_format="%.4f")
daily.to_csv(name + "_daily.csv", float_format="%.4f")

# 4. Plot: some noon profiles of ln(PAR/E0) with 1%; the euphotic depth and Kd over the span.
fig = plt.figure(figsize=(12, 7))
a = fig.add_subplot(1, 3, 1)
for t in list(shown)[:: max(1, len(shown) // 8)]:
    prof, e0 = shown[t]
    a.semilogx(prof / e0 * 100, prof.index, lw=0.8, label=f"{t:%Y-%m-%d %H:%M}")
a.axvline(1, color="k", ls="--", lw=0.8)
a.invert_yaxis()
a.set_xlabel("PAR, % of just below the surface")
a.set_ylabel("depth (m)")
a.legend(fontsize=6)
b = fig.add_subplot(2, 3, (2, 3))
b.plot(res.index, res["euphotic_depth_m"], ".", ms=3, color="0.6", label="each noon profile")
b.plot(daily.index, daily["euphotic_depth_m"], "-", color="tab:orange", label="daily median")
b.invert_yaxis()
b.set_ylabel("euphotic depth, 1% (m)")
b.legend(fontsize=8)
b.set_title(f"{DATASET}: noon profiles (sun ≥ {SUN_MIN}°), {START[:10]} to {END[:10]}")
c = fig.add_subplot(2, 3, (5, 6), sharex=b)
c.plot(daily.index, daily["Kd_near_surface_per_m"], color="tab:green", label=f"Kd, top {NEAR_SURFACE_M} m")
c.plot(daily.index, daily["Kd_euphotic_per_m"], color="tab:blue", label="Kd, euphotic zone (ln 100 / Zeu)")
c.set_ylabel("Kd(PAR) (1/m)")
c.legend(fontsize=8)
fig.autofmt_xdate()
fig.tight_layout()
fig.savefig(name + ".png", dpi=150)
