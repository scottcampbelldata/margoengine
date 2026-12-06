"""Batch import cleanup, run in headless Blender by tools/asset-import.mjs (never by hand, never on the laptop):

    blender --background --factory-startup --python tools/blender-addon/cleanup.py -- <plan.json> <staging folder>

The plan lists each downloaded file (Tripo, Poly Haven, ambientCG, Smithsonian Open Access, Kenney, Quaternius) with
its id, licence record and hints (real height, forward axis, baked light). For each it writes
``<staging>/<id>/<id>.glb``, ``asset.json`` and ``cleanup.json`` (what was changed and why), or ``<staging>/<id>.error.txt``
when the file cannot be cleaned. The engine's export gate (tools/asset-gate.mjs) then judges every result; nothing here
decides that an asset is good.

Steps, each logged: one mesh (modifiers, shape keys and animation applied or dropped, parents flattened), merged
duplicate vertices and loose parts dropped, real-world scale (the given height, else the file's metres, or centimetres
when the file is over 100 m), facing glTF +Z, the origin at the bottom centre, a triangle budget (quadric edge collapse,
Blender's Decimate), UVs where there are none (Smart UV Project), baked light divided out of the colour maps where the
plan says the source bakes it (grade.remove_baked_light), materials made Principled with plausible metal, roughness and
no stray emission, two coarser levels `<id>_lod1` and `<id>_lod2`, Margo names, and contact intent (`supported` on the
terrain; the engine derives the points where the asset is placed).

Sources:
- M. Garland and P. S. Heckbert, "Surface simplification using quadric error metrics", SIGGRAPH 1997,
  https://doi.org/10.1145/258734.258849: the edge collapse Blender's Decimate (Collapse) runs, for the budget and LODs.
- D. Luebke, M. Reddy, J. D. Cohen, A. Varshney, B. Watson and R. Huebner, "Level of Detail for 3D Graphics", Morgan
  Kaufmann 2003: discrete LODs by triangle ratio, switched by distance.
- B. Levy, S. Petitjean, N. Ray and J. Maillot, "Least squares conformal maps for automatic texture atlas generation",
  SIGGRAPH 2002, https://doi.org/10.1145/566654.566590: automatic charts for a mesh with no UVs (Blender's Smart UV
  Project cuts charts by angle and packs them).
- Khronos, glTF 2.0, sections 3.4 (metres, +Y up, +Z forward) and 3.9 (metallic-roughness materials).
- S. Lagarde and C. de Rousiers, "Moving Frostbite to Physically Based Rendering 3.0", SIGGRAPH 2014 course notes:
  albedo without capture light, roughness and metalness ranges.
"""
import importlib.util
import json
import math
import re
import sys
import traceback
from pathlib import Path

import bmesh
import bpy
import numpy as np

here = Path(__file__).resolve().parent


def load(name):
    spec = importlib.util.spec_from_file_location(f"margo_{name}", here / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


library, grade = load("library"), load("grade")

TRIANGLES = 100_000  # LOD0 budget of a prop when the plan gives none
LOD_RATIOS = (0.4, 0.12)  # LOD1 and LOD2 as shares of LOD0's triangles
LOD_MIN = 5_000  # below this LOD0 is light enough alone
EXPLAINED_MIN = 0.5  # below this share the baked-light fit is reported as leaving most of the light in the map
EMISSIVE = re.compile(r"lamp|light|glow|emiss|neon|screen|fire", re.I)
# The file's forward axis (glTF axes) as a Blender XY direction; glTF +Z forward is Blender -Y.
FORWARD = {"+z": (0, -1), "-z": (0, 1), "+x": (1, 0), "-x": (-1, 0)}


def triangles(obj):
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)


def activate(obj):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def import_file(path):
    ext = path.suffix.lower()
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=str(path))
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=str(path))
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=str(path))
    else:
        raise ValueError(f"{path.name}: not a .glb, .gltf, .fbx or .obj file")


