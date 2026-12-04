"""Tests for the modeling helpers the app seeds into every project as .m3d/m3d.py.

uv run --python 3.8 --with pytest --with manifold3d --with numpy --with pillow pytest sidecar/test/m3d_test.py
"""

import base64
import math
import sys
from pathlib import Path

import numpy as np
import pytest
from manifold3d import CrossSection, Manifold, Mesh, OpType
from PIL import Image

sys.path.insert(0, str(Path(__file__).parents[1] / "src" / "templates"))

from m3d import (
    CheckFailed,
    align,
    bevel,
    box,
    chamfer,
    check,
    cut,
    cyl,
    mirror_x,
    on,
    render_preview,
    rod,
    shell,
    text3d,
    thread,
    union,
)


def size(part):
    x0, y0, z0, x1, y1, z1 = part.bounding_box()
    return (x1 - x0, y1 - y0, z1 - z0)


def solid(part):
    """A closed solid in one piece, as check reports it."""
    return not part.is_empty() and part.genus() == 0 and part.status().name == "NoError"


def test_primitives_are_centered_on_z_with_their_bottom_at_z0():
    b = box(30, 20, 10, z0=5)
    assert b.bounding_box() == pytest.approx((-15, -10, 5, 15, 10, 15))
    assert b.volume() == pytest.approx(6000)
    c = cyl(10, 8, z0=-2)
    assert c.bounding_box() == pytest.approx((-5, -5, -2, 5, 5, 6), abs=0.01)
    assert c.volume() == pytest.approx(math.pi * 25 * 8, rel=0.01)
    cone = cyl(10, 8, d2=4)
    assert size(cone) == pytest.approx((10, 10, 8), abs=0.01)
    assert cone.slice(7.99).area() == pytest.approx(math.pi * 4, rel=0.02)


def test_rod_lies_along_its_axis_centered_on_the_origin():
    # Round sides are polygons, so their extent across the axis can fall short of d by a little.
    assert rod(4, 30, "x").bounding_box() == pytest.approx((-15, -2, -2, 15, 2, 2), abs=0.03)
    assert rod(4, 30, "y").bounding_box() == pytest.approx((-2, -15, -2, 2, 15, 2), abs=0.03)
    assert rod(4, 30, "z").bounding_box() == pytest.approx((-2, -2, -15, 2, 2, 15), abs=0.03)


def test_on_seats_a_part_on_top_of_another_and_keeps_x_and_y():
    base = box(40, 40, 5, z0=3)
    peg = on(cyl(6, 10).translate((7, -4, 100)), base)
    assert peg.bounding_box()[2] == pytest.approx(8)
    assert peg.bounding_box()[0] == pytest.approx(4, abs=0.03)
    assert peg.bounding_box()[1] == pytest.approx(-7, abs=0.03)
    lifted = on(box(10, 10, 2), base, gap=0.2)
    assert lifted.bounding_box()[2] == pytest.approx(8.2)


def test_align_puts_the_min_center_or_max_side_at_a_value():
    part = box(10, 20, 30, z0=7)
    assert align(part, "x", "min", 0).bounding_box()[0] == pytest.approx(0)
    assert align(part, "y", "max", 5).bounding_box()[4] == pytest.approx(5)
    centered = align(part, "z", "center", 0).bounding_box()
    assert (centered[2], centered[5]) == pytest.approx((-15, 15))
    # Only the named axis moves.
    moved, before = align(part, "x", "min", 0).bounding_box(), part.bounding_box()
    assert [moved[i] for i in (1, 2, 4, 5)] == pytest.approx([before[i] for i in (1, 2, 4, 5)])


def test_bevel_rounds_the_vertical_edges_to_radius_r():
    plate = bevel(60, 40, 4, r=5, z0=1)
    assert plate.bounding_box() == pytest.approx((-30, -20, 1, 30, 20, 5), abs=0.01)
    # Each rounded corner removes a square of r minus a quarter circle of r.
    assert plate.volume() == pytest.approx((60 * 40 - (4 - math.pi) * 25) * 4, rel=0.002)
    assert solid(plate)
    assert bevel(10, 10, 2, r=0).volume() == pytest.approx(200)
    # At the largest radius, the short sides become half circles.
    stadium = bevel(10, 10, 2, r=5)
    assert solid(stadium) and stadium.volume() == pytest.approx(math.pi * 25 * 2, rel=0.01)
    with pytest.raises(ValueError):
        bevel(10, 10, 2, r=6)


