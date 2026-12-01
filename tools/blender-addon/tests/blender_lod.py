"""Run only in a separate factory-startup/background Blender process: level-of-detail groups. `Pine_LOD0`, `_LOD1` and
`_LOD2` (a 16 x 8 sphere, an 8 x 4 sphere, a box, one place) carry `margo:lod_coverage`; `Rock` is a plain object. The
export writes MSFT_lod on Pine_LOD0 and keeps the two coarser levels out of the scene roots. A group with a gap in its
numbers is refused. The file is packages/blender/tests/fixtures/lod.margo."""
from pathlib import Path
import importlib.util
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


def sphere(name, segments, rings, location=(0, 0, 1)):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=1, location=location, segments=segments, ring_count=rings)
    obj = bpy.context.active_object
    obj.name = obj.data.name = name
    obj.data.uv_layers.remove(obj.data.uv_layers[0])  # compact 24-byte vertices keep the fixture small
    return obj


def box(name, location=(0, 0, 1)):
    bpy.ops.mesh.primitive_cube_add(size=2, location=location)
    obj = bpy.context.active_object
    obj.name = obj.data.name = name
    obj.data.uv_layers.remove(obj.data.uv_layers[0])
    return obj


sphere("Pine_LOD0", 16, 8)["margo:lod_coverage"] = 0.5
sphere("Pine_LOD1", 8, 4)["margo:lod_coverage"] = 0.2
box("Pine_LOD2")["margo:lod_coverage"] = 0.01
box("Rock", (5, 0, 0.5))

# A group with a gap in its numbers has no meaning: the export names the fix.
fern0, fern2 = box("Fern_LOD0", (-5, 0, 1)), box("Fern_LOD2", (-5, 0, 1))
try:
    export_scene(bpy.context, output / "refused.margo")
except ValueError as error:
    assert "no gap" in str(error), error
else:
    raise AssertionError("a gap in the LOD numbers must be refused")
for obj in (fern0, fern2):
    bpy.data.objects.remove(obj)

export_scene(bpy.context, output / "lod.margo")
print("Margo LOD export:", (output / "lod.margo").stat().st_size, "bytes;", bpy.app.version_string)
