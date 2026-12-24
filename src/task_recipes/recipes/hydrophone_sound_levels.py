# pip install ooipy==1.3.0 scipy pandas numpy matplotlib
import datetime
import numpy as np
import pandas as pd
import ooipy
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.ticker import FuncFormatter, NullFormatter
from scipy import signal

# The hydrophone: a low-frequency one by its seismic station (200 Hz, from EarthScope: AXBA1, AXCC1, AXEC2, HYS14 or
# HYSB1), or a broadband one by its node (64 kHz, from the OOI raw-data archive: LJ03A Axial Base seafloor, PC03A Axial
# Base 200 m platform, LJ01A Oregon Slope Base seafloor, PC01A Slope Base 200 m platform, LJ01C Oregon Offshore, LJ01D
# Oregon Shelf).
HYDROPHONE = "HYSB1"
START = datetime.datetime(2026, 10, 1)   # the start, UTC
HOURS = 48                               # how long
SAMPLE_MINUTES = None                    # minutes measured each hour; None: all 60 (low-frequency) or the first 1 (broadband:
                                         # a broadband minute is a 38 MB, 5-minute file to download)
FMIN, FMAX = None, None                  # Hz: the decidecade bands kept; None: 5-90 Hz (low-frequency) or 20 Hz-20 kHz (broadband)
L = None                                 # samples per FFT; None: 1024 (0.2 Hz bins at 200 Hz) or 65536 (1 Hz at 64 kHz)
AVERAGE = "1h"                           # the period the levels' medians are given for ("1h" hourly, "1D" daily)
PERCENTILES = [5, 50, 95]                # the levels exceeded 95, 50 and 5% of the minutes are the 5th, 50th and 95th

LF = HYDROPHONE in ("AXBA1", "AXCC1", "AXEC2", "HYS14", "HYSB1")
SAMPLE_MINUTES = SAMPLE_MINUTES or (60 if LF else 1)
FMIN, FMAX = FMIN or (5 if LF else 20), FMAX or (90 if LF else 20000)
L = L or (1024 if LF else 65536)

# 1. The decidecade bands (IEC 61260-1, base 10): centres 10^(n/10) Hz, edges a twentieth of a decade either side.
n = np.arange(np.ceil(10 * np.log10(FMIN)), np.floor(10 * np.log10(FMAX)) + 1)
centres = 10 ** (n / 10)
lows, highs = centres * 10 ** -0.05, centres * 10 ** 0.05


