"""Run only in a separate factory-startup/background Blender process: a plane whose Principled BSDF takes a procedural
emission of strength 8 (Combine Color(1, 0.5 + 0.5 u, 0.25)) and a procedural Occlusion input (the U coordinate through
a glTF Material Output group) is baked and exported. The baked emissive texture is normalised by its peak and the peak
is KHR_materials_emissive_strength, so decoded emissive x strength equals the radiance within 8-bit quantisation; the
occlusion bakes into the red channel of an occlusionTexture. Exits non-zero on any mismatch."""
from pathlib import Path
import importlib.util
import json
import struct
import sys
import zlib
import bpy

addon = Path(__file__).parents[1]
spec = importlib.util.spec_from_file_location("margo_export", addon / "__init__.py", submodule_search_locations=[str(addon)])
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)
from margo_export.exporter import NeedsBake, export_scene

output = Path(sys.argv[sys.argv.index("--") + 1]).resolve()
output.mkdir(parents=True, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)

bpy.ops.mesh.primitive_plane_add(size=2)
obj = bpy.context.active_object
material = bpy.data.materials.new("Glass")
if bpy.app.version < (5, 0, 0):
    material.use_nodes = True
obj.data.materials.append(material)
tree = material.node_tree
shader = next(n for n in tree.nodes if n.type == "BSDF_PRINCIPLED")
coordinates = tree.nodes.new("ShaderNodeTexCoord")
split = tree.nodes.new("ShaderNodeSeparateXYZ")
tree.links.new(coordinates.outputs["UV"], split.inputs["Vector"])
combine = tree.nodes.new("ShaderNodeCombineColor")
combine.inputs[0].default_value = 1
combine.inputs[2].default_value = 0.25
half = tree.nodes.new("ShaderNodeMath")
half.operation = "MULTIPLY_ADD"
half.inputs[1].default_value = 0.5
half.inputs[2].default_value = 0.5
tree.links.new(split.outputs["X"], half.inputs[0])
tree.links.new(half.outputs["Value"], combine.inputs[1])
tree.links.new(combine.outputs["Color"], shader.inputs["Emission Color"])
shader.inputs["Emission Strength"].default_value = 8
group = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
group.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
settings = tree.nodes.new("ShaderNodeGroup")
settings.node_tree = group
tree.links.new(split.outputs["X"], settings.inputs["Occlusion"])
bpy.context.view_layer.update()

try:
    export_scene(bpy.context, output / "off.margo", bake_size=0)
except NeedsBake:
    pass
else:
    raise AssertionError("A procedural emission exported without baking")

path = output / "bake.margo"
export_scene(bpy.context, path, bake_size=32)
data = path.read_bytes()
count = struct.unpack_from("<I", data, 12)[0]
sections = [struct.unpack_from("<4I", data, 64 + 16 * i) for i in range(count)]
offset, size = sections[0][1:3]
document = json.loads(data[offset:offset + size])
(m,) = document["materials"]


def pixels(texture):
    """(width, height, rows of RGBA8 bytes) of a baked PNG section (the writer uses filter 0 on every row)."""
    _, off, length, _ = sections[document["images"][document["textures"][texture["index"]]["source"]]["section"]]
    png = data[off:off + length]
    width, height = struct.unpack_from(">II", png, 16)
    raw = zlib.decompress(png[png.index(b"IDAT") + 4:png.index(b"IEND") - 8])
    stride = width * 4 + 1
    return width, height, [raw[y * stride + 1:(y + 1) * stride] for y in range(height)]


def check(ok, what):
    if not ok:
        print("FAIL:", what, json.dumps(m))
        sys.exit(1)


def srgb_to_linear(v):
    v /= 255
    return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4


strength = m["extensions"]["KHR_materials_emissive_strength"]["emissiveStrength"]
check(m["emissiveFactor"] == [1, 1, 1], "emissive factor 1")
check("emissiveTexture" in m, "emissive texture")
width, height, rows = pixels(m["emissiveTexture"])
# One 8-bit sRGB step near white is 1/255 of the value; allow it plus Cycles' 4-sample noise-free constant (a bake of
# constants and U is exact).
step = 8 / 255 * 0.5
for y in range(height):
    for x in range(width):
        r, g, b = (srgb_to_linear(rows[y][x * 4 + c]) * strength for c in range(3))
        check(abs(r - 8) <= 8 * 0.01, f"red radiance {r} != 8")
        check(abs(b - 2) <= 8 * 0.01, f"blue radiance {b} != 2")
        u = (x + 0.5) / width
        check(abs(g - 8 * (0.5 + 0.5 * u)) <= 8 * 0.03, f"green radiance {g} at u {u}")
# The occlusion texture carries U in red.
check("occlusionTexture" in m, "occlusion texture")
width, height, rows = pixels(m["occlusionTexture"])
reds = [rows[height // 2][x * 4] / 255 for x in range(width)]
check(reds[0] < 0.1 and reds[-1] > 0.9 and all(b >= a - 0.02 for a, b in zip(reds, reds[1:])), f"occlusion red ramp {reds}")
check("KHR_materials_emissive_strength" in document["extensionsUsed"], "extensionsUsed")
print("Margo baked emission and occlusion OK;", bpy.app.version_string)
