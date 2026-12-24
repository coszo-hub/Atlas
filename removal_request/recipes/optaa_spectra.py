# pip install requests xarray netCDF4 pandas numpy matplotlib erddapy
import re
from time import sleep
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import requests
import xarray as xr

# The RCA's spectrophotometers (OPTAA: WET Labs AC-S, absorption a and beam attenuation c at ~85 wavelengths from 400
# to 740 nm, m⁻¹, 4 spectra a second while it is on), in OOI's Gold Copy (public; the RS03AXPD and RS01SBPD deep
# profilers' AC-S are M2M only):
#   shallow profilers (on for two ~63-minute profiles a day, near local noon and midnight, about 190 m to the surface):
#     RS03AXPS-SF03A-3B-OPTAAD301 Axial Base, RS01SBPS-SF01A-3B-OPTAAD101 Slope Base, CE04OSPS-SF01B-3B-OPTAAD105 Oregon Offshore
#   seafloor (benthic packages; no depth, on for a few minutes every few hours):
#     RS03AXBS-LJ03A-11-OPTAAC303 Axial Base, RS01SLBS-LJ01A-11-OPTAAC103 Slope Base, CE04OSBP-LJ01C-08-OPTAAC104 Oregon
#     Offshore, CE02SHBP-LJ01D-08-OPTAAD106 Oregon Shelf
REFDES = "RS03AXPS-SF03A-3B-OPTAAD301"
START, END = "2025-08-10T00:00:00", "2025-08-24T00:00:00"   # UTC: days to a few weeks (a day of a profiler is 55,000 spectra)
STEP_S = 2                     # one spectrum in every STEP_S seconds is read (the instrument writes 4 a second)
WARMUP_S = 60                  # seconds dropped at each power-on: the lamp and the reading settle
DEPTH_BIN_M = 5                # profilers: spectra are binned this deep
CHL_LINE_HEIGHT = 0.020        # m²/mg: chlorophyll = a(676) line height / this (OOI's and the RCA's QC tools' value)
POC_FACTOR = 381               # mg/m³ per m⁻¹: POC = c(660) × this (Cetinić et al. 2012, as OOI uses)
DEEP_ZERO = True               # profilers: the line height below 150 m (where there is no chlorophyll) is taken as
                               # the instrument's offset and subtracted (0.0097 m⁻¹, 0.49 mg/m³, at Axial Base in Aug 2025)
FLUOROMETER = "ooi-rs03axps-sf03a-3a-flortd301"   # the same profiler's fluorometer on ERDDAP, to compare chlorophyll
                                                  # (Slope Base ooi-rs01sbps-sf01a-3a-flortd101, Oregon Offshore
                                                  # ooi-ce04osps-sf01b-3a-flortd104); None to skip
THREDDS = "https://thredds.dataexplorer.oceanobservatories.org/thredds"

# 1. The Gold Copy files that overlap the span (the Axial Base seafloor folder also holds its CTD's files: only the
#    OPTAA's are read), over OPeNDAP: the times first, then one spectrum in STEP_S seconds of the span's samples.
folder = f"ooigoldcopy/public/{REFDES}-streamed-optaa_sample"
stamp = lambda t: t.replace("-", "").replace(":", "")[:15]
listing = requests.get(f"{THREDDS}/catalog/{folder}/catalog.xml", timeout=120).text
paths = sorted(p for p in re.findall(r'urlPath="([^"]+\.nc)"', listing)
               if "OPTAA" in p.rsplit("/", 1)[1] and (s := re.search(r"_(\d{8}T\d{6})[.\d]*-(\d{8}T\d{6})[.\d]*\.nc$", p))
               and s.group(2) >= stamp(START) and s.group(1) <= stamp(END))
step = max(1, int(STEP_S * 4))
parts = []