def one_mesh(log):
    """Every mesh as one object with modifiers applied, shape keys and animation dropped, nothing else in the scene."""
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not meshes:
        raise ValueError("the file holds no mesh")
    dropped = [o.name for o in bpy.context.scene.objects if o.type != "MESH"]
    for o in meshes:
        o.animation_data_clear()
        if o.data.shape_keys:
            o.shape_key_clear()
            log.append(f"{o.name}: shape keys dropped (a library asset holds no baked motion)")
    bpy.ops.object.select_all(action="DESELECT")
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    bpy.ops.object.make_single_user(object=True, obdata=True)
    bpy.ops.object.convert(target="MESH")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if len(meshes) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    for o in [o for o in bpy.data.objects if o is not obj]:
        bpy.data.objects.remove(o, do_unlink=True)
    if dropped:
        log.append(f"dropped {len(dropped)} non-mesh objects (cameras, lights, armatures, empties)")
    log.append(f"{len(meshes)} mesh object(s) joined into one")
    return obj


def tidy(obj, log):
    """Merges duplicate vertices (1e-6 of the size), drops loose vertices and edges, makes normals consistent."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    size = max(obj.dimensions) or 1
    before = len(bm.verts)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=size * 1e-6)
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context="VERTS")
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(obj.data)
    bm.free()
    log.append(f"merged or dropped {before - len(obj.data.vertices)} of {before} vertices")


def scale_and_face(obj, item, log):
    dims = obj.dimensions
    if item.get("height"):
        if dims.z <= 0:
            raise ValueError("the mesh has no height to scale")
        s = item["height"] / dims.z
        log.append(f"scaled by {s:.6g} to the given height {item['height']} m")
    elif max(dims) > 100:
        s = 0.01
        log.append(f"largest side {max(dims):.1f} units: centimetres assumed, scaled by 0.01 (give height to be sure)")
    else:
        s = 1
        log.append(f"kept the file's metres ({dims.x:.3f} x {dims.y:.3f} x {dims.z:.3f} m); give height to be sure")
    forward = item.get("forward")
    angle = 0.0
    if forward:
        fx, fy = FORWARD[forward]
        angle = math.atan2(-1, 0) - math.atan2(fy, fx)
        log.append(f"turned {math.degrees(angle):.0f} degrees so the front ({forward}) faces glTF +Z")
    obj.scale = (s, s, s)
    obj.rotation_euler = (0, 0, angle)
    activate(obj)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    co = np.empty(len(obj.data.vertices) * 3)
    obj.data.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3)
    lo, hi = co.min(axis=0), co.max(axis=0)
    shift = np.array([-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -lo[2]])
    obj.data.vertices.foreach_set("co", (co + shift).ravel())
    obj.location = (0, 0, 0)
    obj.data.update()
    log.append("origin at the bottom centre")


def decimate(obj, ratio):
    mod = obj.modifiers.new("margo_decimate", "DECIMATE")
    mod.decimate_type, mod.ratio = "COLLAPSE", ratio
    activate(obj)
    bpy.ops.object.modifier_apply(modifier=mod.name)


def budget(obj, limit, log):
    tris = triangles(obj)
    if tris > limit:
        decimate(obj, limit / tris)
        log.append(f"reduced {tris} triangles to {triangles(obj)} (budget {limit})")


def uv_area(mesh):
    if not mesh.uv_layers:
        return 0.0
    uv = np.empty(len(mesh.loops) * 2)
    mesh.uv_layers.active.data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    area = 0.0
    for tri in mesh.loop_triangles:
        a, b, c = (uv[i] for i in tri.loops)
        area += abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2
    return area


def uvs(obj, log):
    obj.data.calc_loop_triangles()
    if uv_area(obj.data) > 1e-8:
        return
    activate(obj)
    if not obj.data.uv_layers:
        obj.data.uv_layers.new(name="UVMap")
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.02)
    bpy.ops.object.mode_set(mode="OBJECT")
    log.append("no usable UVs: unwrapped with Smart UV Project")


def principled(mat):
    return next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None) if mat and mat.use_nodes else None


def base_image(mat):
    bsdf = principled(mat)
    link = bsdf and next(iter(bsdf.inputs["Base Color"].links), None)
    return link.from_node if link and link.from_node.type == "TEX_IMAGE" and link.from_node.image else None


def materials(obj, asset_id, log):
    if not obj.data.materials:
        obj.data.materials.append(bpy.data.materials.new(f"{asset_id}-surface"))
    for i, mat in enumerate(obj.data.materials):
        if mat is None:
            mat = obj.data.materials[i] = bpy.data.materials.new(f"{asset_id}-surface-{i}")
        mat.use_nodes = True
        bsdf = principled(mat)
        if bsdf is None:
            images = [n for n in mat.node_tree.nodes if n.type == "TEX_IMAGE" and n.image]
            out = next((n for n in mat.node_tree.nodes if n.type == "OUTPUT_MATERIAL"), None) or mat.node_tree.nodes.new("ShaderNodeOutputMaterial")
            bsdf = mat.node_tree.nodes.new("ShaderNodeBsdfPrincipled")
            mat.node_tree.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
            if images:
                mat.node_tree.links.new(images[0].outputs["Color"], bsdf.inputs["Base Color"])
            log.append(f"{mat.name}: made Principled{' with ' + images[0].image.name + ' as base colour' if images else ''}")
        for name, lo, hi in (("Metallic", 0.0, 1.0), ("Roughness", 0.05, 1.0)):
            socket = bsdf.inputs[name]
            if not socket.links and not lo <= socket.default_value <= hi:
                log.append(f"{mat.name}: {name.lower()} {socket.default_value:.3g} clamped to {lo}..{hi}")
                socket.default_value = min(max(socket.default_value, lo), hi)
        strength = bsdf.inputs.get("Emission Strength")
        if strength is not None and strength.default_value > 0 and not EMISSIVE.search(mat.name):
            strength.default_value = 0
            log.append(f"{mat.name}: stray emission removed (name it lamp or light to keep it)")
        mat.name = f"{asset_id}-{library.slug(mat.name)}"


def remove_baked_light(obj, log):
    """Bakes each colour map's texel normals (object space) in Cycles, then divides the baked light out of the map."""
    targets = [(i, m, base_image(m)) for i, m in enumerate(obj.data.materials)]
    targets = [(i, m, node) for i, m, node in targets if node]
    if not targets:
        log.append("baked light: no colour map to correct")
        return
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 1
    normals = {}
    for i, mat in enumerate(obj.data.materials):
        found = base_image(mat)
        w, h = found.image.size if found else (8, 8)
        image = bpy.data.images.new(f"margo-normals-{i}", w, h, float_buffer=True)
        image.colorspace_settings.name = "Non-Color"
        node = mat.node_tree.nodes.new("ShaderNodeTexImage")
        node.image = image
        mat.node_tree.nodes.active = node
        normals[i] = (image, node)
    activate(obj)
    bpy.ops.object.bake(type="NORMAL", normal_space="OBJECT", margin=0)
    obj.data.calc_loop_triangles()
    uv = np.empty(len(obj.data.loops) * 2)
    obj.data.uv_layers.active.data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    for i, mat, node in targets:
        w, h = node.image.size
        tris = [[uv[l] for l in t.loops] for t in obj.data.loop_triangles if t.material_index == i]
        mask = grade.uv_coverage(tris, w, h)
        px = np.empty(w * h * 4, dtype=np.float32)
        node.image.pixels.foreach_get(px)
        nrm = np.empty(w * h * 4, dtype=np.float32)
        normals[i][0].pixels.foreach_get(nrm)
        n = nrm.reshape(-1, 4)[:, :3] * 2 - 1
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
        out, strength, explained = grade.remove_baked_light(px, n, mask)
        delit = bpy.data.images.new(f"{node.image.name}-delit", w, h, alpha=True)
        delit.pixels.foreach_set(out.ravel())
        delit.pack()
        node.image = delit
        log.append(f"{mat.name}: baked light removed from {w}x{h} colour map (light varied {strength:.2f}:1; the normals "
                   f"explain {explained:.0%} of its light)")
        if explained < EXPLAINED_MIN:
            log.append(f"{mat.name}: most of the map's light does not follow its normals (parts lighting each other, "
                       "emission or cast shadow in the bake): that light is still in the map; rebake the source without it")
    for image, node in normals.values():
        node.id_data.nodes.remove(node)
        bpy.data.images.remove(image)


