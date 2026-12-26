# pip install requests xarray netCDF4 pandas numpy scipy matplotlib
import re
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import requests
import xarray as xr
from scipy import signal

DATASET = "RS01SBPS-PC01A-05-ADCPTD102-streamed-adcp_velocity_beam"   # an ADCP's Gold Copy stream (its download recipe names it): Slope Base 200 m platform, looking up
LAT = 44.53                                   # the site's latitude: the inertial frequency is 2 Ω sin(LAT) (17.1 h at 44.53°N)
START, END = "2025-10-01T00:00:00", "2025-12-01T00:00:00"   # the span, UTC: a month or more (several segments)
SEGMENT_DAYS = 8                              # days per Welch segment (frequency resolution 1/SEGMENT_DAYS cycles per day)
DEPTHS = (40, 180)                            # m: the bins whose spectra are averaged
BAND = (0.8, 1.2)                             # the near-inertial band, as multiples of the inertial frequency
ERROR_MAX = 0.1                               # m/s: a sample whose error velocity is larger is left out
MIN_GOOD = 0.5                                # an hour's bin needs this share of its samples left, else it is blank
MAX_GAP = 3                                   # hours: shorter gaps are filled by interpolation; a bin with longer ones is left out

T = "https://thredds.dataexplorer.oceanobservatories.org/thredds"
stamp = lambda t: t.replace("-", "").replace(":", "")[:15]
F = 2 * 7.2921e-5 * np.sin(np.radians(LAT)) * 86400 / (2 * np.pi)   # inertial frequency, cycles per day
print(f"inertial frequency at {LAT}°: {F:.3f} cycles/day (period {24 / F:.1f} h)")

# 1. Hourly means of east and north velocity for each bin (as adcp_currents: the ADCP's own files through OPeNDAP,
#    samples with a large error velocity left out, an hour's bin blank if too few samples are left).
xml = requests.get(f"{T}/catalog/ooigoldcopy/public/{DATASET}/catalog.xml", timeout=120).text
paths = [p for p in re.findall(r'urlPath="([^"]+\.nc)"', xml)
         if f"_{DATASET}_" in p and (s := re.search(r"_(\d{8}T\d{6})[.\d]*-(\d{8}T\d{6})[.\d]*\.nc$", p))
         and s.group(2) >= stamp(START) and s.group(1) <= stamp(END)]
U, V = "eastward_seawater_velocity", "northward_seawater_velocity"
parts, depths = [], []
for path in sorted(paths):
    ds = xr.open_dataset(f"{T}/dodsC/{path}").swap_dims({"obs": "time"})
    ds = ds[[U, V, "error_seawater_velocity", "bin_depths"]].sel(time=slice(START, END)).load()
    if not ds.sizes["time"]:
        continue
    bad = np.abs(ds["error_seawater_velocity"]) > ERROR_MAX
    hourly = ds[[U, V]].where(~bad).resample(time="1h").mean()
    good = ds[U].where(~bad).notnull().resample(time="1h").mean()
    parts.append(hourly.where(good >= MIN_GOOD))
    depths.append(ds["bin_depths"].median("time").values)
if not parts:
    raise SystemExit(f"no {DATASET} data between {START} and {END}")
data = xr.concat(parts, dim="time").sortby("time").groupby("time").mean()
depth = np.nanmedian(np.array(depths), axis=0)
hours = pd.date_range(str(data["time"].values[0]), str(data["time"].values[-1]), freq="1h")
u = data[U].to_pandas().reindex(hours).interpolate(limit=MAX_GAP, limit_area="inside")
v = data[V].to_pandas().reindex(hours).interpolate(limit=MAX_GAP, limit_area="inside")

# 2. The bins to use: within DEPTHS. Welch needs unbroken data, so each bin's spectrum is the mean of its SEGMENT_DAYS
#    segments (overlapping by half) that have no gap left after filling; a day without files breaks only the segments
#    across it.
nper = int(SEGMENT_DAYS * 24)
if len(hours) < 2 * nper:
    raise SystemExit(f"{len(hours) / 24:.0f} days is less than two {SEGMENT_DAYS}-day segments: lengthen the span or shorten SEGMENT_DAYS")

