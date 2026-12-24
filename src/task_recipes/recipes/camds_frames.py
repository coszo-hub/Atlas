# pip install requests pillow numpy pandas matplotlib
import io
import re
from datetime import datetime, timedelta
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import requests
from PIL import Image

# The RCA's digital still cameras (CAMDS, SubC Rayfin), each in the OOI raw-data archive as JPEGs of 5344 x 4008 pixels
# (8-20 MB), a burst of three a few seconds apart every 30 minutes (October 2026):
#   RS03INT1-MJ03C-05-CAMDSB303 International District vent (Axial)
#   RS01SUM2-MJ01B-05-CAMDSB103 Southern Hydrate Ridge summit (the methane seep)
#   CE02SHBP-MJ01C-08-CAMDSB107 Oregon Shelf benthic package
#   CE04OSBP-LV01C-06-CAMDSB106 Oregon Offshore benthic package
#   RS03AXPS-PC03A-07-CAMDSC302 Axial Base shallow profiler's 200 m platform
#   RS01SBPS-PC01A-07-CAMDSC102 Oregon Slope Base shallow profiler's 200 m platform
CAMERA = "RS03INT1-MJ03C-05-CAMDSB303"
START, END = datetime(2026, 10, 20, 0, 0), datetime(2026, 10, 21, 0, 0)   # UTC; END is not included
FRAMES = 12                  # images in the contact sheet, spread evenly over the span (one a burst)
SHOT = 0                     # which image of each burst: 0, 1 or 2 (nearly the same: mean brightness within 2%)
THUMB = 640                  # pixels across each image in the sheet
KEEP_ORIGINALS = False       # also save the chosen JPEGs at full size (about 20 MB each)

site, node, sensor = CAMERA.split("-")[0], CAMERA.split("-")[1], CAMERA.split("-", 2)[2].split("-")[1]
BASE = f"https://rawdata.oceanobservatories.org/files/{site}/{node}/{sensor}"

# 1. Every image in the span: one folder a day (and its addendum/), each name holding the time it was taken.
images = []
day = START.replace(hour=0, minute=0, second=0, microsecond=0)
while day < END:
    for folder in (f"{BASE}/{day:%Y/%m/%d}/", f"{BASE}/{day:%Y/%m/%d}/addendum/"):
        r = requests.get(folder, timeout=120)
        if not r.ok:
            continue
        for name, size in re.findall(r'href="([^"/?]+\.jpg)">[^<]*</a>\s+\S+ \S+\s+(\S+)', r.text):
            t = re.search(r"\d{8}T\d{6}", name)
            if t and START <= datetime.strptime(t.group(0), "%Y%m%dT%H%M%S") < END:
                images.append((datetime.strptime(t.group(0), "%Y%m%dT%H%M%S"), folder + name, size))
    day += timedelta(days=1)
if not images:
    raise SystemExit(f"no images from {CAMERA} between {START} and {END}: check {BASE}/ for the days it has")
listing = pd.DataFrame(sorted(set(images)), columns=["time_utc", "url", "size"])
print(f"{len(listing)} images from {listing.time_utc.iloc[0]} to {listing.time_utc.iloc[-1]}")

# 2. Bursts: images less than a minute apart; SHOT picks one of each burst, and FRAMES of those are spread evenly.
listing["burst"] = (listing.time_utc.diff() > pd.Timedelta(minutes=1)).cumsum()
shots = listing.groupby("burst").nth(SHOT) if SHOT else listing.groupby("burst").head(1)
pick = shots.iloc[np.unique(np.linspace(0, len(shots) - 1, min(FRAMES, len(shots))).round().astype(int))]

# 3. Each chosen image, downloaded once and shrunk for the sheet, with its mean brightness (0-255): the lights off,
#    a lens fouled or a camera knocked away shows as a jump.
thumbs, bright = [], []
for _, row in pick.iterrows():
    data = requests.get(row.url, timeout=600).content
    im = Image.open(io.BytesIO(data)).convert("RGB")
    full = im.size
    bright.append(float(np.asarray(im.convert("L")).mean()))
    if KEEP_ORIGINALS:
        open(row.url.rsplit("/", 1)[-1], "wb").write(data)
    im.thumbnail((THUMB, THUMB))
    thumbs.append(im)
    print(f"{row.time_utc}  {full[0]}x{full[1]}, {len(data) / 1e6:.1f} MB, brightness {bright[-1]:.0f}", flush=True)
listing["chosen"] = listing.url.isin(pick.url)
listing.loc[listing.chosen, "brightness"] = bright

# 4. The contact sheet: the chosen images in time order, each with its time.
cols = int(np.ceil(np.sqrt(len(thumbs) * 4 / 3)))
rows = int(np.ceil(len(thumbs) / cols))
fig, axes = plt.subplots(rows, cols, figsize=(3.2 * cols, 2.6 * rows + 0.5), squeeze=False)
for ax in axes.flat:
    ax.axis("off")
for ax, im, t in zip(axes.flat, thumbs, pick.time_utc):
    ax.imshow(im)
    ax.set_title(f"{t:%Y-%m-%d %H:%M:%S}", fontsize=8)
fig.suptitle(f"{CAMERA}: {len(thumbs)} of {len(listing)} images, {START:%Y-%m-%d %H:%M} to {END:%Y-%m-%d %H:%M} UTC")
fig.tight_layout()
name = f"{CAMERA}_{START:%Y%m%dT%H%M}_{END:%Y%m%dT%H%M}"
fig.savefig(name + "_sheet.png", dpi=110)
listing.drop(columns="burst").to_csv(name + "_images.csv", index=False)
