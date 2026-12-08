"""The probes of rules section 6, each built exactly as the table says, on a placed part.

Every probe returns one result: its numbers, each with its measured value, its expected value, its error, and whether
it passed, and whether a measurement was missing. Lengths carry a signed error in mm. A center carries its distance
from the expected point as its error. Angles carry their error in degrees, marked as such. Pass-or-fail probes carry
their measured value and no error.
"""

from __future__ import annotations

import math
from typing import Any, Callable

import numpy as np

from .mesh import Part
from .section import AXIS, COORDS, ON_PLANE, Section, cut, section_index

Spec = dict[str, Any]

#: The thread probe's sample step along z, and the crest run width the rules give.
THREAD_STEP = 0.01
CREST_RUN = 0.05
#: The gauge is a polygon of this many sides with the circle's area, so its overlap differs from the true cylinder's by
#: far less than the 0.5 mm³ the probe allows.
GAUGE_SEGMENTS = 4096


def value(name: str, measured: float | None, expect: Any = None, tol: float | None = None, unit: str | None = "mm", error: float | None = None, passed: bool | None = None) -> dict:
    """One number of a probe. With `tol` and no `error`, the error is measured minus expected."""
    if measured is None:
        return {"name": name, "measured": None, "expect": expect, "error": None, "unit": unit, "pass": False, "missing": True}
    if error is None and tol is not None and expect is not None:
        error = float(measured) - float(expect)
    if passed is None:
        passed = error is not None and tol is not None and abs(error) <= tol + 1e-12
    return {"name": name, "measured": measured, "expect": expect, "error": error, "unit": unit, "pass": bool(passed), "missing": False}


def result(spec: Spec, values: list[dict], detail: str | None = None) -> dict:
    return {
        "probe": spec["probe"],
        "spec": spec,
        "pass": bool(values) and all(v["pass"] for v in values),
        "missing": sum(1 for v in values if v["missing"]),
        "values": values,
        "detail": detail,
    }


def section_of(part: Part, where: dict) -> Section:
    ((plane, at),) = where.items()
    if plane == "z_from_top":
        return cut(part.triangles, "z", part.top - at)
    return cut(part.triangles, plane, at)


def plane_of(where: dict) -> str:
    ((plane, _),) = where.items()
    return "z" if plane == "z_from_top" else plane


def center_value(name: str, measured: np.ndarray | None, expect, tol: float) -> dict:
    if measured is None:
        return value(name, None, expect, unit="mm")
    distance = float(np.linalg.norm(np.asarray(measured) - np.asarray(expect, dtype=float)))
    return value(name, [float(m) for m in measured], expect, tol, error=distance, passed=distance <= tol + 1e-12)


def _turn(a: np.ndarray, b: np.ndarray, c: np.ndarray) -> float:
    return float((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))


def hull(points: np.ndarray) -> np.ndarray:
    """The 2D convex hull, by the monotone chain."""
    pts = np.unique(points, axis=0)
    if len(pts) < 3:
        return pts
    order = np.lexsort((pts[:, 1], pts[:, 0]))
    pts = pts[order]

    def half(seq):
        out: list[np.ndarray] = []
        for p in seq:
            while len(out) >= 2 and _turn(out[-2], out[-1], p) <= 0:
                out.pop()
            out.append(p)
        return out

    lower, upper = half(pts), half(pts[::-1])
    return np.array(lower[:-1] + upper[:-1])


def diameter(points: np.ndarray) -> float:
    """The largest distance between two of the points."""
    h = hull(points)
    if len(h) < 2:
        return 0.0
    best = 0.0
    for start in range(0, len(h), 512):
        block = h[start : start + 512]
        d = np.linalg.norm(block[:, None, :] - h[None, :, :], axis=2)
        best = max(best, float(d.max()))
    return best


def outer_points(section: Section) -> np.ndarray | None:
    outers = section.of_kind(hole=False)
    return None if not outers else np.vstack([c.points for c in outers])


# The probes, by name.


def bbox(part: Part, spec: Spec) -> dict:
    pts = part.triangles.reshape(-1, 3)
    extents = pts.max(axis=0) - pts.min(axis=0)
    return result(spec, [value(axis, float(extents[i]), spec["expect"][i], spec["tol"]) for i, axis in enumerate("xyz")])


