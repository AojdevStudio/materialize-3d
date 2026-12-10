"""Property tests of the scorer: each probe against meshes built with known dimensions, the placement rule, and the
closed-solid check. The meshes come from manifold3d here only to build inputs with known answers."""

from __future__ import annotations

import math

import manifold3d as m
import numpy as np
from hypothesis import given, settings
from hypothesis import strategies as st

from bakeoff_score.mesh import Part, closed_solid, placement
from bakeoff_score.probes import run_probe

SEGMENTS = 512
mm = st.floats(min_value=5.0, max_value=80.0, allow_nan=False)
shift = st.floats(min_value=-200.0, max_value=200.0, allow_nan=False)


def triangles(solid: m.Manifold) -> np.ndarray:
    mesh = solid.to_mesh()
    vertices = np.asarray(mesh.vert_properties)[:, :3].astype(np.float32).astype(np.float64)
    return vertices[np.asarray(mesh.tri_verts)]


def part(solid: m.Manifold) -> Part:
    tris = triangles(solid)
    offset = placement(tris)
    return Part(tris + offset, offset)


def numbers(result: dict) -> dict:
    return {v["name"]: v for v in result["values"]}


@settings(max_examples=40, deadline=None)
@given(w=mm, d=mm, h=mm, dx=shift, dy=shift, dz=shift)
def test_a_box_measures_as_built_wherever_it_was_left(w, d, h, dx, dy, dz):
    box = part(m.Manifold.cube([w, d, h]).translate([dx, dy, dz]))
    pts = box.triangles.reshape(-1, 3)
    assert abs(pts[:, 2].min()) < 1e-9
    assert np.allclose((pts[:, :2].min(axis=0) + pts[:, :2].max(axis=0)) / 2, 0, atol=1e-6)
    assert run_probe(box, {"probe": "bbox", "expect": [w, d, h], "tol": 1e-3})["pass"]
    assert not run_probe(box, {"probe": "bbox", "expect": [w + 0.5, d, h], "tol": 0.2})["pass"]
    assert run_probe(box, {"probe": "extent", "axis": "z", "expect": h, "tol": 1e-3})["pass"]
    assert run_probe(box, {"probe": "base_area", "min_area": w * d * 0.999})["pass"]
    assert run_probe(box, {"probe": "point_inside", "section": {"z": h / 2}, "point": [0, 0], "expect": True})["pass"]
    assert run_probe(box, {"probe": "point_inside", "section": {"z": h / 2}, "point": [w, 0], "expect": False})["pass"]
    assert run_probe(box, {"probe": "footprint_within", "max": [d, w]})["pass"]
    assert not run_probe(box, {"probe": "footprint_within", "max": [w - 0.5, d - 0.5]})["pass"]
    assert closed_solid(triangles(m.Manifold.cube([w, d, h]))).passed


@settings(max_examples=40, deadline=None)
@given(
    outer=st.floats(min_value=8.0, max_value=40.0),
    ratio=st.floats(min_value=0.2, max_value=0.85),
    floor=st.floats(min_value=1.5, max_value=5.0),
    depth=st.floats(min_value=3.0, max_value=40.0),
)
def test_a_cylinder_with_a_bore_gives_its_diameters_wall_and_floor(outer, ratio, floor, depth):
    bore = outer * ratio
    height = floor + depth
    solid = m.Manifold.cylinder(height, outer, outer, SEGMENTS) - m.Manifold.cylinder(depth + 1, bore, bore, SEGMENTS).translate([0, 0, floor])
    cup = part(solid)
    mid = floor + depth / 2
    circle = numbers(run_probe(cup, {"probe": "hole_circle", "section": {"z": mid}, "near": [0, 0], "diameter": 2 * bore, "center": [0, 0], "tol": 0.01}))
    assert circle["diameter"]["pass"] and circle["center"]["pass"], circle
    assert run_probe(cup, {"probe": "no_hole", "section": {"z": floor / 2}, "near": [0, 0], "radius": bore / 2})["pass"]
    assert run_probe(cup, {"probe": "max_caliper", "expect": 2 * outer, "tol": 1e-3})["pass"]
    assert run_probe(cup, {"probe": "max_caliper", "section": {"z_from_top": 0.1}, "expect": 2 * outer, "tol": 1e-3})["pass"]
    wall = numbers(run_probe(cup, {"probe": "wall", "section": {"z": mid}, "expect": outer - bore, "tol": 0.01}))["wall"]
    assert wall["pass"], wall
    assert closed_solid(triangles(solid)).passed


