"""Run only in headless Blender on the dev PC (node tools/blender-run.mjs tools/blender-addon/tests/blender_library.py):
the add-on's library export and the batch import cleanup, end to end through the engine's export gate.

1. Library export: a floor (fixed) and a crate supported on it, intent set in the panel's properties, export through
   the gate: the asset folder appears with its .glb, asset.json (metadata, seed) and certification, and the glb holds
   the intent tags and nothing of the add-on's own settings. The crate lifted 5 cm off the floor is refused: no folder,
   a report naming the contacts check.
2. Batch cleanup (cleanup.py): a source file in centimetres, facing +X, too dense, with stray custom properties, an
   emissive non-lamp material and a colour map with light baked in, comes out at its given height, facing +Z, on its
   origin, under its triangle budget, with LODs, no stray properties or emission, the baked light divided out, contact
   intent, and passes the gate.
With --keep, the cleaned asset is also kept in $MARGO_FILM_CACHE/library-check/lamp-post (the render runner's film
cache, served at /film-cache/), for the whole-scene check examples/library-check/shot.json renders next.
Temporary folders are deleted at the end. Exit code 1 on any failure (--python-exit-code 1).
"""
import importlib.util
import json
import math
import os
import shutil
import struct
import sys
import tempfile
from pathlib import Path

import bpy
import numpy as np

addon = Path(__file__).parents[1]
spec = importlib.util.spec_from_file_location("margo_export", addon / "__init__.py", submodule_search_locations=[str(addon)])
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)
module.register()
from margo_export import library, library_ui, grade  # noqa: E402

cspec = importlib.util.spec_from_file_location("margo_cleanup", addon / "cleanup.py")
cleanup = importlib.util.module_from_spec(cspec)
cspec.loader.exec_module(cleanup)

repo, node = os.environ["MARGO_REPO"], os.environ["MARGO_NODE"]
work = Path(tempfile.mkdtemp(prefix="margo-addon-test-"))
args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def glb_json(path):
    data = Path(path).read_bytes()
    length = struct.unpack_from("<I", data, 12)[0]
    return json.loads(data[20:20 + length])


def library_scene(lift):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.mesh.primitive_plane_add(size=4)
    floor = bpy.context.active_object
    floor.name = "floor"
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.5 + lift))
    crate = bpy.context.active_object
    crate.name = "crate_lod0"
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    floor.margo_intent.mode = "fixed"
    crate.margo_intent.mode = "supported"
    crate.margo_intent.target = "floor"
    p = bpy.context.scene.margo_asset
    p.asset_id, p.kind, p.tags, p.era_from, p.era_to, p.maintenance = "test-crate", "prop", "crate, Wood", 1890, 1910, "poor"
    return p


def check_library_export():
    lib = work / "library"
    lib.mkdir()
    library_scene(0)
    passed, report, target = library_ui.export_library_asset(bpy.context, str(lib), repo, node)
    assert passed, report
    manifest = json.loads((Path(target) / "asset.json").read_text())
    assert manifest["meta"]["tags"] == ["crate", "wood"] and manifest["meta"]["era"] == [1890, 1910], manifest
    assert manifest["meta"]["imperfection"] == {"seed": library.default_seed("test-crate"), "maintenance": "poor"}, manifest
    assert manifest["meta"]["certification"]["result"] == "pass", manifest
    doc = glb_json(Path(target) / "test-crate.glb")
    nodes = {n["name"]: n for n in doc["nodes"]}
    assert nodes["crate_lod0"]["extras"]["margo:contactTarget"] == "floor", nodes["crate_lod0"]
    for n in [*nodes.values(), *doc.get("scenes", [])]:
        extras = n.get("extras", {})
        assert "margo_intent" not in extras and "margo_asset" not in extras, f"the add-on's settings leaked into the asset: {n}"
    # ... and they are back on the scene, unchanged, after the export.
    crate = bpy.data.objects["crate_lod0"]
    assert (crate.margo_intent.mode, crate.margo_intent.target) == ("supported", "floor"), library_ui.intent_of(crate.margo_intent)
    assert (bpy.context.scene.margo_asset.asset_id, bpy.context.scene.margo_asset.maintenance) == ("test-crate", "poor")
    print("library export: PASS through the gate")

    library_scene(0.05)
    bpy.context.scene.margo_asset.asset_id = "test-crate-floating"
    passed, report, target = library_ui.export_library_asset(bpy.context, str(lib), repo, node)
    assert not passed and target is None and "contacts" in report, report
    assert not (lib / "test-crate-floating").exists()
    assert "FAIL" in (lib / "test-crate-floating.gate-report.txt").read_text()
    print("library export: a floating crate is refused")


