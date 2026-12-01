"""Run only in a separate factory-startup/background Blender process (npm run modern:test:blender). Regressions for the
exporter's per-corner mesh data, checked against Blender itself:

- n-gons: a face of more than four corners used to fail the export at `calc_tangents`; it is triangulated on an evaluated
  copy (never the user's mesh) and keeps UVs, the second UV map, normals, colours and material slots.
- tangents: no exported tangent is zero-length; each is unit, orthogonal to the normal, with w of +1 or -1.
- vertex colours: the render colour attribute is COLOR_0 in linear (byte or float, point or corner domain).
- _LOD groups export together with the object hierarchy unless a level is itself animated."""
from pathlib import Path
import importlib.util
import json
import struct
import sys
import tempfile

import bmesh
import bpy
import numpy as np

addon = Path(__file__).parents[1]
spec = importlib.util.spec_from_file_location("margo_export", addon / "__init__.py", submodule_search_locations=[str(addon)])
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)
from margo_export.exporter import export_scene

output = Path(sys.argv[sys.argv.index("--") + 1]).resolve() if "--" in sys.argv else Path(tempfile.mkdtemp())
output.mkdir(parents=True, exist_ok=True)


def sections(path):
    data = Path(path).read_bytes()
    count = struct.unpack_from("<I", data, 12)[0]
    table = [struct.unpack_from("<4I", data, 64 + 16 * i) for i in range(count)]
    payload = [data[offset:offset + length] for _, offset, length, _ in table]
    return json.loads(payload[0]), payload


def vertices_of(manifest, payload):
    """The 80-byte vertices of every primitive of the first mesh, one (n, 20) array per primitive."""
    return [np.frombuffer(payload[p["vertices"]], "<f4").reshape(-1, 20) for p in manifest["meshes"][0]["primitives"]]


def fresh():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    return bpy.context.scene


def make_mesh(name, faces, points, uvs=True):
    """An object from `faces` (vertex index tuples) over `points`; every face gets a planar UV projection onto XY."""
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points, [], faces)
    mesh.update()
    if uvs:
        layer = mesh.uv_layers.new(name="UVMap")
        for loop in mesh.loops:
            x, y, _ = mesh.vertices[loop.vertex_index].co
            layer.data[loop.index].uv = (x * 0.1 + 0.5, y * 0.1 + 0.5)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def hexagon_points(count=6, z=0.0):
    angles = [2 * np.pi * i / count for i in range(count)]
    return [(float(np.cos(a)), float(np.sin(a)), z) for a in angles]


# n-gons: a hexagon and a quad in two material slots, with a second UV map. The user's mesh keeps its face count.
fresh()
points = hexagon_points() + [(3, 0, 0), (3, 1, 0), (2, 1, 0)]
obj = make_mesh("Ngon", [(0, 1, 2, 3, 4, 5), (1, 6, 7, 8)], points)
second = obj.data.uv_layers.new(name="Light")
for loop in obj.data.loops:
    second.data[loop.index].uv = (0.125, 0.75)
for index in range(2):
    material = bpy.data.materials.new(f"M{index}")
    material.diffuse_color = (index, 1 - index, 0, 1)
    obj.data.materials.append(material)
obj.data.polygons[1].material_index = 1
path = output / "ngon.margo"
export_scene(bpy.context, str(path), bake_size=0, lights_cameras=False)
assert [len(p.vertices) for p in obj.data.polygons] == [6, 4], "the export changed the user's mesh"
manifest, payload = sections(path)
primitives = vertices_of(manifest, payload)
assert len(primitives) == 2, f"both material slots must survive, got {len(primitives)} primitives"
indices = [np.frombuffer(payload[p["indices"]], "<u2")  for p in manifest["meshes"][0]["primitives"]]
assert sorted(len(i) // 3 for i in indices) == [2, 4], f"hexagon is 4 triangles and the quad 2: {[len(i) // 3 for i in indices]}"
for vertices in primitives:
    assert np.allclose(vertices[:, 14:16], [[0.125, 0.25]]), "UV1 (the second map) was lost"
    assert vertices[:, 12:14].min() >= 0 and vertices[:, 12:14].max() <= 1, "UV0 was lost"
    assert np.allclose(np.linalg.norm(vertices[:, 4:7], axis=1), 1, atol=1e-5), "normals are not unit"
# The animated path (a shape-keyed mesh) triangulates a copy: the user's mesh and its keys stay as they were.
fresh()
obj = make_mesh("Morph", [(0, 1, 2, 3, 4, 5)], hexagon_points())
obj.shape_key_add(name="Basis")
obj.shape_key_add(name="Wide").data[0].co.x += 0.5
export_scene(bpy.context, str(output / "ngon-morph.margo"), bake_size=0, lights_cameras=False)
assert len(obj.data.polygons) == 1 and len(obj.data.polygons[0].vertices) == 6, "the animated export changed the user's mesh"
manifest, payload = sections(output / "ngon-morph.margo")
assert len(payload[manifest["meshes"][0]["primitives"][0]["indices"]]) == 4 * 3 * 2, "the hexagon is four triangles"
# Tangents: a face whose UVs collapse to one point (a zero UV derivative) makes Blender write zero tangents; the export
# rebuilds a unit tangent orthogonal to the normal with w of +-1 there and keeps the real ones elsewhere.
fresh()
obj = make_mesh("Collapsed", [(0, 1, 2, 3), (1, 4, 5, 2)], [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0), (2, 0, 0), (2, 1, 0)])
layer = obj.data.uv_layers[0]
for loop in obj.data.polygons[1].loop_indices:
    layer.data[loop].uv = (0.3, 0.3)
