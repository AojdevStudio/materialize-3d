"""The shared renderer of rules section 8, run in headless Blender 5.2.3:

    blender --factory-startup -b --python bakeoff/py/render.py -- <request.json>

The request is `{"parts": [stl paths, in the prompt's order], "out": <folder>}`. Both engines' meshes go through this
same STL import. Each part is placed by section 5 (lowest point at z = 0, XY bounding box centered at the origin, never
rotated), then the parts are laid out along +X in their order, 10 mm apart. Workbench, one matte mid-gray material, one
fixed light, 1024 x 1024 px. Six views, each an orthographic camera with a fixed direction that frames the layout's
bounding box with the same margin. The PNGs carry no stamp or metadata.
"""

import json
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

GAP = 10.0
SIZE = 1024
MARGIN = 1.12
GRAY = (0.5, 0.5, 0.5)
BACKGROUND = (0.92, 0.92, 0.92)
#: Each view's direction from the layout's center toward the camera, and the camera's up.
VIEWS = {
    "front": (Vector((0, -1, 0)), Vector((0, 0, 1))),
    "right": (Vector((1, 0, 0)), Vector((0, 0, 1))),
    "top": (Vector((0, 0, 1)), Vector((0, 1, 0))),
    "underside": (Vector((0, 0, -1)), Vector((0, 1, 0))),
    "isometric": (Vector((1, -1, 1)).normalized(), Vector((0, 0, 1))),
    "three_quarter": (Vector((-1, -2, 1.5)).normalized(), Vector((0, 0, 1))),
}


def world_points(obj):
    return [obj.matrix_world @ v.co for v in obj.data.vertices]


def bounds(points):
    low = Vector((min(p.x for p in points), min(p.y for p in points), min(p.z for p in points)))
    high = Vector((max(p.x for p in points), max(p.y for p in points), max(p.z for p in points)))
    return low, high


def main():
    request = json.loads(Path(sys.argv[sys.argv.index("--") + 1]).read_text())
    out = Path(request["out"])
    out.mkdir(parents=True, exist_ok=True)

    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)

    placed = []
    cursor = None
    for path in request["parts"]:
        bpy.ops.wm.stl_import(filepath=path, global_scale=1.0, use_scene_unit=False, forward_axis="Y", up_axis="Z")
        obj = bpy.context.selected_objects[0]
        bpy.context.view_layer.update()
        low, high = bounds(world_points(obj))
        # Section 5: lowest point at z = 0, XY box centered at the origin.
        obj.location += Vector((-(low.x + high.x) / 2, -(low.y + high.y) / 2, -low.z))
        bpy.context.view_layer.update()
        low, high = bounds(world_points(obj))
        # Along +X in the order of the parts, 10 mm apart.
        if cursor is not None:
            obj.location.x += cursor + GAP - low.x
            bpy.context.view_layer.update()
            low, high = bounds(world_points(obj))
        cursor = high.x
        placed.append(obj)

    material = bpy.data.materials.new("matte")
    material.diffuse_color = (*GRAY, 1.0)
    material.roughness = 1.0
    material.specular_intensity = 0.0
    for obj in placed:
        obj.data.materials.clear()
        obj.data.materials.append(material)

    scene = bpy.context.scene
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.render.resolution_x = SIZE
    scene.render.resolution_y = SIZE
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.use_stamp = False
    for flag in dir(scene.render):
        if flag.startswith("use_stamp"):
            setattr(scene.render, flag, False)
    shading = scene.display.shading
    shading.light = "STUDIO"
    shading.studio_light = "Default"
    shading.color_type = "SINGLE"
    shading.single_color = GRAY
    shading.show_specular_highlight = False
    shading.show_shadows = False
    shading.show_cavity = False
    shading.background_type = "WORLD"
    if scene.world is None:
        scene.world = bpy.data.worlds.new("world")
    scene.world.color = BACKGROUND
    scene.view_settings.view_transform = "Standard"

    all_points = [p for obj in placed for p in world_points(obj)]
    low, high = bounds(all_points)
    center = (low + high) / 2
    corners = [Vector((x, y, z)) for x in (low.x, high.x) for y in (low.y, high.y) for z in (low.z, high.z)]
    reach = (high - low).length

    camera_data = bpy.data.cameras.new("camera")
    camera_data.type = "ORTHO"
    camera_data.clip_start = 0.1
    camera_data.clip_end = reach * 10 + 100
    camera = bpy.data.objects.new("camera", camera_data)
    scene.collection.objects.link(camera)
    scene.camera = camera

    written = {}
    for name, (direction, up) in VIEWS.items():
        location = center + direction * (reach * 2 + 50)
        # The camera looks along -direction, with `up` as its up.
        forward = -direction
        right = forward.cross(up).normalized()
        true_up = right.cross(forward).normalized()
        basis = Matrix((right, true_up, -forward)).transposed()
        camera.matrix_world = Matrix.Translation(location) @ basis.to_4x4()
        width = max(abs((c - center).dot(right)) for c in corners) * 2
        height = max(abs((c - center).dot(true_up)) for c in corners) * 2
        camera_data.ortho_scale = max(width, height) * MARGIN
        target = out / f"{name}.png"
        scene.render.filepath = str(target)
        bpy.ops.render.render(write_still=True)
        written[name] = str(target)
    (out / "views.json").write_text(json.dumps({"views": written, "bounds": [list(low), list(high)]}))


main()