def test_chamfer_cuts_every_edge_at_45_degrees():
    part = chamfer(20, 30, 10, c=2, z0=1)
    assert part.bounding_box() == pytest.approx((-10, -15, 1, 10, 15, 11))
    # 12 edges each lose a right triangle of legs c, and each corner keeps a c^3 / 6 tip of its cube.
    x, y, z, c = 20, 30, 10, 2
    assert part.volume() == pytest.approx(x * y * z - 2 * c * c * (x + y + z) + 16 * c**3 / 3)
    assert solid(part)
    # The bottom face shrinks by c on every side.
    assert size(part.slice(1.0001).extrude(1)) == pytest.approx((16, 26, 1), abs=0.01)
    with pytest.raises(ValueError):
        chamfer(10, 10, 4, c=2)


def test_shell_hollows_a_box_to_an_exact_wall():
    outer = box(40, 30, 20, z0=2)
    closed = shell(outer, wall=2)
    assert closed.bounding_box() == pytest.approx(outer.bounding_box())
    assert closed.volume() == pytest.approx(40 * 30 * 20 - 36 * 26 * 16)
    opened = shell(outer, wall=2, open_top=True)
    assert opened.volume() == pytest.approx(40 * 30 * 20 - 36 * 26 * 18)
    assert solid(opened)
    # Just under the rim, only the walls are left. Just above the floor, the cavity starts.
    assert opened.slice(21.9).area() == pytest.approx(40 * 30 - 36 * 26)
    assert opened.slice(3.9).area() == pytest.approx(40 * 30)
    assert opened.slice(4.1).area() == pytest.approx(40 * 30 - 36 * 26)


def test_shell_works_on_round_outlines_and_refuses_sloped_parts():
    cup = shell(cyl(30, 40), wall=2, open_top=True)
    assert cup.volume() == pytest.approx(math.pi * (15**2 * 40 - 13**2 * 38), rel=0.01)
    assert solid(cup)
    with pytest.raises(ValueError):
        shell(chamfer(20, 20, 20, c=2), wall=2)
    # A leaning block has the same area at every level and the volume that area gives, but its walls slope.
    leaning = Manifold.batch_hull([box(10, 10, 0.01), box(10, 10, 0.01, z0=9.99).translate((7, 0, 0))])
    with pytest.raises(ValueError):
        shell(leaning, wall=1)
    # A thin notch between any few sampled levels still makes the part no prism.
    notched = cut(box(40, 30, 20), box(10, 6, 0.5, z0=5.25).translate((0, 15, 0)))
    with pytest.raises(ValueError):
        shell(notched, wall=2)
    # A 2 mm side bore removes only 9 mm3 of a 144000 mm3 box, and shelling it would open the cavity.
    bored = cut(box(80, 60, 30), rod(2, 6, "y").translate((0, 30, 6)))
    with pytest.raises(ValueError):
        shell(bored, wall=2)
    # A notch in the band below an open rim would open the side there.
    rim_notch = cut(box(40, 30, 20), box(50, 4, 3, z0=17).translate((0, 15, 0)))
    with pytest.raises(ValueError):
        shell(rim_notch, wall=2, open_top=True)


def test_shell_takes_open_trays_whose_rim_height_rounds_in_floats():
    # 13.4 is not exact in binary, so the rim's height carries float error.
    tray = shell(box(40, 30, 13.4), wall=0.4, open_top=True)
    assert tray.volume() == pytest.approx(40 * 30 * 13.4 - 39.2 * 29.2 * 13.0)
    # A cavity far shallower than the rim trim is still measured, so a recess under the floor is caught.
    recessed = cut(box(40, 30, 2.001), box(10, 10, 0.5))
    with pytest.raises(ValueError):
        shell(recessed, wall=2, open_top=True)