# 3. Rotary spectra: Welch on w = u + iv (two-sided). Positive frequencies turn counter-clockwise, negative clockwise;
#    in the northern hemisphere inertial motion turns clockwise, so its peak is on the clockwise side at F.
spec, used, segments = [], [], 0
for b in u.columns:
    if not DEPTHS[0] <= depth[b] <= DEPTHS[1]:
        continue
    w = (u[b] + 1j * v[b]).to_numpy()
    parts = [w[i:i + nper] for i in range(0, len(w) - nper + 1, nper // 2) if not np.isnan(w[i:i + nper]).any()]
    if not parts:
        continue
    for x in parts:
        f, p = signal.welch(x, fs=24, nperseg=nper, return_onesided=False, detrend="constant")
        spec.append(p)
    used.append(b)
    segments += len(parts)
possible = len(range(0, len(hours) - nper + 1, nper // 2))
print(f"{len(hours)} hours; {len(used)} bins between {DEPTHS[0]} and {DEPTHS[1]} m; {segments} complete {SEGMENT_DAYS}-day "
      f"segments in all (at most {possible} a bin)")
if not spec:
    raise SystemExit(f"no bin between {DEPTHS[0]} and {DEPTHS[1]} m has a {SEGMENT_DAYS}-day stretch without a gap over "
                     f"{MAX_GAP} h: check DEPTHS against the bins' depths ({np.nanmin(depth):.0f}-{np.nanmax(depth):.0f} m), "
                     "shorten SEGMENT_DAYS or choose another span")
f, p = np.fft.fftshift(f), np.fft.fftshift(np.mean(spec, axis=0)) * 1e4   # (cm/s)^2 per cycle/day
fc = f[f > 0]
cw, ccw = p[f < 0][::-1][:len(fc)], p[f > 0]   # -df, -2df ... matched with df, 2df ...
near = (fc >= BAND[0] * F) & (fc <= BAND[1] * F)
peak = fc[near][np.argmax(cw[near])]
print(f"clockwise peak in the near-inertial band at {peak:.3f} cpd ({24 / peak:.1f} h); clockwise/counter-clockwise "
      f"energy in the band: {cw[near].sum() / ccw[near].sum():.1f}")

# 4. Near-inertial currents over time: u and v band-passed to BAND (a Butterworth filter run both ways) and their
#    kinetic energy, 0.5 (u² + v²), for every bin with nearly as many hours as the fullest. Hours missing from the archive
#    are filled with the bin's mean for the filter and left blank after it; near a long gap the energy is less certain.
sos = signal.butter(4, [BAND[0] * F / 12, BAND[1] * F / 12], btype="band", output="sos")   # Nyquist is 12 cycles/day
ke = pd.DataFrame(index=hours)
share = (u[used].notna() & v[used].notna()).mean()
print(f"the bins used have {100 * share.min():.0f}-{100 * share.max():.0f}% of the span's hours")
for b in used:
    ok = u[b].notna() & v[b].notna()
    if share[b] >= 0.9 * share.max():
        uf = signal.sosfiltfilt(sos, u[b].fillna(u[b].mean()).to_numpy())
        vf = signal.sosfiltfilt(sos, v[b].fillna(v[b].mean()).to_numpy())
        ke[depth[b]] = np.where(ok, 0.5 * (uf ** 2 + vf ** 2), np.nan) * 1e4   # (cm/s)^2
ke = ke.reindex(sorted(ke.columns), axis=1)
daily = ke.mean(axis=1).resample("1D").mean()
print("near-inertial kinetic energy, depth mean, weekly (cm²/s²):",
      ", ".join(f"{t:%m-%d} {x:.1f}" for t, x in ke.mean(axis=1).resample("7D").mean().items()))

# 5. Plot: the clockwise and counter-clockwise spectra with the inertial and tidal frequencies; the near-inertial kinetic
#    energy against depth and time, and its depth mean.
fig = plt.figure(figsize=(12, 9))
grid = fig.add_gridspec(2, 2, height_ratios=[1, 1])
a = fig.add_subplot(grid[0, :])
a.loglog(fc, cw, "tab:red", label="clockwise")
a.loglog(fc, ccw, "tab:blue", label="counter-clockwise")
for freq, label in ((F, "f"), (1.0027, "K1"), (1.9323, "M2"), (2 * F, "2f")):
    a.axvline(freq, color="0.5", lw=0.6, ls="--")
    a.text(freq, a.get_ylim()[1], label, ha="center", va="bottom", fontsize=8)
a.axvspan(BAND[0] * F, BAND[1] * F, color="0.9")
a.set_xlabel("frequency (cycles per day)")
a.set_ylabel("(cm/s)² per cpd")
a.legend()
a.set_title(f"{DATASET.split('-streamed')[0]}: rotary spectra, mean of {len(used)} bins {DEPTHS[0]}-{DEPTHS[1]} m, "
            f"{START[:10]} to {END[:10]}", fontsize=10, pad=14)
b = fig.add_subplot(grid[1, 0])
m = b.pcolormesh(ke.index, ke.columns, ke.T.values, shading="nearest", cmap="viridis", vmin=0, vmax=np.nanpercentile(ke.values, 99))
b.invert_yaxis()
b.set_ylabel("depth (m)")
fig.colorbar(m, ax=b, label="near-inertial KE (cm²/s²)")
c = fig.add_subplot(grid[1, 1])
c.plot(daily.index, daily, "k")
c.set_ylabel("depth-mean near-inertial KE (cm²/s²), daily")
for ax in (b, c):
    ax.tick_params(axis="x", labelrotation=30)
fig.tight_layout()
name = f"{DATASET.split('-streamed')[0]}_{START[:10]}_{END[:10]}_rotary"
fig.savefig(name + ".png", dpi=150)
pd.DataFrame({"frequency_cpd": fc, "clockwise": cw, "counterclockwise": ccw}).to_csv(name + "_spectrum.csv", index=False, float_format="%.6g")
ke.rename_axis("time").to_csv(name + "_ke.csv", float_format="%.4f")
