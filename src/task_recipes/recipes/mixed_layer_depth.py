# pip install requests pandas numpy gsw matplotlib
import io
import gsw
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import requests

DATASET = "ooi-rs01sbps-sf01a-2a-ctdpfa102"   # a shallow profiler's CTD on ERDDAP: Slope Base; Axial Base ooi-rs03axps-sf03a-2a-ctdpfa302; Oregon Offshore ooi-ce04osps-sf01b-2a-ctdpfa107
LAT, LON = 44.53, -125.39                     # the site, for TEOS-10 (Axial Base 45.83, -129.75; Oregon Offshore 44.37, -124.95)
START, END = "2025-09-01", "2025-12-01"       # the span, UTC
REF_DEPTH = 10                                # m: the reference depth (de Boyer Montegut et al. 2004)
THRESHOLD = 0.03                              # kg/m3: the mixed layer ends where density first exceeds the reference's by this
BIN = 1                                       # m: each profile is binned to this depth step
DEEP = 150                                    # m: a profile starts each time the profiler comes down past this depth

E = "https://erddap.dataexplorer.oceanobservatories.org/erddap"
P, T, S = (f"sea_water_{v}_profiler_depth_enabled" for v in ("pressure", "temperature", "practical_salinity"))

# 1. The CTD's rows a month at a time (about one every 20-30 s; a month is about 100,000), dropping values flagged 4
#    (fail) or 9 (missing) by QARTOD.
parts = []
for a in pd.date_range(START, END, freq="MS").union([pd.Timestamp(START), pd.Timestamp(END)]).unique()[:-1]:
    b = min(a + pd.offsets.MonthBegin(1), pd.Timestamp(END))
    url = (f"{E}/tabledap/{DATASET}.csv?time,{P},{T},{S},{P}_qc_agg,{T}_qc_agg,{S}_qc_agg"
           f"&time>={a:%Y-%m-%dT%H:%M:%SZ}&time<{b:%Y-%m-%dT%H:%M:%SZ}")
    r = requests.get(url, timeout=600)
    if r.status_code == 404:   # no rows that month
        print(f"no rows from {a:%Y-%m-%d} to {b:%Y-%m-%d}")
        continue
    r.raise_for_status()
    parts.append(pd.read_csv(io.StringIO(r.text), skiprows=[1], parse_dates=["time"]))
if not parts:
    raise SystemExit(f"no {DATASET} data between {START} and {END}")
df = pd.concat(parts).sort_values("time").reset_index(drop=True)
for v in (P, T, S):
    df.loc[df[f"{v}_qc_agg"].isin([4, 9]), v] = np.nan
df = df.dropna(subset=[P, T, S])
df["depth"] = -gsw.z_from_p(df[P], LAT)

# 2. Profiles: the profiler parks at its platform (about 190-200 m) and climbs to near the surface about nine times a
#    day. A profile is numbered each time it comes back down past DEEP from above SHALLOW; its ascent (from its deepest sample before
#    its shallowest, to its shallowest) is the profile used.
# A profile starts only after the profiler has been above SHALLOW since the last start: its depth wavers about DEEP.
SHALLOW = 50
if df["depth"].min() > SHALLOW:   # Oregon Offshore stayed at 161-182 dbar through June and July 2024
    raise SystemExit(f"the profiler stayed between {df['depth'].min():.0f} and {df['depth'].max():.0f} m from {START} to {END}: "
                     "it was parked or not profiling; choose another span")
state, starts = "deep", []
for d in df["depth"].to_numpy():
    if state == "deep" and d < SHALLOW:
        state = "up"
    starts.append(state == "up" and d > DEEP)
    if starts[-1]:
        state = "deep"