def test_shell_takes_a_large_straight_part_with_many_holes():
    # An air guide: 100 round holes through a 246 mm plate 200 mm tall, where boolean round-off is largest.
    holes = [
        CrossSection.circle(10, 36).translate(((i - 4.5) * 24, (j - 4.5) * 24)) for i in range(10) for j in range(10)
    ]
    grid = CrossSection.square((246, 246), center=True) - CrossSection.batch_boolean(holes, OpType.Add)
    guide = shell(Manifold.extrude(grid, 200), wall=0.8)
    assert guide.status().name == "NoError"
    assert guide.volume() < Manifold.extrude(grid, 200).volume()
    with pytest.raises(ValueError):
        shell(box(10, 10, 10), wall=5)


def crest_angle(part, z):
    """The angle in degrees around Z of the thread's crest, at height z."""
    points = np.concatenate([np.asarray(p) for p in part.slice(z).to_polygons()])
    r = np.hypot(points[:, 0], points[:, 1])
    crest = points[r > r.max() - 1e-6]
    return math.degrees(math.atan2(crest[:, 1].mean(), crest[:, 0].mean()))


def test_thread_is_a_right_hand_helix_of_the_given_size():
    bolt = thread(10, 1.5, 20, z0=4)
    assert bolt.bounding_box() == pytest.approx((-5, -5, 4, 5, 5, 24), abs=0.02)
    assert solid(bolt)
    core = 5 - 0.5413 * 1.5
    assert math.pi * core**2 * 20 < bolt.volume() < math.pi * 25 * 20
    # The deepest point of the thread is the core radius.
    points = np.concatenate([np.asarray(p) for p in bolt.slice(10).to_polygons()])
    assert np.hypot(points[:, 0], points[:, 1]).min() == pytest.approx(core, abs=0.01)
    # A quarter pitch up, the crest has turned a quarter turn counterclockwise, seen from above. A left-hand thread
    # would read 270. The crest is a few sampled points, so its angle is only close.
    turned = (crest_angle(bolt, 4 + 1.5 / 4 + 3) - crest_angle(bolt, 4 + 3)) % 360
    assert turned == pytest.approx(90, abs=6)


def test_a_nut_cut_with_clearance_fits_its_bolt_without_overlap():
    bolt = thread(8, 1.25, 12)
    nut = cut(cyl(16, 8, z0=2), thread(8.4, 1.25, 12))
    assert solid(bolt)
    assert (bolt ^ nut).volume() < 1e-6


def test_text3d_is_raised_text_of_the_given_letter_height():
    sign = text3d("HE", size=7, height=1.2, z0=3)
    x0, y0, z0, x1, y1, z1 = sign.bounding_box()
    # Each letter is 4 grid units wide with 2 between, plus half a stroke at each end: 11 of the 7 units in size.
    assert (x1 - x0, y1 - y0, z1 - z0) == pytest.approx((11, 7, 1.2), abs=0.02)
    assert (x0 + x1, y0 + y1, z0) == pytest.approx((0, 0, 3), abs=0.02)
    assert not sign.is_empty() and sign.status().name == "NoError"
    assert text3d("he", 7, 1.2).volume() == pytest.approx(sign.volume())
    with pytest.raises(ValueError):
        text3d("café", 7, 1)


def test_text_unions_onto_a_plate_as_one_solid():
    plate = box(60, 20, 2)
    label = on(text3d("PART 7", 8, 1), plate)
    assert solid(plate + label)
    assert (plate + label).volume() == pytest.approx(plate.volume() + label.volume())


def test_mirror_x_adds_the_mirror_image_across_x_0():
    half = box(10, 4, 4).translate((12, 3, 0))
    both = mirror_x(half)
    assert both.bounding_box() == pytest.approx((-17, 1, 0, 17, 5, 4))
    assert both.volume() == pytest.approx(2 * half.volume())


def test_union_and_cut_combine_parts():
    a, b = box(10, 10, 10), box(10, 10, 10).translate((5, 0, 0))
    assert union(a, b).volume() == pytest.approx(1500)
    holed = cut(box(20, 20, 5), rod(4, 30, "z"), rod(4, 30, "z").translate((6, 0, 0)))
    assert holed.volume() == pytest.approx(2000 - 2 * math.pi * 4 * 5, rel=0.01)
    assert holed.genus() == 2


