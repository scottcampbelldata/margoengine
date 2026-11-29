# Margo Engine Animation

Import `margoengine/animation` from the `margoengine` package, or `@margoengine/animation` from this package alone; the two are the same module. Neither is on npm yet: the [Install](../../README.md#install) section lists the two routes that work today (run in a clone, or install local tarballs).

Optional WebGPU skeletal animation and morph targets, isolated from core and stage.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Animation} from 'margoengine/animation';
const stage = await createStage('#viewport', {backend:'webgpu',capacity:2048});
const model = await loadGLTF(stage.engine, '/RobotExpressive.glb');
const animation = Animation.attach(model);
animation.play('Walking');
animation.playing = false;
animation.seek(0.5);
animation.destroy();
model.destroy();
stage.dispose();
```

`playing`, `time` and `clip` are plain fields. `time` is the seconds into the current clip; while the clip loops (the
default `loop: true`) it wraps at the clip's end, so a scrub bar can show it as is.

Parses glTF skins, joint hierarchies and inverse bind matrices. Samples STEP, LINEAR (quaternion slerp), and CUBICSPLINE tracks. Animation advances in seconds before the engine updates world matrices. A compute pass blends position/normal/tangent morphs before skinning and writes the vertex draw buffer. Bone matrices use read-only storage buffers, bounded by the GPU's storage limits rather than a fixed bone count.

Every skinned or morphed primitive of a device, across all its Animations, lives in a few shared storage buffers and deforms in one compute dispatch per buffer page and influence format (100 morphed models with two primitives each: one dispatch, not 200). Copies of one asset primitive (`cloneModel`) share one copy of its bind-pose vertices, morph deltas and skin influences; only the deformed output, weights and bones are per copy, and a copy's output starts as a GPU copy of the bind pose, so a hundred characters upload their vertices once. A primitive's deformed vertices start `primitive.deformedOffset` bytes (a multiple of 256) into `primitive.deformed`; gltf/pbr, shadows, TAA, selection and picking read them there, and a custom reader binds or copies from that offset.

Use `animation.setMorph(nodeIndex, targetIndex, weight)` for manual expressions. Play a clip by name/index; set `loop:false` for one-shot playback. Up to eight influences per vertex are supported through paired `JOINTS_0`/`WEIGHTS_0` and optional `JOINTS_1`/`WEIGHTS_1`. Higher sets reject explicitly. No blending between clips is included.

`nodeIndex` is the glTF mesh node with morph targets, which can be a child of an
armature root. Invalid node/target/weight input throws `RangeError` before changing
weights; its diagnostic lists available mesh node indices and target counts.
Find candidates through `model.primitives` (`nodeIndex` and `weights.length`), then
call `setMorph` with a target index below that count. For a named expression, `setMorph(name, weight)` matches glTF
`extras.targetNames` across every mesh node and sets every matching target
atomically. Missing names and invalid weights leave all targets unchanged.
Names exposed by `primitive.targetNames` include the loader's indexed fallback
names when the asset omits names. The indexed overload keeps its precise node
selection and its existing hot path.

```ts
import {Engine} from '@margoengine/core';
import {loadGLTF} from '@margoengine/gltf/pbr';
import {Animation} from '@margoengine/animation';
const engine = await Engine.create(document.querySelector('canvas')!);
const model = await loadGLTF(engine, '/robot-expressive.glb');
const animation = Animation.attach(model);
animation.setMorph('Surprised', 0.8);
animation.dispose(); model.dispose(); engine.dispose();
```

Clip names preserve the glTF `name`, including an explicit empty string. An absent
name is synthesized as `Animation <i>` with the zero-based glTF animation index,
for example `Animation 0`. `animation.clips` exposes the resulting names; `play(i)`
also selects by the original unchanged glTF index. An unnamed RiggedFigure clip is covered by the contract test.

Four-influence primitives keep their 32-byte influence records and the arithmetic of the per-primitive shader, bit for bit. An eight-influence primitive uses a 64-byte record and a second, lazily created compute pipeline; both formats can coexist in one model. Weights normalize across all present sets, including assets whose positive weights are entirely in the secondary set. Joint indices accept unsigned 8-bit or 16-bit accessors; weights accept Float32 or normalized unsigned 8-bit/16-bit accessors. Both sets require matching vertex counts, valid palette indices, nonnegative weights, and a positive combined sum.

Single-clip playback reuses sample buffers, quaternion arrays, palette matrices, and each skin's inverse-bind array (read at joint offsets, no view per joint). Making an Animation reads each channel's morph width from the node grouping, without searching the primitives per channel. The animation hot path allocates no new typed arrays, quaternion copies, or GPU resources. Each frame re-checks the options and morph widths without allocating (the primitives are grouped by node once), each track continues from the key it found last frame instead of searching again (a seek back or a loop wrap searches), and node translations and scales go through `node.position.set` and `node.scale.set`, the same store writes as `setPosition` and `setScale`. The skinned primitives of one node (same joints and inverse binds) share one bone range: their palette is computed, checked, encoded and uploaded once a frame, not once per primitive. An Animation's palettes sit back to back in one array, so when their bone ranges are contiguous (the usual case) one write uploads all of them, and the copy kept to skip unchanged uploads is a second array swapped with the live one, not copied. Device restoration recreates both pipeline variants and the shared buffers. `sampleTrack()` retains its independently owned return value by default; an optional seventh `target: Float32Array` argument lets other consumers reuse their own output storage.

`createMaterialAnimation(model, {clip?, loop?})` plays a clip's `KHR_animation_pointer` STEP tracks on base-color `KHR_texture_transform` offset and scale (what `@margoengine/exporters` writes from `materialAnimations`): `seek(seconds)` writes the sampled UV transform into every primitive material of the targeted glTF material, and `dispose()` releases its claim on those properties. Given the opt-in `pointers` option, `Animation` also plays those channels, with every other `KHR_animation_pointer` channel it supports (see below); without it, it skips them and counts them in the clip's duration.

The separate `@margoengine/animator` package adds gameplay states, blend trees, additive masks and foot IK while reusing this pass's palette buffers. `sampleTrack()` is exported for animation consumers (matrix products: `@margoengine/math/mat4`).

Animation installs an optional `model.prepareDeformation` encoding hook. GPU
picking and explicit CPU snapshots use it to update the same skin/morph output
after a seek, bone edit or weight change without needing a beauty frame. Queries
do not advance playback time. The hook survives device restoration; disposal
removes only the animation instance's own hook. No CPU skinning copy is added to
the playback path.

Synchronous CPU raycasts (`Raycaster.intersectEngine`, `intersectObjects`, `SceneBVH`
and `RaycastSnapshot` of `@margoengine/bvh`) hit an animated model at its current
pose with no readback: for the ray, `Animation` evaluates the deformation pass's
arithmetic on the CPU (morph targets, then the linear blend of four or eight
joints, positions and normals) from the node matrices and morph weights as they
are at the call. It is redone only when a bone, a morph weight or the bind
vertices changed, and nothing is kept for a model no ray ever asks about; the
first query reads the influences and morph deltas from the asset once (32 or 64
bytes per skinned vertex, 48 bytes per vertex and target). `Skin` and
`GeometryCachePlayer` do the same from their own CPU data, and so does a
`MorphWeightPlayer` for the weights it drives (its shader's sampling on the CPU,
at the copy's time). An `Animation` with `dualQuaternionSkinning` or
`blendSkinning` is posed by the mode's `blend`, the shader's steps on the CPU. A
`skinning` mode of your own without a `blend` has no CPU pose: those raycasts
throw MargoError `unsupported`, and `await raycaster.intersectModel(model)`
reads the pose back from the GPU.

```ts
import {Engine} from '@margoengine/core';
import {loadGLTF} from '@margoengine/gltf/pbr';
import {Animation} from '@margoengine/animation';
import {Raycaster} from '@margoengine/bvh';
const engine = await Engine.create(document.querySelector('canvas')!);