def source_model(path):
    """A 240 cm tall lamp post facing +X in centimetres, dense, with stray properties, emission and baked light."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.mesh.primitive_uv_sphere_add(radius=40, segments=128, ring_count=64, location=(0, 0, 200))
    head = bpy.context.active_object
    bpy.ops.mesh.primitive_cylinder_add(radius=8, depth=160, location=(0, 0, 80))
    post = bpy.context.active_object
    post["margo:uv1"] = 1
    for o in (head, post):
        o.select_set(True)
    bpy.context.view_layer.objects.active = head
    bpy.ops.object.join()
    obj = bpy.context.active_object
    bpy.ops.object.shade_smooth()
    # One atlas with no overlap, as a generator hands over: the sphere's and the cylinder's own UVs both fill 0-1, so
    # one texel would hold the light of two surfaces.
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(island_margin=0.01)
    bpy.ops.object.mode_set(mode="OBJECT")
    # A constant grey albedo lit by a sun, baked into the colour map: what a generator hands over.
    mat = bpy.data.materials.new("paint")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.4, 0.4, 0.4, 1)
    # The stray emission the cleanup must remove is set after the bake: glowing during it, the sphere would light the
    # post it touches (and the post the sphere), light no normal explains (KB-ADDON-DELIGHT1, job 0f733a47: r2 0.23).
    obj.data.materials.append(mat)
    bpy.ops.object.light_add(type="SUN", rotation=(0.6, 0.3, 0))
    # What remove_baked_light claims to remove is the light a normal explains: no cast shadow, and enough samples that
    # bake noise does not swamp the measure (both stay in a map; packages/blender README).
    bpy.context.active_object.data.use_shadow = False
    scene = bpy.context.scene
    # Sky light as well as the sun, as a generator's bake has: no texel is left black, its albedo lost.
    scene.world = bpy.data.worlds.new("sky")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.35, 0.4, 0.5, 1)
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 512
    image = bpy.data.images.new("baked", 256, 256)
    tex = mat.node_tree.nodes.new("ShaderNodeTexImage")
    tex.image = image
    mat.node_tree.nodes.active = tex
    # The sun was just added and selected: bake the mesh alone.
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT", "COLOR"}, margin=4)
    mat.node_tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Emission Strength"].default_value = 3
    image.pack()
    bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", export_extras=True, export_yup=True)
    return path


def covered_spread(path, name=None):
    """The covered texels' linear luminance spread (deviation over mean) of the colour map of `name` in `path`."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(path))
    obj = bpy.data.objects[name] if name else next(o for o in bpy.data.objects if o.type == "MESH")
    node = cleanup.base_image(obj.data.materials[0])
    w, h = node.image.size
    obj.data.calc_loop_triangles()
    uv = np.empty(len(obj.data.loops) * 2)
    obj.data.uv_layers.active.data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    mask = grade.uv_coverage([[uv[i] for i in t.loops] for t in obj.data.loop_triangles], w, h)
    px = np.empty(w * h * 4, dtype=np.float32)
    node.image.pixels.foreach_get(px)
    lum = grade.to_linear(px.reshape(-1, 4)[mask, :3]) @ grade.LUMA
    return lum.std() / lum.mean(), obj


