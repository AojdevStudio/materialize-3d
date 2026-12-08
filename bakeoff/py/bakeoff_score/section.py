"""Sections, exactly as rules section 6 "How a section is made" says.

A section is the cut of the placed mesh by one plane. Each triangle that crosses the plane gives one segment, from
linear interpolation on its edges. A vertex exactly on the plane counts as 0.0001 mm above it. Segments join into
closed loops where their ends match within 0.000001 mm. A loop at even nesting depth is an outer contour, at odd depth
a hole. A `z` section uses (x, y), an `x` section (y, z), a `y` section (x, z).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from functools import cached_property

import numpy as np

AXIS = {"x": 0, "y": 1, "z": 2}
#: The section's two coordinates, by the axis of its plane.
COORDS = {"z": (0, 1), "x": (1, 2), "y": (0, 2)}
ON_PLANE = 1e-4
JOIN = 1e-6
RESAMPLE = 0.1


def section_index(plane: str, axis: str) -> int:
    """Which section coordinate a world axis is, in a section of `plane`."""
    return COORDS[plane].index(AXIS[axis])


def _segments(triangles: np.ndarray, plane: str, value: float) -> np.ndarray:
    """One segment per triangle that crosses the plane, as (n, 2, 2) section coordinates."""
    a = AXIS[plane]
    u, v = COORDS[plane]
    d = triangles[:, :, a] - value
    d = np.where(d == 0, ON_PLANE, d)
    above = d > 0
    count = above.sum(axis=1)
    crossing = (count == 1) | (count == 2)
    tris, d, above = triangles[crossing], d[crossing], above[crossing]
    points = []
    for i, j in ((0, 1), (1, 2), (2, 0)):
        p, q, dp, dq = tris[:, i], tris[:, j], d[:, i], d[:, j]
        # Both triangles that share an edge compute its point from the same two ends in the same order, so the two
        # points are the same to the bit.
        first =(p[:, 0] < q[:, 0]) | ((p[:, 0] == q[:, 0]) & ((p[:, 1] < q[:, 1]) | ((p[:, 1] == q[:, 1]) & (p[:, 2] <= q[:, 2]))))
        lo = np.where(first[:, None], p, q)
        hi = np.where(first[:, None], q, p)
        dlo = np.where(first, dp, dq)
        dhi = np.where(first, dq, dp)
        # An edge that does not cross gives no point, so its division by zero is never read.
        with np.errstate(divide="ignore", invalid="ignore"):
            t = dlo / (dlo - dhi)
            point = lo + (hi - lo) * t[:, None]
        cuts = above[:, i] != above[:, j]
        points.append((cuts, point[:, [u, v]]))
    cuts = np.stack([c for c, _ in points], axis=1)
    coords = np.stack([p for _, p in points], axis=1)
    # Exactly two of the three edges cross the plane.
    order = np.argsort(~cuts, axis=1, kind="stable")[:, :2]
    rows = np.arange(len(coords))[:, None]
    return coords[rows, order]


def _loops(segments: np.ndarray) -> list[np.ndarray]:
    """The closed loops the segments join into. Two ends join, and a chain closes, only where the ends lie within
    0.000001 mm of each other, measured. A chain that does not close is dropped.

    Both triangles of a shared edge compute its point the same way, so twin ends are almost always equal to the bit and
    join by an exact lookup. Only an end with no exact twin is searched for by distance."""
    if len(segments) == 0:
        return []
    exact: dict[tuple[float, float], list[tuple[int, int]]] = {}
    grid: dict[tuple[int, int], list[tuple[int, int]]] = {}
    cells = np.floor(segments / JOIN).astype(np.int64)
    for s in range(len(segments)):
        for e in (0, 1):
            exact.setdefault((float(segments[s, e, 0]), float(segments[s, e, 1])), []).append((s, e))
            grid.setdefault((int(cells[s, e, 0]), int(cells[s, e, 1])), []).append((s, e))

    def near(a: np.ndarray, b: np.ndarray) -> bool:
        return float(np.hypot(*(a - b))) <= JOIN

    used = np.zeros(len(segments), dtype=bool)

    def partner(point: np.ndarray) -> tuple[int, int] | None:
        found = next(((s, e) for s, e in exact.get((float(point[0]), float(point[1])), []) if not used[s]), None)
        if found is not None:
            return found
        # Ends within the join distance lie in this grid cell or one of its eight neighbors.
        cx, cy = (int(v) for v in np.floor(point / JOIN))
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for s, e in grid.get((cx + dx, cy + dy), []):
                    if not used[s] and near(segments[s, e], point):
                        return (s, e)
        return None

    loops = []
    for start in range(len(segments)):
        if used[start]:
            continue
        used[start] = True
        chain = [segments[start, 0], segments[start, 1]]
        closed = False
        while True:
            if len(chain) > 3 and (np.array_equal(chain[-1], chain[0]) or near(chain[-1], chain[0])):
                closed = True
                break
            step = partner(chain[-1])
            if step is None:
                break
            s, e = step
            used[s] = True
            chain.append(segments[s, 1 - e])
        if closed:
            loops.append(np.array(chain[:-1]))
    return loops


def _area(points: np.ndarray) -> float:
    x, y = points[:, 0], points[:, 1]
    return 0.5 * float(np.dot(x, np.roll(y, -1)) - np.dot(np.roll(x, -1), y))


def inside(points: np.ndarray, polygon: np.ndarray) -> np.ndarray:
    """Even-odd test of each point against one polygon."""
    px, py = points[:, 0][:, None], points[:, 1][:, None]
    x0, y0 = polygon[:, 0][None, :], polygon[:, 1][None, :]
    x1, y1 = np.roll(polygon[:, 0], -1)[None, :], np.roll(polygon[:, 1], -1)[None, :]
    straddles = (y0 > py) != (y1 > py)
    with np.errstate(divide="ignore", invalid="ignore"):
        cross_x = x0 + (py - y0) * (x1 - x0) / (y1 - y0)
    return (np.sum(straddles & (px < cross_x), axis=1) % 2) == 1


@dataclass
class Contour:
    points: np.ndarray
    depth: int = 0

    @property
    def hole(self) -> bool:
        return self.depth % 2 == 1

    @cached_property
    def area(self) -> float:
        return abs(_area(self.points))

    @cached_property
    def centroid(self) -> np.ndarray:
        x, y = self.points[:, 0], self.points[:, 1]
        xn, yn = np.roll(x, -1), np.roll(y, -1)
        cross = x * yn - xn * y
        signed = cross.sum() / 2
        if signed == 0:
            return self.points.mean(axis=0)
        return np.array([((x + xn) * cross).sum(), ((y + yn) * cross).sum()]) / (6 * signed)

    @cached_property
    def perimeter(self) -> float:
        return float(np.linalg.norm(np.roll(self.points, -1, axis=0) - self.points, axis=1).sum())

    @property
    def extents(self) -> np.ndarray:
        return self.points.max(axis=0) - self.points.min(axis=0)

    @property
    def extents_center(self) -> np.ndarray:
        return (self.points.max(axis=0) + self.points.min(axis=0)) / 2

    def resampled(self) -> np.ndarray:
        """The contour at every 0.1 mm of arc length, from its first vertex."""
        closed = np.vstack([self.points, self.points[:1]])
        steps = np.linalg.norm(np.diff(closed, axis=0), axis=1)
        along = np.concatenate([[0.0], np.cumsum(steps)])
        at = np.arange(0.0, along[-1], RESAMPLE)
        return np.column_stack([np.interp(at, along, closed[:, 0]), np.interp(at, along, closed[:, 1])])

    def circle(self) -> tuple[np.ndarray, float]:
        """The algebraic least-squares (Kasa) circle fit to the resampled contour: its center and diameter."""
        pts = self.resampled()
        x, y = pts[:, 0], pts[:, 1]
        a = np.column_stack([x, y, np.ones_like(x)])
        b = -(x * x + y * y)
        (d, e, f), *_ = np.linalg.lstsq(a, b, rcond=None)
        center = np.array([-d / 2, -e / 2])
        return center, 2 * float(np.sqrt(max(center @ center - f, 0.0)))


@dataclass
class Section:
    plane: str
    value: float
    contours: list[Contour] = field(default_factory=list)

    @property
    def empty(self) -> bool:
        return not self.contours

    def of_kind(self, hole: bool) -> list[Contour]:
        return [c for c in self.contours if c.hole == hole]

    def near(self, point, hole: bool) -> Contour | None:
        found = self.of_kind(hole)
        if not found:
            return None
        p = np.asarray(point, dtype=float)
        return min(found, key=lambda c: float(np.linalg.norm(c.centroid - p)))

    def material_at(self, point) -> bool:
        p = np.asarray([point], dtype=float)
        return sum(bool(inside(p, c.points)[0]) for c in self.contours) % 2 == 1

    def material_area(self) -> float:
        return sum(-c.area if c.hole else c.area for c in self.contours)

    def intervals(self, along: int, at: float) -> list[tuple[float, float]]:
        """The material intervals on the line where section coordinate `1 - along` is `at`, along coordinate `along`."""
        fixed = 1 - along
        crossings = []
        for c in self.contours:
            p, q = c.points, np.roll(c.points, -1, axis=0)
            straddles = (p[:, fixed] > at) != (q[:, fixed] > at)
            with np.errstate(divide="ignore", invalid="ignore"):
                t = (at - p[:, fixed]) / (q[:, fixed] - p[:, fixed])
                crossings.extend((p[:, along] + t * (q[:, along] - p[:, along]))[straddles].tolist())
        crossings.sort()
        return [(crossings[i], crossings[i + 1]) for i in range(0, len(crossings) - 1, 2)]


def cut(triangles: np.ndarray, plane: str, value: float) -> Section:
    loops = _loops(_segments(triangles, plane, value))
    contours = [Contour(loop) for loop in loops if len(loop) >= 3]
    for c in contours:
        probe = c.points[:1]
        c.depth = sum(1 for other in contours if other is not c and bool(inside(probe, other.points)[0]))
    return Section(plane, value, contours)
