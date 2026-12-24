import struct
import unittest
from datetime import datetime, timezone

import httpx
from fastapi.testclient import TestClient

from atlas_map_gateway import goldcopy
from atlas_map_gateway.app import create_app
from atlas_map_gateway.errors import UpstreamError
from atlas_map_gateway.goldcopy import GoldCopyClient, decode
from atlas_map_gateway.tests.fakes import SETTINGS, deps

REF = "RS03AXPS-PC03A-4A-CTDPFA303"
FOLDER = f"{REF}-streamed-ctdpf_optode_sample"
P = f"ooigoldcopy/public/{FOLDER}/"
CATALOG = "".join(f'<dataset urlPath="{P}{n}"/>' for n in (
    f"deployment0001_{FOLDER}_20260922T000000.5-20260923T000000.5.nc",
    f"deployment0001_{FOLDER}_20260923T000000-20260923T110000.nc",
    "deployment0001_RS03AXPS-PC03A-4A-DOSTAD303-streamed-do_stable_sample_20260923T000000-20260924T000000.nc",
    f"deployment0001_{FOLDER}_20260923T000000-20260923T110000.ncml"))
T0 = (datetime(2026, 9, 23, tzinfo=timezone.utc) - goldcopy.EPOCH).total_seconds()


def dods(t, v):
    pack = lambda xs: struct.pack(">II", len(xs), len(xs)) + struct.pack(f">{len(xs)}d", *xs)
    n = len(t)
    return (f"Dataset {{\n    Float64 time[obs = {n}];\n    Float64 x[obs = {n}];\n}} y;\n\nData:\n").encode() + pack(t) + pack(v)


def gold(log):
    def handler(request):
        url = str(request.url)
        log.append(url)
        if url.endswith("catalog.xml"):
            return httpx.Response(200, text=CATALOG)
        if ".dds" in url:
            return httpx.Response(200, text="Dataset {\n    Float64 time[obs = 4];\n} y;")
        return httpx.Response(200, content=dods([T0, T0 + 60, T0 + 120, T0 + 180], [7.0, -9999999.0, float("nan"), 7.5]))
    return GoldCopyClient(httpx.Client(transport=httpx.MockTransport(handler)))


class Erddap:
    def __init__(self, end=None):
        self.end = end

    def variables(self, ds):
        if self.end is None:
            raise UpstreamError("ERDDAP", "down")
        return {"variables": [{"name": "old", "units": None, "longName": None}], "coverage": {"start": "2014-01-01T00:00:00Z", "end": self.end}}

    def series(self, ds, var, t0, t1):
        return {"units": "u", "times": [1], "values": [1.0]}

    def csv_url(self, *a):
        return "https://erddap.test/x.csv"


class GoldCopyTest(unittest.TestCase):
    def client(self, end, log):
        return TestClient(create_app(SETTINGS, deps(erddap=Erddap(end), goldcopy=gold(log))))   # now: 2026-09-23T12:00Z

    def test_files_are_this_instruments_only(self):
        self.assertEqual(len(gold([]).files(REF, "ctdpf_optode_sample")), 2)

    def test_decode_16_bit_and_float(self):
        head = b"Dataset {\n    Int16 a[obs = 2];\n    Float32 b[obs = 1][w = 1];\n} y;\n\nData:\n"
        body = struct.pack(">IIii", 2, 2, -1, 5) + struct.pack(">IIf", 1, 1, 0.5)
        self.assertEqual(decode(head + body), [[-1, 5], [0.5]])

    def test_second_index_is_asked_for_alone(self):
        log = []
        ref = "RS03AXPS-SF03A-3D-SPKIRA301"
        c = gold(log)
        c.files = lambda *_: [(datetime(2026, 9, 23, tzinfo=timezone.utc), datetime(2026, 9, 24, tzinfo=timezone.utc), "f.nc")]
        c.series(ref, "spectir_490nm", datetime(2026, 9, 23, tzinfo=timezone.utc), datetime(2026, 9, 24, tzinfo=timezone.utc))
        self.assertIn("spkir_downwelling_vector.spkir_downwelling_vector[0:1:3][2:1:2]", log[-1].replace("%5B", "[").replace("%5D", "]"))

    def test_stopped_erddap_gives_way(self):
        c = self.client("2026-09-01T00:00:00Z", [])
        v = c.get(f"/series/{REF}/variables").json()
        self.assertEqual((v["source"], v["coverage"]["end"], v["erddapEnd"]), ("OOI Gold Copy", "2026-09-23T11:00:00Z", "2026-09-01T00:00:00Z"))
        s = c.get(f"/series/{REF}", params={"var": "sea_water_temperature", "start": "2026-09-22T12:00:00Z", "end": "2026-09-23T12:00:00Z"}).json()
        self.assertEqual([p[1] for p in s["points"]], [7.0, 7.5])   # fill value and NaN dropped
        self.assertEqual(s["points"][0][0], int(datetime(2026, 9, 23, tzinfo=timezone.utc).timestamp() * 1000))
        self.assertEqual(s["source"], "OOI Gold Copy")

    def test_current_erddap_is_kept_without_asking_gold_copy(self):
        log = []
        self.assertNotIn("source", self.client("2026-09-23T10:00:00Z", log).get(f"/series/{REF}/variables").json())
        self.assertEqual(log, [])

    def test_a_stopped_instrument_keeps_erddap(self):
        c = TestClient(create_app(SETTINGS, deps(erddap=Erddap("2026-09-23T10:30:00Z"), goldcopy=gold([]),
                                                 now=lambda: datetime(2026, 10, 23, tzinfo=timezone.utc))))
        self.assertNotIn("source", c.get(f"/series/{REF}/variables").json())

    def test_erddap_down(self):
        self.assertEqual(self.client(None, []).get(f"/series/{REF}/variables").json()["source"], "OOI Gold Copy")

    def test_range_before_gold_copy_is_erddaps(self):
        s = self.client("2026-09-01T00:00:00Z", []).get(f"/series/{REF}", params={"var": "old", "start": "2020-01-01T00:00:00Z", "end": "2020-01-02T00:00:00Z"}).json()
        self.assertEqual(s["downloadUrl"], "https://erddap.test/x.csv")
