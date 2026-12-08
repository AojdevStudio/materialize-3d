"""The scorer's command line. Each command reads one JSON request on stdin and prints one JSON answer.

- `parts`: `{"dir": ..., "parts": [...], "probes": {part: [spec, ...]}}` gives, per part, its sha256, the closed-solid
  check (rules section 3, item 3), its placement (section 5), and every probe (section 6).
- `threemf`: `{"path": ...}` gives the 3MF's plates with G-code and the sliced object count of each.
- `versions`: the scorer's own package versions, for the record.
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
import zipfile
from importlib.metadata import version
from pathlib import Path
from xml.etree import ElementTree

from .mesh import Part, closed_solid, read_stl
from .probes import run_probe


def versions() -> dict:
    return {"python": sys.version.split()[0], "manifold3d": version("manifold3d"), "numpy": version("numpy")}


def parts(request: dict) -> dict:
    folder = Path(request["dir"])
    out = {}
    for name in request["parts"]:
        path = folder / name
        if not path.is_file():
            out[name] = {"exists": False}
            continue
        entry: dict = {"exists": True, "sha256": None}
        try:
            entry["sha256"] = hashlib.sha256(path.read_bytes()).hexdigest()
            entry["closed"] = closed_solid(read_stl(path)).to_json()
            part = Part.load(path)
        except Exception as error:  # noqa: BLE001 - an unreadable STL is the run's failure, recorded
            entry["closed"] = {"pass": False, "status": f"unreadable: {error}"}
            entry["probes"] = [{"probe": s["probe"], "spec": s, "pass": False, "missing": 1, "values": [], "detail": "unreadable STL"} for s in request["probes"].get(name, [])]
            out[name] = entry
            continue
        entry["placement"] = {"offset": part.offset.tolist(), "top": part.top}
        entry["probes"] = [run_probe(part, spec) for spec in request["probes"].get(name, [])]
        out[name] = entry
    return {"versions": versions(), "parts": out}


def threemf(request: dict) -> dict:
    """The 3MF's plates with G-code, and each plate's sliced objects. A file that is not a readable 3MF says so in
    `error`, which fails the check that reads it, and never stops the scorer."""
    path = Path(request["path"])
    digest = hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None
    try:
        with zipfile.ZipFile(path) as archive:
            names = archive.namelist()
            gcode = sorted(n for n in names if re.fullmatch(r"Metadata/plate_\d+\.gcode", n))
            info = ElementTree.fromstring(archive.read("Metadata/slice_info.config"))
    except (OSError, zipfile.BadZipFile, KeyError, ElementTree.ParseError) as error:
        return {"sha256": digest, "error": f"{type(error).__name__}: {error}", "gcodePlates": [], "plates": []}
    plates = []
    for plate in info.iter("plate"):
        index = next((m.get("value") for m in plate.iter("metadata") if m.get("key") == "index"), None)
        objects = sum(1 for o in plate.iter("object") if o.get("skipped") != "true")
        plates.append({"index": index, "objects": objects})
    return {"sha256": digest, "error": None, "gcodePlates": gcode, "plates": plates}


COMMANDS = {"parts": parts, "threemf": threemf, "versions": lambda _: versions()}


def main() -> None:
    command = sys.argv[1]
    request = json.load(sys.stdin) if command != "versions" else {}
    # JSON has no NaN or infinity: a value like that is a scorer bug, so it fails here instead of reaching the harness.
    json.dump(COMMANDS[command](request), sys.stdout, allow_nan=False)


if __name__ == "__main__":
    main()
