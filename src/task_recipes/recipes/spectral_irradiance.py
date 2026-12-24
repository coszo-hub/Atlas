# pip install erddapy pandas numpy matplotlib
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from erddapy import ERDDAP

# The RCA's shallow profiler spectral irradiance sensors (SPKIR: Satlantic OCR-507, downwelling irradiance Ed at seven
# wavelengths, µW cm⁻² nm⁻¹, about 200 m to near the surface, nine profiles a day), with each site's position:
#   ooi-ce04osps-sf01b-3d-spkira102 Oregon Offshore (44.37, -124.95; 2015-08-03 to 2026-08-03 on ERDDAP)
#   ooi-rs01sbps-sf01a-3d-spkira101 Oregon Slope Base (44.53, -125.39; 2014-10-07 to 2026-08-16)
#   ooi-rs03axps-sf03a-3d-spkira301 Axial Base (45.83, -129.75; 2014-10-07 to 2026-09-30)
DATASET = "ooi-rs03axps-sf03a-3d-spkira301"
LAT, LON = 45.83, -129.75                  # the site (for the sun's height)
START, END = "2024-06-01T00:00:00Z", "2024-07-01T00:00:00Z"   # the span, UTC (requested a month at a time)
SUN_MIN = 30                               # degrees: only profiles with the sun at least this high (around local noon)
FIT_M = 20                                 # Kd at each wavelength: a straight-line fit of ln(Ed) to depth over this many
                                           # m below the profile's top
DARK_FACTOR = 3                            # a bin counts as light when above this many times the channel's dark level
                                           # (the 99th percentile of its night readings' size, flagged or not)
SHOW = "2024-06-15T21:00:00"               # the profile nearest this time is drawn wavelength by wavelength
DROP = [4, 9]                              # QARTOD flags dropped: 4 FAIL, 9 MISSING

BANDS = [412, 443, 490, 510, 555, 620, 683]   # nm
ED = [f"spectir_{w}nm" for w in BANDS]
P = "sea_water_pressure_profiler_depth_enabled"
e = ERDDAP(server="https://erddap.dataexplorer.oceanobservatories.org/erddap", protocol="tabledap", response="csv")
e.dataset_id = DATASET
e.variables = ["time", P, *ED, *(f"{v}_qc_agg" for v in ED)]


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


# 1. The seven channels and pressure a month at a time (about a row a minute); a month with no data is skipped.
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
    raise SystemExit(f"no spectral irradiance in {DATASET} between {START} and {END}")
df = pd.concat(parts).drop_duplicates("time").sort_values("time").reset_index(drop=True)
raw = df[ED].abs()   # the dark readings (night, depth) are within ±0.02 and QARTOD fails those below zero
for v in ED:
    df.loc[df[f"{v}_qc_agg"].isin(DROP), v] = np.nan
df = df.dropna(subset=[P])
df["time"] = df["time"].dt.tz_localize(None)

# 2. Profiles: each run of samples shallower than the platform (~190 m) less 20 m, spanning at least 100 m, timed at
#    its top; the sun's height then picks the profiles near noon.
platform = df[P].quantile(0.95)
away = df[P] < platform - 20
df["profile"] = (away != away.shift()).cumsum().where(away)
groups = {pid: g for pid, g in df.dropna(subset=["profile"]).groupby("profile") if g[P].max() - g[P].min() >= 100}
if not groups:
    raise SystemExit("the profiler made no profile in this span (parked at its platform?)")
tops = pd.Series({pid: g.loc[g[P].idxmin(), "time"] for pid, g in groups.items()})
sun = pd.Series(sun_height(pd.DatetimeIndex(tops), LAT, LON), index=tops.index)
print(f"{len(groups)} profiles, {int((sun >= SUN_MIN).sum())} with the sun {SUN_MIN}° or more above the horizon")
night = raw.loc[pd.concat([groups[pid] for pid in sun.index[sun < -6]] or [df]).index]
floor = {v: DARK_FACTOR * max(night[v].quantile(0.99), 1e-3) for v in ED}   # each channel's noise floor
print("noise floors (µW cm⁻² nm⁻¹):", ", ".join(f"{w} nm {floor[v]:.3f}" for w, v in zip(BANDS, ED)))

