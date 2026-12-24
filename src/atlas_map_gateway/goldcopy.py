"""OOI's Gold Copy THREDDS: public, no login, one netCDF file per day and stream, read over OPeNDAP.

Read when ERDDAP's copy of a sensor has stopped while the instrument records on (11 sensors on 2026-12-24, the Eastern
Caldera BOTPT since 30 Sep 2026 among them). Only the sensor classes seen to stop are listed; a measurement keeps
ERDDAP's name, so the map's default measurement and its labels hold, with Gold Copy's own units.
"""
from __future__ import annotations

import math
import re
import struct
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

import httpx

from .errors import UpstreamError

BASE = "https://thredds.dataexplorer.oceanobservatories.org/thredds"
SOURCE = "OOI Gold Copy"
EPOCH = datetime(1900, 1, 1, tzinfo=timezone.utc)
BUDGET = 24_000        # readings fetched per request; a longer record is read at every nth reading
FILLS = {-9999999.0, -99999.0, -9999.0}
# DAP2 sends 16-bit integers as 32-bit ones.
XDR = {"Float64": ("d", 8), "Float32": ("f", 4), "Int32": ("i", 4), "UInt32": ("I", 4), "Int16": ("i", 4), "UInt16": ("I", 4)}

_CTD = [("sea_water_temperature", "sea_water_temperature", "degrees_Celsius", "Seawater Temperature"),
        ("sea_water_practical_salinity", "sea_water_practical_salinity", "1", "Practical Salinity"),
        ("sea_water_pressure", "sea_water_pressure", "dbar", "Seawater Pressure"),
        ("sea_water_density", "sea_water_density", "kg m-3", "Seawater Density"),
        ("sea_water_electrical_conductivity", "sea_water_electrical_conductivity", "S m-1", "Seawater Conductivity")]
_VEL = "vel3d_c_{}_turbulent_velocity"
# Class -> [(stream, [(name on the map, Gold Copy variable (with a second index where it has one), units, long name)])]
STREAMS = {
    "BOTPT": [("botpt_nano_sample", [("botpres", "bottom_pressure", "psi", "Bottom Pressure")]),
              ("botpt_nano_sample_15sec", [
                  ("botsflu_meanpres", "botsflu_meanpres", "psi", "Mean Seafloor Pressure (15 s)"),
                  ("botsflu_meandepth", "botsflu_meandepth", "m", "Mean Seafloor Depth (15 s, tide removed)"),
                  ("botsflu_predtide", "botsflu_predtide", "m", "Predicted Tide")]),
              ("botpt_lily_sample", [
                  ("bottilt_xtlt", "lily_x_tilt", "microrad", "High-Resolution X-Tilt"),
                  ("bottilt_ytlt", "lily_y_tilt", "microrad", "High-Resolution Y-Tilt"),
                  ("bottilt_tmag", "seafloor_tilt_magnitude", "microrad", "Seafloor High-Resolution Tilt Magnitude"),
                  ("bottilt_tdir", "seafloor_tilt_direction", "degrees", "Seafloor High-Resolution Tilt Direction")])],
    "CTDPF": [("ctdpf_optode_sample", _CTD)],
    "DOSTA": [("do_stable_sample", [
        ("moles_of_oxygen_per_unit_mass_in_sea_water", "corrected_dissolved_oxygen", "umol kg-1", "Dissolved Oxygen"),
        ("sea_water_temperature", "sea_water_temperature", "degrees_Celsius", "Seawater Temperature"),
        ("sea_water_practical_salinity", "sea_water_practical_salinity", "1", "Practical Salinity"),
        ("sea_water_pressure", "int_ctd_pressure", "dbar", "Seawater Pressure")])],
    "SPKIR": [("spkir_data_record", [
        (f"spectir_{nm}nm", f"spkir_downwelling_vector[{i}]", "uW cm-2 nm-1", f"Downwelling Spectral Irradiance at {nm} nm")
        for i, nm in enumerate((412, 443, 490, 510, 555, 620, 683))]
        + [("sea_water_pressure", "int_ctd_pressure", "dbar", "Seawater Pressure")])],
    "PCO2W": [("pco2w_a_sami_data_record", [
        ("partial_pressure_of_carbon_dioxide_in_sea_water", "pco2_seawater", "uatm", "pCO2 Seawater"),
        ("sea_water_pressure", "int_ctd_pressure", "dbar", "Seawater Pressure")])],
    "VEL3D": [("vel3d_cd_velocity_data", [
        (f"{d}_sea_water_velocity", _VEL.format(d), "m s-1", f"{d.capitalize()} Seawater Velocity")
        for d in ("eastward", "northward", "upward")])],
    # 100 half-metre bins looking up; the far ones are mostly empty, so one near bin (10th) is plotted.
    "VADCP": [("vadcp_b_velocity_beam", [
        (n, f"{v}[9]", "m s-1", f"{d} Seawater Velocity, about 5 m above the instrument") for n, v, d in (
            ("eastward_sea_water_velocity", "vadcp_b_beam_eastward", "Eastward"),
            ("northward_sea_water_velocity", "vadcp_b_beam_northward", "Northward"),
            ("upward_sea_water_velocity_estimated", "vadcp_b_beam_vertical_est", "Upward"))])],
}


