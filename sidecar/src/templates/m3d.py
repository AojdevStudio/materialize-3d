# MIT License
#
# Copyright (c) 2026 Ossie Irondi
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in all
# copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.

"""Materialize 3D modeling helpers over manifold3d.

Every part is a `manifold3d.Manifold` in mm, with Z up. Primitives sit centered on the Z axis with their bottom at
`z0`. A build passes its parts as a dict of name to part, in the order to report and draw them:

    import sys; sys.path.insert(0, ".m3d")
    from m3d import *

    base = bevel(60, 40, 4, r=3)
    lid = on(shell(box(56, 36, 10), wall=1.6, open_top=True), base)
    parts = {"base": base, "lid": lid}
    check(parts, expect={"base": (60, 40, 4)})
    render_preview(parts)  # build/preview.png

Run with `uv run --with manifold3d --with numpy --with pillow python build/model.py`.
"""

from __future__ import annotations

import colorsys
import math
from collections.abc import Iterable
from itertools import combinations
from pathlib import Path
from typing import Literal, Mapping  # noqa: UP035 -- typing's Mapping, since collections.abc's is not subscriptable on Python 3.8

import numpy as np
from manifold3d import CrossSection, Error, JoinType, Manifold, OpType
from PIL import Image, ImageDraw, ImageFont

__all__ = [
    "CheckFailed",
    "CrossSection",
    "Manifold",
    "align",
    "bevel",
    "box",
    "chamfer",
    "check",
    "cut",
    "cyl",
    "mirror_x",
    "on",
    "render_preview",
    "rod",
    "shell",
    "text3d",
    "thread",
    "union",
]

Axis = Literal["x", "y", "z"]
Mode = Literal["min", "center", "max"]
Parts = Mapping[str, Manifold]

_AXIS = {"x": 0, "y": 1, "z": 2}


def _segments(d: float) -> int:
    """Circle segments for a diameter: edges about 0.5 mm long, between 24 and 180."""
    return max(24, min(180, math.ceil(math.pi * d / 0.5)))


def _lift(part: Manifold, z0: float) -> Manifold:
    return part.translate((0.0, 0.0, z0 - part.bounding_box()[2]))


# Primitives. Each one is centered on the Z axis with its bottom at z0, except rod, which lies centered on the origin.


def box(x: float, y: float, z: float, *, z0: float = 0.0) -> Manifold:
    return Manifold.cube((x, y, z), center=True).translate((0.0, 0.0, z0 + z / 2))


def cyl(d: float, h: float, *, d2: float | None = None, z0: float = 0.0) -> Manifold:
    """A cylinder of diameter d and height h, or a cone that ends at diameter d2 on top."""
    top = d if d2 is None else d2
    return Manifold.cylinder(h, d / 2, top / 2, _segments(max(d, top))).translate((0.0, 0.0, z0))


def rod(d: float, length: float, axis: Axis = "x") -> Manifold:
    """A cylinder of diameter d along an axis, centered on the origin: a pin, an axle, or a hole to cut."""
    along_z = Manifold.cylinder(length, d / 2, d / 2, _segments(d), center=True)
    if axis == "x":
        return along_z.rotate((0.0, 90.0, 0.0))
    if axis == "y":
        return along_z.rotate((90.0, 0.0, 0.0))
    return along_z


# Placement.


def on(part: Manifold, base: Manifold, gap: float = 0.0) -> Manifold:
    """The part moved up or down so its bottom sits on the top of base, plus gap. X and Y stay."""
    return _lift(part, base.bounding_box()[5] + gap)


def align(part: Manifold, axis: Axis, mode: Mode, val: float = 0.0) -> Manifold:
    """The part moved along one axis so its min side, center, or max side lands at val."""
    i = _AXIS[axis]
    bb = part.bounding_box()
    lo, hi = bb[i], bb[i + 3]
    at = {"min": lo, "center": (lo + hi) / 2, "max": hi}[mode]
    move = [0.0, 0.0, 0.0]
    move[i] = val - at
    return part.translate(tuple(move))


# Shapes.