def extent(part: Part, spec: Spec) -> dict:
    pts = part.triangles.reshape(-1, 3)[:, AXIS[spec["axis"]]]
    return result(spec, [value(spec["axis"], float(pts.max() - pts.min()), spec["expect"], spec["tol"])])


def footprint_within(part: Part, spec: Spec) -> dict:
    h = hull(part.triangles.reshape(-1, 3)[:, :2])
    limit = np.sort(np.asarray(spec["max"], dtype=float)) + 0.1
    best: tuple[float, float, list[float]] | None = None
    for step in range(360):
        angle = math.radians(step * 0.5)
        rot = np.array([[math.cos(angle), -math.sin(angle)], [math.sin(angle), math.cos(angle)]])
        turned = h @ rot.T
        ext = np.sort(turned.max(axis=0) - turned.min(axis=0))
        over = float(np.max(ext - limit))
        if best is None or over < best[0]:
            best = (over, step * 0.5, ext.tolist())
    assert best is not None
    over, angle, ext = best
    return result(spec, [value("fits", {"angle": angle, "extents": ext}, spec["max"], unit=None, passed=over <= 1e-9)])


def max_caliper(part: Part, spec: Spec) -> dict:
    if "section" in spec:
        pts = outer_points(section_of(part, spec["section"]))
        measured = None if pts is None else diameter(pts)
    else:
        found = [outer_points(cut(part.triangles, "z", z)) for z in np.arange(0.25, part.top + 1e-9, 0.5)]
        found = [p for p in found if p is not None]
        measured = max((diameter(p) for p in found), default=None)
    return result(spec, [value("caliper", measured, spec["expect"], spec["tol"])])


def hole_circle(part: Part, spec: Spec) -> dict:
    hole = section_of(part, spec["section"]).near(spec["near"], hole=True)
    if hole is None:
        values = [value("diameter", None, spec["diameter"])]
        if "center" in spec:
            values.append(value("center", None, spec["center"]))
        return result(spec, values, "missing")
    center, dia = hole.circle()
    values = [value("diameter", dia, spec["diameter"], spec["tol"])]
    if "center" in spec:
        values.append(center_value("center", center, spec["center"], spec["tol"]))
    return result(spec, values)


def _extents(contour, spec: Spec, axes: tuple[str, str]) -> dict:
    if contour is None:
        values = [value(a, None, e) for a, e in zip(axes, spec["expect"])]
        if "center" in spec:
            values.append(value("center", None, spec["center"]))
        return result(spec, values, "missing")
    ext = contour.extents
    values = [value(a, float(ext[i]), spec["expect"][i], spec["tol"]) for i, a in enumerate(axes)]
    if "center" in spec:
        values.append(center_value("center", contour.extents_center, spec["center"], spec["tol"]))
    return result(spec, values)


def section_axes(where: dict) -> tuple[str, str]:
    plane = plane_of(where)
    return tuple("xyz"[i] for i in COORDS[plane])  # type: ignore[return-value]


def hole_extents(part: Part, spec: Spec) -> dict:
    hole = section_of(part, spec["section"]).near(spec["near"], hole=True)
    return _extents(hole, spec, section_axes(spec["section"]))


def outer_extents(part: Part, spec: Spec) -> dict:
    outer = section_of(part, spec["section"]).near(spec["near"], hole=False)
    return _extents(outer, spec, section_axes(spec["section"]))


def no_hole(part: Part, spec: Spec) -> dict:
    section = section_of(part, spec["section"])
    if section.empty:
        return result(spec, [value("nearest_hole", None, unit=None)], "missing")
    p = np.asarray(spec["near"], dtype=float)
    distances = [float(np.linalg.norm(h.centroid - p)) for h in section.of_kind(hole=True)]
    nearest = min(distances, default=None)
    # A section with no hole at all passes: its measured value says so.
    measured = "none" if nearest is None else nearest
    passed = nearest is None or nearest > spec["radius"]
    return result(spec, [value("nearest_hole", measured, spec["radius"], unit=None, passed=passed)])


def _found_holes(section: Section, low: float, high: float) -> list[tuple[np.ndarray, float]]:
    found = []
    for h in section.of_kind(hole=True):
        center, dia = h.circle()
        if low <= dia <= high:
            found.append((center, dia))
    return found