@settings(max_examples=25, deadline=None)
@given(
    count=st.integers(min_value=3, max_value=8),
    radius=st.floats(min_value=10.0, max_value=30.0),
    hole=st.floats(min_value=2.0, max_value=6.0),
    turn=st.floats(min_value=0.0, max_value=360.0),
)
def test_a_ring_of_holes_gives_its_count_radii_and_angle_gaps(count, radius, hole, turn):
    plate = m.Manifold.cylinder(3, radius + hole + 4, radius + hole + 4, SEGMENTS)
    cutter = m.Manifold.cylinder(5, hole / 2, hole / 2, SEGMENTS).translate([0, 0, -1])
    plate -= cutter
    for k in range(count):
        a = math.radians(turn + 360 * k / count)
        plate -= cutter.translate([radius * math.cos(a), radius * math.sin(a), 0])
    spec = {
        "probe": "holes",
        "section": {"z": 1.5},
        "diameter_range": [hole * 0.8, hole * 1.2],
        "count": count + 1,
        "diameter": hole,
        "radii": [0.0] + [radius] * count,
        "angle_gaps": [360 / count] * count,
        "open_at": 2.9,
        "tol": {"diameter": 0.01, "radii": 0.01, "angle_gaps": 0.05},
    }
    found = run_probe(part(plate), spec)
    assert found["pass"], [v for v in found["values"] if not v["pass"]]


@settings(max_examples=6, deadline=None)
@given(
    pitch=st.floats(min_value=2.0, max_value=6.0),
    radius=st.floats(min_value=20.0, max_value=40.0),
    depth=st.floats(min_value=0.4, max_value=1.2),
    right=st.booleans(),
)
def test_a_known_thread_gives_its_diameters_pitch_and_hand(pitch, radius, depth, right):
    height = 4 * pitch + 6
    # Between two of its steps a twisted extrusion cuts a chord inside the ideal thread, so the steps are fine here.
    divisions = int((height + 2) / pitch * 180)
    twist = (1 if right else -1) * 360 * (height + 2) / pitch
    screw = m.Manifold.extrude(m.CrossSection.circle(radius, SEGMENTS).translate([depth, 0]), height + 2, divisions, twist).translate([0, 0, -1])
    nut = part(m.Manifold.cylinder(height, radius + 5, radius + 5, SEGMENTS) - screw)
    spec = {
        "probe": "thread",
        "kind": "internal",
        "z_range": [1.0, height - 1.0],
        "radius_band": [radius - depth - 1, radius + depth + 1],
        "minor": 2 * (radius - depth),
        "major": 2 * (radius + depth),
        "pitch": pitch,
        "phase": pitch / 8 if right else 7 * pitch / 8,
        "tol": {"minor": 0.1, "major": 0.1, "pitch": 0.05, "phase": 0.1},
    }
    found = run_probe(nut, spec)
    assert found["pass"], (found["values"], found["detail"])


def test_two_bodies_fail_the_closed_check_and_an_enclosed_void_passes():
    a = m.Manifold.cube([10, 10, 10])
    assert not closed_solid(triangles(a + a.translate([20, 0, 0]))).passed
    hollow = a - m.Manifold.cube([4, 4, 4]).translate([3, 3, 3])
    assert closed_solid(triangles(hollow)).passed
    assert not closed_solid(triangles(a)[:-1]).passed