# 2. Each minute's power spectral density: Welch's method with median averaging (the broadband hydrophones' ADCP pings
#    would dominate a mean), corrected by the hydrophone's frequency-dependent sensitivity from its calibration sheet
#    (OOIPy's frequency_calibration): micropascals squared per hertz. A band's level is its PSD summed over its
#    frequencies: dB re 1 uPa^2 (sound pressure level in that band). For the low-frequency hydrophones the calibration
#    is one number, and the same as EarthScope's response (within 0.3 dB at 2-80 Hz at HYSB1, AXCC1 and AXBA1 on
#    1 October 2026). HYSB1 on 1-2 October 2026: 5-90 Hz median 93.3 dB, the 20 Hz band loudest (89.2 dB); LJ01C on
#    1 October 2026 (12 one-minute samples): 20 Hz-20 kHz median 108.3 dB, loudest at 40-80 Hz (about 99 dB, ships).
def minute_levels(data):
    fs = data.stats.sampling_rate
    sense = -data.frequency_calibration(L // 2 + 1)   # dB, one value per frequency of the FFT
    m = int(60 * fs)
    rows = []
    for k in range(len(data.data) // m):
        f, pxx = signal.welch(data.data[k * m:(k + 1) * m], fs=fs, nperseg=L, noverlap=L // 2, average="median")
        pxx = pxx * 10 ** (sense / 10)
        df = f[1] - f[0]
        levels = {}
        for c, lo, hi in zip(centres, lows, highs):
            inside = (f >= lo) & (f < hi)
            if inside.sum() >= 2:   # a band needs two frequency bins or more
                levels[f"{c:.4g}"] = 10 * np.log10(pxx[inside].sum() * df)
        broad = (f >= FMIN) & (f < FMAX)
        levels["broadband"] = 10 * np.log10(pxx[broad].sum() * df)
        rows.append({"time_utc": pd.Timestamp(data.stats.starttime.datetime) + pd.Timedelta(minutes=k), **levels})
    return rows


rows = []
if LF:   # a low-frequency hydrophone: a day a request
    t = START
    while t < START + datetime.timedelta(hours=HOURS):
        t2 = min(t + datetime.timedelta(days=1), START + datetime.timedelta(hours=HOURS))
        data = ooipy.get_acoustic_data_LF(t, t2, HYDROPHONE, merge_traces=True)
        if data is None:
            print(f"{HYDROPHONE}: no data from {t} to {t2}")
        else:
            data.data = np.ma.filled(data.data.astype(float), np.nan)   # gaps: their minutes are dropped below
            rows += minute_levels(data)
            print(f"{HYDROPHONE} {t:%Y-%m-%d %H:%M}: {len(rows)} minutes", flush=True)
        t = t2
else:     # a broadband hydrophone: SAMPLE_MINUTES at the start of each hour
    deployments = pd.read_csv("https://raw.githubusercontent.com/OOI-CabledArray/deployments/main/HYDBBA_deployments.csv")
    for h in range(HOURS):
        t = START + datetime.timedelta(hours=h)
        data = ooipy.get_acoustic_data(t, t + datetime.timedelta(minutes=SAMPLE_MINUTES), HYDROPHONE)
        if data is None:   # the archive has gaps
            print(f"{HYDROPHONE}: no data at {t}")
            continue
        # OOIPy 1.3.0 finds the hydrophone's calibration by its deployment but fails for the current one (its end time
        # is blank): the hydrophone (asset ID) deployed then, from OOI's deployments list.
        on = deployments[deployments["referenceDesignator"].str.contains(f"-{HYDROPHONE}-")
                         & (pd.to_datetime(deployments["startTime"]) <= pd.Timestamp(t))
                         & (pd.to_datetime(deployments["endTime"]).isna() | (pd.to_datetime(deployments["endTime"]) > pd.Timestamp(t)))]
        asset = on["assetID"].iloc[-1]
        data.get_asset_ID = lambda: asset
        rows += minute_levels(data)
        print(f"{HYDROPHONE} {t:%Y-%m-%d %H:%M}: {len(rows)} minutes", flush=True)
if not rows:
    raise SystemExit(f"no data from {HYDROPHONE} from {START} for {HOURS} hours: try another time")
levels = pd.DataFrame(rows).set_index("time_utc").dropna(how="all")
levels = levels[np.isfinite(levels["broadband"])]   # a minute with a gap in it

# 3. The levels' median each AVERAGE, and over the whole span the levels each band exceeds 95, 50 and 5% of the minutes.
bands = [c for c in levels.columns if c != "broadband"]
periodic = levels.resample(AVERAGE).median()
stats = pd.DataFrame({f"L{100 - q}": levels[bands].quantile(q / 100) for q in PERCENTILES})   # L95 is exceeded 95% of the time
stats.index = stats.index.astype(float)
stats.index.name = "band_centre_hz"
print(f"{len(levels)} minutes; broadband {FMIN:g}-{FMAX:g} Hz: median {levels['broadband'].median():.1f} dB re 1 uPa^2, "
      f"5-95% {levels['broadband'].quantile(0.05):.1f} to {levels['broadband'].quantile(0.95):.1f}")
loud = stats["L50"].idxmax()
print(f"loudest band by median: {loud:g} Hz, {stats.loc[loud, 'L50']:.1f} dB re 1 uPa^2")

name = f"{HYDROPHONE}_{START:%Y%m%dT%H%M}_{HOURS}h_sound_levels"
levels.to_csv(name + "_minutes.csv", float_format="%.2f")
periodic.to_csv(name + f"_{AVERAGE}.csv", float_format="%.2f")
stats.to_csv(name + "_percentiles.csv", float_format="%.2f")

# 4. Plot: the broadband level and a few bands over time (each AVERAGE's median), and the decidecade levels' percentiles.
fig, (a, b) = plt.subplots(1, 2, figsize=(13, 4.8), gridspec_kw={"width_ratios": [2, 1]})
a.plot(periodic.index, periodic["broadband"], "k", lw=1.5, label=f"broadband {FMIN:g}-{FMAX:g} Hz")
for c in [bands[i] for i in np.linspace(0, len(bands) - 1, 4).astype(int)]:
    a.plot(periodic.index, periodic[c], lw=1, label=f"{float(c):g} Hz band")
a.set_ylabel("level (dB re 1 uPa$^2$)")
a.set_title(f"{HYDROPHONE}: {AVERAGE} medians of one-minute levels ({SAMPLE_MINUTES} min an hour)")
a.legend(fontsize=7)
fig.autofmt_xdate()
for col, style in zip(stats.columns, ("--", "-", ":")):
    b.semilogx(stats.index, stats[col], "k" + style, label=f"{col} (exceeded {col[1:]}% of minutes)")
b.set_xticks([v for v in (m * 10.0 ** e for e in range(0, 5) for m in (1, 2, 5)) if FMIN <= v <= FMAX * 1.3])
b.xaxis.set_major_formatter(FuncFormatter(lambda v, _: f"{v:g}"))
b.xaxis.set_minor_formatter(NullFormatter())
b.set(xlabel="decidecade band centre (Hz)", ylabel="band level (dB re 1 uPa$^2$)", title=f"{START:%Y-%m-%d %H:%M} for {HOURS} h")
b.legend(fontsize=7)
fig.tight_layout()
fig.savefig(name + ".png", dpi=130)