def _name_time(text: str) -> datetime:
    return datetime.strptime(text[:15], "%Y%m%dT%H%M%S").replace(tzinfo=timezone.utc)


def decode(content: bytes) -> list[list[float]]:
    """The arrays of a DAP2 .dods answer, each flattened, in the order asked for."""
    head, mark, body = content.partition(b"\nData:\n")
    if not mark:
        raise ValueError("no data section")
    out, at = [], 0
    for kind in re.findall(r"^\s*(\w+) \w+(?:\[[^\]]*\])+;", head.decode("utf-8", "replace"), re.M):
        code, size = XDR[kind]
        n = struct.unpack_from(">I", body, at)[0]
        out.append(list(struct.unpack_from(f">{n}{code}", body, at + 8)))
        at += 8 + n * size
    return out


class GoldCopyClient:
    def __init__(self, http: httpx.Client, workers: int = 6):
        self.http, self.workers = http, workers

    @staticmethod
    def _table(refdes: str) -> list:
        return STREAMS.get(refdes.split("-")[3][:5], []) if refdes.count("-") == 3 else []

    def _get(self, url: str) -> httpx.Response:
        try:
            resp = self.http.get(url)
        except httpx.TimeoutException:
            raise UpstreamError(SOURCE, "OOI's Gold Copy did not respond in time", 504) from None
        except httpx.HTTPError as exc:
            raise UpstreamError(SOURCE, f"Gold Copy request failed: {exc}") from None
        if resp.status_code != 200:
            raise UpstreamError(SOURCE, f"Gold Copy returned HTTP {resp.status_code}")
        return resp

    def catalog_url(self, refdes: str, stream: str) -> str:
        return f"{BASE}/catalog/ooigoldcopy/public/{refdes}-streamed-{stream}/catalog.html"

    def files(self, refdes: str, stream: str) -> list[tuple[datetime, datetime, str]]:
        """(start, end, path) of each file of the stream; its folder also holds other instruments' and _cal files."""
        folder = f"{refdes}-streamed-{stream}"
        xml = self._get(self.catalog_url(refdes, stream).replace(".html", ".xml")).text
        rx = re.compile(r'urlPath="([^"]*/deployment\d+_' + re.escape(folder) + r'_(\d{8}T\d{6})[\d.]*-(\d{8}T\d{6})[\d.]*\.nc)"')
        return sorted((_name_time(a), _name_time(b), path) for path, a, b in rx.findall(xml))

    def variables(self, refdes: str) -> dict | None:
        table = self._table(refdes)
        if not table:
            return None
        files = self.files(refdes, table[0][0])
        if not files:
            return None
        iso = lambda t: t.strftime("%Y-%m-%dT%H:%M:%SZ")
        return {"variables": [{"name": n, "units": u, "longName": label} for _, vs in table for n, _, u, label in vs],
                "coverage": {"start": iso(files[0][0]), "end": iso(max(f[1] for f in files))}, "source": SOURCE}

    def series(self, refdes: str, var: str, start: datetime, end: datetime) -> dict | None:
        """None when this sensor's Gold Copy has no such measurement."""
        hit = next(((s, v, u) for s, vs in self._table(refdes) for n, v, u, _ in vs if n == var), None)
        if hit is None:
            return None
        stream, name, units = hit
        base, _, index = name.partition("[")
        files = [f for f in self.files(refdes, stream) if f[1] >= start and f[0] <= end]

        def count(f) -> int:
            m = re.search(rf"\btime\[obs = (\d+)\]", self._get(f"{BASE}/dodsC/{f[2]}.dds?time").text)
            if not m:
                raise UpstreamError(SOURCE, "unexpected Gold Copy file description")
            return int(m.group(1))

        def read(job) -> list[tuple[float, float]]:
            f, n = job
            obs = f"[0:{step}:{n - 1}]"
            dim = f"[{index.rstrip(']')}:1:{index.rstrip(']')}]" if index else ""
            # A Grid's array is asked for alone (name.name), without its axes.
            want = f"{base}.{base}{obs}{dim}" if index else f"{base}{obs}"
            url = f"{BASE}/dodsC/{f[2]}.dods?time{obs},{want}".replace("[", "%5B").replace("]", "%5D")
            try:
                t, v = decode(self._get(url).content)
            except (ValueError, KeyError, struct.error):
                raise UpstreamError(SOURCE, "unexpected Gold Copy data response") from None
            return list(zip(t, v))

        with ThreadPoolExecutor(self.workers) as pool:
            counts = list(pool.map(count, files))
            total = sum(counts)
            step = max(1, math.ceil(total / BUDGET))
            chunks = list(pool.map(read, [(f, n) for f, n in zip(files, counts) if n]))
        lo, hi = (start - EPOCH).total_seconds(), (end - EPOCH).total_seconds()
        rows = sorted({t: v for chunk in chunks for t, v in chunk
                       if lo <= t <= hi and math.isfinite(v) and abs(v) < 1e30 and v not in FILLS}.items())
        offset = EPOCH.timestamp()
        return {"units": units, "times": [int((t + offset) * 1000) for t, _ in rows], "values": [v for _, v in rows],
                "every": step, "url": self.catalog_url(refdes, stream)}