@settings(max_examples=40, deadline=None)
@given(x=st.integers(min_value=-8, max_value=15))
def test_inverted_shell_passes_only_with_all_vertices_strictly_inside_the_body(x):
    body = triangles(m.Manifold.cube([10, 10, 10]))
    cavity = triangles(m.Manifold.cube([4, 4, 4]).translate([x, 3, 3]))[:, ::-1]
    assert closed_solid(np.concatenate([body, cavity])).passed == (0 < x < 6)


def test_an_inverted_shell_inside_a_notch_is_outside_the_body():
    body = m.Manifold.cube([10, 10, 10]) - m.Manifold.cube([5, 4, 4]).translate([6, 3, 3])
    cavity = triangles(m.Manifold.cube([1, 1, 1]).translate([8, 4, 4]))[:, ::-1]
    assert not closed_solid(np.concatenate([triangles(body), cavity])).passed


def test_a_gauge_that_fits_the_bore_is_clear_and_one_that_does_not_is_not():
    cup = part(m.Manifold.cube([30, 20, 20], True) - m.Manifold.cylinder(40, 6, 6, SEGMENTS, True).rotate([90, 0, 0]))
    clear = {"probe": "gauge_clear", "axis": "y", "center": [0, 0, 10], "diameter": 11.8, "length": 30}
    assert run_probe(cup, clear)["pass"]
    assert not run_probe(cup, {**clear, "diameter": 12.6})["pass"]


def test_a_slot_gives_its_line_gap_and_the_line_first_finds_the_roof():
    # A 20 mm tall block with a 6 mm slot across X, open from z = 5 to z = 15.
    block = m.Manifold.cube([30, 40, 20]).translate([-15, -20, 0]) - m.Manifold.cube([40, 6, 10]).translate([-20, -3, 5])
    body = part(block)
    gap = run_probe(body, {"probe": "line_gap", "section": {"z": 10}, "along": "y", "at": 0, "near": 0.5, "expect": 6.0, "tol": 1e-3})
    assert gap["pass"], gap
    first = run_probe(body, {"probe": "line_first", "xys": [[0, 0], [5, 1]], "from": 6, "min": 14.99, "max": 15.01})
    assert first["pass"], first


@settings(max_examples=20, deadline=None)
@given(depth=st.floats(min_value=4.0, max_value=20.0), spacing=st.floats(min_value=20.0, max_value=120.0))
def test_blind_holes_that_end_at_their_depth_pass_ends_by(depth, spacing):
    # Two flat-bottomed 3.4 mm pilot holes from the bottom, `depth` deep, in a 30 mm tall bar.
    bar = m.Manifold.cube([spacing + 20, 14, 30]).translate([-(spacing + 20) / 2, -7, 0])
    hole = m.Manifold.cylinder(depth + 1, 1.7, 1.7, SEGMENTS).translate([0, 0, -1])
    bar = bar - hole.translate([-spacing / 2, 0, 0]) - hole.translate([spacing / 2, 0, 0])
    spec = {
        "probe": "holes",
        "section": {"z": 1.0},
        "diameter_range": [2.5, 5.0],
        "count": 2,
        "diameter": 3.4,
        "spacing": [spacing, 0.0],
        "open_at": depth - 0.5,
        "ends_by": depth + 0.5,
        "tol": {"diameter": 0.05, "spacing": 0.01},
    }
    found = run_probe(part(bar), spec)
    assert found["pass"], [v for v in found["values"] if not v["pass"]]
    deeper = run_probe(part(bar), {**spec, "ends_by": depth - 0.5})
    assert not deeper["pass"]


def test_an_empty_section_fails_point_inside_as_missing():
    plate = part(m.Manifold.cube([40, 24, 3]).translate([-20, -12, 0]))
    found = run_probe(plate, {"probe": "point_inside", "section": {"z": 3.5}, "point": [-18.5, 0.0], "expect": False})
    assert not found["pass"] and found["missing"] == 1