export_scene(bpy.context, str(output / "collapsed.margo"), bake_size=0, lights_cameras=False)
manifest, payload = sections(output / "collapsed.margo")
vertices = np.concatenate(vertices_of(manifest, payload))
tangent, normal, w = vertices[:, 8:11], vertices[:, 4:7], vertices[:, 11]
assert np.allclose(np.linalg.norm(tangent, axis=1), 1, atol=1e-5), f"tangent lengths {np.linalg.norm(tangent, axis=1)}"
assert np.allclose(np.einsum("ij,ij->i", tangent, normal), 0, atol=1e-5), "a tangent is not orthogonal to its normal"
assert np.isin(w, (-1, 1)).all(), f"handedness {w}"
# Vertex colours: the render colour attribute is COLOR_0 in linear, whatever its type and domain; an unrendered one is not.
COLORS = [(0.9, 0.1, 0.2, 1.0), (0.2, 0.7, 0.1, 0.5), (0.05, 0.3, 0.8, 1.0), (0.6, 0.6, 0.0, 0.25)]


def check_colors(obj, expect, name, bake_size=0):
    export_scene(bpy.context, str(output / f"{name}.margo"), bake_size=bake_size, lights_cameras=False)
    manifest, payload = sections(output / f"{name}.margo")
    for row in np.concatenate(vertices_of(manifest, payload)):
        x, y, z = row[0], -row[2], row[1]  # Margo (x, z, -y) back to Blender
        at = int(round(x)) + 2 * int(round(y))
        assert np.allclose(row[16:20], expect[at], atol=2e-3), f"{name}: vertex {at} colour {row[16:20]} != {expect[at]}"


fresh()
obj = make_mesh("Tinted", [(0, 1, 3, 2)], [(0, 0, 0), (1, 0, 0), (0, 1, 0), (1, 1, 0)])
decoy = obj.data.color_attributes.new("Decoy", "FLOAT_COLOR", "POINT")
for index in range(4):
    decoy.data[index].color = (0, 0, 0, 1)
point = obj.data.color_attributes.new("Weathering", "FLOAT_COLOR", "POINT")
for index, color in enumerate(COLORS):
    point.data[index].color = color
obj.data.color_attributes.render_color_index = 1
check_colors(obj, COLORS, "colors-point")

obj.data.color_attributes.remove(decoy)
obj.data.color_attributes.remove(point)
corner = obj.data.color_attributes.new("Baked", "BYTE_COLOR", "CORNER")
expect = {}
for loop in obj.data.loops:
    color = COLORS[loop.vertex_index]
    corner.data[loop.index].color = color
    expect[loop.vertex_index] = tuple(corner.data[loop.index].color)  # what Blender holds after quantising to a byte
assert expect[0][0] != COLORS[0][0], "a byte colour is stored quantised"
check_colors(obj, [expect[i] for i in range(4)], "colors-corner-byte")
# A material that reads the colour attribute is baked with it: COLOR_0 stays white there, or the colour would apply twice.
material = bpy.data.materials.new("Painted")
if bpy.app.version < (5, 0, 0):
    material.use_nodes = True
node = material.node_tree.nodes.new("ShaderNodeVertexColor")
node.layer_name = corner.name
material.node_tree.links.new(node.outputs["Color"], next(n for n in material.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs["Base Color"])
obj.data.materials.append(material)
check_colors(obj, [(1, 1, 1, 1)] * 4, "colors-baked", bake_size=16)
# _LOD groups with the object hierarchy: an animated parent moves the whole group, the coarser levels stay out of the tree.
fresh()
rig = bpy.data.objects.new("Rig", None)
bpy.context.scene.collection.objects.link(rig)
rig.keyframe_insert("location", frame=1)
rig.location.x = 4
rig.keyframe_insert("location", frame=10)
for level, coverage in enumerate((0.5, 0.1)):
    part = make_mesh(f"Tree_LOD{level}", [(0, 1, 2)], [(0, 0, 0), (1, 0, 0), (0, 1, 0)], uvs=False)
    part["margo:lod_coverage"] = coverage
    part.parent = rig
export_scene(bpy.context, str(output / "lod-hierarchy.margo"), bake_size=0, lights_cameras=False, object_animation=True)
manifest, payload = sections(output / "lod-hierarchy.margo")
named = {n["name"]: (i, n) for i, n in enumerate(manifest["nodes"])}
fine, coarse = named["Tree_LOD0"], named["Tree_LOD1"]
assert fine[1]["extensions"]["MSFT_lod"]["ids"] == [coarse[0]], fine[1].get("extensions")
assert fine[1]["extras"]["MSFT_screencoverage"] == [0.5, 0.1]
assert manifest["scenes"][0]["nodes"] == [named["Rig"][0]], manifest["scenes"][0]
assert named["Rig"][1]["children"] == [fine[0]], "the coarser level must hang off MSFT_lod, not the scene tree"
assert manifest.get("animations"), "the parent's action must still export"

# A level that is itself animated is refused, by name.
levels = [o for o in bpy.data.objects if o.name.startswith("Tree_LOD")]
levels[1].keyframe_insert("location", frame=1)
try:
    export_scene(bpy.context, str(output / "lod-animated.margo"), bake_size=0, lights_cameras=False, object_animation=True)
except ValueError as error:
    assert levels[1].name in str(error) and "_LOD" in str(error), error
else:
    raise AssertionError("an animated _LOD level must be refused")
print("Margo mesh attributes:", bpy.app.version_string)
