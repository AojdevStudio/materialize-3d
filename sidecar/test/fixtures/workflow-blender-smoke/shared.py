# The fit check the workflow asks for: the solid volume two parts share, in mm3. It leaves the scene as it was.
import bmesh


def shared(a, b):
    tmp = D.objects[a].copy()
    tmp.data = D.objects[a].data.copy()
    C.scene.collection.objects.link(tmp)
    cut = tmp.modifiers.new("shared", "BOOLEAN")
    cut.operation, cut.solver, cut.object = "INTERSECT", "EXACT", D.objects[b]
    bm = bmesh.new()
    bm.from_object(tmp, C.evaluated_depsgraph_get())
    bm.transform(tmp.matrix_world)
    volume = abs(bm.calc_volume())
    bm.free()
    mesh = tmp.data
    D.objects.remove(tmp)
    D.meshes.remove(mesh)
    return round(volume, 3)
