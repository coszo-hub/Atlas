# pip install obspy pandas numpy scipy matplotlib
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from scipy.signal import hilbert
from obspy import UTCDateTime
from obspy.clients.fdsn import Client
from obspy.geodetics import gps2dist_azimuth, kilometers2degrees
from obspy.taup import TauPyModel

# The earthquake: ComCat's largest in QUERY (and REGION), or your own (a dict of time, latitude, longitude, depth_km,
# magnitude).
EVENT = None
QUERY = dict(starttime="2026-09-28T04:00:00", endtime="2026-09-28T05:00:00", minmagnitude=4.5)
REGION = (45.95, -130.0, 10.0)   # (latitude, longitude, radius in degrees) to search; None: anywhere
NETWORK = "OO"
STATIONS = "AXBA1,AXCC1,AXEC2,HYS14,HYSB1"   # the stations
CHANNEL = "HDH"          # "HDH": the low-frequency hydrophone (200 Hz, pressure); or "?HZ" for the seismometer's vertical
                         # (its fastest: HHZ or EHZ, 200 Hz)
FREQMIN, FREQMAX = 3.0, 20.0   # Hz: the T phase's band
T_SPEED = 1.485          # km/s: the speed of sound in the SOFAR channel off Oregon (about 1.48-1.49)
SMOOTH = 2.0             # seconds: the envelope's running mean

client = Client("https://service.earthscope.org", timeout=300)
model = TauPyModel("iasp91")

# 1. The earthquake.
if EVENT is None:
    where = dict(zip(("latitude", "longitude", "maxradius"), REGION)) if REGION else {}
    cat = Client("USGS").get_events(**{k: UTCDateTime(v) if "time" in k else v for k, v in QUERY.items()}, **where,
                                    orderby="magnitude", limit=1)
    e = cat[0]
    o = e.preferred_origin() or e.origins[0]
    EVENT = {"time": str(o.time), "latitude": o.latitude, "longitude": o.longitude, "depth_km": (o.depth or 0) / 1000,
             "magnitude": e.preferred_magnitude().mag if e.preferred_magnitude() else None,
             "name": e.event_descriptions[0].text if e.event_descriptions else ""}
origin = UTCDateTime(EVENT["time"])
print(f"M{EVENT['magnitude']} {EVENT.get('name', '')} {origin} at {EVENT['latitude']:.2f}, {EVENT['longitude']:.2f}, "
      f"{EVENT['depth_km']:.0f} km")

