"""The add-on's library authoring: the asset's metadata on the scene, each object's contact intent and joint, and the
library export, which writes the .glb, asset.json and the rail spec to a staging folder, runs the engine's export gate
(tools/asset-gate.mjs) and moves the folder into the library only when the gate passes. The pure parts are
library.py."""
import contextlib
import os
import shutil
import tempfile

import bpy

from . import library

ITEMS = lambda values: [(v, v, "") for v in values]  # noqa: E731


class MargoAssetProps(bpy.types.PropertyGroup):
    asset_id: bpy.props.StringProperty(name="Id", description="Library id: lower-case letters, digits and dashes")
    kind: bpy.props.StringProperty(name="Kind", description="What it is: prop, coach, locomotive, caboose, battleship ...", default="prop")
    cls: bpy.props.StringProperty(name="Class", description="Class or type designation")
    power: bpy.props.StringProperty(name="Power", description="steam-coal, steam-wood, diesel, electric, sail, none ...")
    era_from: bpy.props.IntProperty(name="Era from", description="First year it represents; 0 for none", min=0, max=3000)
    era_to: bpy.props.IntProperty(name="Era to", description="Last year it represents; 0 for the same as Era from", min=0, max=3000)
    region: bpy.props.StringProperty(name="Region")
    owner: bpy.props.StringProperty(name="Railway or owner")
    gauge: bpy.props.StringProperty(name="Gauge", description="Rail vehicles: a named gauge (standard, metre ...) or metres")
    coupler: bpy.props.StringProperty(name="Coupler", description="Rail vehicles: knuckle, buffers-chain, link-pin ...")
    skins: bpy.props.StringProperty(name="Skins", description="Comma-separated skin (livery) names")
    tags: bpy.props.StringProperty(name="Tags", description="Comma-separated search words")
    spec_text: bpy.props.StringProperty(name="Rail spec", description="Text block holding the margo-rail-spec JSON (rail vehicles)")
    seed: bpy.props.IntProperty(name="Seed", description="Imperfection seed; -1 derives it from the id", default=-1, min=-1)
    maintenance: bpy.props.EnumProperty(name="Maintenance", items=ITEMS(library.MAINTENANCE_PRESETS), default="fair")
    service_years: bpy.props.FloatProperty(name="Service years", description="Years in service at the time shown; -1 for unset", default=-1, min=-1)
    folder: bpy.props.StringProperty(name="Library folder", subtype="DIR_PATH", description="The asset goes in <folder>/<id> when the gate passes")
    repo: bpy.props.StringProperty(name="Margo checkout", subtype="DIR_PATH", description="Checkout holding tools/asset-gate.mjs (default MARGO_REPO)")


class MargoIntentProps(bpy.types.PropertyGroup):
    mode: bpy.props.EnumProperty(name="Contact", items=[("NONE", "none", "No contact intent")] + ITEMS(library.CONTACT_MODES), default="NONE")
    target: bpy.props.StringProperty(name="Receiver", description="Object it bears on (margo:contactTarget)")
    target_model: bpy.props.StringProperty(name="Receiver model", description="Another model's contact name, or terrain")
    target_surface: bpy.props.StringProperty(name="Receiver surface", description="A surface class instead of an object: floor, deck, rail")
    surface: bpy.props.StringProperty(name="Rolls on", description="Rolling parts: the surface class (rail)")
    faces: bpy.props.StringProperty(name="Contact faces", description="Vertex group of the faces that may bear")
    joint: bpy.props.EnumProperty(name="Joint", items=[("NONE", "none", "")] + ITEMS(library.JOINTS), default="NONE")
    axis: bpy.props.EnumProperty(name="Axis", items=[("0", "X", ""), ("1", "Y", ""), ("2", "Z", "")], default="0", description="Local axis, glTF axes")
    range_min: bpy.props.FloatProperty(name="From", description="Metres (slide) or radians (hinge) about the rest pose")
    range_max: bpy.props.FloatProperty(name="To")
    guide: bpy.props.StringProperty(name="Guide", description="Receiver kept over the travel; default the receiver")
    cloth: bpy.props.EnumProperty(name="Cloth", items=[("NONE", "none", "")] + ITEMS(library.FABRICS), default="NONE")


def intent_of(p):
    return {
        "mode": p.mode, "target": p.target, "target_model": p.target_model, "target_surface": p.target_surface,
        "surface": p.surface, "faces": p.faces, "joint": "" if p.joint == "NONE" else p.joint, "axis": int(p.axis),
        "range": (p.range_min, p.range_max), "guide": p.guide, "cloth": "" if p.cloth == "NONE" else p.cloth,
    }


class MARGO_PT_library_asset(bpy.types.Panel):
    bl_label = "Margo Library Asset"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Margo"

    def draw(self, context):
        p, col = context.scene.margo_asset, self.layout.column()
        for name in ("asset_id", "kind", "cls", "power", "era_from", "era_to", "region", "owner", "gauge", "coupler", "skins", "tags"):
            col.prop(p, name)
        col.prop_search(p, "spec_text", bpy.data, "texts")
        col.separator()
        for name in ("seed", "maintenance", "service_years", "folder", "repo"):
            col.prop(p, name)
        col.operator(MARGO_OT_export_library.bl_idname)


