#!/bin/sh
# The Watcher's daily run on the UW VM. Nereus became reachable only inside UW's network in late Nov 2026 (its public
# DNS name gives 10.155.20.220), so the GitHub Actions run timed out on it and graded every sensor without Nereus. This
# runs check.py here, writes the report and its dated copy into a clone of the site, and pushes them, as the workflow
# did. Cron: 20 18 * * * (Pacific, the VM's zone; 01:20 or 02:20 UTC). Logs to runtime_data/logs/watcher.log.
set -eu
REPO=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
SITE=${SITE:-$HOME/coszo-hub.github.io}
W=atlas/atlas/watch
OUT=$(mktemp -t watcher-XXXXXX.json)
trap 'rm -f "$OUT"' EXIT
[ -d "$SITE/.git" ] || git clone -q --depth 50 https://github.com/coszo-hub/coszo-hub.github.io.git "$SITE"
cd "$SITE"
git pull -q --rebase origin main
"$REPO/.venv/bin/python" "$REPO/src/atlas_watch/check.py" --watchlist "$REPO/src/atlas_watch/watchlist.json" \
  --previous "$W/latest.json" --out "$OUT" ${DAY:+--day "$DAY"}
# The dated copy is named by the last UTC day the report reaches; latest.json is the report reaching furthest.
"$REPO/.venv/bin/python" - "$OUT" "$W" <<'PY'
import json, shutil, sys
from pathlib import Path
out, w = sys.argv[1], Path(sys.argv[2])
new = json.loads(Path(out).read_text())
shutil.copy(out, w / "days" / f"{new['day']}.json")
latest = w / "latest.json"
old = json.loads(latest.read_text()) if latest.exists() else {}
reach = lambda r: r.get("to") or (r.get("day", "") + "T23:59:59Z")
if reach(new) >= reach(old):
    shutil.copy(out, latest)
PY
if [ -n "$(git status --porcelain $W)" ]; then
  git add $W
  git -c user.name="Maleen Kidiwela" -c user.email=seismic@uw.edu commit -q -m "Watcher: report for $(python3 -c "import json; print(json.load(open('$W/latest.json'))['day'])")"
  for attempt in 1 2 3; do
    git push -q origin main && exit 0
    git pull -q --rebase origin main
  done
  git push -q origin main
fi
