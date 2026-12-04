"""Static evaluated meshes, the direct Principled BSDF subset and baked node materials."""
from array import array
import hashlib
import math
import uuid

import bpy
import numpy as np
from mathutils import Matrix, Vector
from .animation import animated, export_animated
from .bake import feed, bake_material, occlusion_socket, principled, render_uv, second_uv
from .curves import KINDS, GeometryData, read_object
from .gltfmat import emission as emission_of, texture_transform
from .meshdata import render_colors, triangulate_ngons, unit_tangents
from .scalar_maps import metallic_roughness_pixels
from .writer import png, source_size, write


class NeedsBake(ValueError):
    """A node graph the direct Principled subset cannot carry; baking turns it into images."""


def export_scene(context, path, bake_size=1024, lights_cameras=True, curves=False, object_animation=False, lightmap_size=0, live_nodes=False, bake_noise=False):
    if lightmap_size:
        from .lightmaps import lightmaps
        with lightmaps(context, lightmap_size) as records:
            return _export_scene(context, path, bake_size, lights_cameras, curves, object_animation, records, live_nodes, bake_noise)
    return _export_scene(context, path, bake_size, lights_cameras, curves, object_animation, live_nodes=live_nodes, bake_noise=bake_noise)


def _export_scene(context, path, bake_size, lights_cameras, curves, object_animation, lightmap_records=None, live_nodes=False, bake_noise=False):
    """Writes the visible scene to `path` and returns the file size. Materials outside the direct Principled subset
    (procedural node graphs, incompatible scalar textures, other shaders) are baked with Cycles to bake_size x
    bake_size images on each object's active UV map; bake_size=0 turns baking off, so they fail by name instead.
    lights_cameras writes visible point, spot and sun lights and cameras as nodes with `margo:` light and camera tags,
    which @margoengine/blender/components builds; False leaves them out as before. curves writes visible curves
    objects as splines, point clouds as points and volumes as OpenVDB grids (header flag 2), which
    @margoengine/blender/curves reads; False leaves them out as before. live_nodes keeps node graphs as animatable
    shaders; with it, bake_noise bakes the materials that a Noise Texture feeds, as above, so their pattern is Cycles'
    own, and the others stay live. A baked material is one frame, so an animated one fails by name."""
    if bake_size and not 16 <= bake_size <= 4096:
        raise ValueError("bake_size must be 0 (off) or 16 to 4096 pixels")
    if live_nodes and bake_noise and not bake_size:
        raise ValueError("bake_noise bakes with Cycles; set bake_size to 16 to 4096 pixels")
    # Blender Z-up to Margo/glTF Y-up; a proper rotation preserves winding.
    basis = Matrix(((1, 0, 0, 0), (0, 0, 1, 0), (0, -1, 0, 0), (0, 0, 0, 1)))
    nodes, geometry, materials, textures, images, samplers = [], [], [], [], [], []
    material_ids, texture_ids, mesh_ids, mesh_cache = {}, {}, {}, {}
    baked = {}  # (material key, original mesh name) -> bake_material() result
    scalar_images = {}
    live_materials = {}

    def failure(material, detail, bake=False):
        hint = "; it needs baking, so export with baking on" if bake else ""
        raise (NeedsBake if bake else ValueError)(f"Material '{material.name}': {detail}{hint}")

    def pixels(image):
        width, height = image.size
        if not 0 < width <= 4096 or not 0 < height <= 4096:
            raise ValueError(f"Image '{image.name}' exceeds 4096 x 4096 or has no pixels")
        if image.source not in {"FILE", "GENERATED"} or image.channels != 4:
            raise ValueError(f"Image '{image.name}': only static RGBA images are supported")
        values = array("f", [0]) * (width * height * 4)
        image.pixels.foreach_get(values)
        if any(not math.isfinite(v) for v in values):
            raise ValueError(f"Image '{image.name}': non-finite pixels")
        return width, height, values

    def source_bytes(image):
        """The image's own file bytes when the loader decodes them as is (RGBA8 PNG, JPEG), else None to re-encode.

        Only an unedited 8-bit file image qualifies; a generated, edited, float or other-format image is re-encoded."""
        if image.source != "FILE" or image.is_dirty or image.is_float or image.alpha_mode == "PREMUL":
            return None
        try:
            if image.packed_file:
                data = bytes(image.packed_file.data)
            else:
                with open(bpy.path.abspath(image.filepath_raw, library=image.library), "rb") as handle:
                    data = handle.read(64 * 1024 * 1024 + 1)
        except (OSError, RuntimeError):
            return None
        return data if len(data) <= 64 * 1024 * 1024 and source_size(data) == tuple(image.size) else None

    def texture(image, node, color=False, dry=False):
        """The texture index of an image node's image; `dry` only validates (for the bake pre-pass)."""
        color_space = image.colorspace_settings.name
        if color and color_space != "sRGB" or not color and color_space not in {"Non-Color", "Raw"}:
            raise ValueError(f"Image '{image.name}': use {'sRGB' if color else 'Non-Color'} color space")
        key = (image.as_pointer(), node.extension, node.interpolation, color)
        if key in texture_ids:
            return texture_ids[key]
        if node.extension not in {"REPEAT", "EXTEND"} or node.interpolation not in {"Linear", "Closest"}:
            raise ValueError(f"Image '{image.name}': unsupported wrapping/filtering")
        if dry:
            return -1
        carried = source_bytes(image)
        if carried is not None:
            image_id = len(images)
            images.append(carried)
            return finish_texture(node, image_id, key)
        width, height, values = pixels(image)
        rgba = bytearray(width * height * 4)
        for y in range(height):
            for x in range(width):
                for c in range(4):
                    value = values[((height - 1 - y) * width + x) * 4 + c]
                    if value < -1e-5 or value > 1.00001:
                        raise ValueError(f"Image '{image.name}': HDR textures are unsupported")
                    rgba[(y * width + x) * 4 + c] = round(min(1, max(0, value)) * 255)
        image_id = len(images)
        images.append(png(width, height, rgba))
        return finish_texture(node, image_id, key)

    def finish_texture(node, image_id, key):
        wrap = 10497 if node.extension == "REPEAT" else 33071
        closest = node.interpolation == "Closest"
        sampler = len(samplers)
        samplers.append({"wrapS": wrap, "wrapT": wrap, "magFilter": 9728 if closest else 9729,
                         "minFilter": 9984 if closest else 9987})
        texture_ids[key] = len(textures)
        textures.append({"source": image_id, "sampler": sampler})
        return texture_ids[key]

    def baked_texture(values, color):
        """An embedded PNG of a baked float image (Blender's bottom-up rows), sRGB-encoded when it holds colour."""
        height, width = values.shape[:2]
        rgba = np.clip(values[::-1], 0, 1)
        if color:
            rgb = rgba[..., :3]
            rgba[..., :3] = np.where(rgb <= 0.0031308, rgb * 12.92, 1.055 * np.power(rgb, 1 / 2.4) - 0.055)
        images.append(png(width, height, np.round(rgba * 255).astype(np.uint8).tobytes()))
        samplers.append({"wrapS": 10497, "wrapT": 10497, "magFilter": 9729, "minFilter": 9987})
        textures.append({"source": len(images) - 1, "sampler": len(samplers) - 1})
        return len(textures) - 1

    def image_node(material, socket):
        source = feed(socket)
        node = source[0] if source else None
        if not source or node.type != "TEX_IMAGE" or not node.image or node.projection != "FLAT" or source[1].name != "Color":
            failure(material, f"{socket.name} must use a direct Image Texture Color output", bake=True)
        vector = feed(node.inputs["Vector"])
        if vector and vector[0].type == "MAPPING":
            mapping = vector[0]
            # A Point mapping of the UV with constant values and only a Z rotation is a KHR_texture_transform.
            if mapping.vector_type != "POINT" or any(feed(mapping.inputs[name]) for name in ("Location", "Rotation", "Scale")) or any(mapping.inputs["Rotation"].default_value[:2]):
                failure(material, "a Mapping node must be Point type with constant values and only a Z rotation", bake=True)
            vector = feed(mapping.inputs["Vector"])
        if vector and (vector[0].type != "TEX_COORD" or vector[1].name != "UV"):
            failure(material, "texture mapping must use the active UV map", bake=True)
        return node

    def transform_of(node):
        """The KHR_texture_transform of the Mapping node feeding an image node (image_node validated it), or None."""
        vector = feed(node.inputs["Vector"])
        if not vector or vector[0].type != "MAPPING":
            return None
        mapping = vector[0]
        return texture_transform(mapping.inputs["Location"].default_value, mapping.inputs["Rotation"].default_value[2], mapping.inputs["Scale"].default_value)

    def base_image(material, socket):
        """Reduce a constant multiply of a colour image to the same linear glTF texture factor."""
        mix = feed(socket)[0]
        if mix.type != "MIX_RGB" or mix.blend_type != "MULTIPLY":
            return image_node(material, socket), (1, 1, 1)
        amount, image, color = mix.inputs
        amount_value = amount.default_value
        rgb = color.default_value[:3]
        if (feed(amount) or feed(color) or mix.use_clamp or color.default_value[3] != 1 or
                not 0 <= amount_value <= 1 or not all(0 <= value <= 1 for value in rgb)):
            failure(material, "base colour multiplication needs bounded constant inputs and an unclamped image", bake=True)
        factor = tuple((1 - amount_value) + amount_value * value for value in rgb)
        return image_node(material, image), factor

    def ref(node, dry, color=False, **fields):
        """A glTF textureInfo of an image node, with its Mapping node as KHR_texture_transform."""
        info = {"index": texture(node.image, node, color=color, dry=dry), **fields}
        transform = transform_of(node)
        if transform:
            info["extensions"] = {"KHR_texture_transform": transform}
        return info

    def channel(material, socket, name, bake=True):
        """The Image Texture node whose `name` channel (red, green or blue) feeds `socket` through a Separate Color."""
        source = feed(socket)
        split = source[0] if source else None
        if not split or split.type not in {"SEPARATE_COLOR", "SEPARATE_RGB"} or split.type == "SEPARATE_COLOR" and split.mode != "RGB" or source[1].name.lower() not in {name, name[0]}:
            failure(material, f"textured {socket.name} must come from the {name} channel of a Separate Color on an Image Texture", bake=bake)
        return image_node(material, split.inputs["Color"])

    def scalar_ref(material, roughness, metallic, dry):
        """Pack independently authored grayscale images without resampling or baking their UVs."""
        sources = (roughness, metallic)
        nodes = [node for node in sources if node is not None]
        first = nodes[0]
        transform = transform_of(first)
        sampling = (first.extension, first.interpolation, transform)
        if any((node.extension, node.interpolation, transform_of(node)) != sampling for node in nodes):
            failure(material, "scalar textures need the same UV mapping and sampling", bake=True)
        size = tuple(first.image.size)
        if any(tuple(node.image.size) != size for node in nodes):
            failure(material, "scalar textures need the same image dimensions", bake=True)
        key = ("scalar", tuple(node.image.as_pointer() if node else None for node in sources), *sampling[:2])
        if key not in scalar_images and key not in texture_ids:
            try:
                for node in nodes:
                    texture(node.image, node, dry=True)
                values = [pixels(node.image)[2] if node else None for node in sources]
                scalar_images[key] = metallic_roughness_pixels(*size, *values)
            except ValueError as error:
                failure(material, str(error), bake=True)
        index = -1
        if not dry:
            index = texture_ids.get(key)
            if index is None:
                images.append(png(*size, scalar_images.pop(key)))
                index = finish_texture(first, len(images)-1, key)
        info = {"index": index}
        if transform:
            info["extensions"] = {"KHR_texture_transform": transform}
        return info

    def occlusion(material, dry):
        """The occlusionTexture of the glTF Material Output group's Occlusion input (Blender's glTF convention: the red
        channel of an image, usually the one packed with roughness and metallic), or None; anything else raises
        NeedsBake, and the bake writes it into an occlusion texture's red channel."""
        socket = occlusion_socket(material)
        return ref(channel(material, socket, "red"), dry) if socket else None

    def material_key(material):
        return (material.name_full, material.library.filepath if material.library else "") if material else None

    def direct(material, dry=False):
        """The glTF material of a direct Principled BSDF; raises NeedsBake for a node graph it cannot carry."""
        result = {"doubleSided": True, "pbrMetallicRoughness": {"baseColorFactor": [0.8, 0.8, 0.8, 1], "metallicFactor": 0, "roughnessFactor": 0.5}}
        if not material:
            return result
        if bpy.app.version < (5, 0, 0) and not material.use_nodes:
            failure(material, "enable nodes and use Principled BSDF")
        outputs = [n for n in material.node_tree.nodes if n.type == "OUTPUT_MATERIAL" and n.is_active_output]
        surface = feed(outputs[0].inputs["Surface"]) if len(outputs) == 1 else None
        if surface is None:
            failure(material, "missing active surface output")
        output = outputs[0]
        shader = surface[0]
        if feed(output.inputs["Volume"]) or feed(output.inputs["Displacement"]):
            failure(material, "only a surface without volume/displacement is supported")
        if shader.type != "BSDF_PRINCIPLED":
            failure(material, f"the surface is a {shader.bl_label} node, not a direct Principled BSDF", bake=True)
        supported = {"Base Color", "Metallic", "Roughness", "Alpha", "Normal", "Emission Color", "Emission Strength"}
        # Transmission, IOR, coat, sheen and subsurface map to glTF material extensions (extended() below).
        defaults = {"Anisotropic IOR Level": 0, "Specular IOR Level": 0.5, "Specular Tint": (1, 1, 1, 1)}
        for socket in shader.inputs:
            if feed(socket) and socket.name not in supported:
                failure(material, f"unsupported linked input {socket.name}")
            if socket.name in defaults:
                expected = defaults[socket.name]
                value = socket.default_value
                matches = abs(value - expected) < 1e-5 if isinstance(expected, (int, float)) else all(abs(a - b) < 1e-5 for a, b in zip(value, expected))
                if not matches:
                    failure(material, f"unsupported {socket.name}; expected {expected}")
        pbr = result["pbrMetallicRoughness"]
        base = shader.inputs["Base Color"]
        # Principled RGB is linear; viewport diffuse_color can differ on imported materials.
        pbr["baseColorFactor"] = list(base.default_value)
        pbr["baseColorFactor"][3] = shader.inputs["Alpha"].default_value
        for name, factor_key in (("Metallic", "metallicFactor"), ("Roughness", "roughnessFactor")):
            pbr[factor_key] = shader.inputs[name].default_value
        rough_input = shader.inputs["Roughness"]
        metal_input = shader.inputs["Metallic"]
        has_roughness = feed(rough_input) is not None
        has_metallic = feed(metal_input) is not None
        if has_roughness or has_metallic:
            # glTF's metallicRoughnessTexture packs roughness in green and metallic in blue of one image.
            links = [feed(socket) for socket in (rough_input, metal_input)]
            if all(link is None or link[0].type == "TEX_IMAGE" for link in links):
                rough = image_node(material, rough_input) if has_roughness else None
                metal = image_node(material, metal_input) if has_metallic else None
                pbr["metallicRoughnessTexture"] = scalar_ref(material, rough, metal, dry)
            else:
                # A constant zero multiplies out the corresponding channel of an existing packed image.
                if (not has_roughness and pbr["roughnessFactor"] != 0) or (not has_metallic and pbr["metallicFactor"] != 0):
                    failure(material, "a nonzero constant beside a textured metallic or roughness channel needs baking", bake=True)
                rough = channel(material, rough_input, "green") if has_roughness else None
                metal = channel(material, metal_input, "blue") if has_metallic else None
                if rough and metal and (rough.image, rough.extension, rough.interpolation, transform_of(rough)) != (metal.image, metal.extension, metal.interpolation, transform_of(metal)):
                    failure(material, "textured metallic and roughness must use one packed image with one mapping", bake=True)
                pbr["metallicRoughnessTexture"] = ref(rough if rough is not None else metal, dry)
            if has_metallic:
                pbr["metallicFactor"] = 1
            if has_roughness:
                pbr["roughnessFactor"] = 1
        color_image = None
        if feed(base):
            color_image, factor = base_image(material, base)
            pbr["baseColorTexture"] = ref(color_image, dry, color=True)
            pbr["baseColorFactor"][:3] = factor
        alpha = shader.inputs["Alpha"]
        opacity = feed(alpha)
        if opacity:
            if opacity[0] != color_image or opacity[1].name != "Alpha":
                failure(material, "Alpha must come from the base color image", bake=True)
            pbr["baseColorFactor"][3] = 1
        if opacity or pbr["baseColorFactor"][3] < 1:
            result["alphaMode"] = "BLEND"
        normal = shader.inputs["Normal"]
        bumped = feed(normal)
        if bumped:
            normal_node = bumped[0]
            if normal_node.type != "NORMAL_MAP" or normal_node.space != "TANGENT" or normal_node.uv_map or feed(normal_node.inputs["Strength"]):
                failure(material, "Normal requires tangent-space Normal Map using the active UV map", bake=True)
            image = image_node(material, normal_node.inputs["Color"])
            result["normalTexture"] = ref(image, dry, scale=normal_node.inputs["Strength"].default_value)
        occluded = occlusion(material, dry)
        if occluded:
            result["occlusionTexture"] = occluded
        emission = shader.inputs["Emission Color"]
        strength = shader.inputs["Emission Strength"]
        if feed(strength):
            failure(material, "Emission Strength must be constant", bake=True)
        color = emission.default_value
        if feed(emission):
            node = image_node(material, emission)
            result["emissiveTexture"] = ref(node, dry, color=True)
            color = (1, 1, 1)
        try:
            # HDR emission: the factor stays in [0,1] and KHR_materials_emissive_strength carries the overshoot.
            factor, bright = emission_of(color, strength.default_value)
        except ValueError as error:
            failure(material, str(error))
        result["emissiveFactor"] = factor
        extensions = extended(material, shader)
        if bright:
            extensions["KHR_materials_emissive_strength"] = bright
        if extensions:
            result["extensions"] = extensions
        result["name"] = material.name
        return result

    def extended(material, shader):
        """The glTF material extensions of a Principled BSDF's transmission, IOR, coat, sheen and subsurface (constants;
        a linked input of these already failed). Blender's Principled BSDF and glTF's extensions share one model: the
        same IOR, a transmission weight, a coat layer of IOR 1.5, a sheen tint and roughness. Subsurface becomes
        diffuse transmission into a scattering volume (KHR_materials_volume_scatter, a draft): the base colour is the
        multiple-scattering albedo and the radius, times the scale, each channel's mean free path."""
        value = lambda name: shader.inputs[name].default_value
        result = {}
        ior = value("IOR")
        if not 1 <= ior <= 10:
            failure(material, "IOR must be between 1 and 10")
        if abs(ior - 1.5) > 1e-5:
            result["KHR_materials_ior"] = {"ior": ior}
        if value("Transmission Weight") > 0:
            result["KHR_materials_transmission"] = {"transmissionFactor": value("Transmission Weight")}
        if value("Coat Weight") > 0:
            if abs(value("Coat IOR") - 1.5) > 1e-5 or any(abs(c - 1) > 1e-5 for c in value("Coat Tint")[:3]):
                failure(material, "a coat needs Coat IOR 1.5 and a white Coat Tint, as glTF's clearcoat has")
            if feed(shader.inputs["Coat Normal"]):
                failure(material, "a coat normal map is unsupported; the coat uses the surface normal")
            result["KHR_materials_clearcoat"] = {"clearcoatFactor": value("Coat Weight"), "clearcoatRoughnessFactor": value("Coat Roughness")}
        if value("Sheen Weight") > 0:
            weight = value("Sheen Weight")
            result["KHR_materials_sheen"] = {"sheenColorFactor": [min(1, c * weight) for c in value("Sheen Tint")[:3]], "sheenRoughnessFactor": value("Sheen Roughness")}
        if value("Subsurface Weight") > 0:
            radius = [r * value("Subsurface Scale") * unit_scale for r in value("Subsurface Radius")]
            if min(radius) <= 0:
                failure(material, "subsurface needs a positive radius and scale in every channel")
            # One attenuation distance d with colours exp(-d / r) gives each channel extinction 1 / r.
            distance = max(radius)
            albedo = list(value("Base Color"))[:3]
            result["KHR_materials_diffuse_transmission"] = {"diffuseTransmissionFactor": value("Subsurface Weight"), "diffuseTransmissionColorFactor": albedo}
            result["KHR_materials_volume"] = {"thicknessFactor": distance, "attenuationDistance": distance, "attenuationColor": [math.exp(-distance / r) for r in radius]}
            result["KHR_materials_volume_scatter"] = {"multiscatterColorFactor": albedo, "scatterAnisotropy": value("Subsurface Anisotropy")}
        return result

    needs = {}

    def needs_baking(material):
        """True when only baking can export `material`; any other error is left for the export itself to raise."""
        key = material_key(material)
        if key not in needs:
            try:
                direct(material, dry=True)
                needs[key] = False
            except NeedsBake:
                needs[key] = True
            except ValueError:
                needs[key] = False
        return needs[key]

    def bakes_in_colors(material):
        """True for a baked material that reads a colour attribute: its images hold the vertex colours already.
        ponytail: top-level nodes only, a colour attribute inside a node group is not seen."""
        return bool(material and material.node_tree and needs_baking(material)
                    and any(node.type in ("VERTEX_COLOR", "ATTRIBUTE") for node in material.node_tree.nodes))

    def baked_material(material, bake):
        """The glTF material of a bake_material() result: its images as embedded textures, its constants as factors."""
        factors = bake["factors"]
        pbr = {"baseColorFactor": list(factors["base"]), "metallicFactor": factors["metallic"], "roughnessFactor": factors["roughness"]}
        result = {"doubleSided": True, "pbrMetallicRoughness": pbr, "emissiveFactor": list(factors["emissive"]), "name": material.name}
        if bake["base"] is not None:
            pbr["baseColorTexture"] = {"index": baked_texture(bake["base"], True)}
            pbr["baseColorFactor"] = [1, 1, 1, 1]
        if bake["metal_rough"] is not None:
            pbr["metallicRoughnessTexture"] = {"index": baked_texture(bake["metal_rough"], False)}
            pbr["metallicFactor"] = pbr["roughnessFactor"] = 1
        if bake["normal"] is not None:
            result["normalTexture"] = {"index": baked_texture(bake["normal"], False), "scale": 1}
        shader = principled(material)[1]
        extensions = extended(material, shader) if shader else {}
        try:
            # HDR emission: a baked texture is radiance, so its peak (or a constant's) becomes KHR_materials_emissive_strength.
            if bake["emission"] is not None:
                emitted = bake["emission"][..., :3]
                scale = float(emitted.max())
                if not math.isfinite(scale) or emitted.min() < 0:
                    raise ValueError("emission must be finite and not negative")
                scale = max(scale, 1)
                normalised = np.concatenate([emitted / scale, bake["emission"][..., 3:]], axis=-1)
                result["emissiveTexture"] = {"index": baked_texture(normalised, True)}
                result["emissiveFactor"] = [1, 1, 1]
                bright = {"emissiveStrength": scale} if scale > 1 else None
            else:
                result["emissiveFactor"], bright = emission_of(factors["emissive"], 1)
        except ValueError as error:
            failure(material, str(error))
        if bright:
            extensions["KHR_materials_emissive_strength"] = bright
        if bake["occlusion"] is not None:
            result["occlusionTexture"] = {"index": baked_texture(bake["occlusion"], False)}
        else:
            occluded = occlusion(material, False)
            if occluded:
                result["occlusionTexture"] = occluded
        if extensions:
            result["extensions"] = extensions
        # Texels no face covers (gaps between UV islands) are never drawn, so they do not make the material blend.
        covered = bake["base"][..., 3][bake["coverage"]] if bake["base"] is not None else None
        alpha = covered.min() if covered is not None and covered.size else pbr["baseColorFactor"][3]
        if alpha < 1 - 0.5 / 255:
            result["alphaMode"] = "BLEND"
        return result

    def material_id(material, owner=None):
        """The material index of `material` on the object `owner`; a baked material is per mesh (its UV layout)."""
        owned = (material_key(material), owner.original.data.name) if owner is not None and material else None
        bake_key = owned if owned in baked else None
        key = owned if live_nodes and material else material_key(material)
        id_key = ("baked",) + bake_key if bake_key else key
        if id_key in material_ids:
            return material_ids[id_key]
        if bake_key:
            result = baked_material(material, baked[bake_key])
        else:
            result = live_materials[key] if live_nodes and material else direct(material)
        for value in result["pbrMetallicRoughness"]["baseColorFactor"] + [result["pbrMetallicRoughness"]["metallicFactor"], result["pbrMetallicRoughness"]["roughnessFactor"]]:
            if not math.isfinite(value) or not 0 <= value <= 1:
                raise ValueError("PBR material factors must be finite and in [0,1]")
        material_ids[id_key] = len(materials)
        materials.append(result)
        return material_ids[id_key]

    def pack(obj, mesh, slots, extra=None, rest=None):
        """Corner-split, deduplicated primitives per material slot; `extra` adds per-loop columns kept with each vertex."""
        mesh.calc_loop_triangles()
        if not mesh.loop_triangles:
            return None
        if len(mesh.loop_triangles) > 1_000_000:
            raise ValueError(f"Object '{obj.name}': too many triangles")
        # TEXCOORD_0 is the map Blender renders with (KB-P15a), which can differ from the one active for editing.
        uv_layer = render_uv(mesh)
        if uv_layer:
            mesh.calc_tangents(uvmap=uv_layer.name)
        stride = 24 if not uv_layer and not mesh.color_attributes else 80
        triangle_loops = np.empty(len(mesh.loop_triangles) * 3, dtype=np.int32)
        triangle_materials = np.empty(len(mesh.loop_triangles), dtype=np.int32)
        loop_vertices = np.empty(len(mesh.loops), dtype=np.int32)
        coordinates = np.empty(len(mesh.vertices) * 3, dtype=np.float32)
        normals = np.empty(len(mesh.loops) * 3, dtype=np.float32)
        mesh.loop_triangles.foreach_get("loops", triangle_loops)
        mesh.loop_triangles.foreach_get("material_index", triangle_materials)
        mesh.loops.foreach_get("vertex_index", loop_vertices)
        colors = render_colors(mesh, loop_vertices)
        mesh.vertices.foreach_get("co", coordinates)
        if rest is not None:
            coordinates = rest.copy()
        mesh.loops.foreach_get("normal", normals)
        coordinates = coordinates.reshape(-1, 3)[:, (0, 2, 1)]
        coordinates[:, 2] *= -1
        coordinates *= unit_scale
        normals = normals.reshape(-1, 3)[:, (0, 2, 1)]
        normals[:, 2] *= -1
        # Imported tessellated meshes can carry invalid corner normals; export those as +Y.
        with np.errstate(over="ignore", invalid="ignore"):
            lengths = np.einsum("ij,ij->i", normals, normals)
        valid = np.isfinite(normals).all(axis=1) & np.isfinite(lengths) & (lengths >= 1e-6)
        normals[valid] /= np.sqrt(lengths[valid])[:, None]
        normals[~valid] = (0, 1, 0)
        values = np.zeros((len(mesh.loops), stride // 4), dtype="<f4")
        values[:, :3] = coordinates[loop_vertices]
        values[:, 3:6] = normals if stride == 24 else 0
        if stride == 80:
            values[:, 3] = 1
            values[:, 4:7] = normals
            values[:, 16:20] = 1 if colors is None else colors  # COLOR_0 multiplies the base colour (glTF 2.0)
            if uv_layer:
                tangents = np.empty(len(mesh.loops) * 3, dtype=np.float32)
                signs = np.empty(len(mesh.loops), dtype=np.float32)
                uv = np.empty(len(mesh.loops) * 2, dtype=np.float32)
                mesh.loops.foreach_get("tangent", tangents)
                mesh.loops.foreach_get("bitangent_sign", signs)
                uv_layer.data.foreach_get("uv", uv)
                tangents = tangents.reshape(-1, 3)[:, (0, 2, 1)]
                tangents[:, 2] *= -1
                values[:, 8:11], values[:, 11] = unit_tangents(tangents, normals, signs)
                values[:, 12:14] = uv.reshape(-1, 2)
                values[:, 13] = 1 - values[:, 13]
            lightmap_uv = second_uv(mesh)
            if lightmap_uv:
                uv1 = np.empty(len(mesh.loops) * 2, dtype=np.float32)
                lightmap_uv.data.foreach_get("uv", uv1)
                values[:, 14:16] = uv1.reshape(-1, 2)
                values[:, 15] = 1 - values[:, 15]
        if not np.isfinite(values).all():
            raise ValueError(f"Object '{obj.name}': invalid vertex")
        triangle_loops = triangle_loops.reshape(-1, 3)
        columns = values if extra is None else np.concatenate([values, extra], axis=1)
        width = columns.shape[1] * 4
        primitives = []
        for slot in np.unique(triangle_materials):
            corners = columns[triangle_loops[triangle_materials == slot].ravel()]
            mat = slots[slot] if slot < len(slots) else None
            if stride == 80 and bakes_in_colors(mat):
                corners = corners.copy()
                corners[:, 16:20] = 1  # the bake already holds the colour: COLOR_0 would multiply it in twice
            _, first, inverse = np.unique(corners.view(f"V{width}").ravel(), return_index=True, return_inverse=True)
            order = np.argsort(first)
            remap = np.empty(len(first), dtype="<u4")
            remap[order] = np.arange(len(first), dtype=np.uint32)
            unique = corners[first[order]]
            vertices = np.ascontiguousarray(unique[:, :stride // 4])
            mid = material_id(mat, obj)
            pbr = materials[mid]["pbrMetallicRoughness"]
            if pbr.get("baseColorTexture") or pbr.get("metallicRoughnessTexture") or materials[mid].get("normalTexture") or materials[mid].get("emissiveTexture"):
                if not uv_layer:
                    raise ValueError(f"Object '{obj.name}': textured material requires a UV map")
            bounds = vertices[:, :3].min(axis=0).tolist() + vertices[:, :3].max(axis=0).tolist()
            primitives.append({"vertices": vertices.tobytes(), "indices": remap[inverse].tobytes(), "material": mid, "stride": stride, "bounds": bounds})
            if extra is not None:
                primitives[-1]["extra"] = unique[:, stride // 4:]
        return primitives

    depsgraph = context.evaluated_depsgraph_get()
    unit_scale = context.scene.unit_settings.scale_length
    inverse_basis = basis.inverted()
    def convert(matrix):
        """A Blender world-space matrix in Margo's Y-up metres."""
        result = basis @ matrix @ inverse_basis
        result.translation *= unit_scale
        return result

    class NodeOf:
        """Appends one node per call: TRS from a converted matrix, asset ID and `margo:` properties."""

        def __init__(self):
            self.nodes, self.meshes, self.convert, self.objects = nodes, {}, convert, {}
            # Generated instances with the object that instances them and their converted world (KB5247a).
            self.instances = []

        def trs(self, obj, bone, world):
            translation, rotation, scale = world.decompose()
            rebuilt = Matrix.LocRotScale(translation, rotation, scale)
            label = f"Bone '{bone.name}' of '{obj.name}'" if bone else f"Object '{obj.name}'"
            if any(abs(world[r][c] - rebuilt[r][c]) > 1e-4 * max(1, abs(world[r][c])) for r in range(4) for c in range(4)) or any(abs(v) < 1e-8 for v in scale):
                raise ValueError(f"{label}: shear/singular transforms must be applied before export")
            return list(translation), [rotation.x, rotation.y, rotation.z, rotation.w], list(scale)

        def __call__(self, obj, bone, world, mesh=None, instance="", instancer=None):
            if object_animation and bone is None and not instance:
                world = Matrix.Identity(4)  # The hierarchy pass validates local TRS; a valid world may have shear.
            translation, rotation, scale = self.trs(obj, bone, world)
            identity = f"{obj.library.filepath if obj.library else ''}:{obj.name_full}:{instance}" + (f":{bone.name}" if bone else "")
            node = {"name": bone.name if bone else obj.name_full}
            if mesh is not None:
                node["mesh"] = mesh
            node.update({"translation": translation, "rotation": rotation, "scale": scale, "extras": {"margo": {"id": str(uuid.uuid5(uuid.NAMESPACE_URL, identity)), "properties": {} if bone else properties(obj)}}})
            node["id"] = len(nodes)
            nodes.append(node)
            if bone is None and not instance:
                self.objects[obj.as_pointer()] = (obj, node)
            elif instance and instancer is not None:
                self.instances.append((node, instancer, world))
            if bone is None and lightmap_records and obj.as_pointer() in lightmap_records:
                lighting = lightmap_records[obj.as_pointer()]
                maximum = max(1.0, float(lighting[..., :3].max()))
                encoded = lighting.copy()
                encoded[..., :3] /= maximum
                node["extras"]["margo"]["lightmap"] = {"texture": baked_texture(encoded, False), "scale": maximum, "texCoord": 1, "radiometry": "irradiance"}
            return node

    def properties(obj):
        result = {}
        for key in obj.keys():
            if not key.startswith("margo:"):
                continue
            value = obj[key]
            if hasattr(value, "to_list"):
                value = value.to_list()
            if isinstance(value, list):
                if len(value) > 32 or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in value):
                    raise ValueError(f"Object '{obj.name}': '{key}' requires at most 32 finite numbers")
            elif not isinstance(value, (str, bool, int, float)) or isinstance(value, (int, float)) and not math.isfinite(value):
                raise ValueError(f"Object '{obj.name}': unsupported custom property '{key}'")
            result[key] = value
        return result

    def exported(instance):
        """True for a visible mesh instance, the only kind the export writes."""
        obj = instance.object
        visible = instance.parent.original if instance.is_instance and instance.parent else obj.original
        return obj.type == "MESH" and instance.show_self and visible.visible_get(view_layer=context.view_layer)

    def bakes_noise(material):
        """True when bake_noise takes this live-export material to the Cycles bake: a Noise Texture feeds it."""
        trees = noise_trees(material.original) if bake_noise else None
        if trees and any(a and (a.action or a.drivers or a.nla_tracks) for a in (t.animation_data for t in trees)):
            failure(material, "bake_noise bakes one frame, but its node tree is animated; turn bake_noise off to keep it live")
        return trees is not None

    if live_nodes:
        # Sampling sockets changes frames. Collect original owners first, outside any depsgraph iterator or mesh lease.
        from .nodes import live_material, noise_trees
        pending = {}
        for instance in depsgraph.object_instances:
            if exported(instance):
                obj = instance.object.original
                for slot in obj.material_slots:
                    if slot.material and not bakes_noise(slot.material):
                        pending[(material_key(slot.material), obj.data.name)] = (slot.material, obj)
        for key, (material, owner) in pending.items():
            live_materials[key] = live_material(context, material, owner)
        depsgraph = context.evaluated_depsgraph_get()

    if bake_size and (bake_noise or not live_nodes):
        # Bake first: baking changes the scene, so it never runs while the depsgraph's instances are iterated.
        pending = {}
        for instance in depsgraph.object_instances:
            if not exported(instance):
                continue
            obj = instance.object
            used = np.zeros(len(obj.data.polygons), dtype=np.int32)
            obj.data.polygons.foreach_get("material_index", used)
            for index in np.unique(used).tolist():
                material = obj.material_slots[index].material if index < len(obj.material_slots) else None
                if material and (bakes_noise(material) if live_nodes else needs_baking(material)):
                    # Bake the original material: the evaluated copy is rebuilt from it whenever the scene updates.
                    pending.setdefault((material_key(material), obj.original.data.name), (obj.original, material.original))
        for key, (owner, material) in pending.items():
            try:
                occlusion(material, True)
                baked_occlusion = False
            except NeedsBake:
                baked_occlusion = True
            baked[key] = bake_material(context, owner, material, bake_size, baked_occlusion)
        if pending:
            depsgraph = context.evaluated_depsgraph_get()

    LUMENS_PER_WATT = 683  # the luminous efficacy glTF's KHR_lights_punctual and Blender's glTF guidance assume

    def light_properties(obj):
        """`margo:` light tags for a Blender light: the components entry builds a KHR_lights_punctual light from them."""
        light = obj.data
        if light.type == "AREA":
            raise ValueError(f"Light '{obj.name}': area lights have no glTF punctual equivalent; use a point, spot or sun light")
        color = [float(c) for c in light.color]
        if light.type == "SUN":
            # Sun strength is irradiance in W/m2; a directional light's intensity is illuminance in lux.
            result = {"margo:light": "directional", "margo:intensity": float(light.energy) * LUMENS_PER_WATT}
        else:
            # Power in W over the whole sphere; a spot's power is that of the point light it is cut from.
            result = {"margo:light": "point" if light.type == "POINT" else "spot", "margo:intensity": float(light.energy) * LUMENS_PER_WATT / (4 * math.pi)}
            if light.use_custom_distance:
                # KHR_lights_punctual's range must be above 0; Blender allows a Custom Distance of 0 (KB-P15c).
                if not light.cutoff_distance > 0:
                    raise ValueError(f"Light '{obj.name}': a Custom Distance of 0 has no glTF range; raise it or turn Custom Distance off")
                result["margo:range"] = float(light.cutoff_distance) * unit_scale
            if light.type == "SPOT":
                outer = min(float(light.spot_size) / 2, math.pi / 2)
                result["margo:outer_cone"] = outer
                # glTF needs inner < outer, so a hard edge (Spot Blend 0) keeps the narrowest glTF blend, 0.1% of the
                # cone, as the FBX importer does (KB-P15b).
                result["margo:inner_cone"] = min(outer * (1 - float(light.spot_blend)), outer * 0.999)
        result["margo:color"] = color
        return result

    def camera_properties(obj, active):
        """`margo:` camera tags for a Blender camera: the components entry builds a glTF camera from them."""
        camera = obj.data
        render = context.scene.render
        width, height = render.resolution_x * render.pixel_aspect_x, render.resolution_y * render.pixel_aspect_y
        aspect = width / height
        if camera.shift_x or camera.shift_y:
            raise ValueError(f"Camera '{obj.name}': lens shift has no glTF equivalent; set Shift X and Y to 0")
        fit = camera.sensor_fit
        if fit == "AUTO":
            fit = "HORIZONTAL" if aspect >= 1 else "VERTICAL"
            sensor = camera.sensor_width
        else:
            sensor = camera.sensor_width if fit == "HORIZONTAL" else camera.sensor_height
        result = {"margo:znear": float(camera.clip_start) * unit_scale, "margo:zfar": float(camera.clip_end) * unit_scale, "margo:aspect": aspect}
        if camera.type == "PERSP":
            half = math.atan(sensor / (2 * camera.lens))  # half the angle along the fitted side
            result["margo:camera"] = "perspective"
            result["margo:yfov"] = 2 * (math.atan(math.tan(half) / aspect) if fit == "HORIZONTAL" else half)
        elif camera.type == "ORTHO":
            half = camera.ortho_scale / 2 * unit_scale
            result["margo:camera"] = "orthographic"
            result["margo:ymag"] = half / aspect if fit == "HORIZONTAL" else half
        else:
            raise ValueError(f"Camera '{obj.name}': panoramic cameras have no glTF equivalent; use a perspective or orthographic camera")
        if active:
            result["margo:active"] = True
        return result

    node_of = NodeOf()
    moving = []
    for instance in depsgraph.object_instances:
        obj = instance.object
        if not exported(instance):
            continue
        if animated(obj.original):
            if instance.is_instance:
                raise ValueError(f"Object '{obj.name}': animated meshes cannot be instanced; make the instance real")
            moving.append(obj.original)
            continue
        slots = tuple(slot.material for slot in obj.material_slots)
        cache_key = (obj.data.name, tuple(mat.as_pointer() if mat else None for mat in slots))
        # Evaluated data pointers distinguish modifiers and linked libraries with the same mesh name.
        data_key = obj.data.as_pointer()
        cached = mesh_cache.setdefault(cache_key, {})
        mesh_index = cached.get(data_key)
        if mesh_index is None:
            mesh = obj.to_mesh(preserve_all_data_layers=True, depsgraph=depsgraph)
            try:
                triangulate_ngons(mesh)
                primitives = pack(obj, mesh, slots)
                if primitives is None:
                    continue
                digest = tuple((hashlib.sha256(p["vertices"] + p["indices"]).digest(), p["material"], p["stride"]) for p in primitives)
                if digest not in mesh_ids:
                    mesh_ids[digest] = len(geometry)
                    geometry.append(primitives)
                mesh_index = mesh_ids[digest]
                cached[data_key] = mesh_index
            finally:
                obj.to_mesh_clear()
        node_of(obj.original, None, convert(instance.matrix_world), mesh=mesh_index, instance=tuple(instance.persistent_id) if instance.is_instance else "", instancer=instance.parent.original if instance.is_instance and instance.parent else None)
    if lights_cameras:
        for instance in depsgraph.object_instances:
            obj = instance.object
            visible = instance.parent.original if instance.is_instance and instance.parent else obj.original
            if obj.type not in ("LIGHT", "CAMERA") or not instance.show_self or not visible.visible_get(view_layer=context.view_layer):
                continue
            tags = light_properties(obj) if obj.type == "LIGHT" else camera_properties(obj, obj.original == context.scene.camera)
            own = properties(obj.original)
            clash = sorted(set(own) & set(tags))
            if clash:
                raise ValueError(f"Object '{obj.name}': remove the custom property '{clash[0]}'; the exporter writes it from the {obj.type.lower()}")
            # A light or camera looks down its local -Z with +Y up in Blender and in glTF alike, so only the world
            # axes change (basis @ M); the mesh conversion basis @ M @ basis^-1 would turn its local axes too.
            world = basis @ instance.matrix_world
            world.translation *= unit_scale
            node = node_of(obj.original, None, world, instance=tuple(instance.persistent_id) if instance.is_instance else "", instancer=instance.parent.original if instance.is_instance and instance.parent else None)
            node["extras"]["margo"]["properties"] = {**own, **tags}
    extra = GeometryData(unit_scale)
    if curves:
        for instance in depsgraph.object_instances:
            obj = instance.object
            visible = instance.parent.original if instance.is_instance and instance.parent else obj.original
            if obj.type not in KINDS or not instance.show_self or not visible.visible_get(view_layer=context.view_layer):
                continue
            added = read_object(obj, extra)
            if not added:
                continue
            if "volume" in added:
                # OpenVDB grids keep Blender's Z-up object space, so the node turns them (scale, basis, world).
                world = Matrix.Scale(unit_scale, 4) @ basis @ instance.matrix_world
            else:
                world = convert(instance.matrix_world)
            node = node_of(obj.original, None, world, instance=tuple(instance.persistent_id) if instance.is_instance else "", instancer=instance.parent.original if instance.is_instance and instance.parent else None)
            node.update(added)
    if (extra.curves or extra.points or extra.volumes) and (moving or object_animation):
        raise ValueError("Curves, point clouds and volumes cannot be exported with skins, shape keys or actions yet; "
                         "export them from a scene without animation, or turn off Curves, Points and Volumes")
    from .lod import lod_groups
    groups, level_nodes = lod_groups([(obj.name, node["id"], obj.get("margo:lod_coverage")) for obj, node in node_of.objects.values() if "mesh" in node])
    if groups:
        from .animation import _actions
        from .lod import PATTERN
        members = {i for first, (ids, _) in groups.items() for i in (first, *ids)}
        bases = {PATTERN.match(nodes[i]["name"]).group(1) for i in members}
        # Only a level that is itself animated is refused; the hierarchy and skinned objects elsewhere are fine.
        bad = sorted({o.name_full for o in moving if (m := PATTERN.match(o.name_full)) and m.group(1) in bases}
                     | {o.name_full for o, node in node_of.objects.values() if object_animation and node["id"] in members and _actions(o)})
        if bad:
            raise ValueError(f"_LOD levels cannot be skinned, have shape keys or carry actions yet: {', '.join(bad)}; "
                             "animate a parent of the group instead, or remove the animation from the levels")
    for first, (ids, coverage) in groups.items():
        nodes[first]["extensions"] = {"MSFT_lod": {"ids": ids}}
        if coverage:
            nodes[first]["extras"]["MSFT_screencoverage"] = coverage
    roots = [node["id"] for node in nodes if node["id"] not in level_nodes]
    fields, animation = {}, b""
    if moving or object_animation:
        animated_roots, fields, animation = export_animated(context, moving, pack, convert, node_of, geometry, object_animation)
        roots = animated_roots if object_animation else roots + animated_roots
        if level_nodes:
            # The hierarchy parents every object, but a coarser level hangs off MSFT_lod, not the scene tree.
            roots = [i for i in roots if i not in level_nodes]
            for node in nodes:
                if "children" in node:
                    node["children"] = [i for i in node["children"] if i not in level_nodes]
                    if not node["children"]:
                        del node["children"]
    for node in nodes:
        del node["id"]
    # A hidden collision cell contributes geometry to its owner's collider with no drawable node.
    for cell in context.scene.objects:
        if "margo:convexPartOf" not in cell:
            continue
        label = f"Collision cell '{cell.name}'"
        owner_name = cell["margo:convexPartOf"]
        owner = context.scene.objects.get(owner_name) if isinstance(owner_name, str) else None
        source = node_of.objects.get(owner.as_pointer()) if owner else None
        if not source or "mesh" not in source[1] or owner.get("margo:collider") != "decomposition":
            raise ValueError(f"{label}: margo:convexPartOf must name an exported decomposition collider")
        if cell.type != "MESH" or not cell.hide_render or cell.visible_get(view_layer=context.view_layer):
            raise ValueError(f"{label}: use a mesh hidden in the viewport and render")
        if cell.modifiers or cell.data.shape_keys or any(slot.material for slot in cell.material_slots):
            raise ValueError(f"{label}: apply modifiers and remove shape keys and materials")
        if any(abs(cell.matrix_world[row][col] - owner.matrix_world[row][col]) > 1e-6
               for row in range(4) for col in range(4)):
            raise ValueError(f"{label}: the cell and owner need the same local reference frame")
        primitives = pack(cell, cell.data, ())
        if not primitives:
            raise ValueError(f"{label}: no authored triangles")
        parts = source[1]["extras"]["margo"].setdefault("convexParts", [])
        if len(parts) == 1024:
            raise ValueError(f"Object '{owner.name}': at most 1024 convex parts are supported")
        parts.append(len(geometry))
        geometry.append(primitives)
    shapes = {key: value for key, value in (("curves", extra.curves), ("pointClouds", extra.points), ("volumes", extra.volumes)) if value}
    if not geometry and not shapes:
        raise ValueError("No visible mesh triangles to export")
    if len(nodes) > 100_000:
        raise ValueError("Too many exported objects")
    meshes = [node_of.meshes.get(i, {}) for i in range(len(geometry))]
    document = {"nodes": nodes, "meshes": meshes, "materials": materials, "textures": textures, "samplers": samplers, "scenes": [{"nodes": roots}], "scene": 0, **fields, **shapes}
    used = {name for material in materials for name in material.get("extensions", {})}
    if any("KHR_texture_transform" in info.get("extensions", {}) for material in materials for info in (*material["pbrMetallicRoughness"].values(), *material.values()) if isinstance(info, dict)):
        used.add("KHR_texture_transform")
    if groups:
        used.add("MSFT_lod")
    used = sorted(used)
    if used:
        document["extensionsUsed"] = used
    return write(path, document, geometry, images, animation, extra.data(), extra.vdbs)
