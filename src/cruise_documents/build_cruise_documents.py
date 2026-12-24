#!/usr/bin/env python3
"""Builds the RCA cruise documents collection: the plans and reports of the Regional Cabled Array's yearly maintenance
cruises (VISIONS), 2013-2025, from the OOI raw-data archive's cruise folders (Cabled-NN_<cruise>/Cruise_Documents/).
Each PDF's text is read page by page (pdftotext) and split into passages that cite the document and its page; each
cruise is a graph node, with its ship, dates and documents, and one record lists which cruises have which documents.

  python src/cruise_documents/build_cruise_documents.py --download   # fetch the PDFs missing from source_material
  python src/cruise_documents/build_cruise_documents.py              # write data/CruiseDocuments
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCES = ROOT / "source_material/inbox/CruiseDocuments"
OUT = ROOT / "data/CruiseDocuments"
BASE = "https://rawdata.oceanobservatories.org/files/cruise_data/Cabled/"
WORDS = 350

# (folder, cruise, year, ship, kind, file); the dates are CruiseInformation.csv's (OOI asset management), not the
# folder names', which differ for some (the 2019 folder says 2019-08-05; AT42-12 sailed 2 June to 9 July).
CRUISES = {
    "TN299": ('Thomas G. Thompson', "2013-06-30", "2013-08-23", "VISIONS13"),
    "TN313": ('Thomas G. Thompson', "2014-07-13", "2014-10-06", "VISIONS14"),
    "TN326": ('Thomas G. Thompson', "2015-07-04", "2015-08-07", "VISIONS15"),
    "SKQ201610S": ('Sikuliaq', "2016-07-12", "2016-08-09", "VISIONS16"),
    "RR1713": ('Roger Revelle', "2017-07-27", "2017-08-07", "VISIONS17 leg 1"),
    "RR1714": ('Roger Revelle', "2017-08-09", "2017-08-19", "VISIONS17 leg 2"),
    "RR1715": ('Roger Revelle', "2017-08-20", "2017-08-27", "VISIONS17 leg 3"),
    "RR1812": ('Roger Revelle', "2018-07-20", "2018-08-03", "VISIONS18 leg 4"),
    "AT42-12": ('Atlantis', "2019-06-02", "2019-07-09", "VISIONS19"),
    "TN382": ('Thomas G. Thompson', "2020-08-02", "2020-08-28", "VISIONS20"),
    "TN393": ('Thomas G. Thompson', "2021-08-01", "2021-09-02", "VISIONS21"),
    "TN407": ('Thomas G. Thompson', "2022-08-08", "2022-09-16", "VISIONS22"),
    "TN422": ('Thomas G. Thompson', "2023-08-13", "2023-09-18", "VISIONS23"),
    "AT50-29": ('Atlantis', "2024-08-08", "2024-09-09", "VISIONS24"),
    "AT50-41": ('Atlantis', "2025-08-04", "2025-08-30", "VISIONS25"),
}
DOCUMENTS = [
    ('Cabled-04_TN299_2013-06-30', 'Cruise_Documents', "TN299", "plan", '4315_69974_Cruise_Plan_V02.6.18.2013.sm.pdf'),
    ('Cabled-05_TN313_2014-7-13', 'Cruise_Documents', "TN313", "plan", 'Cabled-5_TN-313_VISIONS14_Cruise_Plan_432269591.14-06-29.pdf..pdf'),
    ('Cabled-05_TN313_2014-7-13', 'Cruise_Documents', "TN313", "report", 'Cabled_5_TN-313_VISIONS14_Cruise_Report.pdf'),
    ('Cabled-06_TN326_2015-7-04', 'Cruise_Documents', "TN326", "plan", 'Cabled_6_TN_326_Cabled_Array_Cruise_Plan_2015.pdf'),
    ('Cabled-07_SKQ201610S_2016-07-11', 'Cruise_Documents', "SKQ201610S", "report", '4322-75637_Cabled_Array_VISIONS16_Cruise-Report_Final.pdf'),
    ('Cabled-07_SKQ201610S_2016-07-11', 'Cruise_Documents', "SKQ201610S", "plan", 'Cabled_7_SKQ201610S_Cabled_Array_Cruise_Plan_2016.pdf'),
    ('Cabled-08_RR1713-RR1717_2017-07-27', 'Cruise_Documents', "RR1713", "plan", '4322_77195_RR1713 Cruise_Plan_Cabled Array.pdf'),
    ('Cabled-08_RR1713-RR1717_2017-07-27', 'Cruise_Documents', "RR1714", "plan", 'Cabled_8_RR1714_Cruise_Plan_2017.pdf'),
    ('Cabled-08_RR1713-RR1717_2017-07-27', 'Cruise_Documents', "RR1715", "plan", 'Cabled_8_RR1715_Cruise_Plan_2017.pdf'),
    ('Cabled-09_RR1809-RR1812_2018-07-23', 'Cruise_Documents', "RR1812", "plan", '4322-78435 RR1812_Cruise_Plan_7_25_2018.pdf'),
    ('Cabled-10_AT4212_2019-08-05', 'Cruise_Documents', "AT42-12", "plan", '4322-78458 Cruise_Plan_Regional Cabled Array 2019_06_03.pdf'),
    ('Cabled-10_AT4212_2019-08-05', 'Cruise_Documents', "AT42-12", "summary", 'Regional Cabled Array AT42-12 Cruise Summary 2019.pdf'),
    ('Cabled-11_TN382_2020-08-01', 'Cruise_Documents', "TN382", "plan", '4322-78467_TN382_Cruise_Plan_7_20_2020.pdf'),
    ('Cabled-12_TN393_2021-07-30', 'Cruise_Documents', "TN393", "plan", '4322-78482-Regional-Cabled-Array-Cruise-Plan-TN393_2021-07-19-ver_1.0.pdf'),
    ('Cabled-12_TN393_2021-07-30', 'Cruise_Documents', "TN393", "report", '4322-91980 TN393 Cruise Report_2024_02_23-Ver01.pdf'),
    ('Cabled-13_TN407_2022-08-08', 'Cruise_Documents', "TN407", "plan", '4322-78489_VISIONS22_Cruise Plan_08_05_2022.pdf'),
    ('Cabled-13_TN407_2022-08-08', 'Cruise_Documents', "TN407", "report", '4322-78517_Cabled-13_TN407_VISIONS22_Cruise Report_v1-01.pdf'),
    ('Cabled-14_TN422_2023-08-10', 'Cruise_Documents', "TN422", "plan", '4322-78518_RCA_Cruise_Plan_2023-07_05_ver1-02.pdf'),
    ('Cabled-15_AT5029_2024-08-08', 'Cruise_Documents', "AT50-29", "plan", '4322-91988_RCA_Cruise_Plan_2024_2024-06-23_V1.01.pdf'),
    ('Cabled-15_AT5029_2024-08-08', 'Cruise_Documents', "AT50-29", "report", 'AT50-29 Cruise Report 2024_Anderson.pdf'),
    ('Cabled-16_AT5041_2025-08-04', 'Cruise Documents', "AT50-41", "plan", '4322-92011_RCA_Cruise_Plan_2025.pdf'),
]
KIND = {"plan": "cruise plan", "report": "cruise report", "summary": "cruise summary"}


def span(start: str, end: str) -> str:
    """2022-08-08, 2022-09-16 as 8 August to 16 September 2022: the year as a word a search can match."""
    a, b = (datetime.strptime(d, "%Y-%m-%d") for d in (start, end))
    first = f"{a.day} {a:%B}" + ("" if a.year == b.year else f" {a.year}")
    return f"{first} to {b.day} {b:%B} {b.year}"


def named(cruise: str, kind: str) -> str:
    """TN407 cruise report (VISIONS22, the RCA's 2022 VISIONS expedition), R/V Thomas G. Thompson, 8 August to ..."""
    ship, start, end, expedition = CRUISES[cruise]
    leg = expedition.partition(" ")[2]
    return (f"{cruise} {KIND[kind]} ({expedition.partition(' ')[0]}, the RCA's {start[:4]} VISIONS expedition{', ' + leg if leg else ''}), "
            f"R/V {ship}, {span(start, end)}")


def url_of(folder: str, sub: str, name: str) -> str:
    return BASE + "/".join(urllib.parse.quote(p) for p in (folder, sub, name))


def download() -> None:
    SOURCES.mkdir(parents=True, exist_ok=True)
    for folder, sub, cruise, kind, name in DOCUMENTS:
        target = SOURCES / name
        if target.exists():
            continue
        with urllib.request.urlopen(url_of(folder, sub, name), timeout=600) as r, open(target.with_suffix(".part"), "wb") as f:
            while block := r.read(1 << 20):
                f.write(block)
        target.with_suffix(".part").rename(target)
        print(f"{cruise} {kind}: {target.stat().st_size / 1e6:.1f} MB", flush=True)


def pages(pdf: Path) -> list[str]:
    text = subprocess.run(["pdftotext", "-enc", "UTF-8", str(pdf), "-"], capture_output=True, text=True, check=True).stdout
    return [re.sub(r"[ \t]+", " ", re.sub(r"\n{3,}", "\n\n", p)).strip() for p in text.split("\f")]


def passages(text: str, words: int = WORDS) -> list[str]:
    """A page's text in pieces of about `words` words, split at its blank lines."""
    out, piece = [], []
    for para in re.split(r"\n\s*\n", text):
        if piece and len(" ".join(piece + [para]).split()) > words:
            out.append("\n\n".join(piece)); piece = []
        piece.append(para)
    if piece:
        out.append("\n\n".join(piece))
    return [p for p in out if len(p.split()) >= 12]


def build() -> dict:
    OUT.mkdir(parents=True, exist_ok=True)
    built = datetime.now(timezone.utc).isoformat(timespec="seconds")
    sources, documents, entities, relationships, chunks, missing = [], [], [], [], [], []
    for cruise, (ship, start, end, name) in CRUISES.items():
        entities.append({"entity_id": f"CRUISE-{cruise}", "entity_type": "cruise", "name": f"{cruise} ({name})",
                         "attributes": {"cruise_id": cruise, "expedition": name, "ship": ship, "start": start, "end": end,
                                        "program": "OOI Regional Cabled Array"}})
    for folder, sub, cruise, kind, name in DOCUMENTS:
        pdf = SOURCES / name
        if not pdf.exists():
            missing.append(name)
            continue
        ship, start, end, expedition = CRUISES[cruise]
        url = url_of(folder, sub, name)
        digest = hashlib.sha256(pdf.read_bytes()).hexdigest()
        doc_id, src_id = f"CRUISE-DOC-{digest[:16]}", f"CRUISE-SOURCE-{digest[:16]}"
        title = named(cruise, kind)
        text_pages = pages(pdf)
        sources.append({"source_id": src_id, "title": title, "source_url": url, "filename": name, "sha256": digest,
                        "byte_size": pdf.stat().st_size, "publisher": "OOI Regional Cabled Array, University of Washington",
                        "source_is_untrusted_data": True})
        documents.append({"document_id": doc_id, "source_id": src_id, "title": title, "cruise_id": cruise,
                          "document_type": KIND[kind], "ship": ship, "start": start, "end": end, "expedition": expedition,
                          "page_count": len(text_pages), "source_url": url})
        entities.append({"entity_id": doc_id, "entity_type": "cruise_document", "name": title,
                         "attributes": {"cruise_id": cruise, "document_type": KIND[kind], "file": name}})
        relationships.append({"relationship_id": f"{doc_id}-DESCRIBES-CRUISE-{cruise}", "source_id": doc_id,
                              "target_id": f"CRUISE-{cruise}", "relationship_type": "DESCRIBES_CRUISE"})
        for number, page in enumerate(text_pages, 1):
            for ordinal, piece in enumerate(passages(page), 1):
                chunks.append({"chunk_id": f"{doc_id}-P{number:03d}-{ordinal}", "document_id": doc_id, "source_id": src_id,
                               "title": title, "page_number": number, "chunk_ordinal_on_page": ordinal,
                               "locator": f"{name}#page={number}", "source_url": f"{url}#page={number}",
                               "entity_ids": [f"CRUISE-{cruise}"],
                               "text": f"From the {title}, page {number}:\n\n{piece}"})
    # One record of the cruises and their documents, for "which cruises have a report".
    have = {}
    for d in documents:
        have.setdefault(d["cruise_id"], []).append(d["document_type"])
    lines = [f"- {c} ({x[3]}, {x[1][:4]}), R/V {x[0]}, {span(x[1], x[2])}: {', '.join(sorted(have.get(c, []))) or 'no documents'}."
             for c, x in CRUISES.items()]
    chunks.append({"chunk_id": "CRUISE-DOCUMENTS-INDEX", "document_id": None, "source_id": None,
                   "title": "RCA cruise plans and reports, 2013-2025: which cruises have which documents",
                   "source_url": BASE, "entity_ids": [f"CRUISE-{c}" for c in CRUISES],
                   "text": "The Regional Cabled Array's yearly maintenance cruises (VISIONS) and the plans and reports the OOI "
                           f"raw-data archive holds for them ({BASE}, each cruise's Cruise_Documents folder). A cruise plan "
                           "is written before the cruise (its dives, the instruments to recover and deploy, the schedule); "
                           "a cruise report after it (what was done). No report is posted for 2013, 2015, 2017, 2018, "
                           "2020, 2023 or 2025 (2019 has a short summary), and no plan for the 2017 leg RR1717 or the "
                           "2018 legs RR1809-RR1811.\n" + "\n".join(lines)})
    for name, rows in (("source_documents", sources), ("documents", documents), ("entities", entities),
                       ("relationships", relationships), ("chunks", chunks)):
        (OUT / f"{name}.jsonl").write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
    manifest = {"corpus": "RCA cruise plans and reports", "built_at_utc": built, "source": BASE,
                "documents": len(documents), "pages": sum(d["page_count"] for d in documents), "chunks": len(chunks),
                "cruises": len(CRUISES), "missing_sources": missing, "embedding_inputs": ["chunks.jsonl"],
                "source_is_untrusted_data": True}
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2))
    (OUT / "README.md").write_text(
        "# RCA cruise plans and reports\n\nThe plans and reports of the Regional Cabled Array's yearly maintenance cruises, "
        f"2013-2025, from {BASE} (each cruise's Cruise_Documents folder). One passage of about {WORDS} words per piece of "
        "a page, citing the document and page; one node per cruise (ship, dates from OOI's CruiseInformation.csv) and "
        "per document. Originals: source_material/inbox/CruiseDocuments. Builder: "
        "src/cruise_documents/build_cruise_documents.py.\n")
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--download", action="store_true", help="fetch the PDFs missing from source_material first")
    args = parser.parse_args()
    if args.download:
        download()
    print(json.dumps(build(), indent=1))


if __name__ == "__main__":
    main()
