"""Mesh columns the exporter writes per corner: n-gon triangulation, unit tangents and vertex colours.
The array maths needs numpy only (tests/test_meshdata.py); the functions that take a mesh need Blender."""
import numpy as np


def triangulate_ngons(mesh):
    """Splits every face of more than four corners into triangles in place (`mesh.calc_tangents` takes triangles and
    quads only). UV maps, colours, normals and material indices follow the corners; vertices keep their indices. Call it
    on an evaluated or copied mesh, never on the user's."""
    import bmesh
    starts = np.empty(len(mesh.polygons), dtype=np.int64)
    mesh.polygons.foreach_get("loop_start", starts)
    if not len(starts) or np.diff(starts, append=len(mesh.loops)).max() <= 4:
        return
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4])
        bm.to_mesh(mesh)
    finally:
        bm.free()
    mesh.update()