# 3. Each noon profile in 1 m bins (the median: waves and clouds flicker the light); at each wavelength, Kd from a
#    straight-line fit of ln(Ed) to depth over FIT_M m below the top, using bins above the channel's noise floor; and
#    the depth where Ed falls to 1% of its value at the top. Red light (620, 683 nm) is mostly gone above the
#    profile's top (7-10 m), and what the 683 nm channel sees below is chlorophyll fluorescence: see the pitfalls.
rows, binned = [], {}
for pid in sun.index[sun >= SUN_MIN]:
    g = groups[pid]
    prof = g.groupby(g[P].round())[ED].median()
    top = prof.index.min()
    if top > 20:
        continue
    row = {"time": tops[pid], "sun_deg": sun[pid], "top_m": top}
    for w, v in zip(BANDS, ED):
        layer = prof[v].loc[:top + FIT_M]
        layer = layer[layer > floor[v]]
        row[f"Kd{w}_per_m"] = -np.polyfit(layer.index, np.log(layer.to_numpy()), 1)[0] if len(layer) >= 4 else np.nan
        at_top = prof[v].loc[:top + 2].max()   # 1% of it must be above the noise to be seen
        dim = prof[v][(prof.index > top) & (prof[v] < 0.01 * at_top)]
        row[f"z1pct_{w}_m"] = dim.index[0] if len(dim) and 0.01 * at_top > floor[v] else np.nan
    rows.append(row)
    binned[tops[pid]] = prof
res = pd.DataFrame(rows).set_index("time")
if res.empty:
    raise SystemExit(f"no profile reached within 20 m of the surface with the sun above {SUN_MIN}°")
kd = res[[f"Kd{w}_per_m" for w in BANDS]]
print(f"{len(res)} noon profiles; median Kd (1/m):", ", ".join(f"{w} nm {kd[f'Kd{w}_per_m'].median():.3f}" for w in BANDS))
print("deepest 1% light:", ", ".join(f"{w} nm {res[f'z1pct_{w}_m'].median():.0f} m" for w in BANDS))
show = min(binned, key=lambda t: abs(t - pd.Timestamp(SHOW)))

name = f"{DATASET}_{START[:10]}_{END[:10]}"
res.to_csv(name + "_kd.csv", float_format="%.4f")
binned[show].to_csv(name + f"_profile_{show:%Y%m%dT%H%M}.csv", float_format="%.5f", index_label="depth_m")

# 4. Plot: the shown profile, Ed against depth at each wavelength; Kd's spectrum (median and the middle half of the
#    profiles); Kd(490), the usual water-clarity index, and Kd(443) over the span.
colors = plt.cm.turbo(np.linspace(0.05, 0.95, len(BANDS)))
fig = plt.figure(figsize=(12, 7))
a = fig.add_subplot(1, 3, 1)
for w, v, c in zip(BANDS, ED, colors):
    x = binned[show][v]
    a.semilogx(x[x > floor[v]], x[x > floor[v]].index, color=c, label=f"{w} nm")
a.invert_yaxis()
a.set_xlabel("Ed (µW cm⁻² nm⁻¹)")
a.set_ylabel("depth (m)")
a.set_title(f"{show:%Y-%m-%d %H:%M} UTC", fontsize=10)
a.legend(fontsize=7)
b = fig.add_subplot(2, 3, (2, 3))
q = kd.quantile([0.25, 0.5, 0.75])
b.fill_between(BANDS, q.loc[0.25], q.loc[0.75], color="0.85", label="middle half of the profiles")
b.plot(BANDS, q.loc[0.5], "ko-", label="median")
b.set_yscale("log")
b.set_xlabel("wavelength (nm)")
b.set_ylabel("Kd (1/m)")
b.legend(fontsize=8)
b.set_title(f"{DATASET}: noon profiles (sun ≥ {SUN_MIN}°), {START[:10]} to {END[:10]}", fontsize=10)
c = fig.add_subplot(2, 3, (5, 6))
daily = kd.resample("1D").median()
c.plot(daily.index, daily["Kd490_per_m"], color=colors[2], label="Kd(490)")
c.plot(daily.index, daily["Kd443_per_m"], color=colors[1], label="Kd(443)")
c.set_ylabel("Kd, daily median (1/m)")
c.legend(fontsize=8)
plt.setp(c.get_xticklabels(), rotation=30, ha="right")
fig.tight_layout()
fig.savefig(name + ".png", dpi=150)