def stage_fit(obj, stage):
    """KB-ADDON-DELIGHT1 evidence: bakes `obj`'s object-space normals now and prints how well the order-2 SH of those
    normals explain the colour map's covered luminance (r2), the fitted light's ratio, and how many covered texels got
    a unit normal or kept the image's black fill (never written by the bake)."""
    mat = obj.data.materials[0]
    node = cleanup.base_image(mat)
    w, h = node.image.size
    image = bpy.data.images.new("margo-diag-normals", w, h, float_buffer=True)
    image.colorspace_settings.name = "Non-Color"
    bake_node = mat.node_tree.nodes.new("ShaderNodeTexImage")
    bake_node.image = image
    mat.node_tree.nodes.active = bake_node
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 1
    cleanup.activate(obj)
    bpy.ops.object.bake(type="NORMAL", normal_space="OBJECT", margin=0)
    obj.data.calc_loop_triangles()
    uv = np.empty(len(obj.data.loops) * 2)
    obj.data.uv_layers.active.data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    mask = grade.uv_coverage([[uv[i] for i in t.loops] for t in obj.data.loop_triangles], w, h)
    px = np.empty(w * h * 4, dtype=np.float32)
    node.image.pixels.foreach_get(px)
    raw = np.empty(w * h * 4, dtype=np.float32)
    image.pixels.foreach_get(raw)
    raw = raw.reshape(-1, 4)[mask, :3]
    n = raw * 2 - 1
    length = np.linalg.norm(n, axis=1)
    unit_share = float(np.mean(np.abs(length - 1) < 0.05))
    default_share = float(np.mean(np.all(raw == 0, axis=1)))
    n = n / np.maximum(length, 1e-9)[:, None]
    lum = grade.to_linear(px.reshape(-1, 4)[mask, :3]) @ grade.LUMA
    basis = grade.sh9(n)
    coef, *_ = np.linalg.lstsq(basis, lum, rcond=None)
    fit = basis @ coef
    r2 = 1 - ((lum - fit) ** 2).sum() / max(((lum - lum.mean()) ** 2).sum(), 1e-30)
    shade = np.maximum(fit / fit.mean(), 0.25)
    print(f"DELIGHT stage={stage} r2={r2:.3f} ratio={shade.max() / shade.min():.2f} covered={int(mask.sum())} "
          f"uv_layers={[l.name for l in obj.data.uv_layers]} active={obj.data.uv_layers.active.name} "
          f"render={next((l.name for l in obj.data.uv_layers if l.active_render), None)} "
          f"smooth_share={np.mean([p.use_smooth for p in obj.data.polygons]):.3f}")
    print(f"DELIGHT normals stage={stage} unit_share={unit_share:.3f} default_share={default_share:.3f}")
    mat.node_tree.nodes.remove(bake_node)
    bpy.data.images.remove(image)


def inward_share(obj, stage):
    """Share of the source's sphere (centre 0, 0, 200 cm) and post (the z axis) faces whose normal points inward, in
    the imported frame (import and tidy stages only)."""
    sphere = post = sphere_in = post_in = 0
    for p in obj.data.polygons:
        c, n = p.center, p.normal
        if c.z > 165:
            sphere += 1
            sphere_in += (n.x * c.x + n.y * c.y + n.z * (c.z - 200)) < 0
        elif 1 < c.z < 159:
            post += 1
            post_in += (n.x * c.x + n.y * c.y) < 0
    print(f"DELIGHT faces stage={stage} sphere_inward={sphere_in}/{sphere} post_inward={post_in}/{post}")


