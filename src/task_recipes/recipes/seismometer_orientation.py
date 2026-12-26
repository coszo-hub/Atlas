# pip install obspy matplotlib pandas numpy scipy
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from scipy.signal import hilbert
from obspy import Stream, UTCDateTime
from obspy.clients.fdsn import Client
from obspy.clients.fdsn.header import FDSNNoDataException
from obspy.geodetics import gps2dist_azimuth

NETWORK = "OO"
STATIONS = "AXCC1,AXEC1,HYS11"         # the stations whose horizontal components to check
START, END = "2025-11-01", "2026-11-01"  # UTC: the span the earthquakes are taken from (a year has over 30 of M6.5)
MIN_MAGNITUDE = 6.5      # ComCat's minimum magnitude
MAX_EVENTS = 30          # the largest this many, 20 to 140 degrees from the stations
BAND = (0.02, 0.05)      # Hz: the Rayleigh wave's band (20-50 s: between the microseisms, 5-10 s, and the
                         # seafloor's infragravity noise, longer than about 50 s)
MIN_SNR = 3.0            # the Rayleigh wave's amplitude over the noise's in the 10 minutes before the earthquake
MIN_CC = 0.9             # the radial's correlation with the vertical shifted a quarter cycle, to use a measurement

client = Client("https://service.earthscope.org", timeout=300)

# 1. The earthquakes from ComCat: the largest MAX_EVENTS of MIN_MAGNITUDE or more, 20-140 degrees from the RCA
#    (closer, the wave is not yet a clean Rayleigh wave; farther, it is weak and arrives with its overtones).
cat = Client("USGS").get_events(starttime=UTCDateTime(START), endtime=UTCDateTime(END), minmagnitude=MIN_MAGNITUDE,
                                latitude=45.0, longitude=-127.5, minradius=20, maxradius=140, orderby="magnitude",
                                limit=MAX_EVENTS)
events = [{"time": o.time, "lat": o.latitude, "lon": o.longitude, "mag": e.preferred_magnitude().mag if e.preferred_magnitude() else None}
          for e in cat for o in [e.preferred_origin() or e.origins[0]]]
print(f"{len(events)} earthquakes of M{MIN_MAGNITUDE} or more")
if not events:
    raise SystemExit("no earthquakes: widen START to END, or lower MIN_MAGNITUDE")

# 2. The stations, with each channel's azimuth in the metadata and its sensitivity (the two horizontals' gains differ).
inv = client.get_stations(network=NETWORK, station=STATIONS, channel="?H?", level="response",
                          starttime=UTCDateTime(START), endtime=UTCDateTime(END))


def components(sta, t):
    """At time t, the station's slowest seismometer channels of 1 Hz or more (LH): vertical, first and second horizontal."""
    live = [c for c in sta.select(time=t) if c.code[2] in "ZNE12" and c.sample_rate >= 1]
    if not live:
        return None
    rate = min(c.sample_rate for c in live)
    chans = {c.code[2]: c for c in live if c.sample_rate == rate}
    one, two = chans.get("N") or chans.get("1"), chans.get("E") or chans.get("2")
    return (chans["Z"], one, two) if one and two and "Z" in chans else None


# 3. Each earthquake at each station, in bulk requests of five: from 10 minutes before the origin (the noise) to
#    the Rayleigh wave's passing (its arrival at 4.2 km/s to its end at 3.0 km/s).
rows = []
for net in inv:
    for sta in net:
        jobs = []
        for ev in events:
            comp = components(sta, ev["time"])
            if comp:
                dist_m, _, baz = gps2dist_azimuth(ev["lat"], ev["lon"], sta.latitude, sta.longitude)
                jobs.append((ev, comp, baz, dist_m / 1000, ev["time"] + dist_m / 4200, ev["time"] + dist_m / 3000))
        if not jobs:
            continue
        st_all = Stream()
        for k in range(0, len(jobs), 5):   # five earthquakes a request: EarthScope gives up on one that takes over a minute
            try:
                st_all += client.get_waveforms_bulk([(NETWORK, sta.code, "*", c[0].code[:2] + "?", ev["time"] - 900, t2 + 300)
                                                     for ev, c, _, _, _, t2 in jobs[k:k + 5]])
            except FDSNNoDataException:
                pass
            except Exception as error:
                print(f"{sta.code}: a request failed ({type(error).__name__}), not necessarily no data: run it again")
        if not st_all:
            continue
        for ev, (z, one, two), baz, dist_km, t1, t2 in jobs:
            st = st_all.slice(ev["time"] - 900, t2 + 300).copy()
            try:
                st.merge(method=1, fill_value=0)
                st.remove_sensitivity(inv)
                st.detrend("demean").taper(0.05).filter("bandpass", freqmin=BAND[0], freqmax=BAND[1], corners=4, zerophase=True)
                zt, h1, h2 = (st.select(channel=c.code)[0] for c in (z, one, two))
            except Exception:   # a channel missing in this window
                continue
            # 4. The Rayleigh wave is retrograde: its radial motion (away from the earthquake) is the vertical's
            #    Hilbert transform with its sign changed. The angle phi, from the first horizontal clockwise toward
            #    the second, whose rotated horizontal matches it best is the radial's direction in the sensor's frame;
            #    the first horizontal then points at (back-azimuth + 180 - phi).
            z_full = -np.imag(hilbert(zt.data.astype(float)))
            w = lambda tr, a, b: tr.slice(a, b).data.astype(float)
            n = min(len(w(zt, t1, t2)), len(w(h1, t1, t2)), len(w(h2, t1, t2)))
            if n < 60:
                continue
            target = zt.copy()
            target.data = z_full
            target, x1, x2 = (w(tr, t1, t2)[:n] for tr in (target, h1, h2))
            angles = np.radians(np.arange(360))
            radial = np.cos(angles)[:, None] * x1 + np.sin(angles)[:, None] * x2
            cc = radial @ target / (np.linalg.norm(radial, axis=1) * np.linalg.norm(target))
            phi = np.degrees(angles[np.argmax(cc)])
            rms = lambda a, b: np.sqrt(np.mean(np.concatenate([w(tr, a, b) for tr in (zt, h1, h2)]) ** 2))
            snr = rms(t1, t2) / rms(ev["time"] - 600, ev["time"])
            rows.append({"station": sta.code, "event": str(ev["time"])[:19], "magnitude": ev["mag"],
                         "distance_km": round(dist_km), "back_azimuth": round(baz, 1), "channels": f"{one.code},{two.code}",
                         "metadata_azimuth_1": one.azimuth, "metadata_azimuth_2": two.azimuth, "snr": round(float(snr), 1),
                         "cc": round(float(cc.max()), 3), "azimuth_1": round(float((baz + 180 - phi) % 360), 1)})