const hero = await loadGLTF(engine, '/hero.glb');
const animation = Animation.attach(hero);
animation.seek(0.4);
const [hit] = new Raycaster().setFromEngine(engine, 320, 240).intersectObjects(engine, [hero]);
console.log(hit ? hit.distance : 'the ray misses the pose');
```

Run the character demo at `/examples/robot-expressive.html` (also `character-animation.html`). RobotExpressive is by Tomás Laulhé with morphs by Don McCurdy (CC0). It is not a Khronos sample.

The demo leaves facial weights under the sliders' control by removing weight tracks from its clips. Expressions persist while playing, pausing and switching clips. Presets include a neutral reset; playback speed and a reset-view button accompany touch-enabled orbit controls. The studio floor uses the optional shadows and tone-mapping packages.

After building the packages, run `node --test packages/animation/tests/*.test.js` for influence validation, packed formats, lifecycle, and allocation checks. `node scripts/animation-influences-browser-tests.js` checks real WebGPU deformation against an independent CPU reference, four-influence parity, eight active influences with morphs, a 1,001-joint palette, and device restoration. Its Margo-made [rig fixture](tests/fixtures/README.md) (`scripts/make-rig-fixture.js`) has 273 vertices, 8 joints, two clips, and 247 vertices with secondary skin weights (up to eight influences); it is committed in the repository and not bundled with the package.

## Hidden models and shared skeletons

A scale key of 0 on any axis plays like any other (glTF 2.0 section 3.5.3): pop-in animations that grow a node from
zero work as exported, and CPU poses (`skin.pose`, `bakeVAT`) give a flattened vertex a finite normal.


A model whose primitives are all hidden skips its GPU deformation: its clips keep running, its joints keep moving, and its deformed vertices wait at the last pose shown. They catch up in the first frame it shows, before anything draws it. `GPUDynamicBVH` and `readPickingGeometry` on a hidden model read that last pose. A hidden model that `DeformedPoints` draws (`@margoengine/animation/deformed-points`) keeps deforming, because the points read its vertices.

`skeleton` plays a model on the joints of another model of the same file, so the two can never drift apart. It has no clips of its own, and `@margoengine/lod/auto` uses it for the levels of a skinned model:

```ts
import { Animation } from '@margoengine/animation';
import { cloneModel } from '@margoengine/animation/skeleton-utils';
import { loadGLTF } from '@margoengine/gltf/pbr';
import {Engine} from '@margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);

const hero = await loadGLTF(engine, '/hero.glb');
const animation = Animation.attach(hero);
const copy = await cloneModel(hero);
Animation.attach(copy, { skeleton: hero }); // moves with hero, whatever moves hero
animation.play(0);
```

A copy is ready to draw when `cloneModel` resolves: it makes its own nodes, uniforms and bind groups up front (three's clone defers that to the first render) and writes the source's node transforms straight into the transform store, with no arrays per node.

## Skeletons and skins from raw data

`Skeleton` and `Skin` rig a mesh from plain arrays, for editors that author bones and weights themselves (no glTF
document needed). Bones live in the skinned mesh's local space; exactly one bone is the root (`parent: -1`).

```ts
import {createStage} from 'margoengine';
import {boxGeometry} from 'margoengine/geometry';
import {Material, createMesh} from 'margoengine/materials';
import {Skeleton, Skin} from 'margoengine/animation';
const stage = await createStage('#viewport', {backend: 'webgpu'});
const skeleton = new Skeleton([
  {name: 'upper', parent: -1},
  {name: 'forearm', parent: 0, translation: [0, 1, 0]},
]); // inverse bind matrices come from this base pose unless passed as a second argument
const geometry = boxGeometry(1, 2, 1);
const mesh = createMesh(stage.engine, geometry, new Material({color: '#c08060'}));
// Four bone indices and four weights per vertex; weights normalise to sum 1, a zero sum follows the root bone.
const count = geometry.positions.length / 3, joints = new Uint16Array(count * 4), weights = new Float32Array(count * 4);
for (let v = 0; v < count; v++) {
  joints[v * 4] = geometry.positions[v * 3 + 1] > 0 ? 1 : 0; // the top half follows the forearm
  weights[v * 4] = 1;
}
const skin = Skin.attach(mesh, skeleton, joints, weights); // or new Skin(...) for CPU-only skinning
skeleton.setPose(1, {rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2]}); // posing; the GPU follows next frame
skeleton.restorePose(1); // Restore Pose; restorePose(1, true) also resets nested bones; restorePose() resets all
skeleton.setBindPose(); // the current pose becomes the base pose, inverse binds recomputed
skin.setInfluences(0, [1, 0, 0, 0], [1, 0, 0, 0]); // weight painting: vertex 0 now follows the forearm
const world = skeleton.worldMatrix(1, mesh.primitives[0].node.matrix); // for drawing and picking bones
const posed = skin.pose(geometry.positions, geometry.normals); // CPU skinning: picking, Export Static Pose (OBJ/DAE)
skin.dispose();
```

`Skin.attach` reuses the four-influence compute shader above and swaps the mesh's draw buffer (`primitive.deformed`), so
textures, nearest sampling, vertex colours, shadows and GPU picking follow the pose; the mesh needs one shared vertex
array (any `createMesh` mesh). An unchanged pose dispatches nothing. A pose change uploads 64 bytes per bone;
`setInfluences` costs O(changed vertices) on the CPU, then the next frame uploads 32 bytes per vertex spanning the
changed ones.
Validation rejects bad indices and counts, repeated names, parent cycles and anything but one root (`RangeError` /
`TypeError`). Material meshes do not render through `model.createRenderer(otherDevice)`, so neither does a skin.

## Keyframe clips from raw keys

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {
  Animation,
  Skeleton,
  applyKeyframeClip,
  bakeKeyframeClip,
  compileRigidClip,
  createKeyframeClip,
  sampleKeyframes,
  segmentTime,
} from 'margoengine/animation';
const stage = await createStage('#viewport', {backend: 'webgpu'});
const model = await loadGLTF(stage.engine, '/face.glb');
const skeleton = new Skeleton([{name: 'forearm', parent: -1}]);
const exportNodes = new Map([['forearm', 0], ['door', 1]]); // track target -> exporter node index
const elapsed = 1.25; // seconds since the segment started
const wave = createKeyframeClip({name: 'Wave', tracks: [
  {target: 'forearm', path: 'rotation', keys: [
    {time: 0, value: [0, 0, 0, 1], interpolation: 'easeInOut'}, // shapes the time until the next key
    {time: 0.5, value: [0, 0, 0.38268, 0.92388], interpolation: 'discrete'},
    {time: 1, value: [0, 0, 0, 1]},
  ]},
  {target: 'door', path: 'translation', keys: [{time: 0, value: [0, 0, 0]}, {time: 1, value: [2, 0, 0]}]},
]});
const t = segmentTime(elapsed, wave.duration, {loop: true, timeScale: -1}); // a reversed, looping segment
applyKeyframeClip(wave, skeleton, t); // poses bones named by track targets
const door = sampleKeyframes(wave.tracks[1], t); // any other target: sample it yourself
const baked = bakeKeyframeClip(wave, 30, (target) => exportNodes.get(target)); // exporters AnimationData
```

Tracks target a bone (by name) or the caller's node by a stable string id, for translation, rotation, scale and morph
`weights` (one number per morph target in every key, blended per component and never normalised). Each
key carries its own interpolation for the time until the next key: `discrete` (hold, then jump at the next key),
`linear`, `easeIn`, `easeOut` or `easeInOut` (cubic); rotations slerp along the shortest path by the eased factor.
Sampling is a pure function of time, so editing, scrubbing, playback and offline rendering agree at any frame rate.
`bakeKeyframeClip` writes glTF samplers: a track of only discrete keys becomes STEP and one of only linear keys becomes
LINEAR, both at their keys and exact everywhere; other tracks are LINEAR at the keys plus every `1 / fps` second inside
eased segments, exact at those times. Pass the result to `@margoengine/exporters` as an `ExportScene` animation; tracks
whose target `resolve` maps to undefined are left out.

A track's `blend` picks the arithmetic between keys a and b at eased factor f. The default, `'delta'`, is
`a + (b - a) * f`. `'weighted'` is for saved data that needs a finite, exactly held result: a sample at a key, before
the first, after the last or inside a discrete segment copies the key's value before any arithmetic, and translation
and scale between keys are `(1 - f) * a + f * b`, finite for all finite keys (keys of ±1e308 included, where
`'delta'`'s b - a overflows to NaN). Rotations slerp the same way in both. `'weighted'` reproduces Margo Voxel Studio's
saved vector-track evaluation bit for bit (`tests/keyframes-blend.test.js`).

Code clips also drive glTF PBR models: pass the model's `Animation` instead of a skeleton. Tracks then name model nodes
(the first node with that name); transform tracks set the node's local transform and `weights` tracks set every morph
weight through `animation.setMorph`, so expressions authored in code play on loaded characters. Pause the model's own
clip (`animation.playing = false`) while a code clip drives it. A `weights` track whose width differs from the node's
morph target count throws `RangeError`; a `Skeleton` skips `weights` tracks. `bakeKeyframeClip` writes `weights`
tracks as glTF `weights` channels, which gltf/pbr and `Animation` play back (`tests/keyframes-weights.test.js` checks
the round trip through `exportGLB`).

```ts
const blink = createKeyframeClip({name: 'Blink', tracks: [
  {target: 'Face', path: 'weights', keys: [{time: 0, value: [0, 0]}, {time: 0.1, value: [1, 0]}, {time: 0.2, value: [0, 0]}]},
]});
const animation = Animation.attach(model);
animation.playing = false;
applyKeyframeClip(blink, animation, t); // node 'Face' has two morph targets
```

`skin.pose()` runs the GPU pass's maths on the CPU (linear blend of the four bone matrices; normals by the cofactor
matrix, flipped under mirroring scales) and returns Float32 positions and normals in the mesh's space.
`tests/raw-rig-roundtrip.test.js` writes a raw rig and clip with `@margoengine/exporters` `exportGLB` (bones as export
nodes under the mesh node, `skeleton.inverseBindMatrices`, `bakeKeyframeClip`), reads it back through gltf/pbr and
`Animation`, and matches `skin.pose()` within 1e-4 at frame and key times.
`node scripts/animation-skin-browser-tests.js` (real WebGPU, after building the packages) reads back the deformed
buffer of a skinned `createMesh` strip and matches `skin.pose()` positions and normals within 1e-5 after posing, a
ranged `setInfluences` and a device restore, with no validation errors.

## Rigid rigs: whole meshes bound to bones

`compileRigidClip(bones, bindings, keys, {name, duration})` turns keys of meshes rigidly bound to bones into stepped
bone translation and rotation tracks. A key moves its bone by the mesh's offset from its rest pose and rotates it by
the key rotation times the inverse rest rotation; each bone follows the first bound mesh (in binding order) keyed so
far, and holds the last pose until `duration`. Times are seconds; rotations are `[x, y, z, w]`.

```ts
const clip = compileRigidClip(
  [{id: 'arm', translation: [0.5, 1.5, 0]}],
  [{object: 'sword', bone: 'arm', position: [1, 1, 0], rotation: [0, 0, 0, 1]}],
  [{object: 'sword', time: 0.5, position: [1, 2, 0], rotation: [0, 0, 0, 1]}],
  {duration: 2},
);
applyKeyframeClip(clip, skeleton, t);
```

## Property tracks: any number, vector or colour

```ts
import {applyKeyframeClip, bakeKeyframeTrack, createKeyframeClip, sampleKeyframes} from 'margoengine/animation';
const lamp = {intensity: 0, material: {roughness: 1, color: new Float32Array([1, 1, 1, 1])}};
let fov = 60;
const pulse = createKeyframeClip({name: 'Pulse', tracks: [
  {target: lamp, property: 'intensity', keys: [{time: 0, value: [0], interpolation: 'easeOut'}, {time: 1, value: [5]}]},
  {target: lamp, property: 'material.roughness', keys: [{time: 0, value: [1], interpolation: 'discrete'}, {time: 0.5, value: [0.2]}]},
  {target: lamp, property: 'material.color', type: 'color', keys: [{time: 0, value: [1, 0, 0]}, {time: 1, value: [0, 0, 1]}]},
  {target: lamp, name: 'fov', get: () => fov, set: (value) => { fov = value[0]; }, keys: [
    {time: 0, value: [40], interpolation: 'cubicSpline', outTangent: [30]},
    {time: 1, value: [60], inTangent: [0]},
  ]},
]});
applyKeyframeClip(pulse, 0.5); // writes all four properties
const color = sampleKeyframes(pulse.properties![2], 0.25); // [0.75, 0, 0.25]
const baked = bakeKeyframeTrack(pulse.properties![0], 30); // a glTF sampler for one property track
```

A track whose `target` is an object drives a property of it instead of a bone or node: name it with a dot path
(`'material.roughness'`, `'intensity'`, `'position'`, `'lights.0.color'`) or pass `set` (and `get`, for
`track.read()`) accessors. Keys hold 1 to 4 numbers; `type` says what they are: `'number'`, `'vector'`, `'color'`
(linear RGB or RGBA, blended per channel in linear space) or `'quaternion'` (normalised, slerped along the shortest
path). They take the same interpolations (`'cubicSpline'` is a glTF CUBICSPLINE segment through the key's
`outTangent` and the next key's `inTangent`, in units per second) and the same `blend` modes as transform tracks.
`createKeyframeClip` resolves each path once into a setter, so playback does no lookups and allocates nothing: a
number property is assigned, a boolean gets `value >= 0.5`, an array or typed array (a materials `Material`'s live
`color`, a clustered light's `color`) is written in place, a getter that returns a fresh array is assigned through its
setter, and an `{x, y, z}` object such as a mesh's `position` is set through its `set(x, y, z)`. A path that does not
resolve throws `RangeError` naming the segment; one that ends on a value it cannot write throws `TypeError`. Engine
objects work the same way: `{target: mesh, property: 'visible'}`, `{target: material, property: 'roughness'}`,
`{target: stage.engine.camera, property: 'fov'}`. Replacing an object along a path later leaves the track driving the
old one: create the clip again. Property tracks land in `clip.properties`; `applyKeyframeClip(clip, time)` writes
them, and `applyKeyframeClip(clip, skeleton, time)` writes them and poses the skeleton. `bakeKeyframeClip` leaves them
out (glTF nodes have no such paths); `AnimationGroup` and `retarget` ignore them.

## KHR_animation_pointer playback

Transmission can start at `0` (or its omitted default) and animate to a positive
factor. Seeking back to `0` restores the opaque path. Volume attenuation and native
capture follow the transition; the source document stays unchanged. The
[self-contained triangle example](../gltf/README.md#animate-an-opaque-material-into-glass)
builds this channel without a downloaded model.

Volume pointer writes update attenuation and optical depth together. Optical depth
is retained before transmittance underflows, so a thick volume scaled down in the
scene keeps its absorption. Backward seeks recompute those values from the source
volume and the sampled keys.

```ts
import {createStage} from 'margoengine';
import {loadGLTF, viewGLTFCamera} from 'margoengine/gltf/pbr';
import {Animation} from 'margoengine/animation';
import {pointerChannels} from 'margoengine/animation/pointer';
const stage = await createStage('#viewport', {backend: 'webgpu'});
const model = await loadGLTF(stage.engine, '/pointer-show.glb');
const animation = Animation.attach(model, {pointers: pointerChannels});
for (const warning of animation.warnings) console.warn(warning); // pointers this player skips
animation.playing = false;
animation.seek(1.5);
viewGLTFCamera(model, 0); // cameras and lights are data: hand them on after each update
```

Pointer playback is opt-in, like gltf/pbr's optional decoders: import `pointerChannels` from
`@margoengine/animation/pointer` and pass it as the `pointers` option, so apps whose files have no pointer channels do
not ship it. Without it, `Animation` skips every pointer channel (still counting it in the clip's duration) and lists
it in `animation.warnings` with the fix. With it, `Animation` plays a clip's `KHR_animation_pointer` channels with its
ordinary ones, at the same time, speed and loop, with glTF's STEP, LINEAR and CUBICSPLINE sampling. It drives:

- nodes: `/nodes/i/translation`, `rotation` (slerp), `scale`, `weights`, `/meshes/i/weights` (every node using the mesh,
  unless the node's own weights are animated) and `/nodes/i/extensions/KHR_node_visibility/visible` (STEP, unsigned
  byte);
- materials (every primitive material of the glTF material): `pbrMetallicRoughness/baseColorFactor`, `metallicFactor`,
  `roughnessFactor`, `emissiveFactor`, `alphaCutoff`, `normalTexture/scale`, `occlusionTexture/strength`,
  `KHR_materials_emissive_strength`, `KHR_materials_dispersion`, and with the physical renderer the clearcoat,
  transmission, specular, sheen, IOR and volume factors (the transmission tint and volume follow);
- `KHR_texture_transform` `offset`, `scale` and `rotation` on the base, metallic-roughness, normal, occlusion,
  emissive, clearcoat, transmission, sheen and specular textures (the map and its uniform rows);
- `KHR_lights_punctual`: `color`, `intensity`, `range`, `spot/innerConeAngle`, `spot/outerConeAngle` on `model.lights`,
  so `model.clusteredLights()` and `applyGLTFLights` pick them up;
- cameras: `perspective/yfov`, `aspectRatio`, `znear`, `zfar` and `orthographic/xmag`, `ymag`, `znear`, `zfar` on
  `model.cameras`, for `viewGLTFCamera`.

Values are written to copies the model owns, never to `model.asset.doc`, and bound on the clip's first playback.
Pointers that break the glTF rules throw: malformed or out-of-range indices, properties animations may not change
(`/materials/0/name`), a repeated pointer, a node property animated both by pointer and by an ordinary channel,
accessors of the wrong type or count, booleans that are not STEP unsigned bytes, and an IOR sampler with a key below 1
(`KHR_materials_ior` keeps 0 as a mode set in the file, never an animated value). Valid pointers this player cannot
drive are skipped and listed in `animation.warnings`: other extensions (iridescence, anisotropy and diffuse
transmission factors, unknown extensions), `extras`, `texCoord`, textures of extended materials, properties the file
leaves undefined (a camera without `zfar`, a light without `range`), factors gltf/pbr did not load (physical factors
without the materials decoder, transmission on a material loaded without it), the IOR of a material whose file sets it to
0 (the extension ignores updates of that mode) and targets no scene node or primitive uses. A cubic IOR spline that dips
below 1 between its keys writes 1.

## Behaviour graphs (`@margoengine/animation/interactivity`)

A glTF file can carry its own behaviour: on a click, play this clip, turn that material green. `GLTFInteractivity` runs the `KHR_interactivity` graph of a loaded model on the engine's frame loop, so the file behaves with no code of the app's. The graph itself lives in [`@margoengine/gltf/interactivity`](../gltf/README.md#behaviour-graphs-in-gltf-interactivity); this entry reaches the engine, and sits in this package because it plays clips and writes the same live properties as `KHR_animation_pointer`.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {GLTFInteractivity} from 'margoengine/animation/interactivity';

const stage = await createStage('#viewport', {backend: 'webgpu'});
const model = await loadGLTF(stage.engine, '/product.glb');
const behaviour = GLTFInteractivity.attach(model);
if (behaviour.rejected) console.warn(behaviour.rejected);
behaviour.graph?.on('checkout', ({variant}) => console.log(variant));
```

| Option | Default | Meaning |
| --- | --- | --- |
| `pointer` | `true` | Turns pointer input on the canvas into select and hover events. Attaches `Picking` of `@margoengine/selection`, an optional peer loaded on first use, unless the engine has a picker. |
| `physics` | none | The `GLTFPhysics` of `@margoengine/gltf/physics`, for `rigid_body/*` operations and trigger events. |
| `shareCamera` | `true` | Reports the viewer's camera to the graph. `false` makes `activeCamera` read as NaN, for a file you do not trust with where the viewer looks. |
| `log` | none | Receives `debug/log` text. |
| `maxActivations` | 1,000,000 | Node activations one step may run before the graph halts. |
| `maxEventsPerTick` | 10,000 | Custom events one tick delivers. |

A file's clips start only when its graph says so, so do not also play them with `Animation`. A press that moves over 4 CSS pixels is a drag and selects nothing. A click passes through unselectable nodes to what is behind them, and the graph receives the point it hit. `behaviour.notes` lists properties the graph wrote that it can read back but that change nothing on screen. `dispose()` stops the input.

## Groups: one clip for many models

`AnimationGroup` is one clip and one clock for a crowd. Members are glTF PBR models'
`Animation`s playing a glTF clip they all have (by name or index), or, for a code-authored `KeyframeClip`, `Skeleton`s
and `Animation`s whose bones or nodes the tracks name. Each member can run ahead or behind by an offset in seconds.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Animation, AnimationGroup} from 'margoengine/animation';
const stage = await createStage('#viewport', {backend: 'webgpu'});
const walkers = await Promise.all([0, 1, 2].map(() => loadGLTF(stage.engine, '/RobotExpressive.glb')));
const crowd = new AnimationGroup('Walking', {speed: 1});
const animations = walkers.map((model) => Animation.attach(model));
for (const [i, animation] of animations.entries()) crowd.add(animation, i * 0.37); // offset per walker
const walkerAnimation = animations[0];
stage.engine.use(crowd); // advances in onPreUpdate; or call crowd.update(delta) yourself
crowd.seek(2); crowd.playing = false; crowd.setOffset(walkerAnimation, 0.5); crowd.remove(walkerAnimation);
```

Adding an `Animation` pauses its own playback; the group seeks it each frame through its usual sampling path. A glTF
clip loops as each member's own `loop` option says (a negative member time wraps back from the end); code clips take
the group's `loop` option (default true; false holds the first and last frames). Code-clip tracks are bound to bones,
nodes and morph weights once, in `add`, and group playback creates no typed arrays per frame
(`tests/group.test.js` traps the constructors over 120 frames). Each member still deforms on the GPU through its own
`Animation`; the group adds no GPU work.

## Sampling (`@margoengine/animation/sampling`)

`sampleTrack` and `sampleTrackInto` (also on the root) without the deformation pipeline or
gltf/pbr, for code that samples tracks itself (`@margoengine/animator` does).

```ts
import {sampleTrack} from 'margoengine/animation/sampling';

const times = new Float32Array([0, 1]);
const values = new Float32Array([0, 0, 0, 10, 0, 0]); // x, y, z per key
const position = sampleTrack(times, values, 3, 0.5, 'LINEAR'); // Float32Array [5, 0, 0]
```

### Clip markers

`ClipMarkers` reports the named moments a play position passes: footsteps, hits, sound cues. A marker counts as passed
once the position is at or beyond it, so moving forward from a to b reports markers in (a, b], moving back reports (b, a],
and a loop repeats them every lap (a step longer than the clip reports every lap). `seek` is silent unless you pass
`fire`. `createKeyframeClip` takes `markers` and sorts them onto `clip.markers`.

```ts
import {ClipMarkers} from 'margoengine/animation/sampling';
import {createKeyframeClip} from 'margoengine/animation';

const clip = createKeyframeClip({
  tracks: [{target: 'hips', path: 'translation', keys: [{time: 0, value: [0, 0, 0]}, {time: 1, value: [0, 0, 2]}]}],
  markers: [{time: 0.25, name: 'footstep'}, {time: 0.75, name: 'footstep'}],
});
const player = new ClipMarkers(clip.markers ?? [], clip.duration); // loops by default
player.advance(0.5).map((m) => m.time); // [0.25]
player.advance(0.5).map((m) => m.time); // [0.75]
player.advance(-0.5).map((m) => m.time); // [0.75] (leaving 0.75 backward)
```

### Clip compression

`compressTrack` removes keys a track does not need and `quantizeTrack` stores what is left as 16-bit integers. Both keep
the sampling call the same (`dequantizeTrack` gives the Float32 track back), and both report the error you can check:
after `compressTrack(track, tolerance)` every original key time samples within `tolerance` per component
(`result.error` is the measured maximum); quantisation adds at most half a `step` (range / 131070) per component.
`LINEAR` and `STEP` tracks only; rotation tracks take `quaternion: true`. On six KayKit Rig_Medium clips (rotations and
translations, 0.0005 tolerance) the keys went from 4,589 to 3,441 and the bytes from 88,440 to 50,832; a 2 second, 60 fps
walk bob at 1 cm keeps 33 of 121 keys and shrinks from 1,936 to 354 bytes (`tests/clip-tools.test.js`).

```ts
import {compressTrack, dequantizeTrack, quantizeTrack, sampleTrack} from 'margoengine/animation/sampling';

const times = Float32Array.from({length: 61}, (_, i) => i / 30);
const values = Float32Array.from(times, (t) => Math.sin(t * 3));
const track = {times, values, width: 1, interpolation: 'LINEAR' as const};

const small = compressTrack(track, 0.001); // fewer keys, small.error <= 0.001
const packed = quantizeTrack(small); // packed.data is a Uint16Array
const back = dequantizeTrack(packed);
const x = sampleTrack(back.times, back.values, 1, 0.5, 'LINEAR'); // within 0.001 plus half a step of sin(1.5)
```

## GPU morph weights (`@margoengine/animation/morph-gpu`)

The deformation pass always blends morph targets on the GPU. `MorphWeightPlayer` moves the rest of the work there too:
a clip's weight tracks upload once, and one compute dispatch per deformation buffer page samples every copy's weights
each frame, so the CPU writes 16 bytes a frame however many faces play.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Animation} from 'margoengine/animation';
import {MorphWeightPlayer} from 'margoengine/animation/morph-gpu';
import {cloneModel} from 'margoengine/animation/skeleton-utils';
const stage = await createStage('#viewport', {backend: 'webgpu', capacity: 16384});
// Copy this repository's CC0 RobotExpressive asset to the same public URL in your app.
const source = await loadGLTF(stage.engine, '/examples/assets/robot-expressive.glb');
const models = [source, ...(await Promise.all(Array.from({length: 99}, () => cloneModel(source))))];
const talk = MorphWeightPlayer.attach(stage.engine, 'Dance'); // this asset's clip includes weight tracks
for (const [i, model] of models.entries()) {
  const animation = Animation.attach(model);
  animation.playing = false; // or keep it playing a body clip: only weights are driven here
  talk.add(animation, {offset: i * 0.13, speed: 1}); // defaults 0 and 1; add again to change them
}
talk.speed = 0.5; // every copy; talk.time, talk.playing and talk.remove(animation) work as you would expect
// A synchronous raycast hits each face at the weights the player draws. talk.weightsInto(animation, primitive, out)
// gives them; remove(animation) and dispose() leave the weights last drawn in primitive.weights.
talk.dispose();
```

A copy samples `time * speed + offset`, with `sampleTrack`'s arithmetic for STEP, LINEAR and CUBICSPLINE. Copies must
share one asset (`cloneModel`), because they share the tracks; a disposed copy leaves by itself. Weights the player
drives are overwritten every frame, so `setMorph` has no effect on them, and `primitive.weights` on the CPU does not
follow them. `scripts/animation-morph-gpu-tests.js` reads the weights back on real WebGPU and matches `sampleTrack`
within 1e-5 on 70 copies, looping and held.

## Large faces: sparse morph targets

Morph deltas stay sparse from the file to the GPU. Each deformed primitive keeps a table by vertex (compressed sparse
row): one row pointer per vertex, then only the (vertex, target) pairs a target moves, in target order, each 32 bytes
(48 with tangent targets). The deformation pass walks a vertex's own entries, so a Character Creator head with 395
expression targets costs what its targets move, not vertices times targets. The sum is the dense one term for term (a
target that does not move a vertex adds zero), so the output is the same bits: `scripts/animation-batched-deformation-tests.js`
checks it against the dense per-primitive shader on real WebGPU, and the synchronous CPU pose reads the same table.

| Measured on the CC old man (230,909 welded body vertices, 395 targets; 24 morphed primitives) | GPU morph data |
| --- | --- |
| Dense, 48 bytes per vertex and target (before) | 6,574 MiB, refused at setup |
| Sparse table (now) | 226 MiB; the largest primitive's table 115 MiB, under the default 128 MiB storage binding |

Nothing to set. The deltas are read with `asset.sparseAccessor` (`@margoengine/gltf`) and nothing dense is kept on the
CPU. A primitive whose own table passes the device's storage-binding limit is refused with "Animation buffer exceeds
device limit"; load it with a smaller `maxPartVertices` so it splits into parts, each with its own table.

```ts
import {Engine} from 'margoengine/core';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Animation} from 'margoengine/animation';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
const head = await loadGLTF(engine, '/models/head.glb', {maxPartVertices: 65536}); // parts only if a table is too big
const animation = Animation.attach(head);
const face = head.primitives.find((p) => p.targetNames.includes('Eye_Blink_L'))!;
animation.setMorph(face.nodeIndex, face.targetNames.indexOf('Eye_Blink_L'), 1);
engine.start();
```

## Animation LOD (`@margoengine/animation/lod`)

`AnimationLOD` updates each character as often as its distance and visibility call for, so a big crowd spends its CPU
on the characters people can see. Time keeps running for every copy, so one that is updated again lands exactly where
it would have been.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Animation} from 'margoengine/animation';
import {AnimationLOD} from 'margoengine/animation/lod';
import {cloneModel} from 'margoengine/animation/skeleton-utils';
const stage = await createStage('#viewport', {backend: 'webgpu'});
const source = await loadGLTF(stage.engine, '/RobotExpressive.glb');
const models = [source, ...(await Promise.all(Array.from({length: 199}, () => cloneModel(source))))];
const lod = AnimationLOD.attach(stage.engine, {
  tiers: [
    {distance: 0, interval: 1}, // the default tiers are these three
    {distance: 15, interval: 2}, // every second frame from 15 units
    {distance: 40, interval: 4, depth: 4}, // every fourth frame, and nodes below level 4 hold
  ],
  hidden: {distance: 0, interval: 16, depth: 1}, // off screen, at any distance
});
const walkers = models.map((model, i) => {
  model.root.setPosition([(i % 20) * 3, 0, -Math.floor(i / 20) * 6]);
  return Animation.attach(model).play('Walking');
});
for (const walker of walkers) lod.add(walker, {radius: 1.5}); // the sphere tested against the view; default 2
stage.onTick(() => console.log(lod.stats)); // {updated, skipped, hidden} of the last frame
lod.remove(walkers[0]); // hands a copy back, fully posed, playing as it was
```

`add` takes over a copy's playback; its clip, `speed` and `loop` still come from its `Animation`. A copy takes the last
tier whose `distance` it has reached, and copies on one interval take turns, so no frame carries them all. `depth`
counts node levels from the scene roots, so what level 4 means depends on the rig: pick it per character. Weight tracks
always play. Distance and visibility use the root's position from the previous frame.

## Clip editing (`@margoengine/animation/clip-utils`)

`subclip` cuts a time range into a new clip, and `makeAdditive` turns a clip into differences from a reference pose.

```ts
import {Skeleton, applyKeyframeClip, createKeyframeClip} from 'margoengine/animation';
import {applyAdditiveClip, makeAdditive, subclip, subclipFrames} from 'margoengine/animation/clip-utils';
const skeleton = new Skeleton([{name: 'hips', parent: -1}, {name: 'head', parent: 0, translation: [0, 1, 0]}]);
const walk = createKeyframeClip({
  name: 'Walk',
  tracks: [{target: 'hips', path: 'translation', keys: [
    {time: 0, value: [0, 0, 0]}, {time: 1, value: [0, 0.1, 1]}, {time: 2, value: [0, 0, 2]},
  ]}],
  markers: [{time: 0.75, name: 'footstep'}],
});
const nod = createKeyframeClip({
  name: 'Nod',
  tracks: [{target: 'head', path: 'rotation', keys: [
    {time: 0, value: [0, 0, 0, 1]}, {time: 0.5, value: [0.2588, 0, 0, 0.9659]}, {time: 1, value: [0, 0, 0, 1]},
  ]}],
});
const stride = subclip(walk, 0.5, 1.5, {name: 'Stride'}); // seconds; starts at 0, markers come along
const opening = subclipFrames(walk, 0, 15); // frames, both included, at 30 per second unless you pass a rate
const additive = makeAdditive(nod); // against the first frame; or {clip: idle, time: 0.5}
const t = 0.25;
applyKeyframeClip(stride, skeleton, t); // pose the base first, every frame
applyAdditiveClip(additive, skeleton, t, 0.5); // then add half of the nod
```

A cut plays exactly as the source did: both ends are sampled, keys inside keep their interpolation, and only an eased or
cubic segment the cut passes through becomes short straight keys, 60 per second unless you pass `fps`. Property tracks
stay bound to their targets, and `blend` carries over. `makeAdditive` uses the sums `@margoengine/animator` additive
layers use: translation and weights subtract, scale divides (a zero reference axis gives 1) and rotation is
`inverse(reference) * rotation`. Every key keeps its time and interpolation, so the result is exact between keys too.
`applyAdditiveClip` adds to whatever pose the skeleton holds, so applying it twice adds twice.

## Dual quaternion skinning (`@margoengine/animation/dqs`)

Blended matrices pinch a joint that twists: a forearm turned 170 degrees shrinks to under a tenth of its radius halfway
along. Pass `dualQuaternionSkinning` and the bones blend as rigid motions, so the arm keeps its volume. It is a per
`Animation` choice, made when you create it. The cost is one matrix split per bone per frame on the CPU, and more
arithmetic per vertex on the GPU.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Animation} from 'margoengine/animation';
import {dualQuaternionSkinning} from 'margoengine/animation/dqs';
const stage = await createStage('#viewport', {backend:'webgpu',capacity:2048});
const model = await loadGLTF(stage.engine, '/RobotExpressive.glb');
const animation = Animation.attach(model, {skinning: dualQuaternionSkinning});
animation.play('Walking');
```

Scaled, stretched, sheared and mirrored bones keep working: each bone's matrix splits exactly into a rotation, a
translation and a symmetric stretch, the stretch blends linearly and applies first, then the blended rigid motion. A
vertex held by one bone lands where the matrix puts it. A bone scaled to nothing still encodes, so hiding a part that
way works. Between two bones of different scale the result differs from a linear blend, because the stretch applies
about the mesh origin rather than each joint. Four and eight influences, morph targets under the skin, clones and
models of both kinds in one scene all work; each kind is its own dispatch.

`encodeDualQuaternions(palette, out?)` turns 16-float bone matrices into 16-float slots (rotation, dual part, stretch),
and `skinDualQuaternion(slots, joints, weights, position, normal?)` is the shader's CPU twin, for tests and CPU picking.
`blendSkinning` is the same dual quaternion skin with a share per vertex: each vertex mixes the linear skin of its bones
with the dual quaternion skin by a number in [0, 1], which is what an FBX `Blend` skin means. The shares come from the
node's glTF `extras.fbxSkinning.blendWeights` (one per vertex of its primitive, written by `@margoengine/fbx/deformers`);
a node without them is all dual quaternion, and a list of the wrong length or a share outside [0, 1] throws. Position,
normal and tangent blend between the two skins. `skinDualQuaternion(slots, joints, weights, position, normal, share)` takes
the share as its sixth argument, and matches the GPU to 7e-6 on a twisted tube (`npm run test:gpu:dqs`).

Synchronous raycasts (`@margoengine/bvh`) hit a model under either mode where the GPU draws it: each `SkinningMode` may
give `blend(palette, joints, weights, position, normal, share)`, its blend on the CPU, and both modes here do (it is
`skinDualQuaternion`). `Animation`'s CPU pose runs it after the morph targets, with the palette `encode` wrote and each
vertex's share; on a real GPU it matches the read-back pose to 1e-6. A mode without `blend` refuses those raycasts.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Animation} from 'margoengine/animation';
import {blendSkinning} from 'margoengine/animation/dqs';
const stage = await createStage('#viewport', {backend:'webgpu',capacity:2048});
const model = await loadGLTF(stage.engine, '/RobotExpressive.glb'); // an FBX Blend skin: loadFBX with the deformers extension
const animation = Animation.attach(model, {skinning: blendSkinning});
animation.play('Walking');
```

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Animation} from 'margoengine/animation';
import {dualQuaternionSkinning} from 'margoengine/animation/dqs';
import {Raycaster} from 'margoengine/bvh';
const stage = await createStage('#viewport', {backend:'webgpu',capacity:2048});
const model = await loadGLTF(stage.engine, '/RobotExpressive.glb');
Animation.attach(model, {skinning: dualQuaternionSkinning}).play('Walking');
// Hit at the dual quaternion pose drawn this frame, with no GPU readback.
const [hit] = new Raycaster([0, 1, 5], [0, 0, -1]).intersectObjects(stage.engine, [model]);
```

Only `Animation` has the option: `Skin` on raw data, `bakeVAT` and the bone-texture crowd stay linear.

## Skinning about centres of rotation (`@margoengine/animation/cor`)

Dual quaternions keep a twisted limb's volume but turn every blended vertex about its bones' joint, so cloth weighed
between a still bone and a turning one swings out: a coat's side panel balloons when the arm goes up, a coat skirt
over bent hips turns into a sack. `centerOfRotationSkinning` (Le and Hodgins 2016) turns each vertex by the blended
rotation about its own centre of rotation, and moves that centre as a linear blend would. The centre is the middle of
the surface whose weights are like the vertex's, so the panel turns about itself: no linear collapse, no dual
quaternion bulge, and a twist keeps its volume. `@margoengine/humans` `addPerson` uses it by default.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Animation} from 'margoengine/animation';
import {centerOfRotationSkinning} from 'margoengine/animation/cor';
const stage = await createStage('#viewport', {backend:'webgpu',capacity:2048});
const model = await loadGLTF(stage.engine, '/RobotExpressive.glb');
Animation.attach(model, {skinning: centerOfRotationSkinning}).play('Walking');
```

The centres are computed once per skinned mesh, from all of its primitives in the bind pose, and shared by every copy
and clone of the model: about 0.3 s for a 75,525 vertex coat and 2.4 s for a 154,923 vertex Character Creator body
in Node on the workstation. They ride with each vertex's joints and weights (four more numbers per vertex), and the
bones use the dual quaternion slots, so scaled and mirrored bones work as there. `rotationCentres(parts, options?)`
returns the centres (four numbers per vertex: the centre then 1, or the vertex itself then 0 on a single bone) and
`skinCenterOfRotation(slots, joints, weights, position, normal?, centre?)` is the shader's CPU twin; Animation's CPU
pose uses it, so a synchronous raycast hits the drawn pose (within 5.4e-7 of the GPU on WebGPU and 4.8e-7 on the
WebGL2 layer, `npm run test:gpu:cor`). A skinning mode of your own gets the same per-vertex channel with
`vertexData(parts)`.

## Bone-texture crowds (`@margoengine/animation/instanced-skin`)

A vertex animation texture stores finished vertices, so a crowd member can only play one clip. `bakeBones` stores bone
matrices instead, one row per clip frame, and `SkinnedCrowd` skins each member in the vertex shader: any number of
characters in one draw, and each can blend two clips, with its own offsets and speeds. The CPU does nothing per member
per frame. The texture is also far smaller: three texels per bone per frame, whatever the vertex count.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Animation} from 'margoengine/animation';
import {SkinnedCrowd, bakeBones} from 'margoengine/animation/instanced-skin';
const stage = await createStage('#viewport', {backend:'webgpu',capacity:2048});
const model = await loadGLTF(stage.engine, '/RobotExpressive.glb');
const bake = bakeBones(new Animation(model), {fps: 30, clips: ['Walking', 'Running']});
model.dispose();

const crowd = SkinnedCrowd.attach(stage.engine, bake);
for (let i = 0; i < 1000; i++)
  crowd.add({
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, (i % 40) * 2, 0, Math.floor(i / 40) * 2, 1],
    clip: 0,
    offset: i * 0.13,
    blendClip: 1,
    blend: (i % 10) / 10, // a jog: part walk, part run
  });
crowd.set(0, {blend: 1});
```

`bakeBones(animation, {fps = 30, clips})` bakes clips by name or index, all primitives merged in the model root's space,
up to eight influences per vertex; an unskinned part becomes a bone of its own. The animation's clip, time and playing
state are restored. A member takes `VATCrowd`'s `matrix`, `clip`, `offset`, `speed` and `uvTransform`, and adds
`blendClip` (default 0), `blendOffset` (default 0), `blendSpeed` (default 1) and `blend` (0 to 1, default 0, all of the
first clip). Clips mix as matrices, and bones blend linearly. Everything else follows `VATCrowd`: one material, opaque,
`shadows.add(crowd)` and `lighting.add(crowd)`, no CPU culling. One vertex entry draws colour and shadow, its position `@invariant` (WGSL 12.10) as every Margo shadow caster's is, so another program drawing the same surface writes the same depth bit for bit. `poseBones(bake, member, time, out?)` is the shader's CPU
twin, for bounds and picking. `poseBone(bake, member, bone, time, out?)` is the twin for one bone: its skinning matrix as
the 12 numbers of its 3x4 rows, both clips and the blend applied, for what follows a member (a rider on a horse's back,
a rifle in a hand):

```ts
import {poseBone} from 'margoengine/animation/instanced-skin';
const bake = {bones: 1, rows: 2, width: 2048, texels: new Float32Array(2048 * 4), vertexCount: 0, vertices: new Float32Array(0),
  joints: new Uint32Array(0), weights: new Float32Array(0), indices: new Uint32Array(0), uvs: new Float32Array(0),
  clips: [{name: 'still', start: 0, frames: 1, duration: 1, loop: true}]};
for (const row of [0, 1]) bake.texels.set([1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1, 0], row * 12); // lifted 2 m
const m = poseBone(bake, {clip: 0}, 0, 0.5);
console.log(m[7]); // 2: a point on this bone rides 2 m up
```

Morph targets stay at the weights they had when baked; `MorphedCrowd` (next section) gives each member its own.

## Morph weights per crowd member (`@margoengine/animation/instanced-morph`)

`MorphedCrowd` is a `SkinnedCrowd` whose members each carry their own morph weights, set from JavaScript at any time:
one face smiles while the next one frowns, in the same instanced draw. `bakeMorphBones` bakes like `bakeBones` but
leaves the live targets out of the vertices and stores their position and normal offsets in the bone texture, after the
bone rows; each member's weights ride in its instance row, and the vertex shader adds the weighted offsets before it
skins. The CPU does no per-vertex work.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Animation} from 'margoengine/animation';
import {MorphedCrowd, bakeMorphBones} from 'margoengine/animation/instanced-morph';
const stage = await createStage('#viewport', {backend: 'webgpu', capacity: 2048});
// Copy this repository's CC0 RobotExpressive asset to the same public URL in your app.
const model = await loadGLTF(stage.engine, '/examples/assets/robot-expressive.glb');
const bake = bakeMorphBones(new Animation(model), {fps: 30, clips: ['Walking']});
model.dispose();

const crowd = MorphedCrowd.attach(stage.engine, bake);
const [first, second] = bake.morphs.names; // the live targets, in weight order
for (let i = 0; i < 100; i++)
  crowd.add({
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, (i % 10) * 2, 0, Math.floor(i / 10) * 2, 1],
    offset: i * 0.13,
    morphs: [i % 2], // weights in bake.morphs.names order; a short array sets the first ones
  });
crowd.setMorph(0, first, 0.5); // one weight of one member, by name or index
crowd.set(1, {morphs: {[second]: 1}}); // by name; the weights not named keep their value
console.log(crowd.getMorph(1, second)); // 1
```

`bakeMorphBones(animation, {fps = 30, clips, morphs})` takes `bakeBones`'s options and `morphs`: the targets that stay
live, by name or by index (default: every target of the model). Targets are joined by name across primitives, in
first-seen order, so a face split over three primitives has one weight per expression; an unnamed target is
`'Target <index>'`. A target left out of `morphs` is baked in at the weight it has now, as `bakeBones` bakes it. The
result is a `BoneBake` with `morphs.names` (the live targets), `morphs.weights` (the model's weights when baked: what a
new member starts with), `morphs.vertices` and `morphs.blocks` (where each vertex finds its offsets).

A member takes everything a `SkinnedCrowd` member does, and `morphs`: an array in `bake.morphs.names` order, or an
object of weights by name. Weights may be any finite number (below 0 and above 1 extrapolate, as glTF allows); a weight
of 0 costs no texture reads. `setMorph(index, target, weight)` and `getMorph(index, target)` set and read one weight. A
weight that is not finite, an unknown target or a member that does not exist throws RangeError and changes nothing.
Changed weights upload with the next frame.

A bake holds at most 64 live targets (`MORPH_TARGET_LIMIT`): the weights are part of the instance row, four to a
vector, so a member row is 28 floats plus the target count rounded up to 4. Name the targets you animate in `morphs`
when a model has more. Offsets cost two texels (32 bytes) per vertex of each primitive that has the target, and nothing
for primitives without it. Tangent offsets are not carried (the crowd has no tangents). `morphVertices(bake, weights)`
and `poseMorphedBones(bake, member, time)` are the shader's CPU twins, for bounds and picking. Everything else is
`SkinnedCrowd`'s: two clips and a blend per member, one material, `shadows.add(crowd)`, `lighting.add(crowd)`.

`packages/animation/tests/instanced-morph-browser.mjs` runs the vertex stage's own morph and skin functions from a
compute shader on real WebGPU and on the WebGL2 compatibility layer: 48 members with their own weights, clips and blends
match `poseMorphedBones` within 1e-5 at every vertex, and a member drawn at given weights covers the same pixels as the
model itself at those weights.

## Points on a deforming mesh (`@margoengine/animation/deformed-points`)

`DeformedPoints` draws every vertex of a model as a point where the model's deformer last put it, so a skinned or
morphed triangle mesh shows as a moving cloud of its own vertices. The points are instanced straight from the buffer the
deformation pass wrote: no second skinning pass, no CPU work per vertex, one draw per primitive.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Animation} from 'margoengine/animation';
import {DeformedPoints} from 'margoengine/animation/deformed-points';
const stage = await createStage('#viewport', {backend: 'webgpu', capacity: 2048});
// Copy this repository's CC0 RobotExpressive asset to the same public URL in your app.
const model = await loadGLTF(stage.engine, '/examples/assets/robot-expressive.glb');
Animation.attach(model).play('Dance');

const points = DeformedPoints.attach(model, {size: 3, color: '#ffcc00'});
model.root.visible = false; // the points alone; leave it true to draw them over the mesh
points.set({shape: 'round', sizeUnits: 'world', size: 0.02}); // 2 cm discs that shrink with distance
points.opacity = 0.8; // every option is also a live field
```

| Option | Default | Meaning |
| --- | --- | --- |
| `size` | `4` | Point diameter: CSS pixels, or world units with `sizeUnits: 'world'`. Finite, 0 or more |
| `sizeUnits` | `'pixels'` | `'pixels'` keeps a constant screen size; `'world'` shrinks with distance |
| `color` | white | `'#rrggbb'`, `'#rgb'` or `0xrrggbb` (sRGB), or a linear `[r, g, b]` array. Change it with `set({color})`; `points.color` reads the linear RGB |
| `opacity` | `1` | 0 to 1. Below 1 the points blend over what is already drawn and still write depth |
| `shape` | `'square'` | `'square'`, or `'round'` (a disc cut from the square, no antialiasing of its own) |
| `vertexColors` | `true` | Multiplies `color` by each vertex's colour (glTF `COLOR_0`; white where the mesh has none) |

`points.visible` (default `true`) turns the points off and on, `points.count` is the number of points, and
`points.dispose()` (or `using`) frees them; disposing the model disposes its points. `set(options)` checks every value
and changes nothing when one is out of range (RangeError; TypeError for a `vertexColors` that is not a boolean or a
colour that is not one).

The deformer can be `Animation` (skins and morph targets, any skinning mode), `Skin` on raw data, `MorphWeightPlayer`
or a geometry cache player. A primitive no deformer writes draws its own vertices at its node, so the rigid parts of a
model show too. The points are unlit, depth tested against the scene, and written in the target's own encoding (sRGB on
a display target, linear on an HDR one). They cast no shadows, are not fogged and are not picked. A primitive drawn with
`EXT_mesh_gpu_instancing` shows its points once, at its node. `pointScale(cameraMatrix, size, sizeUnits, width, height)`
is the size maths the shader uses, for tools that need a point's footprint on screen.

`packages/animation/tests/deformed-points-browser.mjs` draws a skinned strip and a morphed triangle, both hidden, as
points on real WebGPU and on the WebGL2 compatibility layer: every vertex's point is on the pixel its pose projects to
at three clip times and three morph weights, covers its 5 x 5 pixels within 10 percent, and nothing else draws.

## Geometry caches (`@margoengine/animation/geometry-cache`)

Cloth, destruction and fluid simulations from a DCC tool end up as baked vertices, frame by frame. `GeometryCachePlayer`
plays such a file while it downloads. It holds a few chunks at a time, so a long cache never has to fit in memory, and each
chunk carries its own triangles, so a fluid can change vertex count as it plays.

```ts
import {createStage} from 'margoengine';
import {GeometryCachePlayer, encodeGeometryCache} from 'margoengine/animation/geometry-cache';
const stage = await createStage('#viewport', {backend:'webgpu',capacity:2048});
// Two frames of one triangle, generated here so no external cache file is needed.
const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1]);
const bytes = encodeGeometryCache(30, [{frameCount: 2, positions, indices: new Uint32Array([0, 1, 2])}]);
const flag = await GeometryCachePlayer.attach(stage.engine, bytes, {ahead: 3});
flag.seek(1 / 60);
flag.speed = 0.5;
```

`attach(engine, source, options)` resolves once the first chunk is in. `source` is a URL, a `ReadableStream` or other async
iterable of bytes, one `Uint8Array`, or `(signal) => bytes`. Options: `loop` (default true), `speed` (default 1), `ahead`
(chunks read past the one playing, default 2), `signal`, `material` (a glTF material, default plain white) and
`maxChunkBytes` (default 1 GiB). The player owns `player.model`: move it through `player.model.root`, and dispose the player.

The clock waits when the stream falls behind, so playback never jumps; `player.stats.stalls` counts the frames it waited.
Between two frames of one mesh the vertices interpolate. A chunk with other triangles or another vertex count swaps the mesh
at its first frame, and the last frame of the chunk before it holds, since there is no mesh to mix towards. A URL, an array
or a function can start over, so played chunks are let go, a seek back reads again and a loop reads the file once a lap, with
the first chunk held so the wrap does not wait; a stream cannot, so it keeps every chunk it read. `player.done` settles when the read ends, which follows the clock by `ahead` chunks, so a paused player may
never get there. A failure rejects it and leaves the last frame up.

`readGeometryCache(bytes, {signal, maxChunkBytes})` is the same reader without a player, an async iterator of chunks, and
`encodeGeometryCache(rate, chunks)` writes a file, so an exporter is a few lines:

```ts
import {encodeGeometryCache, readGeometryCache} from 'margoengine/animation/geometry-cache';

const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1]);
const file = encodeGeometryCache(30, [{frameCount: 2, positions, indices: new Uint32Array([0, 1, 2])}]);
for await (const chunk of readGeometryCache(file)) console.log(chunk.firstFrame, chunk.vertexCount);
```

A cache from a DCC tool is usually a PC2 or MDD file. `parsePointCache` from `@margoengine/animation/point-cache` reads both. They hold vertices and no triangles, so give it the triangles of the mesh it was baked from:

```ts
import {encodeGeometryCache} from 'margoengine/animation/geometry-cache';
import {parsePointCache} from 'margoengine/animation/point-cache';

const bytes = new Uint8Array(await (await fetch('/ball.pc2')).arrayBuffer()); // written by Blender's PC2 add-on
const cache = parsePointCache(bytes, {fps: 24});
// A fan over the points stands in here: use the triangles of the mesh the cache was baked from.
const indices = new Uint32Array(3 * (cache.vertexCount - 2)).map((_, n) => (n % 3 ? Math.floor(n / 3) + (n % 3) : 0));
const file = encodeGeometryCache(cache.rate, [{frameCount: cache.frameCount, positions: cache.positions, indices}]);
```

`fps` (default 24) is for PC2, which does not say; an MDD file's own times win. `zUp: true` turns a Z-up file to Y-up as `(x, z, -y)`; Blender's MDD add-on writes Z-up and its PC2 add-on Y-up by default. `maxFloats` (default 2^28) refuses a larger file. A header that asks for more than the file holds is refused as a cut file or no point cache at all, before the limit: MDD has no magic, so any other file reads as an MDD header. Alembic is not read: it has no published file specification to build from. The result fits the player as it is, so the file above goes straight to `GeometryCachePlayer.attach`.

A meshed fluid, a fracture or any bake that writes one whole mesh a frame is a mesh sequence: the triangles change every
frame. `encodeMeshSequence(rate, frames, {maxChunkFrames})` groups it into chunks for the player, frames with the same
triangles, vertex count, UVs and normals-or-not sharing one (up to `maxChunkFrames`, default the rate rounded, about a
second) and a frame whose topology changes starting the next; a chunk with the triangles or UVs of the one before leaves
them out. `frames` is any iterable or async iterable of `{positions, indices, normals?, uvs?}`, and
`streamMeshSequence` yields the file a chunk at a time (its header then says 0 total frames), so a long bake read file by
file never sits in memory whole. A frame with an index past its vertices, a non-finite position, or normals or UVs of the
wrong size is refused by number. From the command line, `margo-convert sequence <folder>` does the same for a folder of
per-frame OBJ, PLY or STL files (Blender's OBJ export with Animation on, a fluid add-on's mesh export).

```ts
import {GeometryCachePlayer, encodeMeshSequence} from 'margoengine/animation/geometry-cache';
import {createStage} from 'margoengine';

const stage = await createStage('#viewport', {backend: 'webgpu', capacity: 2048});
// A fan whose triangle count grows each frame, as a fluid surface's does.
const fan = (sides: number, z: number) => {
  const positions = new Float32Array((sides + 1) * 3), indices: number[] = [];
  for (let s = 0; s < sides; s++) {
    const a = (s / sides) * Math.PI * 2;
    positions.set([Math.cos(a), Math.sin(a), z], (s + 1) * 3);
    indices.push(0, s + 1, ((s + 1) % sides) + 1);
  }
  return {positions, indices: new Uint32Array(indices)};
};
const file = await encodeMeshSequence(24, [fan(6, 0), fan(6, 0.1), fan(9, 0.2), fan(12, 0.3)]);
const water = await GeometryCachePlayer.attach(stage.engine, file);
```

The format is little endian. A 16 byte header holds the magic `MGCH`, version 1, frames per second (f32) and the total
frames (0 if unknown). Chunks follow, each a 64 byte header and its payload.

| Chunk header offset | Field |
| --- | --- |
| 0 | magic `CHNK` |
| 4 | payload bytes |
| 8 | first frame, which must follow the last chunk's end |
| 12 | frame count |
| 16 | vertex count, 3 to 1,000,000 |
| 20 | index count, 0 to repeat the last chunk's triangles |
| 24 | flags: 1 normals stored, 2 UVs stored |
| 32 | bounds over the chunk: min xyz, max xyz (f32) |

The payload is the indices (u32), then UVs (2 floats a vertex), positions (3 floats a vertex, all frames), then normals
(same shape). A chunk without normals gets smooth ones when it is read; a chunk without UVs repeats the last chunk's if the
vertex count matches, else zero. A damaged or cut off file rejects with a `failed` error, and a bad chunk header is refused
before its payload is held.

## Cloning and retargeting (`@margoengine/animation/skeleton-utils`)

Cloning skinned models and retargeting poses and clips between skeletons, in their own entry:

```ts
import {Animation, Skeleton, createKeyframeClip, applyKeyframeClip} from 'margoengine/animation';
import {Retarget, cloneModel, retargetRig} from 'margoengine/animation/skeleton-utils';
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
const stage = await createStage('#viewport', {backend: 'webgpu'});
// Copy this repository's CC0 RobotExpressive asset to the same public URL in your app.
const robot = await loadGLTF(stage.engine, '/examples/assets/robot-expressive.glb');

const second = await cloneModel(robot); // own nodes and skeleton; shares the parsed asset
Animation.attach(second).play('Dance'); // animates apart from `robot`

// Explicit miniature rigs make the required names and reference poses reproducible.
const source = new Skeleton([
  {name: 'mixamorig:Hips', parent: -1, translation: [0, 1, 0]},
  {name: 'mixamorig:Spine', parent: 0, translation: [0, 0.5, 0]},
]);
const hero = new Skeleton([
  {name: 'Hips', parent: -1, translation: [0, 2, 0]},
  {name: 'Spine', parent: 0, translation: [0, 1, 0]},
]);
const retarget = new Retarget(retargetRig(source), retargetRig(hero), {
  names: {Hips: 'mixamorig:Hips', Spine: 'mixamorig:Spine'},
  hip: 'Hips', // follows the source hips' movement, scaled by the rest hip heights unless hipScale is given
});
source.setPose(0, {translation: [0.3, 1, 0]});
retarget.apply(source, hero); // hero's hips now move 0.6 along x
const sourceClip = createKeyframeClip({name: 'Walk', tracks: [{
  target: 'mixamorig:Hips', path: 'translation', keys: [
    {time: 0, value: [0, 1, 0]}, {time: 1, value: [1, 1, 0]},
  ],
}]});
const walk = retarget.clip(sourceClip, {fps: 30});
applyKeyframeClip(walk, hero, 0.5);
```

`cloneModel(model)` resolves to a new `PBRModel` with its own root and nodes, starting in the source's current local
transforms, visibility and morph weights, and registered with the engine when the source is. It shares the source's
parsed asset (document, buffers, accessors), decoded images and packed vertex arrays. Copies share the GPU textures of
those images, the GPU vertex and index buffers of those arrays and, once animated, the deformation inputs (bind-pose
vertices, morph deltas, skin influences), so a clone uploads no geometry and no texture; what it adds on the GPU is its
own deformed output, weights, bones, uniforms and bind groups. Disposing any model, source included, leaves the others
working: each image, texture and buffer goes with its last holder. Materials are rebuilt from the document, so runtime material edits on the source are not copied.

A copy costs no engine tick, so spawning a crowd does not touch the rest of the scene: it takes the source's baked
static batches instead of baking its own. Its world matrices therefore publish with the next tick. Every frame and
pick runs one first, as do `model.bounds`, `extras()`, `clusteredLights()`, `readPickingGeometry()` and `compile()`, so
only a direct read of `node.matrix` right after `cloneModel` sees the old value, as after any `setPosition`. A source
that was moved since baking, or has a parent, costs its copy one tick to bake for itself.

`retargetRig(skeletonOrModel)` reads a bone hierarchy and its current local pose, which becomes the rig's rest pose; a
model's rig is every node, so armature and mesh nodes count toward bone orientations. `new Retarget(source, target,
options)` maps target bones to source bones by name (`names` overrides, `''` leaves a bone at rest; unnamed glTF nodes
map only through `names`). Each mapped target bone turns in model space by the rotation its source bone has turned
from rest, which absorbs different bone axes and rest orientations; bones keep their own lengths and scales, unmapped
bones keep their rest local pose, and the `hip` bone's position follows the source hip's movement times `hipScale`.
`hold: ['LeftHandIndex1', ...]` names unmapped bones that `apply` writes at the target rig's rest rotation and `clip`
keys, for a rig whose rest is not the pose the target holds now; `@margoengine/rigging`'s `prepareRetarget` returns
the list for the finger bones it lays along a fingerless source hand.
`pose(sourceLocal, out?)` does this on raw arrays (10 numbers per bone: translation, quaternion, scale) without
allocating, `apply(source, target)` reads and writes Skeletons or models, and `clip(source, {fps, name})` samples a
source `KeyframeClip`, or a glTF clip through the source model's `Animation` (restoring its clip, time and playing
state), into a target `KeyframeClip` with a rotation track per mapped bone and a translation track for the hip. Both
characters' model spaces must face the same way; morph weight tracks are not carried over.
`tests/retarget.test.js` checks analytic poses (bone directions, lengths, scaled hip motion, unmapped bones) across
renamed rigs with different bone axes, and models driven by their `Animation`.

### Scene of the result

`cloneModel` makes the copy in the scene of its source model (the scene the source is registered in), so a clone of a model in a second scene stays beside it, whichever scene is active when you call it. An abort or a failure leaves nothing in either scene.

## Mixer: blended actions (`@margoengine/animation/mixer`)

`AnimationMixer` plays several clips on one root at the same time and blends them per property. The root is a
model, an `Animation`, a `Skeleton`, or a plain object that hosts bound property tracks. `AnimationMixer.attach(engine,
root)` registers the mixer with the engine, so its clock advances in each frame. `new AnimationMixer(root)` builds the
same mixer unregistered, for a caller that drives it with `update(delta)` or `advanceTime(delta)`. Attaching a model
makes an `Animation` for it and pauses that `Animation`, so the mixer alone poses the model. Transform tracks need a
`Skeleton` or `Animation` root; a plain object takes property tracks only (clips from `createKeyframeClip`).

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {AnimationMixer} from 'margoengine/animation/mixer';
const stage = await createStage('#viewport', {backend: 'webgpu', capacity: 2048});
const model = await loadGLTF(stage.engine, '/RobotExpressive.glb');
const mixer = AnimationMixer.attach(stage.engine, model);
const idle = mixer.clipAction('Idle').play();
const walk = mixer.clipAction('Walking').play();
idle.crossFadeTo(walk, 0.5); // idle fades out and walking fades in over half a second
walk.setDuration(2); // one walking cycle takes 2 s
mixer.dispose(); // restores the original pose and disposes the Animation the mixer made
model.dispose();
stage.dispose();
```

### Exports

- `AnimationMixer` (class). `static attach(engine, root)` creates, registers and returns a mixer; disposing it removes
  its registration. `time` (default `0`) is the global clock in seconds and `timeScale` (default `1`) its signed rate.
  `clipAction(clip, root = the mixer's root, blendMode = NormalAnimationBlendMode)` returns the cached action for that
  clip, root and blend mode, creating it once; `clip` is a glTF clip name or index (an `Animation` root), or an
  `ActionClip` object. `existingAction(clip, root?)` returns the cached action or `null` and never creates one.
  `update(delta)` advances the clocks and blends once; `advanceTime(delta)` moves the clocks without writing a pose;
  `setTime(time)` rewinds every action and seeks to `time`; `stopAllAction()` stops every action and restores the
  original pose. `uncacheAction(clip, root?)`, `uncacheClip(clip)` and `uncacheRoot(root)` drop cached actions (stop
  them first); `uncacheRoot` also disposes the `Animation` the mixer made for that root. `getRoot()` returns the default
  root. `dispose()` and `[Symbol.dispose]()` stop everything, restore the originals and dispose only the `Animation`s
  the mixer created, never the model. The engine calls `setup(engine)` and `onPreUpdate(delta)`, its plugin hooks.
- `AnimationAction` (class), made by `clipAction`. Options with their defaults: `time` (`0`), `timeScale` (`1`),
  `weight` (`1`), `enabled` (`true`), `paused` (`false`), `clampWhenFinished` (`false` disables the action when it ends;
  `true` holds its end pose), `loop` (`LoopRepeat`) and `repetitions` (`Infinity`). `blendMode` is
  read-only and set at creation. Methods: `play()` starts or resumes without resetting the clock; `stop()` stops, restores
  the original pose on the next update and rewinds; `reset()` rewinds and clears envelopes; `startAt(time)` delays the
  start to a mixer time; `isScheduled()` reports whether `play()` was called and not stopped, and `isRunning()` also needs it enabled, at a non-zero rate and past its `startAt` time; `getClip()`,
  `getMixer()`, `getRoot()`, `getEffectiveWeight()` and `getEffectiveTimeScale()` read it back;
  `setEffectiveWeight(weight)` sets the weight and cancels a fade, `setEffectiveTimeScale(scale)` sets the rate and cancels a warp;
  `setDuration(seconds)` sets the time scale so one pass takes `seconds` (positive); `syncWith(action)` copies another
  action's clock and rate; `setLoop(mode, repetitions = Infinity)` takes `LoopOnce`, `LoopRepeat` or `LoopPingPong` and a
  count of at least 1; `fadeIn(duration)` and `fadeOut(duration)` ramp the weight from 0 to 1 or 1 to 0 (`fadeIn` does
  not start the action: call `play()`); `stopFading()` cancels a fade; `warp(from, to, duration)` ramps the rate from
  `from` to `to` over `duration` seconds; `halt(duration)` slows the rate to 0 over `duration`; `stopWarping()` cancels
  a warp; `crossFadeTo(action, duration, warp = false)` fades this action out and `action` in, and `crossFadeFrom(action,
  duration, warp = false)` does the same from the other side. `warp` matches the two cycle rates during the fade (both
  clips need a positive duration). `step`, `contribute`, `uses`, `usesDiscrete` and `rewind` are the mixer's own
  per-frame hooks; app code does not call them.
- `LoopOnce` (`2200`): play once, clamped at the end. `LoopRepeat` (`2201`): repeat from the opposite end. This is the
  default. `LoopPingPong` (`2202`): alternate forward and backward passes.
- `NormalAnimationBlendMode` (`2500`): weighted replacement, with the original pose filling the weight below one. This
  is the default. `AdditiveAnimationBlendMode` (`2501`): adds translation and property deltas, multiplies scale deltas
  and composes rotation deltas. Categorical (boolean or string) tracks have no additive arithmetic and throw with it.
- Types: `ActionLoop` (the three loop constants), `ActionClip` (a glTF clip, a `KeyframeClip` or a discrete clip) and
  `MixerRoot` (`object`).

Blending normalises by the total weight of the actions that touch a property, so two full-weight actions average, and a
property that no action touches returns to its original value.

## Film time: seeking animation to a cut

`Animation`, `PlaybackAnimation`, `AnimationGroup`, `AnimationMixer`, `AnimationLOD`, `MorphWeightPlayer`, `VATCrowd`
and `GeometryCachePlayer` have `advanceTime(delta)`, the CPU part of their frame update, and a `time` that reads 0 on a
fresh clock. A replayed step moves the clip clock (loops, ends, fades, warps, start times, LOD turns) and poses nothing;
the next frame update poses the place reached. So `seek` from `@margoengine/cutscene/seek` lands a fresh scene on the
pose a continuous run shows there, bit for bit to 54,000 steps (`tests/seek.test.js`, `tests/geometry-cache.test.js`).
A replayed `PlaybackAnimation` sends no `loop` or `finished` event (a replayed end still settles `finished`).
`AnimationLOD` gives the same turns when the camera is where the continuous run had it. `GeometryCachePlayer` waits for a
chunk it does not hold only in a live update, so seek a cache whose file is held in memory (`await player.done`).
Behaviour graphs (`interactivity`) have no `advanceTime`: they fire listeners and random nodes, so `seek` lists them in
`unseekable` and they start at the cut.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Animation} from 'margoengine/animation';
import {seek} from 'margoengine/cutscene/seek';
const stage = await createStage('#viewport', {backend: 'webgpu'});
const hero = await loadGLTF(stage.engine, '/hero.glb');
const walk = Animation.attach(hero, {speed: 1.2});
// The scene starts 95 s into the film: replay the clocks, then the first frame poses what a continuous run poses there.
const {clocks, unseekable} = await seek(stage.engine, 95, {fps: 60});
console.log(walk.time, clocks, unseekable);
```

## Saving and restoring playback

`animation.captureState()` returns where an `Animation` is as plain JSON: `{version: 1, clip, time, playing, loop,
speed}`. `restoreState(state)` puts a player back there, for a save game, an undo step, a hot reload or a second
`Animation` of the same model. A snapshot is a copy: later playback does not change it.

```ts
import {createStage} from 'margoengine';
import {loadGLTF} from 'margoengine/gltf/pbr';
import {Animation} from 'margoengine/animation';
const stage = await createStage('#viewport', {backend: 'webgpu'});
const hero = await loadGLTF(stage.engine, '/hero.glb');
const walk = Animation.attach(hero, {loop: false, speed: 1.5});
walk.seek(0.4).playing = false; // paused at 0.4 s
const saved = JSON.stringify(walk.captureState()); // {"version":1,"clip":0,"time":0.4,"playing":false,"loop":false,"speed":1.5}
walk.play(0); // later: start the clip over from 0 s
walk.restoreState(JSON.parse(saved)); // the pose at 0.4 s, paused, no loop, speed 1.5
console.log(walk.time, walk.captureState().playing); // 0.4 false
```

- `clip` is the clip's index in `animation.clips`, the order of the glTF file's `animations`, so a snapshot belongs
  to that model, or one loaded from the same file. Keep the clip's name beside it (`animation.clips[state.clip].name`)
  if the file can change between saves.
- `time` is the clip clock in seconds, as `seek` takes it; restoring poses the model at that time at once, then
  `playing` decides whether the clock runs on. `loop` and `speed` are the player's options and are restored with it,
  so they replace what the player was made with.
- `restoreState` checks the whole snapshot before it changes anything: a version other than 1, a clip index the
  model does not have, a negative or non-finite time or speed, or a missing field throws a MargoError with code
  `state`, and the player stays as it was. Either call on a disposed player throws (`disposed` for `captureState`).
- Node transforms are not part of the snapshot: the pose comes from the clip at `time`. Bones moved by other code
  (IK, an `Animator`, spring bones) keep their own state; `@margoengine/animator` captures its graphs with its own
  `captureState`.

## Preview tier contract

The small `@margoengine/webgl2-compat/preview` renderer reports `backend: 'webgl2'` and has no GPU device. GPU-only attachments throw a linked `MargoError` with code `unsupported` before allocating resources. Native WebGPU and the full WebGL2 compatibility layer both report `backend: 'webgpu'`. Use [`autoEngine` with `loadCompat`](../webgl2-compat/README.md#automatic-escalation) during scene setup to select a complete tier automatically.

This includes `VATCrowd` (and its crowd subclasses) and `MorphWeightPlayer`.
