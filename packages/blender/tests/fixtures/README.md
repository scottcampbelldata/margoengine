# .margo test fixtures

- `triangle.margo`, `compact-triangle.margo`, `mixed-triangle.margo`, `triangle-uint16.margo`: written by
  `tools/blender-addon/writer.py` from `tools/blender-addon/tests/test_format.py` (Apache-2.0, as this repository).
- `anim.margo` and `anim-truth.json`: exported for this project by Blender 5.2.3 LTS (official build from blender.org,
  run as a black box) from `tools/blender-addon/tests/blender_anim.py`, which also records Blender's own deformed
  vertices per clip and frame (Apache-2.0, as this repository). Regenerate with
  `blender --background --factory-startup --python tools/blender-addon/tests/blender_anim.py -- <folder>` and copy both
  files here.
- `components.margo`: exported for this project by Blender 5.2.3 LTS from
  `tools/blender-addon/tests/blender_components.py`: a level whose objects carry `margo:` component tags (Apache-2.0, as
  this repository). Regenerate the same way and copy the file here.
- `bake.margo`: exported for this project by Blender 5.2.3 LTS from `tools/blender-addon/tests/blender_bake.py`: a
  procedural Principled material and a Diffuse BSDF baked to 32 x 32 images at export, beside a direct Principled
  plane (Apache-2.0, as this repository). Regenerate the same way and copy the file here.
- `instances.margo` and `instances-truth.json`: exported for this project by Blender 5.3.0 Beta (official build from
  blender.org, run as a black box) from `tools/blender-addon/tests/blender_instance_actions.py`: a collection instance
  under an animated instancer whose parent pivot is animated too; the JSON holds Blender's own evaluated worlds of the
  instance and the instancer per clip and frame (KB5247a; Apache-2.0, as this repository). Regenerate the same way and
  copy both files here.
- `scene.margo` and `scene-truth.json`: exported for this project by Blender 5.2.3 LTS from
  `tools/blender-addon/tests/blender_scene.py`: a floor and a cube lit by a sun, a spot and a point light, with a
  perspective scene camera and an orthographic one; the JSON holds Blender's own light directions and camera
  projections (Apache-2.0, as this repository). Regenerate the same way and copy both files here.
- `pbr-ext.margo`: exported for this project by Blender 5.2.3 LTS from `tools/blender-addon/tests/blender_pbr_ext.py`:
  Principled planes with transmission, IOR, coat, sheen and subsurface over a backdrop (Apache-2.0, as this
  repository). Regenerate the same way and copy the file here.
- `curves.margo` and `curves-truth.json`: exported for this project by Blender 5.3.0 Beta (hash 7e7c173d45c8, macOS arm64, 2026-11-10, batch 132 audit; first exported by Blender 5.2.3 LTS on Windows) from
  `tools/blender-addon/tests/blender_curves.py` with `curves=True`: Bezier, poly, NURBS and hair curves, a point cloud
  and a volume; the JSON holds Blender's own evaluated polylines, points and openvdb voxel reads (Apache-2.0, as this
  repository). Regenerate the same way and copy both files here. The volume's source cube was 0.6 m, which put its top face exactly on a row of 0.1 m voxel centres: 5.2.3 on
  Windows counted that row (224 active voxels) and 5.3 on the Mac did not (192), so `npm run modern:test:blender` failed
  on the Mac with a fresh export. The cube is now 0.65 m, every face between centres (315 active voxels, 7 rows in z),
  and both files were exported again. Only the volume changed: the fresh curves, points and their truth matched the old
  files exactly. Not yet re-run with Blender 5.2.3 on Windows.
- `node-noise.json`: exported for this project by Blender 5.3.0 Beta (hash ecaf39c37b28, Windows, 2026-11-11) from
  `tools/blender-addon/tests/blender_node_noise.py`: live socket F-curves carrying Noise modifiers (KB5339d) with
  Blender's own socket values at eighth-frame and off-step times (Apache-2.0, as this repository). Regenerate the same
  way and copy the file here.
- `node-probes.json`: exported for this project by Blender 5.3.0 Beta (hash ecaf39c37b28, Windows, 2026-11-15) from
  `tools/blender-addon/tests/blender_node_probes.py` (KB-P3d): a Cycles bake and a Geometry Nodes read of a colour wired
  into a float socket, and socket F-curves with LINEAR extrapolation from every end-key kind with Blender's own values
  before and after their keys (Apache-2.0, as this repository). Regenerate the same way and copy the file here.
- `lod.margo`: exported for this project by Blender 5.3.0 Beta (hash ecaf39c37b28, Windows) from
  `tools/blender-addon/tests/blender_lod.py`: `Pine_LOD0`, `_LOD1` and `_LOD2` (a 16 x 8 sphere, an 8 x 4 sphere and a box
  at one place, `margo:lod_coverage` 0.5, 0.2 and 0.01) beside a plain `Rock`; the file carries MSFT_lod on `Pine_LOD0`
  (Apache-2.0, as this repository). Regenerate the same way and copy the file here.
