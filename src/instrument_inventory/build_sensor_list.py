#!/usr/bin/env python3
"""The Worker's sensor list (src/atlas_worker/src/sensor_list.json), which "where is X measured" questions are answered
from (src/atlas_worker/src/sensors.js), from the newest full sensor list in runtime_data/SensorList.

Each row is [region, site, name, type, id, live, depth, status]: id is the reference designator or the EarthScope
station code; live is the designator Nereus reports it under; status is used only when Nereus gives none.
A ninth item is a note from the instrument's operator.
A row with a designator Nereus does not track and no known status is a leftover of a document: it is left out when
another row has the same instrument (site and instrument code), else marked "Unconfirmed".
Usage: .venv/bin/python src/instrument_inventory/build_sensor_list.py [list.csv]"""
import csv, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))
from atlas_map_data import access   # noqa: E402

STATIONS = next(v for v in vars(access).values() if isinstance(v, dict) and v.get("AXCC1", "") == "RS03CCAL-MJ03F-06-OBSBBA301")
# Instruments the list gives without the designator Nereus has them under.
LIVE = {"RS03CCAL-MJ03F-AOABPA301": "RS03CCAL-MJ03F-07-A0ABPA301", "RS01SUM2-MJ01B-CTDPFA110": "RS01SUM2-MJ01B-11-CTDPFA110",
        "AXCC2": "RS03CCAL-MJ03F-08-SCTAAA301", "COVIS": "RS03ASHS-MJ03B-12-COVISA301", "CAMPIA101": "RS01SUM2-MJ01B-09-CAMPIA101",
        "OVRSRA101": "RS01SUM2-MJ01B-08-OVRSRA101", "QNTSRA101": "RS01SUM2-MJ01B-10-QNTSRA101"}
# Stations Nereus does not track, operating as their operator says (atlas_map_data/corrections.json has the same).
OPERATOR = re.compile(r"^FETCH (?:Northern|Western|Eastern) acoustic ranging station")
OPERATOR_NOTE = "data in real time through the Central Caldera dunker and the cable, but not in ERDDAP or Nereus"
# What the operator says of instruments Nereus does track.
NOTES = {"RS03CCAL-MJ03F-08-FETCHA301": "replaced by the Central Caldera dunker, which is not a FETCH and only listens to the three FETCH stations"}
OUT = ROOT / "src/atlas_worker/src/sensor_list.json"


def instrument(refdes):   # the site and instrument code: RS03ASHS, OBSSPA301
    return refdes[:8], refdes[-9:]


def main():
    lists = sorted((ROOT / "runtime_data/SensorList").glob("rca_coszo_sensors_20*.csv"))
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else lists[-1]
    rows = list(csv.DictReader(source.open(encoding="utf-8-sig")))
    tracked = {instrument(r) for r in STATIONS.values()} | {instrument(r["Reference designator"]) for r in rows if r["Status source"].startswith("Nereus") and r["Reference designator"]}
    out, dropped = [], []
    for r in rows:
        refdes, status = r["Reference designator"], r["Status"]
        station = re.search(r"\b(?:Station |\()((?:AX|HYS)[A-Z0-9]{2,3}|COVIS|[A-Z]{6}\d{3})\)?", r["Sensor"])
        code = refdes or (station.group(1) if station else "")
        if refdes and status == "Unknown":
            if instrument(refdes) in tracked:
                dropped.append(r["Sensor"])
                continue
            status = "Unconfirmed"
        operator = OPERATOR.match(r["Sensor"])
        if operator:
            status = "Operational"
        note = OPERATOR_NOTE if operator else NOTES.get(refdes)
        depth = re.sub(r"\d+\.\d+", lambda m: str(round(float(m.group()))), r["Depth (m)"])
        live = STATIONS.get(code) or LIVE.get(code) or (refdes if r["Status source"].startswith("Nereus") else "")
        out.append([r["Region"], r["Site"], r["Sensor"], r["Type"], code, live, depth, status, *([note] if note else [])])
    day = re.search(r"\d{4}-\d{2}-\d{2}", source.name).group()
    OUT.write_text('{"day": "%s", "sensors": [\n%s\n]}\n' % (day, ",\n".join(json.dumps(x, ensure_ascii=False) for x in out)), encoding="utf-8")
    print(f"{len(out)} sensors from {source.name}, {sum(bool(x[5]) for x in out)} with live status; left out as duplicates: {dropped}")
    print("unconfirmed:", [x[2] for x in out if x[7] == "Unconfirmed"])


if __name__ == "__main__":
    main()