def diagnose_delight(source, folder):
    """Runs cleanup.clean's steps one at a time on `source`, fitting after each (stage_fit), then checks the delit map's
    pixels at write, after packing and after the glTF round trip (`DELIGHT pixels`)."""
    log, item = [], {"id": "diag", "height": 2.4, "forward": "+x", "triangles": 6000}
    bpy.ops.wm.read_factory_settings(use_empty=True)
    cleanup.import_file(Path(source))
    obj = cleanup.one_mesh(log)
    stage_fit(obj, "import")
    inward_share(obj, "import")
    cleanup.clean_properties(obj)
    cleanup.tidy(obj, log)
    stage_fit(obj, "tidy")
    inward_share(obj, "tidy")
    cleanup.scale_and_face(obj, item, log)
    stage_fit(obj, "transform")
    cleanup.budget(obj, item["triangles"], log)
    stage_fit(obj, "decimate")
    cleanup.uvs(obj, log)
    cleanup.materials(obj, item["id"], log)
    stage_fit(obj, "materials")
    captured = {}
    real = cleanup.grade.remove_baked_light

    def capture(px, n, mask):
        out, strength = real(px, n, mask)
        captured.update(out=np.array(out).reshape(-1, 4), mask=np.asarray(mask, dtype=bool).ravel())
        return out, strength

    cleanup.grade.remove_baked_light = capture
    try:
        cleanup.remove_baked_light(obj, log)
    finally:
        cleanup.grade.remove_baked_light = real
    print("DELIGHT log: " + "; ".join(log))
    stage_fit(obj, "delit")
    want, mask = captured["out"], captured["mask"]
    node = cleanup.base_image(obj.data.materials[0])

    def report(where, image):
        got = np.empty(len(want) * 4, dtype=np.float32)
        image.pixels.foreach_get(got)
        err = np.abs(got.reshape(-1, 4)[:, :3] - want[:, :3])
        print(f"DELIGHT pixels at={where} image={image.name} size={tuple(image.size)} float={image.is_float} "
              f"colorspace={image.colorspace_settings.name} covered_max_error={err[mask].max():.4f} "
              f"boundary_max_error={err[~mask].max() if (~mask).any() else 0:.4f}")

    report("write", node.image)
    node.image.reload()
    report("pack", node.image)
    path = Path(folder) / "diag.glb"
    bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", export_apply=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(path))
    obj = next(o for o in bpy.data.objects if o.type == "MESH")
    report("gltf", cleanup.base_image(obj.data.materials[0]).image)


def check_cleanup():
    src = work / "src"
    src.mkdir()
    staging = work / "staging"
    staging.mkdir()
    source = source_model(src / "lamp-post.glb")
    before, _ = covered_spread(source)
    diagnose_delight(source, src)
    item ={"file": str(source), "id": "lamp-post", "height": 2.4, "forward": "+x", "bakedLight": True, "triangles": 6000,
            "source": {"title": "Lamp post", "author": "Margo tests", "url": "https://margoengine.com", "licence": "CC0-1.0"}}
    cleanup.clean(item, str(staging))
    out = staging / "lamp-post"
    log = json.loads((out / "cleanup.json").read_text())
    assert log["levels"] == ["lamp-post_lod0", "lamp-post_lod1", "lamp-post_lod2"], log
    doc = glb_json(out / "lamp-post.glb")
    names = {n["name"]: n for n in doc["nodes"]}
    tags = names["lamp-post_lod0"]["extras"]
    assert tags["margo:contact"] == "supported" and tags["margo:contactTargetModel"] == "terrain", tags
    assert all("margo:uv1" not in n.get("extras", {}) for n in doc["nodes"]), "a stray property survived"
    assert all(not m.get("emissiveFactor") or max(m["emissiveFactor"]) == 0 for m in doc.get("materials", [])), doc["materials"]
    spread, obj = covered_spread(out / "lamp-post.glb", "lamp-post_lod0")
    dims = obj.dimensions
    assert abs(dims.z - 2.4) < 0.01, f"height {dims.z}"
    co = np.array([v.co for v in obj.data.vertices])
    assert abs(co[:, 2].min()) < 1e-4 and abs(co[:, 0].mean()) < 0.05 and abs(co[:, 1].mean()) < 0.05, "origin not at the bottom centre"
    assert sum(len(p.vertices) - 2 for p in obj.data.polygons) <= 6000
    print("cleanup steps: " + "; ".join(log["steps"]))
    assert any("baked light removed" in s for s in log["steps"]), log["steps"]
    assert spread < 0.5 * before, f"the baked light was not removed: covered luminance spread {before:.3f} before, {spread:.3f} after"
    print(f"cleanup: {len(log['steps'])} steps, covered luminance spread {before:.3f} before, {spread:.3f} after")
    passed, report = library.run_gate(repo, str(out), node)
    assert passed, report
    print("cleanup: the cleaned asset passes the gate")
    if "--keep" in args:
        keep = Path(os.environ["MARGO_FILM_CACHE"]) / "library-check" / "lamp-post"
        shutil.rmtree(keep, ignore_errors=True)
        shutil.copytree(out, keep)
        print(f"cleanup: kept in {keep} for examples/library-check")


try:
    check_library_export()
    check_cleanup()
    print("blender_library: all passed")
finally:
    shutil.rmtree(work, ignore_errors=True)
