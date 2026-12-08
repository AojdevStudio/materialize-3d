# Rebuilds the scene from PARAMS. Every size is in mm.
import bpy

C.scene.unit_settings.system = "METRIC"
C.scene.unit_settings.length_unit = "MILLIMETERS"
C.scene.unit_settings.scale_length = 0.001
for data in (D.objects, D.meshes, D.collections):
    for item in list(data):
        data.remove(item)

P = PARAMS


def solid(name, add, scale=(1, 1, 1), **size):
    """Adds a primitive and applies its transform, so the mesh sits where it was placed and the origin is (0, 0, 0)."""
    add(**size)
    obj = C.active_object
    obj.name = obj.data.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    return obj


def cut(base, tool):
    mod = base.modifiers.new("cut", "BOOLEAN")
    mod.operation, mod.solver, mod.object = "DIFFERENCE", "EXACT", tool
    with C.temp_override(object=base, active_object=base):
        bpy.ops.object.modifier_apply(modifier=mod.name)
    D.objects.remove(tool)


# The parts, each in print orientation and resting on z = 0.
base = solid("base", bpy.ops.mesh.primitive_cube_add, size=1, location=(0, 0, P["base_h"] / 2), scale=(P["base_w"], P["base_d"], P["base_h"]))
bore = solid("bore", bpy.ops.mesh.primitive_cylinder_add, vertices=64, radius=P["bore_d"] / 2, depth=P["base_h"] + 2, location=(0, 0, P["base_h"] / 2))
cut(base, bore)
pin = solid("pin", bpy.ops.mesh.primitive_cylinder_add, vertices=64, radius=P["pin_d"] / 2, depth=P["pin_h"], location=(0, 0, P["pin_h"] / 2))

# The assembly: a copy of each part that shares its mesh, moved to where the part sits. The pin stands 2 mm up in its bore.
asm = D.collections.new("assembly")
C.scene.collection.children.link(asm)
for part, at in ((base, (0, 0, 0)), (pin, (0, 0, 2))):
    copy = part.copy()
    copy.name = f"asm.{part.name}"
    copy.location = at
    asm.objects.link(copy)