class MARGO_PT_contact_intent(bpy.types.Panel):
    bl_label = "Margo Contact and Joint"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Margo"

    @classmethod
    def poll(cls, context):
        return context.object is not None and context.object.type == "MESH"

    def draw(self, context):
        p, col = context.object.margo_intent, self.layout.column()
        col.prop(p, "mode")
        if p.mode == "NONE":
            return
        for name in ("target", "target_model", "target_surface", "surface"):
            col.prop(p, name)
        col.prop_search(p, "faces", context.object, "vertex_groups")
        col.prop(p, "joint")
        if p.joint != "NONE":
            for name in ("axis", "range_min", "range_max", "guide"):
                col.prop(p, name)
        col.prop(p, "cloth")


def write_intent(objects):
    """Writes each object's intent as margo: custom properties (the glTF exporter's node extras), clearing old ones."""
    for obj in objects:
        p = getattr(obj, "margo_intent", None)
        if p is None or p.mode == "NONE":
            continue
        try:
            tags = library.contact_tags(intent_of(p))
        except ValueError as error:
            raise ValueError(f"{obj.name}: {error}") from None
        for key in library.INTENT_TAGS:
            if key in obj:
                del obj[key]
        for key, value in tags.items():
            obj[key] = value


SETTINGS = ("margo_intent", "margo_asset")


@contextlib.contextmanager
def settings_hidden(ids):
    """The add-on's own settings live as ID properties, which the glTF exporter writes into every node's and scene's
    extras with export_extras: they are taken off `ids` for the export and put back after it, unchanged."""
    saved = []
    for block in ids:
        for key in SETTINGS:
            if key in block.keys():
                saved.append((block, key, block[key].to_dict()))
                del block[key]
    try:
        yield
    finally:
        for block, key, value in saved:
            block[key] = value


def export_library_asset(context, folder, repo, node="node"):
    """Exports the scene as library asset ``<folder>/<id>`` through the gate. Returns (passed, report, path)."""
    p = context.scene.margo_asset
    write_intent(context.scene.objects)
    spec = None
    if p.spec_text:
        if p.spec_text not in bpy.data.texts:
            raise ValueError(f"no text block named '{p.spec_text}' for the rail spec")
        spec = "rail-spec.json"
    data = library.manifest(
        p.asset_id, [f"{p.asset_id}.glb"], p.kind, p.cls, p.power, (p.era_from, p.era_to), p.region, p.owner, p.gauge,
        p.coupler, p.skins, p.tags, spec=spec, seed=None if p.seed < 0 else p.seed, maintenance=p.maintenance,
        service_years=None if p.service_years < 0 else p.service_years)
    staging = tempfile.mkdtemp(prefix=f"margo-{p.asset_id}-")
    try:
        # No animation, cameras or lights by film: a library asset holds no keyframed motion or per-film values.
        with settings_hidden([context.scene, *context.scene.objects]):
            bpy.ops.export_scene.gltf(filepath=os.path.join(staging, f"{p.asset_id}.glb"), export_format="GLB",
                                      export_extras=True, export_apply=True, export_animations=False, export_cameras=False)
        p = context.scene.margo_asset  # the settings were taken off and put back: read them anew
        library.write_json(os.path.join(staging, "asset.json"), data)
        if spec:
            with open(os.path.join(staging, spec), "w", encoding="utf-8", newline="\n") as file:
                file.write(bpy.data.texts[p.spec_text].as_string())
        passed, report = library.run_gate(repo, staging, node)
        target = os.path.join(folder, p.asset_id)
        with open(os.path.join(folder, f"{p.asset_id}.gate-report.txt"), "w", encoding="utf-8", newline="\n") as file:
            file.write(report)
        if not passed:
            return False, report, None
        if os.path.isdir(target):
            shutil.rmtree(target)
        shutil.move(staging, target)
        return True, report, target
    finally:
        shutil.rmtree(staging, ignore_errors=True)


class MARGO_OT_export_library(bpy.types.Operator):
    """Export the scene as a library asset: .glb, asset.json and rail spec, through the engine's export gate"""

    bl_idname = "margo.export_library"
    bl_label = "Export library asset"

    def execute(self, context):
        p = context.scene.margo_asset
        folder = bpy.path.abspath(p.folder)
        repo = bpy.path.abspath(p.repo) if p.repo else os.environ.get("MARGO_REPO", "")
        if not folder or not os.path.isdir(folder):
            self.report({"ERROR"}, "Set the library folder")
            return {"CANCELLED"}
        try:
            passed, report, target = export_library_asset(context, folder, repo, os.environ.get("MARGO_NODE", "node"))
        except (ValueError, OSError, RuntimeError) as error:
            self.report({"ERROR"}, str(error))
            return {"CANCELLED"}
        if not passed:
            self.report({"ERROR"}, f"The export gate refused {p.asset_id}; see {p.asset_id}.gate-report.txt:\n{report[-2000:]}")
            return {"CANCELLED"}
        self.report({"INFO"}, f"{p.asset_id} passed the gate and is in {target}")
        return {"FINISHED"}


CLASSES = (MargoAssetProps, MargoIntentProps, MARGO_PT_library_asset, MARGO_PT_contact_intent, MARGO_OT_export_library)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.Scene.margo_asset = bpy.props.PointerProperty(type=MargoAssetProps)
    bpy.types.Object.margo_intent = bpy.props.PointerProperty(type=MargoIntentProps)


def unregister():
    del bpy.types.Object.margo_intent
    del bpy.types.Scene.margo_asset
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