# 2. Each station: its distance, and the predicted P and S (iasp91, from the earthquake's depth) and T (the distance
#    along the great circle at T_SPEED: the T phase is sound, turned into the ocean at the seafloor near the
#    earthquake, that travels in the SOFAR channel and turns back into the seafloor near the station).
inv = client.get_stations(network=NETWORK, station=STATIONS, channel=CHANNEL, starttime=origin, endtime=origin + 3600, level="response")
rows, traces = [], {}
for sta in inv[0]:
    dist_m, az, baz = gps2dist_azimuth(EVENT["latitude"], EVENT["longitude"], sta.latitude, sta.longitude)
    deg = kilometers2degrees(dist_m / 1000)
    arr = model.get_travel_times(source_depth_in_km=max(EVENT["depth_km"], 0), distance_in_degree=deg,
                                 phase_list=["P", "p", "Pn", "S", "s", "Sn"])
    p = min((a.time for a in arr if a.name.upper().startswith("P")), default=np.nan)
    s = min((a.time for a in arr if a.name.upper().startswith("S")), default=np.nan)
    t = dist_m / 1000 / T_SPEED
    # 3. The record from a minute before P to two minutes after the predicted T, the sensitivity removed (pascals, or
    #    m/s for a seismometer), filtered to the band, and its envelope (the analytic signal's magnitude, smoothed).
    chan = max(sta.select(time=origin), key=lambda c: c.sample_rate).code   # a wildcard (?HZ): the fastest channel then
    try:
        st = client.get_waveforms(NETWORK, sta.code, "*", chan, origin + p - 60, origin + t + 120)
    except Exception as error:   # FDSNNoDataException: no data then
        print(f"{sta.code}: no data ({type(error).__name__})")
        continue
    for tr in st:   # records can give the rate a few ppm off (200.00006 Hz), which stops merging
        tr.stats.sampling_rate = round(tr.stats.sampling_rate, 3)
    st.merge(method=1, fill_value=0)
    st.remove_sensitivity(inv)
    st.detrend("demean").taper(max_percentage=None, max_length=10)
    st.filter("bandpass", freqmin=FREQMIN, freqmax=min(FREQMAX, 0.45 * st[0].stats.sampling_rate), corners=4, zerophase=True)
    tr = st[0]
    k = max(int(SMOOTH * tr.stats.sampling_rate), 1)
    env = np.convolve(np.abs(hilbert(tr.data)), np.ones(k) / k, mode="same")
    secs = tr.times() + (tr.stats.starttime - origin)   # seconds after the origin
    # 4. The observed T: the envelope's peak after the S wave has passed (from halfway between S and T), and the speed
    #    that peak gives; the noise is the envelope's median in the minute before P.
    after = secs >= (s + t) / 2 if np.isfinite(s) else secs >= 0.8 * t
    i = np.flatnonzero(after)[np.argmax(env[after])]
    below = np.flatnonzero(after[:i] & (env[:i] < 0.2 * env[i]))   # back from the peak to where it was under a fifth of it
    onset = below[-1] + 1 if len(below) else np.flatnonzero(after)[0]   # (a glitch before the T phase is not its onset)
    noise = np.median(env[secs < p])
    rows.append({"station": sta.code, "channel": tr.stats.channel, "distance_km": round(dist_m / 1000, 1),
                 "back_azimuth": round(baz, 1), "p_predicted_s": round(p, 1), "s_predicted_s": round(s, 1),
                 "t_predicted_s": round(t, 1), "t_onset_s": round(float(secs[onset]), 1), "t_peak_s": round(float(secs[i]), 1),
                 "t_peak_minus_predicted_s": round(float(secs[i] - t), 1), "apparent_speed_km_s": round(dist_m / 1000 / secs[i], 3),
                 "t_peak_envelope": float(env[i]), "t_peak_over_noise": round(float(env[i] / noise), 1),
                 "p_peak_over_noise": round(float(env[(secs >= p - 2) & (secs < p + 10)].max() / noise), 1)})
    traces[sta.code] = (secs, tr.data, env)
df = pd.DataFrame(rows).sort_values("distance_km")
if df.empty:
    raise SystemExit(f"no {CHANNEL} data at {STATIONS} for this earthquake")
print(df.to_string(index=False))

name = f"{NETWORK}_{CHANNEL.replace('?', 'x')}_tphase_{origin.strftime('%Y%m%dT%H%M%S')}"
df.to_csv(name + ".csv", index=False, float_format="%.4g")

# 5. Plot: each station's filtered record and envelope by distance, against seconds after the origin, with the
#    predicted P, S and T and the T peak.
unit = "Pa" if CHANNEL[1] == "D" else "m/s"
fig, axes = plt.subplots(len(df), 1, figsize=(12, 1.9 * len(df) + 1), sharex=True, squeeze=False)
for a, r in zip(axes[:, 0], df.itertuples()):
    secs, data, env = traces[r.station]
    a.plot(secs, data, color="0.6", lw=0.3)
    a.plot(secs, env, "k", lw=1)
    for x, c, lab in ((r.p_predicted_s, "tab:blue", "P"), (r.s_predicted_s, "tab:green", "S"), (r.t_predicted_s, "tab:red", "T predicted")):
        a.axvline(x, color=c, lw=1, ls="--", label=lab)
    a.axvline(r.t_onset_s, color="tab:orange", lw=1.2, label="T onset")
    a.axvline(r.t_peak_s, color="tab:red", lw=1.5, label=f"T peak ({r.apparent_speed_km_s:.3f} km/s)")
    a.set_ylabel(f"{r.station}\n{r.distance_km:.0f} km\n{unit}", fontsize=8)
    lim = np.percentile(np.abs(data), 99.9)
    a.set_ylim(-lim, lim)
    a.legend(fontsize=7, loc="upper left", ncol=5)
axes[-1, 0].set_xlabel("seconds after the origin")
axes[0, 0].set_title(f"M{EVENT['magnitude']} {origin.strftime('%Y-%m-%d %H:%M:%S')} ({EVENT['latitude']:.2f}, {EVENT['longitude']:.2f}): "
                     f"{CHANNEL} {FREQMIN:g}-{FREQMAX:g} Hz")
fig.tight_layout()
fig.savefig(name + ".png", dpi=130)
