"""Run only in a separate factory-startup/background Blender process: a plane whose Principled BSDF takes a packed
ORM image (roughness green, metallic blue, occlusion red through a glTF Material Output group) through a Mapping node,
with HDR emission, must export directly (no bake) as metallicRoughnessTexture, occlusionTexture, KHR_texture_transform
and KHR_materials_emissive_strength. Exits non-zero on any mismatch; also run with bake_size=0 to prove nothing bakes."""
from pathlib import Path
import importlib.util
import json
import math
import struct
import sys
import bpy

addon = Path(__file__).parents[1]
spec = importlib.util.spec_from_file_location("margo_export", addon / "__init__.py", submodule_search_locations=[str(addon)])
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)
from margo_export.exporter import export_scene

output = Path(sys.argv[sys.argv.index("--") + 1]).resolve()
output.mkdir(parents=True, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)

bpy.ops.mesh.primitive_plane_add(size=1)
obj = bpy.context.active_object
material = bpy.data.materials.new("Lamp")
if bpy.app.version < (5, 0, 0):
    material.use_nodes = True
obj.data.materials.append(material)
tree = material.node_tree
shader = next(n for n in tree.nodes if n.type == "BSDF_PRINCIPLED")
image = bpy.data.images.new("orm", 4, 4, alpha=True)
image.pixels = [0.5, 0.25, 0.75, 1] * 16
image.colorspace_settings.name = "Non-Color"
tex = tree.nodes.new("ShaderNodeTexImage")
tex.image = image
coordinates = tree.nodes.new("ShaderNodeTexCoord")
mapping = tree.nodes.new("ShaderNodeMapping")
mapping.inputs["Location"].default_value = (0.25, 0.5, 0)
mapping.inputs["Rotation"].default_value = (0, 0, 0.5)
mapping.inputs["Scale"].default_value = (3, 2, 1)
tree.links.new(coordinates.outputs["UV"], mapping.inputs["Vector"])
tree.links.new(mapping.outputs["Vector"], tex.inputs["Vector"])
split = tree.nodes.new("ShaderNodeSeparateColor")
tree.links.new(tex.outputs["Color"], split.inputs["Color"])
tree.links.new(split.outputs["Green"], shader.inputs["Roughness"])
tree.links.new(split.outputs["Blue"], shader.inputs["Metallic"])
group = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
group.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
settings = tree.nodes.new("ShaderNodeGroup")
settings.node_tree = group
tree.links.new(split.outputs["Red"], settings.inputs["Occlusion"])
shader.inputs["Emission Color"].default_value = (1, 0.8, 0.2, 1)
shader.inputs["Emission Strength"].default_value = 40
bpy.context.view_layer.update()

path = output / "orm.margo"
export_scene(bpy.context, path, bake_size=0)
data = path.read_bytes()
offset, size = struct.unpack_from("<2I", data, 68)
document = json.loads(data[offset:offset + size])
(m,) = document["materials"]
pbr = m["pbrMetallicRoughness"]


def check(ok, what):
    if not ok:
        print("FAIL:", what, json.dumps(m))
        sys.exit(1)


check(pbr["metallicFactor"] == 1 and pbr["roughnessFactor"] == 1 and "metallicRoughnessTexture" in pbr, "packed metallic-roughness")
check(m["occlusionTexture"]["index"] == pbr["metallicRoughnessTexture"]["index"], "occlusion shares the ORM texture")
sampler = document["samplers"][document["textures"][pbr["metallicRoughnessTexture"]["index"]]["sampler"]]
check((sampler["minFilter"], sampler["magFilter"]) == (9987, 9729), "linear textures interpolate mip levels during minification")
transform = pbr["metallicRoughnessTexture"]["extensions"]["KHR_texture_transform"]
check(transform["scale"] == [3, 2] and abs(transform["rotation"] - 0.5) < 1e-6, "texture transform")
check(abs(transform["offset"][0] - (0.25 - math.sin(0.5) * 2)) < 1e-6, "texture transform offset")
check(max(m["emissiveFactor"]) == 1, "emissive factor normalised")
check(abs(m["extensions"]["KHR_materials_emissive_strength"]["emissiveStrength"] - 40) < 1e-4, "emissive strength")
check({"KHR_texture_transform", "KHR_materials_emissive_strength"} <= set(document["extensionsUsed"]), "extensionsUsed")

# Common dielectric: the artist connects only green. Out-of-tile UVs must
# continue to sample the original repeating map, so export must never bake it.
tree.links.remove(shader.inputs["Metallic"].links[0])
shader.inputs["Metallic"].default_value = 0
for loop in obj.data.uv_layers.active.data:
    loop.uv.x += 5
path = output / "roughness-only-dielectric.margo"
export_scene(bpy.context, path, bake_size=0)
data = path.read_bytes()
offset, size = struct.unpack_from("<2I", data, 68)
dielectric = json.loads(data[offset:offset + size])
(m,) = dielectric["materials"]
dielectric_pbr = m["pbrMetallicRoughness"]
check(dielectric_pbr["metallicFactor"] == 0 and dielectric_pbr["roughnessFactor"] == 1, "roughness-only factors")
check(dielectric_pbr["metallicRoughnessTexture"]["extensions"]["KHR_texture_transform"] == transform,
      "dielectric keeps the original repeating texture mapping")
check(dielectric["images"] == document["images"], "same packed map with unchanged image references")
shader.inputs["Metallic"].default_value = .46
try:
    export_scene(bpy.context, output / "refused-roughness-only.margo", bake_size=0)
except ValueError as error:
    check("nonzero constant" in str(error), "a nonzero unlinked metallic factor still needs baking")
else:
    raise AssertionError("The source blue channel cannot stand for an unlinked nonzero constant")
shader.inputs["Metallic"].default_value = 0
tex.interpolation = "Closest"
path = output / "nearest-mip-dielectric.margo"
export_scene(bpy.context, path, bake_size=0)
data = path.read_bytes()
offset, size = struct.unpack_from("<2I", data, 68)
nearest = json.loads(data[offset:offset + size])
sampler = nearest["samplers"][0]
check((sampler["minFilter"], sampler["magFilter"]) == (9984, 9728), "closest textures keep nearest texels with nearest mip levels")
print("Margo ORM export OK;", bpy.app.version_string)