def read(path):
    """The file's spectra in the span, one in `step`; THREDDS now and then answers a file with a server error (500)."""
    for attempt in range(3):
        try:
            ds = xr.open_dataset(f"{THREDDS}/dodsC/{path}")
            t = pd.to_datetime(ds["time"].values)
            inside = np.where((t >= pd.Timestamp(START)) & (t < pd.Timestamp(END)))[0]
            if not len(inside):
                return ds, None
            names = ["optical_absorption", "beam_attenuation"] + [v for v in ("int_ctd_pressure",) if v in ds.variables]
            return ds, ds[names].isel(obs=slice(inside[0], inside[-1] + 1, step)).load()
        except OSError as error:
            last = error
            sleep(10)
    print(f"{path.rsplit('/', 1)[1]}: skipped, THREDDS failed three times ({last})")
    return None, None


for path in paths:
    ds, part = read(path)
    if part is None:
        continue
    wl_a, wl_c = ds["wavelength_a"].values, ds["wavelength_c"].values
    parts.append(part.assign_coords(wavelength=wl_a if wl_a.ndim == 1 else wl_a[0]))
    print(f"{path.rsplit('/', 1)[1][:24]}…: {part.sizes['obs']} spectra")
if not parts:
    raise SystemExit(f"no {REFDES} spectra in the Gold Copy between {START} and {END}")
data = xr.concat(parts, dim="obs")
wl = data["wavelength"].values
wlc = wl_c if wl_c.ndim == 1 else wl_c[0]
time = pd.to_datetime(data["time"].values)
a = data["optical_absorption"].values
c = data["beam_attenuation"].values
# The wavelength arrays are padded to 90 with empty (NaN) channels (an AC-S has 80-86): those columns are dropped.
cols_a, cols_c = np.isfinite(a).mean(axis=0) > 0.5, np.isfinite(c).mean(axis=0) > 0.5
a, wl, c, wlc = a[:, cols_a], wl[cols_a], c[:, cols_c], wlc[cols_c]
depth = data["int_ctd_pressure"].values if "int_ctd_pressure" in data else np.full(len(time), np.nan)   # dbar ≈ m
profiler = np.isfinite(depth).any() and np.nanmax(depth) - np.nanmin(depth) > 50

# 2. Power-on bursts (a gap of a minute or more starts a new one), each losing its first WARMUP_S seconds; spectra
#    with any missing value are dropped.
burst = np.r_[0, np.cumsum(np.diff(time).astype("timedelta64[s]").astype(int) > 60)]
since_on = pd.Series(time).groupby(burst).transform(lambda x: (x - x.iloc[0]).dt.total_seconds()).to_numpy()
keep = (since_on >= WARMUP_S) & np.isfinite(a).all(axis=1) & np.isfinite(c).all(axis=1)
time, a, c, depth, burst = time[keep], a[keep], c[keep], depth[keep], burst[keep]
# 3. Scattering: OOI's absorption is corrected for temperature and salinity, but not always for scattering (a(715)
#    was -0.021 m⁻¹ at Axial Base's profiler in August 2025, exactly 0 at Slope Base's in August 2026): each spectrum
#    has its a(715) subtracted (the baseline method, Zaneveld et al. 1994), which does nothing where OOI did it.
a715 = a[:, np.abs(wl - 715).argmin()].copy()
a = a - a715[:, None]
print(f"{keep.sum()} spectra kept of {len(keep)} in {len(np.unique(burst))} bursts; a(715) before the scattering "
      f"correction: median {np.median(a715):.4f} /m")

# 4. From each spectrum: chlorophyll from the 676 nm line height above a line from 650 to 715 nm (Roesler and Barnard
#    2013), POC from c(660), a(440), and the CDOM ratio a(412)/a(440). On a profiler, the deep water's line height
#    is the instrument's offset (DEEP_ZERO).
i = lambda w, x=wl: int(np.abs(x - w).argmin())
a650, a676, a715 = (np.median(a[:, i(w) - 1:i(w) + 2], axis=1) for w in (650, 676, 715))
line = a650 + (a715 - a650) * (676 - 650) / (715 - 650)
products = pd.DataFrame({"time": time, "depth_m": depth, "burst": burst,
                         "chl_line_height_mg_m3": (a676 - line) / CHL_LINE_HEIGHT,
                         "poc_mg_m3": c[:, i(660, wlc)] * POC_FACTOR, "a440_per_m": a[:, i(440)], "c660_per_m": c[:, i(660, wlc)],
                         "cdom_ratio_a412_a440": a[:, i(412)] / a[:, i(440)]})