def bevel(x: float, y: float, z: float, r: float, *, z0: float = 0.0) -> Manifold:
    """A box whose four vertical edges are rounded to radius r: a plate or a case with soft corners."""
    if not 0 <= r <= min(x, y) / 2:
        raise ValueError(f"bevel radius {r} must be between 0 and half the smaller side ({min(x, y) / 2})")
    if r == 0:
        return box(x, y, z, z0=z0)
    # A multiple of 4 segments puts a vertex on each side's extreme, so the outline is exactly x by y.
    dot = CrossSection.circle(r, 4 * math.ceil(_segments(2 * r) / 4))
    corners = [dot.translate((sx * (x / 2 - r), sy * (y / 2 - r))) for sx in (-1, 1) for sy in (-1, 1)]
    return Manifold.extrude(CrossSection.batch_hull(corners), z).translate((0.0, 0.0, z0))


def chamfer(x: float, y: float, z: float, c: float, *, z0: float = 0.0) -> Manifold:
    """A box with every edge cut at 45 degrees by c. Chamfered bottom edges print without supports."""
    if not 0 < c < min(x, y, z) / 2:
        raise ValueError(f"chamfer {c} must be above 0 and below half the smallest side ({min(x, y, z) / 2})")
    slabs = [box(x, y - 2 * c, z - 2 * c, z0=c), box(x - 2 * c, y, z - 2 * c, z0=c), box(x - 2 * c, y - 2 * c, z)]
    return Manifold.batch_hull(slabs).translate((0.0, 0.0, z0))