def lods(obj, asset_id, log):
    obj.name = obj.data.name = library.lod_name(asset_id, 0)
    tris = triangles(obj)
    if tris < LOD_MIN:
        log.append(f"{tris} triangles: no coarser levels needed")
        return [obj]
    levels = [obj]
    for level, ratio in enumerate(LOD_RATIOS, 1):
        copy = obj.copy()
        copy.data = obj.data.copy()
        bpy.context.scene.collection.objects.link(copy)
        decimate(copy, ratio)
        copy.name = copy.data.name = library.lod_name(asset_id, level)
        levels.append(copy)
        log.append(f"{copy.name}: {triangles(copy)} triangles")
    return levels


def clean_properties(obj):
    """Drops every custom property the source carried (a stray margo: tag would fail the asset rule)."""
    for block in [obj, obj.data, *[m for m in obj.data.materials if m]]:
        for key in list(block.keys()):
            del block[key]


def clean(item, staging):
    log = []
    bpy.ops.wm.read_factory_settings(use_empty=True)
    import_file(Path(item["file"]))
    obj = one_mesh(log)
    clean_properties(obj)
    tidy(obj, log)
    scale_and_face(obj, item, log)
    budget(obj, item.get("triangles", TRIANGLES), log)
    uvs(obj, log)
    materials(obj, item["id"], log)
    if item.get("bakedLight"):
        remove_baked_light(obj, log)
    levels = lods(obj, item["id"], log)
    for key, value in library.contact_tags({"mode": "supported", "target_model": "terrain"}).items():
        obj[key] = value
    log.append("contact intent: supported on the terrain (the engine seats and checks it where it is placed)")
    folder = Path(staging) / item["id"]
    folder.mkdir(parents=True, exist_ok=False)
    bpy.ops.object.select_all(action="DESELECT")
    bpy.ops.export_scene.gltf(filepath=str(folder / f"{item['id']}.glb"), export_format="GLB", export_extras=True,
                              export_apply=True, export_animations=False, export_cameras=False, export_lights=False)
    library.write_json(folder / "asset.json", library.manifest(
        item["id"], [f"{item['id']}.glb"], item.get("kind", "prop"), tags=",".join(item.get("tags", [])),
        source=item["source"], maintenance=item.get("maintenance", "fair")))
    library.write_json(folder / "cleanup.json", {"file": item["file"], "levels": [o.name for o in levels], "steps": log})


def main():
    plan_path, staging = sys.argv[sys.argv.index("--") + 1:][:2]
    plan = json.loads(Path(plan_path).read_text(encoding="utf-8"))
    for item in plan["items"]:
        print(f"cleanup: {item['id']} from {item['file']}", flush=True)
        try:
            clean(item, staging)
        except Exception:  # each file gets its own verdict; the report carries the reason
            (Path(staging) / f"{item['id']}.error.txt").write_text(traceback.format_exc(), encoding="utf-8")
            print(f"cleanup: {item['id']} failed", flush=True)


if __name__ == "__main__":
    main()