def test_check_passes_parts_that_touch_and_reports_each_one(capsys):
    base = bevel(60, 40, 4, r=3)
    lid = on(box(40, 20, 6), base)
    check({"base": base, "lid": lid}, expect={"base": (60, 40, 4), "lid": (40, 20, 6)})
    out = capsys.readouterr().out.splitlines()
    assert out[0].startswith("base  WT yes  NM ok  genus 0  size 60.00 x 40.00 x 4.00")
    assert "vol " in out[0] and "bbox (-30.00, -20.00, 0.00)..(30.00, 20.00, 4.00)" in out[0]
    assert out[1].startswith("lid   WT yes  NM ok  genus 0  size 40.00 x 20.00 x 6.00")
    assert out[2] == "fit base/lid  overlap 0  gap 0.00"
    assert out[-1] == "check ok: 2 parts, no unplanned overlap above 1e-6 mm3"


def test_check_reads_round_off_between_touching_parts_as_no_overlap(capsys):
    # This pair leaves a volume near -1e-15 from boolean round-off where the case sits on the plate.
    plate = bevel(80, 60, 4, r=5)
    case = on(shell(bevel(60, 40, 22, r=4), wall=1.6, open_top=True), plate).translate((-8, 0, 0))
    check({"plate": plate, "case": case})
    assert "fit plate/case  overlap 0  gap 0.00" in capsys.readouterr().out.splitlines()


def test_check_prints_only_pairs_within_5_mm(capsys):
    row = {f"block{i}": box(10, 10, 10).translate((i * 13, 0, 0)) for i in range(4)}
    check(row)
    fits = [line.split()[1] for line in capsys.readouterr().out.splitlines() if line.startswith("fit ")]
    # Neighbors stand 3 mm apart. Every other pair stands 16 mm or more apart.
    assert fits == ["block0/block1", "block1/block2", "block2/block3"]


def test_check_reports_the_gap_between_parts_with_clearance(capsys):
    check({"pin": cyl(5, 10), "hole": cut(box(20, 20, 10), cyl(5.4, 30, z0=-10))})
    fit = next(line for line in capsys.readouterr().out.splitlines() if line.startswith("fit pin/hole"))
    # 0.2 mm each side, a little less where the hole's polygon cuts across between its corners.
    assert fit.startswith("fit pin/hole  overlap 0  gap 0.")
    assert float(fit.split("gap ")[1]) == pytest.approx(0.2, abs=0.02)


def test_check_fails_loudly_when_parts_overlap(capsys):
    base = box(40, 40, 5)
    sunk = box(10, 10, 10, z0=4)
    with pytest.raises(CheckFailed) as failed:
        check({"base": base, "sunk": sunk})
    assert failed.value.failures == ["base and sunk overlap by 100 mm3"]
    assert "FAIL base and sunk overlap by 100 mm3" in capsys.readouterr().out


def test_check_lets_a_named_press_fit_overlap_and_fails_every_other_pair(capsys):
    pin = cyl(5, 10)
    hub = cut(box(20, 20, 8), cyl(4.9, 30, z0=-10))
    check({"pin": pin, "hub": hub}, interfere=[("hub", "pin")])
    out = capsys.readouterr().out.splitlines()
    fit = next(line for line in out if line.startswith("fit pin/hub"))
    # The run tool keeps only the end of a long output, so the last line names the planned overlap too.
    assert out[-1].startswith("check ok: 2 parts, no unplanned overlap above 1e-6 mm3, interfere pin/hub ")
    assert fit.endswith("(interfere)") and float(fit.split("overlap ")[1].split()[0]) > 1
    with pytest.raises(CheckFailed):
        check({"pin": pin, "hub": hub})
    # A named pair laid out apart for printing shows the search limit, not a false distance.
    check({"pin": pin.translate((40, 0, 0)), "hub": hub}, interfere=[("pin", "hub")])
    assert "fit pin/hub  overlap 0  gap >5  (interfere)" in capsys.readouterr().out.splitlines()
    with pytest.raises(CheckFailed) as failed:
        check({"pin": pin, "hub": hub}, interfere=[("pin", "hb")])
    assert "interfere names no part called hb" in failed.value.failures