def holes(part: Part, spec: Spec) -> dict:
    tol = spec["tol"]
    section = section_of(part, spec["section"])
    low, high = spec["diameter_range"]
    found = _found_holes(section, low, high)
    values = [value("count", len(found), spec["count"], unit=None, passed=len(found) == spec["count"])]
    if not found:
        values.append(value("diameter", None, spec["diameter"]))
        return result(spec, values, "missing")
    centers = np.array([c for c, _ in found])
    for i, (_, dia) in enumerate(found):
        values.append(value(f"diameter[{i}]", dia, spec["diameter"], tol["diameter"]))
    if "open_at" in spec:
        other = cut(part.triangles, "z", spec["open_at"])
        ends = np.array([h.centroid for h in other.of_kind(hole=True)]).reshape(-1, 2)
        for i, c in enumerate(centers):
            nearest = float(np.min(np.linalg.norm(ends - c, axis=1))) if len(ends) else None
            values.append(value(f"open_at[{i}]", nearest, 1.0, unit=None, passed=nearest is not None and nearest <= 1.0))
    if "ends_by" in spec:
        other = cut(part.triangles, "z", spec["ends_by"])
        ends = np.array([h.centroid for h in other.of_kind(hole=True)]).reshape(-1, 2)
        for i, c in enumerate(centers):
            nearest = float(np.min(np.linalg.norm(ends - c, axis=1))) if len(ends) else None
            # A section with no hole at all is a hole that ended: it passes, and its measured value says so.
            values.append(value(f"ends_by[{i}]", "none" if nearest is None else nearest, 1.5, unit=None, passed=nearest is None or nearest > 1.5))
    if "centers" in spec:
        for i, expect in enumerate(spec["centers"]):
            d = np.linalg.norm(centers - np.asarray(expect, dtype=float), axis=1)
            values.append(center_value(f"center[{i}]", centers[int(np.argmin(d))], expect, tol["centers"]))
    if "spacing" in spec:
        span = centers.max(axis=0) - centers.min(axis=0)
        values += [value(f"spacing.{a}", float(span[i]), spec["spacing"][i], tol["spacing"]) for i, a in enumerate("xy")]
    if "radii" in spec or "angle_gaps" in spec:
        middle = centers[int(np.argmin(np.linalg.norm(centers, axis=1)))]
        offsets = centers - middle
        distances = np.linalg.norm(offsets, axis=1)
        if "radii" in spec:
            measured = sorted(distances.tolist())
            expect = sorted(spec["radii"])
            for i in range(max(len(measured), len(expect))):
                m = measured[i] if i < len(measured) else None
                e = expect[i] if i < len(expect) else None
                if m is None or e is None:
                    values.append(value(f"radius[{i}]", None, e))
                else:
                    values.append(value(f"radius[{i}]", m, e, tol["radii"]))
        if "angle_gaps" in spec:
            others = offsets[distances > 0]
            angles = sorted(math.degrees(math.atan2(y, x)) % 360 for x, y in others)
            gaps = [b - a for a, b in zip(angles, angles[1:])] + ([angles[0] + 360 - angles[-1]] if angles else [])
            expect = spec["angle_gaps"]
            for i in range(max(len(gaps), len(expect))):
                m = gaps[i] if i < len(gaps) else None
                e = expect[i] if i < len(expect) else None
                if m is None or e is None:
                    values.append(value(f"angle_gap[{i}]", None, e, unit="deg"))
                else:
                    values.append(value(f"angle_gap[{i}]", m, e, tol["angle_gaps"], unit="deg"))
    return result(spec, values)


def wall(part: Part, spec: Spec) -> dict:
    section = section_of(part, spec["section"])
    outer = section.near([0, 0], hole=False)
    hole = section.near([0, 0], hole=True)
    if outer is None or hole is None:
        return result(spec, [value("wall", None, spec["expect"])], "missing")
    measured = (outer.area - hole.area) / ((outer.perimeter + hole.perimeter) / 2)
    return result(spec, [value("wall", measured, spec["expect"], spec["tol"])])


def base_area(part: Part, spec: Spec) -> dict:
    section = cut(part.triangles, "z", 0.05)
    if section.empty:
        return result(spec, [value("area", None, spec["min_area"], unit=None)], "missing")
    area = section.material_area()
    return result(spec, [value("area", area, spec["min_area"], unit=None, passed=area >= spec["min_area"])])