if not profiler:   # no deep water to zero it against: at 2,600-2,900 m it is the instrument's offset
    print(f"seafloor: the chlorophyll line height is {products['chl_line_height_mg_m3'].median():.2f} mg/m³ (-0.30 at Axial "
          "Base, 2,600 m, in September 2024, where there is none: an offset); it is not plotted")
if DEEP_ZERO and profiler and (products["depth_m"] > 150).sum() > 100:
    offset = products.loc[products["depth_m"] > 150, "chl_line_height_mg_m3"].median()
    products["chl_line_height_mg_m3"] -= offset
    print(f"line height below 150 m: {offset * CHL_LINE_HEIGHT:.4f} /m ({offset:.2f} mg/m³), subtracted from every spectrum")

# 5. A fouling check: growth on the windows raises c and a at every wavelength through a deployment (OOI's AC-S
#    reads c(650) of 0.1-0.2 m⁻¹ in the first weeks and 1-4 m⁻¹ months later). The deepest water seen should hardly
#    change, so c(660) there (below 150 m for a profiler, all of it on the seafloor) is followed day by day.
deep = products[products["depth_m"] > 150] if profiler else products
daily_deep = deep.set_index("time")["c660_per_m"].resample("1D").median().dropna()
if len(daily_deep) > 1:
    growth = daily_deep.iloc[-1] / daily_deep.iloc[0]
    print(f"c(660) in the deep water: {daily_deep.iloc[0]:.3f} /m on {daily_deep.index[0]:%Y-%m-%d}, {daily_deep.iloc[-1]:.3f} /m on "
          f"{daily_deep.index[-1]:%Y-%m-%d} (x{growth:.2f})" + ("; most likely fouling: compare with a span soon after the "
                                                              "deployment began" if growth > 1.5 else ""))
if daily_deep.median() > 0.5:
    print(f"c(660) of {daily_deep.median():.2f} /m in deep water is several times clean ocean water's: the windows are most likely fouled")

