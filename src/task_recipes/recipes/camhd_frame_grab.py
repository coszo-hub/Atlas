# pip install av==16.0.1 requests pillow pandas matplotlib
import re
from datetime import datetime, timedelta
import av
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import pandas as pd
import requests

# The HD video camera at Mushroom vent, ASHES vent field, Axial Seamount (RS03ASHS-PN03B-06-CAMHDA301), in the OOI
# raw-data archive since 2015 as a ProRes .mov (about 14 GB) and an H.264 .mp4 (1920 x 1080, about 0.9 GB for a
# 15-minute tour of the vent; some 1-hour videos are 3.6 GB). The schedule changes: eight videos a day, every three
# hours (2016, 2019, January and October 2026), or a video every 15 minutes (2022, 2024, 2025, August-September 2026).
# The frames are read from the .mp4 over HTTP: the archive serves byte ranges, so only the index and the frames near
# each offset are downloaded, never the whole file (eight frames: 12 s and 34 MB of a 905 MB video, October 2026).
WHEN = datetime(2026, 10, 27, 0, 15)    # UTC: the video that starts at or before this time (the latest one)
OFFSETS = [30, 120, 240, 360, 480, 600, 720, 840]   # seconds into the video to grab
SAVE_FRAMES = True                      # also save each frame as a full-size JPEG
BASE = "https://rawdata.oceanobservatories.org/files/RS03ASHS/PN03B/CAMHDA301"

# 1. The videos of that day and the day before (a video can start before midnight), with their sizes from the listing.
videos = []
for day in (WHEN - timedelta(days=1), WHEN):
    for folder in (f"{BASE}/{day:%Y/%m/%d}/", f"{BASE}/{day:%Y/%m/%d}/addendum/"):
        r = requests.get(folder, timeout=120)
        if r.ok:
            for name, size in re.findall(r'href="(CAMHDA301-\d{8}T\d{6}Z?\.mp4)">[^<]*</a>\s+\S+ \S+\s+(\S+)', r.text):
                videos.append((datetime.strptime(name[10:25], "%Y%m%dT%H%M%S"), folder + name, size))
videos = sorted(set(videos))
before = [v for v in videos if v[0] <= WHEN]
if not before:
    raise SystemExit(f"no CAMHD video starts on or before {WHEN} that day: the archive has {[f'{v[0]:%H:%M}' for v in videos]}")
start, url, size = before[-1]
print(f"{url} ({size}), starting {start}")

# 2. Open the video over HTTP (FFmpeg through PyAV) and, for each offset, seek to the keyframe before it and decode to
#    the first frame at or after it.
frames = []
with av.open(url, timeout=120) as video:
    stream = video.streams.video[0]
    length = float(stream.duration * stream.time_base) if stream.duration else float(video.duration / av.time_base)
    print(f"{stream.codec_context.name} {stream.width}x{stream.height}, {float(stream.average_rate):.2f} frames/s, {length:.0f} s long")
    for offset in OFFSETS:
        if offset >= length:
            print(f"{offset} s is past the video's end ({length:.0f} s): skipped")
            continue
        video.seek(int(offset / stream.time_base), stream=stream, backward=True)
        for frame in video.decode(stream):
            if frame.time is not None and frame.time >= offset:
                frames.append((offset, frame.time, frame.to_image()))
                break
if not frames:
    raise SystemExit("no frames decoded")

# 3. The frames in a grid, each with its time in the video and in UTC, and each frame as a JPEG.
name = f"CAMHDA301_{start:%Y%m%dT%H%M%S}"
cols = 4 if len(frames) > 4 else len(frames)
rows = -(-len(frames) // cols)
fig, axes = plt.subplots(rows, cols, figsize=(4.2 * cols, 2.6 * rows + 0.5), squeeze=False)
for ax in axes.flat:
    ax.axis("off")
log = []
for ax, (offset, t, im) in zip(axes.flat, frames):
    ax.imshow(im)
    ax.set_title(f"+{t:.1f} s ({start + timedelta(seconds=t):%H:%M:%S} UTC)", fontsize=8)
    log.append({"offset_s": offset, "frame_time_s": round(t, 3), "time_utc": start + timedelta(seconds=t), "video": url})
    if SAVE_FRAMES:
        im.save(f"{name}_{int(t):04d}s.jpg", quality=90)
fig.suptitle(f"CAMHD, Mushroom vent (ASHES): video of {start:%Y-%m-%d %H:%M} UTC")
fig.tight_layout()
fig.savefig(name + "_frames.png", dpi=110)
pd.DataFrame(log).to_csv(name + "_frames.csv", index=False)