def test_check_fails_when_a_part_is_not_the_expected_size():
    with pytest.raises(CheckFailed) as failed:
        check({"plate": box(60, 40, 4)}, expect={"plate": (60, 40, 5), "lid": (1, 1, 1)})
    assert len(failed.value.failures) == 2
    with pytest.raises(CheckFailed) as failed:
        check({}, expect={"lid": (10, 10, 2)})
    assert failed.value.failures == ["no parts to check", "expected a part named lid"]


def test_check_fails_an_empty_part():
    with pytest.raises(CheckFailed):
        check({"nothing": box(10, 10, 10) - box(20, 20, 20)})


def test_check_fails_a_flat_or_inside_out_part():
    with pytest.raises(CheckFailed):
        check({"flat": box(10, 10, 10).scale((1, 1, 0))})
    mesh = box(10, 10, 10).to_mesh()
    flipped = np.array(np.asarray(mesh.tri_verts)[:, ::-1], dtype=np.uint32, order="C")
    inside_out = Manifold(Mesh(np.array(mesh.vert_properties, dtype=np.float32, order="C"), flipped))
    with pytest.raises(CheckFailed) as failed:
        check({"inside_out": inside_out})
    assert failed.value.failures == ["inside_out has no volume, or is inside out"]


def test_check_fails_a_stray_inside_out_piece_but_passes_a_sealed_cavity():
    solid_mesh, small_mesh = box(20, 20, 20).to_mesh(), box(10, 10, 10).translate((40, 0, 0)).to_mesh()
    verts = np.vstack([np.asarray(solid_mesh.vert_properties), np.asarray(small_mesh.vert_properties)])
    flipped = np.asarray(small_mesh.tri_verts)[:, ::-1] + len(solid_mesh.vert_properties)
    tris = np.vstack([np.asarray(solid_mesh.tri_verts), flipped])
    mixed = Manifold(Mesh(np.array(verts, dtype=np.float32, order="C"), np.array(tris, dtype=np.uint32, order="C")))
    # The inside-out cube takes 1000 mm3 off the solid's 8000, so the total alone looks like a solid.
    assert mixed.volume() == pytest.approx(7000)
    with pytest.raises(CheckFailed):
        check({"mixed": mixed})
    check({"sealed": shell(box(20, 20, 20), wall=2)})


def test_check_fails_an_inside_out_piece_that_pokes_out_of_its_solid():
    outer, inner = box(20, 20, 20).to_mesh(), box(10, 10, 10).translate((6, 0, 5)).to_mesh()
    verts = np.vstack([np.asarray(outer.vert_properties), np.asarray(inner.vert_properties)])
    flipped = np.asarray(inner.tri_verts)[:, ::-1] + len(outer.vert_properties)
    tris = np.vstack([np.asarray(outer.tri_verts), flipped])
    # The inside-out cube spans x 1..11, so 1 mm of it sticks out past the solid's face at x = 10.
    poking = Manifold(Mesh(np.array(verts, dtype=np.float32, order="C"), np.array(tris, dtype=np.uint32, order="C")))
    with pytest.raises(CheckFailed):
        check({"poking": poking})


def test_check_passes_a_solid_whose_mesh_splits_vertices_at_sharp_edges():
    # Normals split each corner of the cube into three vertices, one per face.
    sharp = box(10, 10, 10).calculate_normals(0, 30)
    assert len(sharp.to_mesh().vert_properties) > 8
    check({"sharp": sharp})


def multi_part_build():
    base = bevel(60, 40, 4, r=4)
    case = on(shell(bevel(56, 36, 20, r=3), wall=1.6, open_top=True), base)
    label = on(text3d("M3D", 8, 1), base).translate((0, -26, 0))
    bolt = on(thread(10, 1.5, 20), base).translate((40, 0, 0))
    return {"base": base, "case": case, "label": label, "bolt": bolt}