# 6. Spectra: profilers by depth bin (all profiles in the span), the seafloor's day by day; medians.
if profiler:
    key = (products["depth_m"] // DEPTH_BIN_M) * DEPTH_BIN_M + DEPTH_BIN_M / 2
else:
    key = products["time"].dt.floor("1D")
groups = pd.Series(np.arange(len(products))).groupby(key.to_numpy())
spec_a = pd.DataFrame({k: np.median(a[g.to_numpy()], axis=0) for k, g in groups}, index=wl).T
spec_c = pd.DataFrame({k: np.median(c[g.to_numpy()], axis=0) for k, g in groups}, index=wlc).T
summary = products.groupby(key.to_numpy())[["chl_line_height_mg_m3", "poc_mg_m3", "a440_per_m", "c660_per_m", "cdom_ratio_a412_a440"]].median()
summary["spectra"] = groups.size()

# 7. The fluorometer's chlorophyll on the same profiles, binned the same way (its night profiles are the fair
#    comparison: daylight quenches fluorescence near the surface).
flu = None
if FLUOROMETER and profiler:
    from erddapy import ERDDAP
    e = ERDDAP(server="https://erddap.dataexplorer.oceanobservatories.org/erddap", protocol="tabledap", response="csv")
    e.dataset_id = FLUOROMETER
    chl, p = "mass_concentration_of_chlorophyll_a_in_sea_water_profiler_depth_enabled", "sea_water_pressure_profiler_depth_enabled"
    e.variables = ["time", p, chl]
    e.constraints = {"time>=": START + "Z", "time<": END + "Z"}
    try:
        f = pd.read_csv(e.get_download_url(), skiprows=[1])
        flu = f.groupby((f[p] // DEPTH_BIN_M) * DEPTH_BIN_M + DEPTH_BIN_M / 2)[chl].median()
        summary["fluorometer_chl_ug_L"] = flu
    except Exception as error:
        print(f"no fluorometer data from {FLUOROMETER} ({type(error).__name__})")

name = f"{REFDES}_{stamp(START)[:8]}_{stamp(END)[:8]}"
products.to_csv(name + "_products.csv", index=False, float_format="%.5f")
summary.to_csv(name + "_summary.csv", float_format="%.5f", index_label="depth_m" if profiler else "day")
spec_a.to_csv(name + "_absorption_spectra.csv", float_format="%.5f", index_label="depth_m" if profiler else "day")
print(summary.round(3).to_string(max_rows=60))

# 8. Plot: a(λ) and c(λ) medians (by depth or by day), chlorophyll (line height, and the fluorometer) and POC, and
#    the deep water's c(660) day by day.
fig, ax = plt.subplots(2, 2, figsize=(12, 8))
colors = plt.cm.viridis(np.linspace(0, 1, len(spec_a)))
for (k, row), col in zip(spec_a.iterrows(), colors):
    ax[0, 0].plot(wl, row, color=col, lw=0.8)
for (k, row), col in zip(spec_c.iterrows(), colors):
    ax[0, 1].plot(wlc, row, color=col, lw=0.8)
sm = plt.cm.ScalarMappable(cmap="viridis", norm=plt.Normalize(0, 1))
label = "depth (m)" if profiler else "day"
for axis, what in ((ax[0, 0], "absorption a (1/m)"), (ax[0, 1], "beam attenuation c (1/m)")):
    axis.set_xlabel("wavelength (nm)")
    axis.set_ylabel(what)
cb = fig.colorbar(sm, ax=ax[0, 1], ticks=[0, 1])
first, last = spec_a.index[0], spec_a.index[-1]
cb.ax.set_yticklabels([f"{first:.0f} m" if profiler else f"{first:%m-%d}", f"{last:.0f} m" if profiler else f"{last:%m-%d}"])
cb.set_label(label)
if profiler:
    ax[1, 0].plot(summary["chl_line_height_mg_m3"], summary.index, "g-", label="AC-S: a(676) line height")
    if flu is not None:
        ax[1, 0].plot(flu.loc[: summary.index.max()], flu.loc[: summary.index.max()].index, "k--", label="fluorometer")
    twin = ax[1, 0].twiny()
    twin.plot(summary["poc_mg_m3"], summary.index, color="tab:brown", lw=0.8)
    twin.set_xlabel("POC from c(660) (mg/m³)", color="tab:brown")
    ax[1, 0].invert_yaxis()
    ax[1, 0].set_ylabel("depth (m)")
    ax[1, 0].set_xlabel("chlorophyll (mg/m³)")
    ax[1, 0].legend(fontsize=8, loc="lower right")
else:   # the seafloor: particles (c, POC) and dissolved matter (a(440)) burst by burst
    bursts = products.groupby("burst").median(numeric_only=True).assign(time=products.groupby("burst")["time"].first())
    ax[1, 0].plot(bursts["time"], bursts["poc_mg_m3"], ".", ms=3, color="tab:brown", label="POC from c(660), each burst")
    ax[1, 0].set_ylabel("POC (mg/m³)", color="tab:brown")
    twin = ax[1, 0].twinx()
    twin.plot(bursts["time"], bursts["a440_per_m"], ".", ms=3, color="tab:blue")
    twin.set_ylabel("a(440) (1/m)", color="tab:blue")
    plt.setp(ax[1, 0].get_xticklabels(), rotation=30, ha="right")
ax[1, 1].plot(daily_deep.index, daily_deep, "o-", color="tab:red")
ax[1, 1].set_ylabel("c(660) in the deep water (1/m)" if profiler else "c(660), daily median (1/m)")
ax[1, 1].set_title("fouling check: rises through a deployment as the windows foul", fontsize=9)
plt.setp(ax[1, 1].get_xticklabels(), rotation=30, ha="right")
fig.suptitle(f"{REFDES}, {START[:10]} to {END[:10]} ({len(products)} spectra, {len(np.unique(products['burst']))} bursts)")
fig.tight_layout()
fig.savefig(name + ".png", dpi=150)
