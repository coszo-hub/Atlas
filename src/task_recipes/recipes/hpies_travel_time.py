# pip install erddapy pandas numpy utide matplotlib
import warnings
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import utide
from erddapy import ERDDAP

# The RCA's two HPIES (horizontal electric field, pressure and inverted echo sounder) on OOI's ERDDAP, every 10 minutes:
# four round-trip acoustic travel times from the seafloor to the sea surface and back (iesratt_01 to _04, seconds) and
# the seafloor pressure (iespres, dbar):
#   RS01SLBS-LJ01A-05-HPIESA101 Oregon Slope Base, 2,900 m (2014-08-28 to now)
#   RS03AXBS-LJ03A-05-HPIESA301 Axial Base, 2,600 m (2014-08-22 to 2025-05-13)
# The travel time falls when the water column warms (sound travels faster) or the sea surface drops; with the tides
# taken out, what is left follows the thermocline's depth and the ocean's dynamic height (eddies, seasons).
HPIES = "RS01SLBS-LJ01A-05-HPIESA101"
START, END = "2025-01-01", "2025-04-01"     # UTC; END is not included (two months or more lets the tide fit separate
                                            # its main constituents)
SPIKE_MS = 3.0                              # a travel time this far (milliseconds) from its 2-hour median is dropped

warnings.filterwarnings("ignore", category=RuntimeWarning)   # the 2-hour medians of an all-NaN stretch

# 1. The 10-minute rows: four travel times and the pressure, a month a request.
e = ERDDAP(server="https://erddap.dataexplorer.oceanobservatories.org/erddap", protocol="tabledap", response="csv")
e.dataset_id = "ooi-" + HPIES.lower()
lat = 44.51 if HPIES.startswith("RS01") else 45.82
parts = []
for a, b in zip(pd.date_range(START, END, freq="MS").union([pd.Timestamp(START), pd.Timestamp(END)])[:-1],
                pd.date_range(START, END, freq="MS").union([pd.Timestamp(START), pd.Timestamp(END)])[1:]):
    e.variables = ["time", "iesratt_01", "iesratt_02", "iesratt_03", "iesratt_04", "iespres"]
    e.constraints = {"time>=": f"{a:%Y-%m-%dT%H:%M:%SZ}", "time<": f"{b:%Y-%m-%dT%H:%M:%SZ}"}
    try:
        parts.append(e.to_pandas(index_col="time (UTC)", parse_dates=True))
    except Exception as err:   # a month with no rows: ERDDAP answers 404
        print(f"{a:%Y-%m}: no rows ({str(err)[:80]})")
if not parts:
    raise SystemExit(f"no HPIES rows for {HPIES} between {START} and {END}: Axial Base's end on 2025-05-13")
raw = pd.concat(parts)
raw.index = raw.index.tz_localize(None)
raw.columns = [c.split(" (")[0] for c in raw.columns]
print(f"{len(raw)} rows, {raw.index[0]} to {raw.index[-1]}")

# 2. One travel time a row: the median of the four, dropped when it is SPIKE_MS or more from its 2-hour running median
#    (a ping that missed the surface comes back tens of milliseconds early); pressure spikes likewise (5 dbar).
tau = raw[["iesratt_01", "iesratt_02", "iesratt_03", "iesratt_04"]].median(axis=1)
smooth = tau.rolling("2h", center=True).median()
bad = (tau - smooth).abs() > SPIKE_MS / 1000
p = raw["iespres"].where((raw["iespres"] - raw["iespres"].rolling("2h", center=True).median()).abs() < 5)
print(f"travel time: {bad.sum()} of {len(tau)} rows dropped as spikes; pressure: {p.isna().sum()} rows missing or dropped")
hourly = pd.DataFrame({"tau_s": tau[~bad], "pressure_dbar": p}).resample("1h").mean()

# 3. The tides: a harmonic fit (UTide) to each hourly series, taken away; then, with gaps of up to 6 hours bridged, a
#    40-hour low-pass (centred running means of 24, 24 and 25 hours: Godin's) for what changes over days.
for col in ("tau_s", "pressure_dbar"):
    ok = hourly[col].notna()
    if ok.sum() < 24 * 15:   # Slope Base's pressure is NaN from its 2026 deployment on (November 2026)
        print(f"{col}: only {ok.sum()} hours with data, too few for a tide fit: left out")
        hourly[[col + "_tide", col + "_detided", col + "_lowpass"]] = np.nan
        continue
    coef = utide.solve(hourly.index[ok], hourly.loc[ok, col].to_numpy(), lat=lat, method="ols", conf_int="none",
                       trend=False, verbose=False)
    hourly[col + "_tide"] = utide.reconstruct(hourly.index, coef, verbose=False).h - coef["mean"]
    hourly[col + "_detided"] = hourly[col] - hourly[col + "_tide"]
    filled = hourly[col + "_detided"].interpolate(limit=6, limit_area="inside")   # gaps of up to 6 hours bridged
    hourly[col + "_lowpass"] = filled.rolling(24, center=True).mean().rolling(24, center=True).mean().rolling(25, center=True).mean()
    big = np.argsort(-coef["A"])[:3]
    unit = 1000 if col == "tau_s" else 1
    print(f"{col}: largest tides", ", ".join(f"{coef['name'][i]} {coef['A'][i] * unit:.3g}" for i in big),
          "ms" if col == "tau_s" else "dbar")

# 4. Plot the hourly series with the tide and the de-tided low-passed series, and write the hourly table.
fig, axes = plt.subplots(3, 1, figsize=(11, 8), sharex=True)
axes[0].plot(hourly.index, hourly["tau_s"] * 1000, "0.6", lw=0.4, label="hourly")
axes[0].plot(hourly.index, (hourly["tau_s_detided"]) * 1000, "k", lw=0.6, label="tides removed")
axes[0].set_ylabel("round-trip travel time (ms)")
axes[0].legend(loc="upper right")
lp = (hourly["tau_s_lowpass"] - hourly["tau_s_lowpass"].mean()) * 1000
axes[1].plot(hourly.index, lp, "C0")
axes[1].axhline(0, color="0.7", lw=0.5)
axes[1].set_ylabel("travel time anomaly (ms)\n40-h low-pass")
axes[2].plot(hourly.index, hourly["pressure_dbar_lowpass"] - hourly["pressure_dbar_lowpass"].mean(), "C3")
axes[2].axhline(0, color="0.7", lw=0.5)
if hourly["pressure_dbar_lowpass"].isna().all():
    axes[2].text(0.5, 0.5, "no pressure on ERDDAP for this span", transform=axes[2].transAxes, ha="center", color="0.4")
axes[2].set_ylabel("bottom pressure anomaly (dbar)\ntides removed, 40-h low-pass")
fig.suptitle(f"{HPIES} inverted echo sounder and pressure, {START} to {END}")
fig.tight_layout()
name = f"{HPIES}_{START}_{END}"
fig.savefig(name + ".png", dpi=130)
hourly.rename_axis("time_utc").to_csv(name + "_hourly.csv", float_format="%.6f")