df = pd.DataFrame(rows)
if df.empty:
    raise SystemExit("no measurements: no data at these stations for these earthquakes")
df["used"] = (df["snr"] >= MIN_SNR) & (df["cc"] >= MIN_CC)

# 5. Each station's first horizontal's azimuth: the circular mean of the measurements used, their spread (circular
#    standard deviation), and how far the metadata's azimuth is from it. From November 2025 to November 2026 the
#    CMG-1T broadbands (AXBA1, AXCC1, HYSB1) measured within 3 degrees of their metadata (16-22 earthquakes each), and
#    every CMG-6TF (AXEC1, AXEC3, AXID1, HYS11, HYS12) about 180 degrees from it (146-177).
summary = []
for code, g in df[df["used"]].groupby("station"):
    a = np.radians(g["azimuth_1"])
    s, c = np.sin(a).mean(), np.cos(a).mean()
    mean, spread = np.degrees(np.arctan2(s, c)) % 360, np.degrees(np.sqrt(-2 * np.log(min(np.hypot(s, c), 1.0))))
    meta = g["metadata_azimuth_1"].iloc[-1]
    summary.append({"station": code, "channels": g["channels"].iloc[-1], "measurements": len(g), "azimuth_1": round(mean, 1),
                    "spread_deg": round(spread, 1), "metadata_azimuth_1": meta, "metadata_azimuth_2": g["metadata_azimuth_2"].iloc[-1],
                    "metadata_minus_measured": round((meta - mean + 180) % 360 - 180, 1),
                    # the same less 180 degrees: what the metadata is off by if the polarity is reversed (the vertical
                    # or both horizontals), which this method cannot tell from a sensor turned round
                    "if_polarity_reversed": round((meta - mean) % 360 - 180, 1)})
summary = pd.DataFrame(summary)
for r in summary.itertuples():
    if abs(r.metadata_minus_measured) > 135:
        print(f"{r.station}: {r.metadata_minus_measured:+.0f} deg from the metadata, about 180: a reversed polarity gives this "
              f"too (then the metadata is off by {r.if_polarity_reversed:+.0f} deg)")
print(df.to_string(index=False))
print(summary.to_string(index=False) if len(summary) else "no measurement passed MIN_SNR and MIN_CC")

name = f"{NETWORK}_{STATIONS.replace(',', '-')}_orientation_{START}_{END}"
df.to_csv(name + "_measurements.csv", index=False)
summary.to_csv(name + ".csv", index=False)

# 6. Plot: each station's measurements less the metadata's azimuth, against the earthquake's back-azimuth (a right
#    orientation is a flat line at 0, whatever the back-azimuth), with the measured mean.
codes = sorted(df["station"].unique())
fig, axes = plt.subplots(1, len(codes), figsize=(4 * len(codes), 4.3), squeeze=False)
for a, code in zip(axes[0], codes):
    g = df[df["station"] == code]
    meta = g["metadata_azimuth_1"].iloc[-1]
    off = (g["azimuth_1"] - meta + 180) % 360 - 180
    a.scatter(g["back_azimuth"], off, c=np.where(g["used"], "k", "lightgrey"), s=14, label="measured (grey: not used)")
    a.axhline(0, color="tab:red", lw=1.2, label=f"metadata: {g['channels'].iloc[-1].split(',')[0]} at {meta:g}")
    row = summary[summary["station"] == code]
    if len(row):
        a.axhline(-row["metadata_minus_measured"].iloc[0], color="tab:blue", lw=1.2, ls="--",
                  label=f"measured {row['azimuth_1'].iloc[0]:.0f} ± {row['spread_deg'].iloc[0]:.0f} "
                        f"({row['measurements'].iloc[0]} earthquakes)")
    a.set(xlim=(0, 360), ylim=(-180, 180), xticks=range(0, 361, 90), yticks=range(-180, 181, 60),
          xlabel="earthquake back-azimuth (deg)", ylabel="measured less metadata azimuth (deg)", title=code)
    a.legend(fontsize=7, loc="lower right")
fig.suptitle(f"Horizontal orientation from Rayleigh waves of M{MIN_MAGNITUDE}+ earthquakes, {BAND[0]:g}-{BAND[1]:g} Hz, {START} to {END}")
fig.tight_layout()
fig.savefig(name + ".png", dpi=130)
