"""The scorer's own mesh handling: its STL reader, the closed-solid check (rules section 3, item 3), and the placement
(rules section 5). Neither engine's code runs here."""

from __future__ import annotations

import struct
from dataclasses import dataclass
from pathlib import Path

import manifold3d
import numpy as np


def read_stl(path: Path) -> np.ndarray:
    """The triangles of a binary or ASCII STL, as an (n, 3, 3) float64 array of the float32 values in the file. A file
    with a non-finite coordinate is not a mesh the probes can measure, so it is refused as unreadable."""
    triangles = _read_stl(path)
    if not np.all(np.isfinite(triangles)):
        raise ValueError(f"{path.name}: a vertex coordinate is not a finite number")
    return triangles


def _read_stl(path: Path) -> np.ndarray:
    data = path.read_bytes()
    if len(data) >= 84:
        (count,) = struct.unpack_from("<I", data, 80)
        if len(data) == 84 + 50 * count:
            records = np.frombuffer(data, dtype=np.dtype([("normal", "<f4", 3), ("v", "<f4", (3, 3)), ("attr", "<u2")]), count=count, offset=84)
            return records["v"].astype(np.float64)
    text = data.decode("ascii", errors="strict")
    values = [line.split()[1:4] for line in text.splitlines() if line.strip().startswith("vertex")]
    if len(values) % 3 != 0:
        raise ValueError(f"{path.name}: an ASCII STL whose vertex count is not a multiple of 3")
    # Each value is read as float32, as a binary STL holds it, so both forms of one mesh give the same triangles.
    return np.asarray(values, dtype=np.float32).astype(np.float64).reshape(-1, 3, 3)


def merge(triangles: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Vertices merged where their positions are identical, and the triangles as indices into them."""
    vertices, inverse = np.unique(triangles.reshape(-1, 3), axis=0, return_inverse=True)
    return vertices, inverse.reshape(-1, 3)


def to_manifold(vertices: np.ndarray, faces: np.ndarray) -> manifold3d.Manifold:
    mesh = manifold3d.Mesh(vert_properties=np.ascontiguousarray(vertices, dtype=np.float32), tri_verts=np.ascontiguousarray(faces, dtype=np.uint32))
    return manifold3d.Manifold(mesh)


def components(vertices: np.ndarray, faces: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Each face's edge-connected component, and the signed volume of each component."""
    n = len(faces)
    parent = np.arange(n)

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    edges = np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]])
    owners = np.tile(np.arange(n), 3)
    keys = np.sort(edges, axis=1)
    order = np.lexsort((keys[:, 1], keys[:, 0]))
    keys, owners = keys[order], owners[order]
    same = np.all(keys[1:] == keys[:-1], axis=1)
    for i in np.nonzero(same)[0]:
        a, b = find(int(owners[i])), find(int(owners[i + 1]))
        if a != b:
            parent[a] = b
    roots = np.array([find(i) for i in range(n)])
    a, b, c = (vertices[faces[:, k]] for k in range(3))
    signed = np.einsum("ij,ij->i", a, np.cross(b, c)) / 6.0
    # One pass over the faces: each face's volume is added to its component's total.
    _, component = np.unique(roots, return_inverse=True)
    return component, np.bincount(component, weights=signed)


def voids_inside(body: manifold3d.Manifold, points: np.ndarray) -> bool:
    low, high = np.asarray(body.bounding_box()).reshape(2, 3)
    if np.any((points <= low) | (points >= high)):
        return False
    reach = np.max(high - low) * 2
    directions = reach * np.array([[1, 0.317, 0.193], [0.137, 1, 0.283], [0.239, 0.173, 1]])
    for point in points:
        inside = False
        for direction in directions:
            # Both ends are outside the bounding box. Read the nearest crossings on each side of the vertex,
            # so a grazing hit farther along the ray cannot change the result.
            hits = body.ray_cast(point - direction, point + direction)
            if any(abs(hit.distance - 0.5) <= 1e-12 for hit in hits):
                return False
            before = next((hit for hit in reversed(hits) if hit.distance < 0.5), None)
            after = next((hit for hit in hits if hit.distance > 0.5), None)
            if before is not None and after is not None:
                inside |= np.dot(before.normal, direction) < 0 < np.dot(after.normal, direction)
        if not inside:
            return False
    return True


@dataclass
class Closed:
    status: str
    volume: float
    components: list[float]
    voids_enclosed: bool = True

    @property
    def passed(self) -> bool:
        return self.status == "NoError" and self.volume > 0 and sum(1 for v in self.components if v > 0) == 1 and self.voids_enclosed

    def to_json(self) -> dict:
        positive = sum(1 for v in self.components if v > 0)
        return {"pass": self.passed, "status": self.status, "volume": self.volume, "components": len(self.components), "positive_components": positive, "component_volumes": self.components[:20]}


def closed_solid(triangles: np.ndarray) -> Closed:
    """Rules section 3, item 3: one positive body with every void vertex strictly inside it."""
    if len(triangles) == 0:
        return Closed("Empty", 0.0, [])
    vertices, faces = merge(triangles)
    solid = to_manifold(vertices, faces)
    status = solid.status().name
    volume = float(solid.volume()) if status == "NoError" else 0.0
    component, volumes = components(vertices, faces)
    result = Closed(status, volume, sorted(volumes.tolist(), reverse=True))
    if result.passed and np.any(volumes < 0):
        body = to_manifold(vertices, faces[volumes[component] > 0])
        void_vertices = vertices[np.unique(faces[volumes[component] < 0])]
        result.voids_enclosed = voids_inside(body, void_vertices)
    return result


def placement(triangles: np.ndarray) -> np.ndarray:
    """Rules section 5: the move that puts the lowest point at z = 0 and the XY bounding box's center at the origin."""
    points = triangles.reshape(-1, 3)
    low, high = points.min(axis=0), points.max(axis=0)
    return np.array([-(low[0] + high[0]) / 2, -(low[1] + high[1]) / 2, -low[2]])


@dataclass
class Part:
    """A part as the probes see it: placed, its triangles and, when it is a valid manifold, its solid."""

    triangles: np.ndarray
    offset: np.ndarray

    @classmethod
    def load(cls, path: Path) -> "Part":
        triangles = read_stl(path)
        offset = placement(triangles)
        return cls(triangles + offset, offset)

    @property
    def top(self) -> float:
        return float(self.triangles[:, :, 2].max())

    def solid(self) -> manifold3d.Manifold:
        return to_manifold(*merge(self.triangles))