def point_inside(part: Part, spec: Spec) -> dict:
    section = section_of(part, spec["section"])
    if section.empty:
        return result(spec, [value("inside", None, spec["expect"], unit=None)], "missing: the section is empty")
    measured = section.material_at(spec["point"])
    return result(spec, [value("inside", measured, spec["expect"], unit=None, passed=measured == spec["expect"])])


def line_gap(part: Part, spec: Spec) -> dict:
    where = spec["section"]
    section = section_of(part, where)
    plane = plane_of(where)
    along = section_index(plane, spec["along"])
    intervals = section.intervals(along, spec["at"])
    near = spec["near"]
    gap = None
    for (_, a_end), (b_start, _) in zip(intervals, intervals[1:]):
        if a_end < near < b_start:
            gap = b_start - a_end
    return result(spec, [value("gap", gap, spec["expect"], spec["tol"])])


def line_first(part: Part, spec: Spec) -> dict:
    values = []
    for i, (x, y) in enumerate(spec["xys"]):
        section = cut(part.triangles, "x", x)
        intervals = section.intervals(section_index("x", "z"), y)
        # Material that ends at `from` does not reach above it: as a vertex on a section plane counts 0.0001 mm above
        # it, `from` is read 0.0001 mm up, so a surface lying exactly there is not where material starts.
        start_at = spec["from"] + ON_PLANE
        starts = [max(lo, spec["from"]) for lo, hi in intervals if hi > start_at]
        first = min(starts, default=None)
        passed = first is not None and spec["min"] <= first <= spec["max"]
        values.append(value(f"first[{i}]", first, [spec["min"], spec["max"]], unit=None, passed=passed))
    return result(spec, values)


def gauge_clear(part: Part, spec: Spec) -> dict:
    import manifold3d

    solid = part.solid()
    if solid.status().name != "NoError":
        return result(spec, [value("overlap", None, 0.5, unit=None)], f"the part is not a valid solid: {solid.status().name}")
    r = spec["diameter"] / 2
    side = 2 * math.pi / GAUGE_SEGMENTS
    r *= math.sqrt(side / math.sin(side))
    gauge = manifold3d.Manifold.cylinder(spec["length"], r, r, GAUGE_SEGMENTS, True)
    turn = {"x": [0, 90, 0], "y": [90, 0, 0], "z": [0, 0, 0]}[spec["axis"]]
    gauge = gauge.rotate(turn).translate(list(map(float, spec["center"])))
    overlap = float((solid ^ gauge).volume())
    return result(spec, [value("overlap", overlap, 0.5, unit=None, passed=overlap <= 0.5)])


def _crests(z: np.ndarray, r: np.ndarray, internal: bool) -> list[float]:
    """Crest heights in one series: local minima of radius for an internal thread, maxima for an external one. A run of
    points within 0.05 mm of the crest radius counts as one crest at its middle z.

    A facet can leave a small dip on a flank. Its run then reaches the lower points of the real crest, so a local
    extreme counts only when it is the extreme of its own run. Runs that overlap are one crest."""
    s = r if internal else -r
    n = len(s)
    runs: list[tuple[int, int]] = []
    i = 0
    while i < n:
        j = i
        while j + 1 < n and abs(s[j + 1] - s[i]) < 1e-9:
            j += 1
        if i > 0 and j < n - 1 and s[i] < s[i - 1] and s[i] < s[j + 1]:
            lo, hi = i, j
            while lo > 0 and s[lo - 1] <= s[i] + CREST_RUN:
                lo -= 1
            while hi < n - 1 and s[hi + 1] <= s[i] + CREST_RUN:
                hi += 1
            # A run that reaches either end of the series may be a cut-off crest, so it is not one.
            if lo > 0 and hi < n - 1 and s[lo : hi + 1].min() >= s[i] - 1e-12:
                runs.append((lo, hi))
        i = j + 1
    merged: list[list[int]] = []
    for lo, hi in sorted(runs):
        if merged and lo <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], hi)
        else:
            merged.append([lo, hi])
    return [float((z[lo] + z[hi]) / 2) for lo, hi in merged]


