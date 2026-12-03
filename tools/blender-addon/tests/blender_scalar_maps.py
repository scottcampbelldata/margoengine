"""Exercise direct Principled scalar maps in a factory-startup Blender process."""
import importlib.util
import json
import struct
import sys
import zlib
from pathlib import Path

import bpy

arguments = sys.argv[sys.argv.index("--") + 1:]
addon = Path(arguments[1]) if len(arguments) > 1 else Path(__file__).parents[1]
spec = importlib.util.spec_from_file_location("margo_scalar", addon / "__init__.py", submodule_search_locations=[str(addon)])
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)
from margo_scalar.exporter import export_scene


def load(path):
    raw = path.read_bytes()
    offset, length = struct.unpack_from("<2I", raw, 68)
    return raw, json.loads(raw[offset:offset + length])


def texels(raw, document, index):
    image = document["images"][document["textures"][index]["source"]]
    bounds = 64 + 16 * image["section"]
    start, length = struct.unpack_from("<2I", raw, bounds + 4)
    png = raw[start:start + length]
    assert png[12:16] == b"IHDR"
    width, height = struct.unpack_from(">2I", png, 16)
    assert (width, height) == (2, 2)
    at = 8
    compressed = bytearray()
    while at + 12 <= len(png):
        n = struct.unpack_from(">I", png, at)[0]
        if png[at+4:at+8] == b"IDAT":
            compressed.extend(png[at+8:at+8+n])
        at += n+12
    decoded = zlib.decompress(compressed)
    assert decoded[0] == decoded[9] == 0
    return list(decoded[1:9]+decoded[10:18])


def image(name, samples, tree, mapping, width=2, height=2):
    source = bpy.data.images.new(name, width=width, height=height, alpha=True)
    source.colorspace_settings.name = "Non-Color"
    source.pixels = [channel for sample in samples for channel in (sample,sample,sample,1)]
    sensor = tree.nodes.new("ShaderNodeTexImage")
    sensor.image = source
    sensor.extension = "REPEAT"
    tree.links.new(mapping.outputs["Vector"], sensor.inputs["Vector"])
    return sensor


def must_refuse(message):
    try:
        export_scene(bpy.context, output / "refused.margo", bake_size=0)
    except ValueError as error:
        assert message in str(error), str(error)
    else:
        raise AssertionError("Incompatible scalar configuration exported with no bake")


output = Path(arguments[0])
output.mkdir(parents=True, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_plane_add()
obj = bpy.context.active_object
material = bpy.data.materials.new("Independent surface maps")
if bpy.app.version < (5, 0, 0):
    material.use_nodes = True
obj.data.materials.append(material)
tree = material.node_tree
shader = next(node for node in tree.nodes if node.type == "BSDF_PRINCIPLED")
uv = tree.nodes.new("ShaderNodeTexCoord")
mapping = tree.nodes.new("ShaderNodeMapping")
mapping.inputs["Scale"].default_value = (2, 4, 1)
tree.links.new(uv.outputs["UV"], mapping.inputs["Vector"])
rough = image("Roughness", (0, 1, .25, .5), tree, mapping)
metal = image("Metallic", (.75, 0, 1, .25), tree, mapping)
tree.links.new(rough.outputs["Color"], shader.inputs["Roughness"])
tree.links.new(metal.outputs["Color"], shader.inputs["Metallic"])

two = output / "direct-separate-images.margo"
export_scene(bpy.context, two, bake_size=0)
raw, doc = load(two)
pbr = doc["materials"][0]["pbrMetallicRoughness"]
packed = pbr["metallicRoughnessTexture"]
assert pbr["roughnessFactor"] == pbr["metallicFactor"] == 1
assert packed["extensions"]["KHR_texture_transform"]["scale"] == [2,4]
assert texels(raw, doc, packed["index"]) == [255,64,255,255, 255,128,64,255, 255,0,191,255, 255,255,0,255]

metal.extension = "EXTEND"
must_refuse("same UV mapping and sampling")
metal.extension = "REPEAT"
other = image("Larger Metallic", (0,1,0,1,0,1,0,1), tree, mapping, width=4)
tree.links.new(other.outputs["Color"], shader.inputs["Metallic"])
must_refuse("same image dimensions")
tree.links.remove(shader.inputs["Metallic"].links[0])
shader.inputs["Metallic"].default_value = .4
single = output / "direct-roughness-constant-metal.margo"
export_scene(bpy.context, single, bake_size=0)
raw, doc = load(single)
pbr = doc["materials"][0]["pbrMetallicRoughness"]
assert abs(pbr["metallicFactor"]-.4) < 1e-6 and pbr["roughnessFactor"] == 1
assert texels(raw, doc, pbr["metallicRoughnessTexture"]["index"])[2::4] == [255] * 4
rough.image.pixels[0] = 1
must_refuse("grayscale RGB")
print("Margo separate scalar material export OK", bpy.app.version_string)