def test_render_preview_draws_four_views_of_every_part(tmp_path):
    parts = multi_part_build()
    check(parts)
    path = render_preview(parts, str(tmp_path / "preview.png"))
    image = Image.open(path)
    assert image.format == "PNG"
    width, height = image.size
    # The read tool sends an image whole only up to 2000 x 2000 and 4.5 MB.
    assert width == 1200 and 1200 < height <= 2000
    assert Path(path).stat().st_size < 4.5 * 1024 * 1024
    pixels = np.asarray(image.convert("RGB")).astype(int)
    for k in range(4):
        tile = pixels[(k // 2) * 600 : (k // 2) * 600 + 600, (k % 2) * 600 : (k % 2) * 600 + 600]
        # A part pixel is colored: its channels differ, unlike the white page, gray labels, and dark outlines.
        colored = (tile.max(axis=2) - tile.min(axis=2)) > 40
        assert 0.03 < colored.mean() < 0.9, f"view {k} covers {colored.mean():.3f} of its panel"
    # Every part's color shows, shaded, somewhere in the views.
    views = pixels[:1200].reshape(-1, 3)
    for rgb in [(70, 130, 220), (235, 140, 50), (80, 175, 95), (205, 75, 90)]:
        hue = np.array(rgb) / np.linalg.norm(rgb)
        lit = views[(views.max(axis=1) - views.min(axis=1)) > 40]
        cosine = (lit @ hue) / np.linalg.norm(lit, axis=1)
        assert (cosine > 0.999).sum() > 200, f"color {rgb} is missing"


def test_render_preview_stays_within_the_read_tool_limits(tmp_path):
    many = {f"peg{i}": cyl(4, 6).translate((i % 8 * 6, i // 8 * 6, 0)) for i in range(64)}
    for parts, size in [(many, 1200), ({"plate": box(40, 40, 4)}, 2000)]:
        path = render_preview(parts, str(tmp_path / f"{len(parts)}.png"), size=size)
        width, height = Image.open(path).size
        assert width <= 2000 and height <= 2000
        # The read tool counts the base64 text it sends.
        assert len(base64.b64encode(Path(path).read_bytes())) <= 4.5 * 1024 * 1024


def test_render_preview_shades_a_steep_flat_face_instead_of_outlining_it(tmp_path):
    # A plate tipped 80 degrees: seen from the top, its depth changes fast across one flat face.
    tipped = box(40, 40, 1).rotate((80, 0, 0))
    path = render_preview({"plate": tipped}, str(tmp_path / "tipped.png"))
    top = np.asarray(Image.open(path).convert("RGB")).astype(int)[600:1200, :600]
    part = top.sum(axis=2) < 3 * 245
    outline = top.max(axis=2) < 60
    assert part.sum() > 1000
    assert outline.sum() / part.sum() < 0.3


def test_render_preview_gives_every_part_its_own_color(tmp_path):
    row = {f"block{i}": box(8, 8, 8).translate((i * 12, 0, 0)) for i in range(9)}
    path = render_preview(row, str(tmp_path / "row.png"))
    top = np.asarray(Image.open(path).convert("RGB"))[600:1200, :600].reshape(-1, 3)
    # From the top, each block's flat roof is one shade of its own color.
    colors, counts = np.unique(top, axis=0, return_counts=True)
    roofs = {tuple(c) for c, n in zip(colors, counts) if n > 100 and int(c.max()) - int(c.min()) > 30}
    assert len(roofs) == 9


def test_render_preview_keeps_a_long_name_and_its_size_in_its_legend_column(tmp_path):
    parts = {"lower left adjustable mounting bracket": box(120, 120, 54), "pin": cyl(4, 10).translate((80, 0, 0))}
    path = render_preview(parts, str(tmp_path / "legend.png"))
    legend = np.asarray(Image.open(path).convert("RGB")).astype(int)[1200:, :]
    ink = legend.max(axis=2) < 120
    # The first column's text ends before the second column's swatch starts at x = 600.
    assert not ink[:, 590:600].any()


def test_render_preview_keeps_one_scale_across_views(tmp_path):
    path = render_preview({"bar": box(100, 10, 10)}, str(tmp_path / "bar.png"))
    pixels = np.asarray(Image.open(path).convert("RGB")).astype(int)

    def extent(tile, axis):
        colored = (tile.max(axis=2) - tile.min(axis=2)) > 40
        hits = np.flatnonzero(colored.any(axis=axis))
        return hits[-1] - hits[0] + 1

    front = pixels[:600, :600]
    right = pixels[:600, 600:1200]
    # The bar is 100 long in X and 10 in Y, so the front view draws it ten times wider than the right view does.
    assert extent(front, 0) / extent(right, 0) == pytest.approx(10, rel=0.1)
