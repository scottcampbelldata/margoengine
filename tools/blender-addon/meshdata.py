"""Mesh columns the exporter writes per corner: n-gon triangulation, unit tangents and vertex colours.
The array maths needs numpy only (tests/test_meshdata.py); the functions that take a mesh need Blender."""
import numpy as np


def unit_tangents(tangents, normals, signs):
    """(tangents (n,3), w (n,)) with every tangent a unit vector orthogonal to its unit normal and w exactly +-1.

    Blender writes zero-length tangents where the UV derivative is degenerate (and the sign 0 there): Margo's geometry
    check refuses them. Gram-Schmidt against the normal; a tangent too short or not finite after that becomes any unit
    vector orthogonal to the normal (the cross of the normal with its least-aligned axis)."""
    tangents = np.array(tangents, dtype=np.float64).reshape(-1, 3)
    normals = np.asarray(normals, dtype=np.float64).reshape(-1, 3)
    with np.errstate(over="ignore", invalid="ignore"):
        tangents = tangents - normals * np.einsum("ij,ij->i", tangents, normals)[:, None]
        lengths = np.sqrt(np.einsum("ij,ij->i", tangents, tangents))
        good = np.isfinite(tangents).all(axis=1) & np.isfinite(lengths) & (lengths > 1e-6)
        tangents[good] /= lengths[good][:, None]
    if not good.all():
        n = normals[~good]
        axis = np.zeros_like(n)
        axis[np.arange(len(n)), np.argmin(np.abs(n), axis=1)] = 1
        other = np.cross(n, axis)
        tangents[~good] = other / np.linalg.norm(other, axis=1)[:, None]
    return tangents.astype(np.float32), np.where(np.asarray(signs) < 0, -1, 1).astype(np.float32)


def vertex_colors(values, domain, loop_vertices):
    """Per-corner linear RGBA in [0,1] from a colour attribute's `values` (n,4): per vertex when `domain` is "POINT",
    per corner otherwise. Non-finite channels become 0."""
    rgba = np.asarray(values, dtype=np.float32).reshape(-1, 4)
    if domain == "POINT":
        rgba = rgba[loop_vertices]
    return np.clip(np.nan_to_num(rgba, nan=0.0, posinf=1.0, neginf=0.0), 0, 1)


def render_colors(mesh, loop_vertices):
    """The render colour attribute (the one Blender shows and bakes) as corner RGBA, or None for a mesh without one.
    Byte colours read back scene-linear through `color`, as float colours do."""
    attributes = mesh.color_attributes
    if not len(attributes):
        return None
    index = attributes.render_color_index
    attribute = attributes[index] if 0 <= index < len(attributes) else attributes[0]
    values = np.empty(len(attribute.data) * 4, dtype=np.float32)
    attribute.data.foreach_get("color", values)
    return vertex_colors(values, attribute.domain, loop_vertices)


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