df["profile"] = np.cumsum(starts)
rows, grids = [], {}
for k, g in df.groupby("profile"):
    top = g["depth"].idxmin()
    if g.loc[:top, "depth"].max() < DEEP:
        continue
    up = g.loc[g.loc[:top, "depth"].idxmax():top]
    if len(up) < 20:
        continue
    # 3. Bin the ascent to BIN m (medians), TEOS-10: absolute salinity, conservative temperature, potential density
    #    (sigma0) and the buoyancy frequency squared, N2, between bins.
    edges = np.arange(0, up["depth"].max() + BIN, BIN)
    binned = up.groupby(pd.cut(up["depth"], edges), observed=True)[[P, T, S, "depth"]].median().dropna()
    if len(binned) < 10:
        continue
    SA = gsw.SA_from_SP(binned[S], binned[P], LON, LAT)
    CT = gsw.CT_from_t(SA, binned[T], binned[P])
    sigma = gsw.sigma0(SA, CT).to_numpy()
    z = binned["depth"].to_numpy()
    n2, p_mid = gsw.Nsquared(SA.to_numpy(), CT.to_numpy(), binned[P].to_numpy(), LAT)
    z_mid = -gsw.z_from_p(p_mid, LAT)
    t0 = up["time"].iloc[len(up) // 2]
    # 4. The mixed layer depth: the first depth below REF_DEPTH where sigma0 is THRESHOLD more than at REF_DEPTH,
    #    interpolated between bins. A profile whose top is deeper than REF_DEPTH + 2 m has no reference (the profiler
    #    stays deeper in heavy seas); one never reaching the threshold has a mixed layer deeper than the profile.
    mld, note = np.nan, ""
    if z[0] > REF_DEPTH + 2:
        note = f"top {z[0]:.0f} m"
    else:
        ref = np.interp(REF_DEPTH, z, sigma)
        over = np.where((z > REF_DEPTH) & (sigma >= ref + THRESHOLD))[0]
        if len(over):
            i = over[0]
            mld = float(np.interp(ref + THRESHOLD, sigma[i - 1:i + 1], z[i - 1:i + 1])) if i else float(z[i])
        else:
            mld, note = float(z[-1]), "deeper than the profile"
    imax = int(np.nanargmax(n2)) if np.isfinite(n2).any() else None
    rows.append({"time": t0, "mld_m": mld, "top_m": z[0], "bottom_m": z[-1], "note": note,
                 "n2_max_per_s2": n2[imax] if imax is not None else np.nan,
                 "n2_max_depth_m": z_mid[imax] if imax is not None else np.nan,
                 "sigma0_at_ref": np.interp(REF_DEPTH, z, sigma)})
    grids[t0] = (z, sigma, z_mid, n2)
out = pd.DataFrame(rows).set_index("time")
if out.empty:
    raise SystemExit("no complete ascents: the profiler may have been parked (check the depths)")
# A fouled or failing conductivity cell reads salinity far too low and is not always flagged by QARTOD: at Slope Base
# from 12 to 22 October 2025 sigma0 at 100-150 m read 23-24.5 kg/m3 instead of about 26. A profile whose sigma0 at
# CHECK_DEPTH is more than 0.5 kg/m3 from the span's median is reported and left out of the mixed layer depths.
CHECK_DEPTH = 100
at = pd.Series({t: np.interp(CHECK_DEPTH, z, s, left=np.nan, right=np.nan) for t, (z, s, _, _) in grids.items()})
odd = (at - at.median()).abs() > 0.5
if odd.any():
    out.loc[odd[odd].index, ["mld_m", "note"]] = [np.nan, "suspect salinity"]
    print(f"{odd.sum()} profiles with sigma0 at {CHECK_DEPTH} m over 0.5 kg/m3 from the median ({at.median():.2f}): "
          "salinity suspect, left out, on " + ", ".join(f"{d} ({n})" for d, n in odd[odd].index.strftime("%Y-%m-%d").value_counts().sort_index().items()))
ok = out["mld_m"].notna()
notop = out["note"].str.startswith("top").sum()
print(f"{len(out)} profiles, {ok.sum()} with a mixed layer depth; median {out['mld_m'].median():.1f} m, "
      f"range {out['mld_m'].min():.1f} to {out['mld_m'].max():.1f} m")
if notop:
    print(f"{notop} profiles stopped deeper than {REF_DEPTH + 2} m (rough seas keep the profiler down): a deeper "
          f"REF_DEPTH (15-20 m) keeps them")
daily = out["mld_m"].resample("1D").median()
print("monthly median MLD (m):", ", ".join(f"{t:%Y-%m} {v:.0f}" for t, v in out["mld_m"].resample("MS").median().items()))

# 5. Plot: sigma0 and log10 N2 against depth and time (each profile as a column), with the mixed layer depth; the mixed
#    layer depth of each profile and its daily median.
times = sorted(grids)
blank = (np.array([0.0, 1.0]), np.full(2, np.nan), np.array([0.0, 1.0]), np.full(2, np.nan))
for a, b in zip(times[:-1], times[1:]):   # blank columns at both ends of each gap of 6 h or more: no profile drawn across it
    if b - a > pd.Timedelta(hours=6):
        grids[a + pd.Timedelta(hours=2)] = grids[b - pd.Timedelta(hours=2)] = blank
times = sorted(grids)
zg = np.arange(0, 200 + BIN, BIN)
sig = np.array([np.interp(zg, grids[t][0], grids[t][1], left=np.nan, right=np.nan) for t in times]).T
n2g = np.array([np.interp(zg, grids[t][2], grids[t][3], left=np.nan, right=np.nan) for t in times]).T
fig, axes = plt.subplots(3, 1, figsize=(12, 10), sharex=True, gridspec_kw={"height_ratios": [3, 3, 2]})
m = axes[0].pcolormesh(times, zg, sig, shading="nearest", cmap="viridis_r",
                       vmin=np.nanpercentile(sig, 1), vmax=np.nanpercentile(sig, 99))
fig.colorbar(m, ax=axes[0], label="σ0 (kg/m³)")
m = axes[1].pcolormesh(times, zg, np.log10(np.clip(n2g, 1e-7, None)), shading="nearest", cmap="magma", vmin=-6, vmax=-3)
fig.colorbar(m, ax=axes[1], label="log10 N² (1/s²)")
for ax in axes[:2]:
    ax.plot(out.index, out["mld_m"], "w.", ms=2)
    ax.set_ylim(200, 0)
    ax.set_ylabel("depth (m)")
axes[2].plot(out.index, out["mld_m"], ".", color="0.6", ms=2, label="each profile")
axes[2].plot(daily.index, daily, "k", lw=1, label="daily median")
axes[2].invert_yaxis()
axes[2].set_ylabel("mixed layer depth (m)")
axes[2].legend(loc="lower left", fontsize=8)
fig.colorbar(m, ax=axes[2]).ax.set_visible(False)   # the same width as the panels above, so the times line up
axes[0].set_title(f"{DATASET}: σ0, N² and the mixed layer depth (Δσ0 = {THRESHOLD} kg/m³ from {REF_DEPTH} m), "
                  f"{START} to {END}", fontsize=10)
fig.autofmt_xdate()
fig.tight_layout()
name = f"{DATASET}_{START}_{END}_mld"
fig.savefig(name + ".png", dpi=150)
out.to_csv(name + ".csv", float_format="%.6g")