def test_a_plain_bore_gives_its_diameters_and_misses_pitch_and_phase():
    bore = part(m.Manifold.cylinder(16, 38, 38, SEGMENTS) - m.Manifold.cylinder(20, 34, 34, SEGMENTS).translate([0, 0, -2]))
    spec = {"probe": "thread", "kind": "internal", "z_range": [5.0, 14.0], "radius_band": [32.8, 36.4], "minor": 68.0, "major": 68.0, "pitch": 4.0, "phase": 0.5, "tol": {"minor": 0.05, "major": 0.05, "pitch": 0.1, "phase": 0.15}}
    values = {v["name"]: v for v in run_probe(bore, spec)["values"]}
    assert values["minor"]["pass"] and values["major"]["pass"]
    assert values["pitch"]["missing"] and values["phase"]["missing"]


@settings(max_examples=20, deadline=None)
@given(top=st.floats(min_value=1.0, max_value=8.0), roof=st.floats(min_value=10.0, max_value=25.0))
def test_line_first_skips_material_that_ends_at_from_and_finds_the_roof(top, roof):
    # A pad whose top lies exactly at `from`, then air, then a roof: material first starts at the roof.
    body = m.Manifold.cube([20, 20, top]).translate([-10, -10, 0]) + m.Manifold.cube([20, 20, 2]).translate([-10, -10, roof])
    body += m.Manifold.cube([2, 20, roof + 2]).translate([8, -10, 0])
    found = run_probe(part(body), {"probe": "line_first", "xys": [[0.0, 0.0]], "from": top, "min": roof - 0.01, "max": roof + 0.01})
    assert found["pass"], found["values"]
    inside = run_probe(part(body), {"probe": "line_first", "xys": [[0.0, 0.0]], "from": top / 2, "min": top / 2 - 0.01, "max": top / 2 + 0.01})
    assert inside["pass"], inside["values"]


def test_a_textured_lid_reads_its_thread_and_not_its_grip():
    # A right-hand internal thread inside a lid whose outer grip has deep valleys inside the radius band.
    pitch, radius, depth, height = 4.0, 34.6, 0.8, 16.0
    screw = m.Manifold.extrude(m.CrossSection.circle(radius, SEGMENTS).translate([depth, 0]), height + 2, int((height + 2) / pitch * 180), 360 * (height + 2) / pitch).translate([0, 0, -1])
    lid = m.Manifold.cylinder(height, 38, 38, SEGMENTS)
    for k in range(24):
        a = 2 * math.pi * k / 24
        lid -= m.Manifold.cylinder(height + 2, 1.9, 1.9, 64).translate([38 * math.cos(a), 38 * math.sin(a), -1])
    spec = {"probe": "thread", "kind": "internal", "z_range": [5.0, 14.0], "radius_band": [32.8, 36.4], "minor": 2 * (radius - depth), "major": 2 * (radius + depth), "pitch": pitch, "phase": pitch / 8, "tol": {"minor": 0.1, "major": 0.1, "pitch": 0.05, "phase": 0.1}}
    found = run_probe(part(lid - screw), spec)
    assert found["pass"], (found["values"], found["detail"])


def test_an_stl_with_a_non_finite_vertex_is_an_unreadable_part(tmp_path):
    import json, struct, subprocess, sys
    tris = triangles(m.Manifold.cube([10, 10, 10]))
    tris[0, 0, 0] = float("nan")
    with open(tmp_path / "cap.stl", "wb") as f:
        f.write(b"\0" * 80 + struct.pack("<I", len(tris)))
        for tri in tris:
            f.write(struct.pack("<12fH", 0, 0, 0, *tri.flatten(), 0))
    request = {"dir": str(tmp_path), "parts": ["cap.stl"], "probes": {"cap.stl": [{"probe": "extent", "axis": "z", "expect": 10.0, "tol": 0.2}]}}
    out = subprocess.run([sys.executable, "-m", "bakeoff_score", "parts"], input=json.dumps(request), capture_output=True, text=True, check=True)
    part = json.loads(out.stdout)["parts"]["cap.stl"]
    assert part["closed"]["pass"] is False and "finite" in part["closed"]["status"]
    assert part["probes"][0]["pass"] is False and part["probes"][0]["missing"] == 1
