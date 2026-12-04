"""Verify that a constant colour multiplication preserves the sampled image and UVs."""
import importlib.util
import json
import struct
import sys
from pathlib import Path

import bpy

arguments = sys.argv[sys.argv.index("--") + 1:]
directory = Path(arguments[1]) if len(arguments) > 1 else Path(__file__).parents[1]
spec = importlib.util.spec_from_file_location("margo_factor", directory / "__init__.py", submodule_search_locations=[str(directory)])
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)
from margo_factor.exporter import export_scene


def read_material(path):
    export_scene(bpy.context, path, bake_size=0)
    raw = path.read_bytes()
    offset, length = struct.unpack_from("<2I", raw, 68)
    doc = json.loads(raw[offset:offset + length])
    material = doc["materials"][0]
    info = material["pbrMetallicRoughness"]["baseColorTexture"]
    texture = doc["textures"][info["index"]]
    section = doc["images"][texture["source"]]["section"]
    start, size = struct.unpack_from("<2I", raw, 64 + 16 * section + 4)
    return material, raw[start:start + size], doc["samplers"][texture["sampler"]]


output = Path(arguments[0])
output.mkdir(parents=True, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_plane_add()
material = bpy.data.materials.new("PBR multiplication fixture")
if bpy.app.version < (5, 0, 0):
    material.use_nodes = True
bpy.context.active_object.data.materials.append(material)
tree = material.node_tree
shader = next(node for node in tree.nodes if node.type == "BSDF_PRINCIPLED")
source = tree.nodes.new("ShaderNodeTexImage")
source.image = bpy.data.images.new("Primer", width=2, height=2, alpha=True)
source.image.pixels = [.2, .4, .8, .9, .1, .2, .3, .7, 1., .1, .2, .6, .2, .1, .9, .8]
mapping = tree.nodes.new("ShaderNodeMapping")
mapping.inputs["Scale"].default_value = (2, 3, 1)
uv = tree.nodes.new("ShaderNodeTexCoord")
tree.links.new(uv.outputs["UV"], mapping.inputs["Vector"])
tree.links.new(mapping.outputs["Vector"], source.inputs["Vector"])
tree.links.new(source.outputs["Color"], shader.inputs["Base Color"])
tree.links.new(source.outputs["Alpha"], shader.inputs["Alpha"])
_, direct_image, direct_sampler = read_material(output / "plain.margo")

mix = tree.nodes.new("ShaderNodeMixRGB")
mix.blend_type = "MULTIPLY"
mix.inputs[0].default_value = .5
mix.inputs[2].default_value = (.6, .4, .2, 1)
tree.links.new(source.outputs["Color"], mix.inputs[1])
tree.links.new(mix.outputs["Color"], shader.inputs["Base Color"])
doc, tinted_image, tinted_sampler = read_material(output / "multiplied.margo")
pbr = doc["pbrMetallicRoughness"]
assert all(abs(a-b) < 1e-6 for a,b in zip(pbr["baseColorFactor"], [.8, .7, .6, 1]))
assert pbr["baseColorTexture"]["extensions"]["KHR_texture_transform"]["scale"] == [2, 3]
assert doc["alphaMode"] == "BLEND"
assert direct_image == tinted_image and direct_sampler == tinted_sampler
tree.links.new(source.outputs["Color"], mix.inputs[2])
try:
    read_material(output / "not-reducible.margo")
except ValueError as error:
    assert "base colour multiplication needs bounded constant inputs" in str(error)
else:
    raise AssertionError("A textured multiplier was exported as a constant")
print("Margo linear base colour multiplication export OK", bpy.app.version_string)