def thread(part: Part, spec: Spec) -> dict:
    internal = spec["kind"] == "internal"
    band_lo, band_hi = spec["radius_band"]
    z_lo, z_hi = spec["z_range"]
    tol = spec["tol"]
    zs = np.arange(z_lo, z_hi + 1e-9, THREAD_STEP)
    radii_all: list[float] = []
    crests: list[list[float]] = []
    for k in range(8):
        angle = math.radians(45 * k)
        c, s = math.cos(-angle), math.sin(-angle)
        turned = part.triangles.copy()
        x, y = part.triangles[:, :, 0], part.triangles[:, :, 1]
        turned[:, :, 0], turned[:, :, 1] = x * c - y * s, x * s + y * c
        section = cut(turned, "y", 0.0)
        def nearest(zv: float) -> float | None:
            """The radius of the boundary nearest the axis at height `zv`, within the band."""
            hits = [x for lo, hi in section.intervals(0, zv) for x in (lo, hi) if band_lo <= x <= band_hi]
            return min(hits) if hits else None

        series = np.full(len(zs), np.nan)
        for i, zv in enumerate(zs):
            r = nearest(zv)
            if r is not None:
                series[i] = r
        # The nearest boundary's own vertices hold its true extremes, which samples between them can miss. A vertex
        # counts only when it lies on that boundary: within 0.05 mm of the sampled profile at its height, far less
        # than any texture farther out in the band, so a grip is never read as thread.
        points = np.vstack([c.points for c in section.contours]) if section.contours else np.empty((0, 2))
        x, z = points[:, 0], points[:, 1]
        candidate = (x >= band_lo) & (x <= band_hi) & (z >= z_lo) & (z <= z_hi)
        step = np.clip(np.floor((z[candidate] - z_lo) / THREAD_STEP).astype(int), 0, len(zs) - 1)
        after = np.clip(step + 1, 0, len(zs) - 1)
        profile = np.fmax(series[step], series[after])
        on_boundary = ~np.isnan(profile) & (x[candidate] <= profile + CREST_RUN)
        radii_all += x[candidate][on_boundary].tolist()
        valid = ~np.isnan(series)
        radii_all += series[valid].tolist()
        found: list[float] = []
        start = None
        for i in range(len(zs) + 1):
            if i < len(zs) and valid[i]:
                start = i if start is None else start
            elif start is not None:
                found += _crests(zs[start:i], series[start:i], internal)
                start = None
        crests.append(found)
    gaps = [b - a for found in crests for a, b in zip(found, found[1:])]
    detail = f"crests per section: {[len(c) for c in crests]}"
    if not radii_all:
        return result(spec, [value(name, None, spec[name]) for name in ("minor", "major", "pitch", "phase")], "missing: no boundary in the band")
    values = [
        value("minor", 2 * min(radii_all), spec["minor"], tol["minor"]),
        value("major", 2 * max(radii_all), spec["major"], tol["major"]),
    ]
    pitch = float(np.median(gaps)) if gaps else None
    if pitch is None or pitch <= 0:
        # A plain bore has no crests: its diameters stand, its pitch and phase are missing.
        return result(spec, values + [value("pitch", pitch, spec["pitch"], tol["pitch"]), value("phase", None, spec["phase"])], detail)
    shifts = []
    for k in range(8):
        here, after = crests[k], crests[(k + 1) % 8]
        for zc in here:
            if after:
                shifts.append(min((z2 - zc) % pitch for z2 in after))
    values += [
        value("pitch", pitch, spec["pitch"], tol["pitch"]),
        value("phase", float(np.median(shifts)) if shifts else None, spec["phase"], tol["phase"]),
    ]
    return result(spec, values, detail)


PROBES: dict[str, Callable[[Part, Spec], dict]] = {
    "bbox": bbox,
    "extent": extent,
    "footprint_within": footprint_within,
    "max_caliper": max_caliper,
    "hole_circle": hole_circle,
    "hole_extents": hole_extents,
    "outer_extents": outer_extents,
    "no_hole": no_hole,
    "holes": holes,
    "wall": wall,
    "base_area": base_area,
    "point_inside": point_inside,
    "line_gap": line_gap,
    "line_first": line_first,
    "gauge_clear": gauge_clear,
    "thread": thread,
}


def run_probe(part: Part, spec: Spec) -> dict:
    """One probe. A probe that throws on a broken mesh fails as missing, with the error, so one part cannot stop the rest."""
    try:
        return PROBES[spec["probe"]](part, spec)
    except Exception as error:  # noqa: BLE001 - a broken mesh is the run's fault, recorded, never the scorer's crash
        return result(spec, [value(spec["probe"], None, unit=None)], f"error: {type(error).__name__}: {error}")