def shell(part: Manifold, wall: float, open_top: bool = False) -> Manifold:
    """A straight-walled part hollowed to a wall thickness, with a floor, and a roof unless open_top.

    The cavity is the part's mid-height outline, offset inward by wall. A part whose cavity would come closer than
    wall to its outside anywhere, such as a sloped, notched, or side-drilled part, raises ValueError.
    """
    x0, y0, z0, x1, y1, z1 = part.bounding_box()
    height = z1 - z0
    inner = part.slice(z0 + height / 2).offset(-wall, JoinType.Miter)
    if inner.is_empty():
        raise ValueError(f"wall {wall} leaves no space inside the part")
    cavity_height = height - wall if open_top else height - 2 * wall
    if cavity_height <= 0:
        raise ValueError(f"wall {wall} leaves no space inside a part {height} high")
    # Measured as a distance, so round-off on a large or detailed part cannot pass for a feature, or a feature for
    # round-off. An open top leaves the space above the part out of the outside, since the cavity opens into it.
    # An open cavity stops a little short of the rim, and the outside stops half that short, so float error at the
    # rim can leave no sliver of outside over the opening.
    trim = min(1e-3 * wall, cavity_height / 4) if open_top else 0.0
    probe = Manifold.extrude(inner, cavity_height - trim).translate((0.0, 0.0, z0 + wall))
    margin = 3 * wall
    span = (x1 - x0 + 2 * margin, y1 - y0 + 2 * margin, height + 2 * margin)
    centre = ((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)
    room = Manifold.cube(span, center=True).translate(centre)
    if open_top:
        above = Manifold.cube(span, center=True).translate((centre[0], centre[1], z1 - trim / 2 + span[2] / 2))
        room = room - above
    if probe.min_gap(room - part, 2 * wall) < wall * (1 - 1e-6):
        raise ValueError(
            f"shell needs a straight-walled part: a wall {wall} thick would be thinner somewhere, or open through"
        )
    # An open top cuts on through the roof, past the top face, so no skin is left.
    cavity = Manifold.extrude(inner, cavity_height + (wall if open_top else 0.0)).translate((0.0, 0.0, z0 + wall))
    return part - cavity


def thread(d: float, pitch: float, length: float, *, depth: float | None = None, z0: float = 0.0) -> Manifold:
    """A right-hand helical screw thread of major diameter d, with an ISO style 60 degree profile.

    The core under the thread is d - 2 * depth across, and depth is 0.54 * pitch unless given. For an internal thread
    (a nut or a threaded hole), cut a thread a little larger than the screw, for example d + 0.4 for printing.
    """
    tooth = 0.5413 * pitch if depth is None else depth
    r_max, r_min = d / 2, d / 2 - tooth
    if r_min <= 0:
        raise ValueError(f"thread depth {tooth} is too deep for diameter {d}")
    # The radius along one pitch of the axis: a root flat, a rising flank, a crest flat, and a falling flank.
    stops = np.array([0.0, 0.25, 0.5625, 0.6875, 1.0])
    radii = np.array([r_min, r_min, r_max, r_max, r_min])
    steps = _segments(d)
    u = np.unique(np.concatenate([np.linspace(0.0, 1.0, steps, endpoint=False), stops[:-1]]))
    r = np.interp(u, stops, radii)
    # Going around the axis counterclockwise walks back along the profile, and the twist turns it forward again as Z
    # rises, so the crest climbs counterclockwise: a right-hand thread.
    theta = -2 * np.pi * u
    outline = CrossSection([np.column_stack([r * np.cos(theta), r * np.sin(theta)])[::-1]])
    turns = length / pitch
    # Between layers each edge cuts straight across the turn, so 64 layers a turn keep it within 0.12% of the radius.
    screw = Manifold.extrude(outline, length, n_divisions=math.ceil(turns * 64), twist_degrees=360.0 * turns)
    return screw.translate((0.0, 0.0, z0))


# A stroke font for text3d. Each glyph is polylines on a grid 4 wide and 6 high, with the baseline at 0.
_GLYPHS: dict[str, list[list[tuple[float, float]]]] = {
    " ": [],
    "A": [[(0, 0), (2, 6), (4, 0)], [(0.667, 2), (3.333, 2)]],
    "B": [[(0, 0), (0, 6), (3, 6), (4, 5), (4, 4), (3, 3), (0, 3)], [(3, 3), (4, 2), (4, 1), (3, 0), (0, 0)]],
    "C": [[(4, 5), (3, 6), (1, 6), (0, 5), (0, 1), (1, 0), (3, 0), (4, 1)]],
    "D": [[(0, 0), (0, 6), (2.5, 6), (4, 4.5), (4, 1.5), (2.5, 0), (0, 0)]],
    "E": [[(4, 6), (0, 6), (0, 0), (4, 0)], [(0, 3), (3, 3)]],
    "F": [[(4, 6), (0, 6), (0, 0)], [(0, 3), (3, 3)]],
    "G": [[(4, 5), (3, 6), (1, 6), (0, 5), (0, 1), (1, 0), (3, 0), (4, 1), (4, 3), (2, 3)]],
    "H": [[(0, 0), (0, 6)], [(4, 0), (4, 6)], [(0, 3), (4, 3)]],
    "I": [[(1, 6), (3, 6)], [(2, 6), (2, 0)], [(1, 0), (3, 0)]],
    "J": [[(4, 6), (4, 1), (3, 0), (1, 0), (0, 1)]],
    "K": [[(0, 0), (0, 6)], [(4, 6), (0, 2)], [(1.4, 3.4), (4, 0)]],
    "L": [[(0, 6), (0, 0), (4, 0)]],
    "M": [[(0, 0), (0, 6), (2, 3), (4, 6), (4, 0)]],
    "N": [[(0, 0), (0, 6), (4, 0), (4, 6)]],
    "O": [[(1, 0), (0, 1), (0, 5), (1, 6), (3, 6), (4, 5), (4, 1), (3, 0), (1, 0)]],
    "P": [[(0, 0), (0, 6), (3, 6), (4, 5), (4, 4), (3, 3), (0, 3)]],
    "Q": [[(1, 0), (0, 1), (0, 5), (1, 6), (3, 6), (4, 5), (4, 1), (3, 0), (1, 0)], [(2.5, 1.5), (4, 0)]],
    "R": [[(0, 0), (0, 6), (3, 6), (4, 5), (4, 4), (3, 3), (0, 3)], [(2, 3), (4, 0)]],
    "S": [[(4, 5), (3, 6), (1, 6), (0, 5), (0, 4), (1, 3), (3, 3), (4, 2), (4, 1), (3, 0), (1, 0), (0, 1)]],
    "T": [[(0, 6), (4, 6)], [(2, 6), (2, 0)]],
    "U": [[(0, 6), (0, 1), (1, 0), (3, 0), (4, 1), (4, 6)]],
    "V": [[(0, 6), (2, 0), (4, 6)]],
    "W": [[(0, 6), (1, 0), (2, 4), (3, 0), (4, 6)]],
    "X": [[(0, 0), (4, 6)], [(0, 6), (4, 0)]],
    "Y": [[(0, 6), (2, 3), (4, 6)], [(2, 3), (2, 0)]],
    "Z": [[(0, 6), (4, 6), (0, 0), (4, 0)]],
    "0": [[(1, 0), (0, 1), (0, 5), (1, 6), (3, 6), (4, 5), (4, 1), (3, 0), (1, 0)], [(1, 1.5), (3, 4.5)]],
    "1": [[(1, 5), (2, 6), (2, 0)], [(1, 0), (3, 0)]],
    "2": [[(0, 5), (1, 6), (3, 6), (4, 5), (4, 4), (0, 0), (4, 0)]],
    "3": [[(0, 5), (1, 6), (3, 6), (4, 5), (4, 4), (3, 3), (2, 3)], [(3, 3), (4, 2), (4, 1), (3, 0), (1, 0), (0, 1)]],
    "4": [[(3, 0), (3, 6), (0, 2), (4, 2)]],
    "5": [[(4, 6), (0, 6), (0, 3), (3, 3), (4, 2), (4, 1), (3, 0), (1, 0), (0, 1)]],
    "6": [[(4, 5), (3, 6), (1, 6), (0, 5), (0, 1), (1, 0), (3, 0), (4, 1), (4, 2), (3, 3), (0, 3)]],
    "7": [[(0, 6), (4, 6), (1, 0)]],
    "8": [
        [(1, 3), (0, 4), (0, 5), (1, 6), (3, 6), (4, 5), (4, 4), (3, 3), (1, 3)],
        [(1, 3), (0, 2), (0, 1), (1, 0), (3, 0), (4, 1), (4, 2), (3, 3)],
    ],
    "9": [[(0, 1), (1, 0), (3, 0), (4, 1), (4, 5), (3, 6), (1, 6), (0, 5), (0, 4), (1, 3), (4, 3)]],
    "-": [[(1, 3), (3, 3)]],
    "+": [[(1, 3), (3, 3)], [(2, 2), (2, 4)]],
    "=": [[(1, 2), (3, 2)], [(1, 4), (3, 4)]],
    ".": [[(2, 0)]],
    ",": [[(2, 0), (1.5, -1)]],
    ":": [[(2, 1)], [(2, 4)]],
    "/": [[(0, 0), (4, 6)]],
    "(": [[(3, 6), (2, 5), (2, 1), (3, 0)]],
    ")": [[(1, 6), (2, 5), (2, 1), (1, 0)]],
    "%": [[(0, 0), (4, 6)], [(0.5, 5.5)], [(3.5, 0.5)]],
    "#": [[(1, 0), (1.5, 6)], [(2.5, 0), (3, 6)], [(0, 2), (4, 2)], [(0, 4), (4, 4)]],
}


def text3d(text: str, size: float, height: float, *, z0: float = 0.0) -> Manifold:
    """Raised text for signs and labels: capitals, digits, and - + = . , : / ( ) % #, with lowercase drawn as capitals.

    size is the height of a capital letter, edge to edge. The strokes are size / 7 wide with round ends, so they
    print cleanly. The text is centered on the Z axis with its bottom at z0. Union it onto a plate, or cut it in.
    """
    unknown = sorted({c for c in text.upper() if c not in _GLYPHS})
    if unknown:
        raise ValueError(f"text3d has no glyph for {''.join(unknown)!r}")
    unit = size / 7  # The glyph grid is 6 high, and a stroke adds half a unit above and below.
    pen = CrossSection.circle(unit / 2, _segments(unit))
    strokes = []
    for i, char in enumerate(text.upper()):
        for line in _GLYPHS[char]:
            # zip, not itertools.pairwise, which needs Python 3.10. The app accepts any Python uv finds.
            dots = [pen.translate(((x + 6 * i) * unit, y * unit)) for x, y in line]
            strokes += [CrossSection.batch_hull(pair) for pair in zip(dots, dots[1:])] or dots  # noqa: RUF007
    if not strokes:
        raise ValueError("text3d needs at least one visible character")
    letters = CrossSection.batch_boolean(strokes, OpType.Add)
    solid = Manifold.extrude(letters, height)
    x0, _, _, x1, _, _ = solid.bounding_box()
    # Centered by the capital height, so a comma's tail does not move the line.
    return solid.translate((-(x0 + x1) / 2, -3 * unit, z0))


# Combining.


def mirror_x(part: Manifold) -> Manifold:
    """The part plus its mirror image across the plane x = 0: build one half of a symmetric part."""
    return part + part.mirror((1.0, 0.0, 0.0))


def union(*parts: Manifold) -> Manifold:
    return Manifold.batch_boolean(list(parts), OpType.Add)


def cut(base: Manifold, *tools: Manifold) -> Manifold:
    """base with every tool removed from it."""
    return base - union(*tools)


# Checks.


class CheckFailed(Exception):
    """A part is not a closed solid, two parts overlap, or a part is not the size expected."""

    def __init__(self, failures: list[str]):
        super().__init__("; ".join(failures))
        self.failures = failures


def _watertight(part: Manifold) -> bool:
    """Every triangle edge in the part's mesh is shared by exactly two triangles, once in each direction.

    Vertices at one position count as one, since a mesh splits a vertex where its normals or colors differ.
    """
    mesh = part.to_mesh()
    if len(mesh.tri_verts) == 0:
        return False
    _, welded = np.unique(np.asarray(mesh.vert_properties)[:, :3], axis=0, return_inverse=True)
    tris = welded.reshape(-1)[np.asarray(mesh.tri_verts, dtype=np.int64)]
    n = int(tris.max()) + 1
    a = tris.ravel()
    b = np.roll(tris, -1, axis=1).ravel()
    forward = a * n + b
    return len(np.unique(forward)) == len(forward) and bool(np.isin(b * n + a, forward).all())


def _stray_inside_out(part: Manifold) -> bool:
    """A piece of the part faces inward without sitting inside a solid, so it is not a cavity.

    A sealed cavity is a piece with negative volume inside the solid around it, where the total winding number is 0.
    Anywhere inside a stray inside-out piece, the total winding number is -1.
    """
    inward = [piece for piece in part.decompose() if piece.volume() < 0]
    if not inward:
        return False
    mesh = part.to_mesh()
    tris = np.asarray(mesh.vert_properties, dtype=np.float64)[:, :3][np.asarray(mesh.tri_verts, dtype=np.int64)]
    for piece in inward:
        # Its normals face into the space it encloses, so a point just behind each face is inside that space. Its 64
        # largest faces are sampled, so a piece that pokes out of the solid anywhere large is caught.
        piece_mesh = piece.to_mesh()
        own = np.asarray(piece_mesh.vert_properties, dtype=np.float64)[:, :3][
            np.asarray(piece_mesh.tri_verts, dtype=np.int64)
        ]
        cross = np.cross(own[:, 1] - own[:, 0], own[:, 2] - own[:, 0])
        sizes = np.linalg.norm(cross, axis=1)
        for k in np.argsort(-sizes)[:64]:
            point = own[k].mean(axis=0) + cross[k] / sizes[k] * 1e-4
            a, b, c = (tris[:, i] - point for i in range(3))
            la, lb, lc = (np.linalg.norm(v, axis=1) for v in (a, b, c))
            numerator = np.einsum("ij,ij->i", a, np.cross(b, c))
            denominator = la * lb * lc + np.einsum("ij,ij->i", a, b) * lc + np.einsum("ij,ij->i", b, c) * la
            denominator += np.einsum("ij,ij->i", c, a) * lb
            if round(2 * np.arctan2(numerator, denominator).sum() / (4 * math.pi)) < 0:
                return True
    return False


def check(
    parts: Parts,
    expect: Mapping[str, tuple[float, float, float]] | None = None,
    tol: float = 0.05,
    interfere: Iterable[tuple[str, str]] = (),
) -> None:
    """Print one line per part and per pair within 5 mm, then raise CheckFailed if anything is wrong.

    Each part must be watertight (WT), manifold by its own status (NM ok), and hold volume. Parts may touch or sit on
    each other, but no two may share more than 1e-6 mm3, except a pair named in interfere, such as a press fit's pin
    and bore: its overlap prints and does not fail. A part named in expect must match that size in mm within tol.
    gap is the nearest distance between two parts, up to 5 mm, so it shows a clearance only where nothing else touches.
    The last line sums up the result, so it holds even when a long output loses its start.
    """
    failures: list[str] = []
    if not parts:
        failures.append("no parts to check")
    wanted = expect or {}
    pressed = {frozenset(pair) for pair in interfere}
    for name in sorted({name for pair in pressed for name in pair} - parts.keys()):
        failures.append(f"interfere names no part called {name}")
    width = max((len(name) for name in parts), default=0)
    for name, part in parts.items():
        x0, y0, z0, x1, y1, z1 = part.bounding_box()
        size = (x1 - x0, y1 - y0, z1 - z0)
        wt = _watertight(part)
        status = part.status()
        print(
            f"{name:<{width}}  WT {'yes' if wt else 'NO'}  NM {'ok' if status == Error.NoError else status.name}"
            f"  genus {part.genus()}  size {size[0]:.2f} x {size[1]:.2f} x {size[2]:.2f}"
            f"  bbox ({x0:.2f}, {y0:.2f}, {z0:.2f})..({x1:.2f}, {y1:.2f}, {z1:.2f})  vol {part.volume():.2f}"
        )
        if not wt:
            failures.append(f"{name} is not a closed solid")
        if status != Error.NoError:
            failures.append(f"{name} status is {status.name}")
        if part.volume() <= 1e-9 or _stray_inside_out(part):
            failures.append(f"{name} has no volume, or is inside out")
        want = wanted.get(name)
        if want is not None and any(abs(got - w) > tol for got, w in zip(size, want)):
            failures.append(
                f"{name} is {size[0]:.2f} x {size[1]:.2f} x {size[2]:.2f}, expected {want[0]} x {want[1]} x {want[2]}"
            )
    for name in wanted.keys() - parts.keys():
        failures.append(f"expected a part named {name}")
    planned: list[str] = []
    for (a, pa), (b, pb) in combinations(parts.items(), 2):
        # Boolean round-off leaves volumes near 1e-15 where parts only touch, so those read as 0.
        overlap = (pa ^ pb).volume()
        overlap = overlap if overlap > 1e-9 else 0.0
        gap = pa.min_gap(pb, 5.0)
        meant = frozenset((a, b)) in pressed
        if gap >= 5.0 and overlap == 0.0 and not meant:
            continue
        print(
            f"fit {a}/{b}  overlap {overlap:.3g}  gap {'>5' if gap >= 5.0 else f'{gap:.2f}'}"
            + ("  (interfere)" if meant else "")
        )
        if overlap > 1e-6 and not meant:
            failures.append(f"{a} and {b} overlap by {overlap:.3g} mm3")
        elif meant:
            planned.append(f"{a}/{b} {overlap:.3g} mm3")
    if failures:
        for failure in failures:
            print(f"FAIL {failure}")
        raise CheckFailed(failures)
    allowed = f", interfere {', '.join(planned)}" if planned else ""
    print(f"check ok: {len(parts)} parts, no unplanned overlap above 1e-6 mm3{allowed}")


# Preview.

_PALETTE = [(70, 130, 220), (235, 140, 50), (80, 175, 95), (205, 75, 90), (145, 105, 205), (50, 170, 175)]


def _color(i: int) -> tuple[float, float, float]:
    """The palette, then hues a golden angle apart, so every part has a color of its own."""
    if i < len(_PALETTE):
        return _PALETTE[i]
    red, green, blue = colorsys.hsv_to_rgb((0.13 + 0.618034 * i) % 1.0, 0.45 + 0.3 * (i % 2), 0.85 - 0.25 * (i % 3) / 2)
    return (255 * red, 255 * green, 255 * blue)


_EDGE = (25, 25, 30)
_BACKGROUND = (255, 255, 255)

# Each view as (name, screen right, screen up). The camera looks along -(right x up).
_VIEWS = [
    ("Front  X right, Z up", (1.0, 0.0, 0.0), (0.0, 0.0, 1.0)),
    ("Right  Y right, Z up", (0.0, 1.0, 0.0), (0.0, 0.0, 1.0)),
    ("Top  X right, Y up", (1.0, 0.0, 0.0), (0.0, 1.0, 0.0)),
    (
        "Iso  from front right",
        (1 / math.sqrt(2), 1 / math.sqrt(2), 0.0),
        (-1 / math.sqrt(6), 1 / math.sqrt(6), 2 / math.sqrt(6)),
    ),
]


def _raster(verts: np.ndarray, tris: np.ndarray, n: int) -> tuple[np.ndarray, np.ndarray]:
    """Draw triangles in pixel space (x, y, depth with larger nearer) into n x n buffers of depth and triangle index."""
    depth = np.full(n * n, -np.inf)
    owner = np.full(n * n, -1, dtype=np.int64)
    p = verts[tris]  # (T, 3, 3)
    lo = np.clip(np.floor(p[:, :, :2].min(axis=1)).astype(np.int64), 0, n - 1)
    hi = np.clip(np.ceil(p[:, :, :2].max(axis=1)).astype(np.int64), 0, n - 1)
    w = hi[:, 0] - lo[:, 0] + 1
    h = hi[:, 1] - lo[:, 1] + 1
    counts = w * h
    firsts = np.cumsum(counts) - counts
    start = 0
    while start < len(tris):
        # Batches of about two million candidate pixels keep memory small.
        stop = max(start + 1, int(np.searchsorted(firsts, firsts[start] + 2_000_000)))
        t = np.repeat(np.arange(start, stop), counts[start:stop])
        offset = np.arange(firsts[start], firsts[start] + len(t)) - np.repeat(firsts[start:stop], counts[start:stop])
        px = lo[t, 0] + offset % w[t]
        py = lo[t, 1] + offset // w[t]
        cx, cy = px + 0.5, py + 0.5
        a, b, c = p[t, 0], p[t, 1], p[t, 2]
        area = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
        w0 = (b[:, 0] - cx) * (c[:, 1] - cy) - (b[:, 1] - cy) * (c[:, 0] - cx)
        w1 = (c[:, 0] - cx) * (a[:, 1] - cy) - (c[:, 1] - cy) * (a[:, 0] - cx)
        w2 = area - w0 - w1
        inside = (area != 0) & (((w0 >= 0) & (w1 >= 0) & (w2 >= 0)) | ((w0 <= 0) & (w1 <= 0) & (w2 <= 0)))
        safe = np.where(area == 0, 1.0, area)
        z = (w0 * a[:, 2] + w1 * b[:, 2] + w2 * c[:, 2]) / safe
        pixel, z, t = (py * n + px)[inside], z[inside], t[inside]
        order = np.lexsort((-z, pixel))
        pixel, z, t = pixel[order], z[order], t[order]
        first = np.ones(len(pixel), dtype=bool)
        first[1:] = pixel[1:] != pixel[:-1]
        pixel, z, t = pixel[first], z[first], t[first]
        nearer = z > depth[pixel]
        depth[pixel[nearer]] = z[nearer]
        owner[pixel[nearer]] = t[nearer]
        start = stop
    return depth.reshape(n, n), owner.reshape(n, n)


def render_preview(parts: Parts, path: str = "build/preview.png", size: int = 1200) -> str:
    """Write a PNG of the parts from the front, right, top, and an isometric corner, in a 2 x 2 grid, and return path.

    Each part has its own color, named in the legend under the views, and all four views share one scale. Read the
    PNG with the read tool to look at the model. The image stays within 2000 x 2000 pixels, so the read tool sends it
    whole: many parts shrink the views, and the legend lists the first 22 of more than 24 parts.
    """
    names = list(parts)
    meshes = [parts[name].to_mesh() for name in names]
    verts = np.concatenate([np.asarray(m.vert_properties)[:, :3] for m in meshes]).astype(np.float64)
    offsets = np.cumsum([0] + [len(m.vert_properties) for m in meshes])
    tris = np.concatenate([np.asarray(m.tri_verts, dtype=np.int64) + o for m, o in zip(meshes, offsets)])
    part_of = np.concatenate([np.full(len(m.tri_verts), i) for i, m in enumerate(meshes)])
    normals = np.cross(verts[tris[:, 1]] - verts[tris[:, 0]], verts[tris[:, 2]] - verts[tris[:, 0]])
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)

    listed = names if len(names) <= 24 else names[:22]
    legend_rows = math.ceil(len(listed) / 2) + (len(listed) < len(names))
    panel = min(size, 2000) // 2
    while 2 * panel + (legend_rows + 1) * max(18, panel // 24) > 2000:
        panel -= 10
    row = max(18, panel // 24)
    margin = panel * 0.08
    frames = []
    for _, right, up in _VIEWS:
        r, u = np.array(right), np.array(up)
        sx, sy = verts @ r, verts @ u
        frames.append(
            (r, u, np.cross(r, u), (sx.min() + sx.max()) / 2, (sy.min() + sy.max()) / 2, np.ptp(sx), np.ptp(sy))
        )
    scale = (panel - 2 * margin) / max(max(f[5], f[6]) for f in frames)
    font = ImageFont.load_default(size=max(12, panel // 30))
    image = Image.new("RGB", (2 * panel, 2 * panel + (legend_rows + 1) * row), _BACKGROUND)
    colors = np.array([_color(i) for i in range(len(names))], dtype=np.float64)

    for k, (label, *_ignored) in enumerate(_VIEWS):
        r, u, toward, cx, cy, _, _ = frames[k]
        screen = np.column_stack(
            [(verts @ r - cx) * scale + panel / 2, panel / 2 - (verts @ u - cy) * scale, verts @ toward]
        )
        facing = normals @ toward > 1e-9
        depth, owner = _raster(screen, tris[facing], panel)
        visible = owner >= 0
        depth = np.where(visible, depth, 0.0)
        tri = np.flatnonzero(facing)[np.where(visible, owner, 0)]
        light = toward + 0.5 * u - 0.35 * r
        light /= np.linalg.norm(light)
        shade = 0.4 + 0.6 * np.clip(normals[tri] @ light, 0.0, 1.0)
        pixels = np.where(visible[..., None], colors[part_of[tri]] * shade[..., None], _BACKGROUND)
        # Outlines wherever the part changes, the surface folds, or the depth jumps more than the surface's slope
        # explains, so a steep flat face stays one color.
        part = np.where(visible, part_of[tri], -1)
        normal = normals[tri]
        facing_part = np.maximum(normal @ toward, 1e-9) * scale
        slopes = (normal @ u / facing_part, -(normal @ r) / facing_part)  # Depth change one pixel down, and right.
        step = 2.0 / scale  # Two pixels of depth.
        edge = np.zeros_like(visible)
        for axis in (0, 1):
            here = [slice(None), slice(None)]
            there = [slice(None), slice(None)]
            here[axis], there[axis] = slice(0, -1), slice(1, None)
            a, b = tuple(here), tuple(there)
            rise = depth[b] - depth[a]
            unexplained = np.minimum(np.abs(rise - slopes[axis][a]), np.abs(rise - slopes[axis][b])) > step
            jump = (part[a] != part[b]) | (
                visible[a] & visible[b] & (unexplained | ((normal[a] * normal[b]).sum(-1) < 0.82))
            )
            # One pixel wide: on the first side when it shows a part, else on the second.
            edge[a] |= jump & visible[a]
            edge[b] |= jump & ~visible[a] & visible[b]
        pixels[edge] = _EDGE
        tile = Image.fromarray(pixels.astype(np.uint8))
        draw = ImageDraw.Draw(tile)
        draw.rectangle([0, 0, panel - 1, panel - 1], outline=(200, 200, 205))
        draw.text((panel // 40, panel // 40), label, fill=(60, 60, 65), font=font)
        image.paste(tile, ((k % 2) * panel, (k // 2) * panel))

    draw = ImageDraw.Draw(image)
    if len(listed) < len(names):
        top = 2 * panel + (legend_rows - 1) * row + row // 4
        draw.text(
            (panel // 40 + row, top - row // 6),
            f"and {len(names) - len(listed)} more parts",
            fill=(40, 40, 45),
            font=font,
        )
    for i, name in enumerate(listed):
        x0, y0, z0, x1, y1, z1 = parts[name].bounding_box()
        left = (i % 2) * panel + panel // 40
        top = 2 * panel + (i // 2) * row + row // 4
        draw.rectangle([left, top, left + row // 2, top + row // 2], fill=tuple(int(c) for c in colors[i]))
        dims = f"  {x1 - x0:.1f} x {y1 - y0:.1f} x {z1 - z0:.1f} mm"
        # A long name is cut to fit its half of the legend, so the size always shows.
        room = panel - row - panel // 20
        shown = name
        while draw.textlength(shown + dims, font=font) > room and len(shown) > 1:
            shown = shown[:-1]
        label = shown if shown == name else shown[:-1] + "\u2026"
        draw.text((left + row, top - row // 6), label + dims, fill=(40, 40, 45), font=font)
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    image.save(path)
    return path
