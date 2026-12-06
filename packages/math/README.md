# @margoengine/math

Import `margoengine/math` from the `margoengine` package, or `@margoengine/math` from this package alone; the two are the same module. Neither is on npm yet: the [Install](../../README.md#install) section lists the two routes that work today (run in a clone, or install local tarballs).

Vector2, Vector3, Vector4, Quaternion, Euler, Matrix3, Matrix4, Color, Box3, OBB, Line3, Triangle, Capsule, Sphere, Plane, Ray, Frustum, Spherical, Cylindrical, SH3, MathUtils and the project functions. Methods write into `this` (chainable) or an `out` argument instead of returning new objects; only `clone()` and `toArray()` with no target return new ones.

```ts
import {Vector3, Quaternion, Euler, Color} from 'margoengine/math';
import {Engine} from 'margoengine/core';
import {createMesh} from 'margoengine/materials';
import {box} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
const mesh = engine.createMesh().setGeometry(box());
const position = new Vector3(0, 1, 0).addScaledVector(new Vector3(1, 0, 0), 2);
mesh.setPosition(position.toArray()).setQuaternion(new Quaternion().setFromEuler(new Euler(0, Math.PI / 4, 0)).toArray());
engine.camera.position = new Vector3().copy(mesh.position).add(new Vector3(0, 2, 5)).toArray();
new Color('#ff8800').toArray(mesh.material.data); // linear RGB, recolors in place
```

Each type is its own module: `import {Vector3} from '@margoengine/math/vector3'` (or from the root, which tree-shakes the same) ships about 1.4 kB min+gzip. The whole package is about 20.6 kB min+gzip ([entry-sizes.json](../../examples/package-benchmarks/results/entry-sizes.json)).

Array helpers: the other Margo packages work on plain arrays (`number[]`, `Float32Array`, `Float64Array`) rather than these classes, and share one copy of those helpers from here, each bundled into the package that uses it. `@margoengine/math/mat4`: `multiplyMatrices(a, b, out)`, `invertMatrix(m, out)` (cofactors), `invertMatrixStable(m, out, workspace?)` (pivoted, rejects non-finite input and Float32 overflow; `out` may be `m`) and `composeMatrix(t, q, s, out)`, column-major like `camera.matrix`, float64 arithmetic; the inverses return null (`out` untouched) when they fail. `@margoengine/math/quat`: `eulerToQuaternion(x, y, z)` (XYZ, like `Mesh.setRotation`), `multiplyQuaternions(a, b)`, `axisAngleToQuaternion(axis, angle)`, `conjugateQuaternion(q)`, `normalizeQuaternion(q)` and `rotateByQuaternion(v, q)`, returning new arrays, and `rotationToQuaternion(m, out?, sx?, sy?, sz?)`: the rotation of a column-major 3x3 or 4x4 (columns divided by the given scales; a negative `sx` undoes a mirror), the one conversion every package uses.

Checked contracts for saved data (each reproduces Margo Voxel Studio's saved arithmetic bit for bit, `test/checked.test.js`; nothing else changes): `@margoengine/math/quat` `interpolateQuaternions(a, b, t, linearAbove)` interpolates along the shorter arc, linearly above dot `linearAbove` (0.9995 is Studio's saved curve) and spherically below, always normalized; `Quaternion.slerp` keeps its own switch. `@margoengine/math/mat4` `transformPointChecked(m, p, minW = 1e-12)` divides by w like `Vector3.applyMatrix4` but returns `{ok: false, reason, w}` for a non-finite w, |w| below `minW` or a non-finite point instead of a NaN or huge point. `@margoengine/math/affine` `decomposeAffine(matrix, tolerance = 1e-5)` returns `Matrix4.decompose`'s translation, rotation (normalized) and scale with what that reading drops: Gram-Schmidt `shear` factors, `handedness` (`'right'`, `'left'` for a reflection, `'degenerate'`), `projective`, and the recomposition `error` with `lossless` (error <= tolerance). `Matrix4.decompose` always returns parts, even for a sheared matrix; check `lossless` before treating them as the whole transform. `@margoengine/math/color` also has `parseColor(value, out?, offset?)` for the packages' `ColorInput` (`'#rrggbb'`, `'#rgb'`, `0xrrggbb` decoded from sRGB, CSS `color(display-p3 r g b)` and the `srgb`, `srgb-linear` and `display-p3-linear` spaces, or linear `[r, g, b]`). Display P3 input: `ColorSpace` has `'display-p3'` and `'display-p3-linear'` (`Color.setRGB/setHex/setHSL/setStyle/getRGB/getHex/getHSL` take them), `P3_TO_SRGB`/`SRGB_TO_P3` are the linear matrices derived from the two sets of primaries (D65), `linearP3ToLinearSRGB` and `linearSRGBToLinearP3` apply them, and colours outside sRGB keep their negative linear sRGB channels for the shaders that carry them to a wide-gamut canvas (tonemap's excess output with environment's `ColorOutput`). `clipToSRGB(rgb)` desaturates such a colour toward its luminance until no channel is negative, for inputs that take sRGB only, such as core's sun. Light colours from colour temperature: `blackbodyColor(kelvin, out?, offset?)` (1,667 to 25,000 K) is a blackbody's linear sRGB with its largest channel 1, from `blackbodyChromaticity(kelvin)` (CIE 1931 xy, the Planckian-locus cubic of Kim et al., J. Korean Physical Society 41(6), 2002, within 0.0004 of Planck's law integrated against the CIE 1931 2 degree functions, CIE 018:2019, from 1,860 to 6,504 K) and `chromaticityToLinearSRGB(x, y, out?, offset?)` (the IEC 61966-2-1 matrix, then `clipToSRGB`, largest channel 1). Out of range throws `RangeError`. `import {blackbodyColor} from 'margoengine/math/color'; blackbodyColor(1900); // a kerosene flame, about [1, 0.232, 0]`. `@margoengine/math/gravity`: the engine's one gravity (docs/physics-framework.md, section 4; PA-08), so every solver and shader reads the same value instead of writing its own: `DEFAULT_GRAVITY` (`[0, -9.81, 0]`, frozen: the physics kernel's default), `STANDARD_GRAVITY` (9.80665, the 3rd CGPM's, for units), `checkGravity(v, name?)` (three finite numbers, frozen), `gravityMagnitude(g)`, `gravityDown(g)` (the unit vector it pulls along, `[0, 0, 0]` for none) and `gravityUniform(g, out?, offset?)` (x, y, z and the strength as a WGSL `vec4<f32>`, rounded once on the CPU). `import {gravityUniform, checkGravity} from 'margoengine/math/gravity'; gravityUniform(checkGravity([0, -1.62, 0])); // the Moon: [0, -1.62, 0, 1.62] as f32`. `@margoengine/math/vec3`: `add`, `sub`, `scale`, `dot`, `cross`, `length`, `normalize` on `[x, y, z]` (new arrays), and `newell(points)`, a polygon's Newell normal unnormalized (twice its area along the right-hand winding, `[0, 0, 0]` for a degenerate one; geometry's builder and mesh-edit's `newellNormal` share it): `newell([[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]]); // [0, 0, 4]`. `@margoengine/math/validate`: `finiteVector(v, size, name)` throws unless `v` is `size` Float32-finite numbers. These are kept bit-for-bit identical to the package copies they replaced (`examples/package-benchmarks/proofs/math-consolidation.proof.js`), so their operand order is fixed. Bit for bit means on the same JavaScript engine: the sRGB curves use `**`, and `length`, `normalize` and `eulerToQuaternion` use `Math.hypot`, `Math.sin` and `Math.cos`, which each engine may round in its own way, so their last bit can differ between engines and versions (Node 26 on Windows computes `**` with the C library's pow, Node 22 with V8's own). Everything built only from `+ - * /` and `Math.sqrt`, such as the matrix products and inverses, gives the same bits everywhere.

`splitTRS(matrix, tolerance = 1e-5)` from `@margoengine/math/quat` splits a column-major affine matrix into
`{ok: true, position, rotation, scale}` or `{ok: false, reason: 'singular' | 'shear'}`. Check `ok` before reading the
named parts. Rotation is `[x, y, z, w]`; a reflection goes into negative x scale. Zero or non-finite column lengths
or determinant return `singular`; non-perpendicular unit columns beyond the tolerance return `shear`. The caller
must supply an affine matrix. `Infinity` tolerance explicitly permits shear for approximate rotation queries.
This pre-release API replaces the positional tuple and bare failure strings; migrate `parts[0..2]` to the named
fields and `typeof parts === 'string'` to `!parts.ok` with `parts.reason`.

```ts
import {composeMatrix} from '@margoengine/math/mat4';
import {splitTRS} from '@margoengine/math/quat';
const matrix = composeMatrix([4, 2, 0], [0, 0, 0, 1], [-2, 3, 4], new Float64Array(16));
const parts = splitTRS(matrix);
if (parts.ok) console.log(parts.position, parts.rotation, parts.scale);
else console.log(parts.reason); // 'singular' or 'shear'
```

`splitNodeMatrix(matrix, {tolerance = 1e-5, float32 = false})` from the same entry splits a node matrix the way glTF 2.0
section 3.5.3 allows it: a column that is all zeros (all float32 zeros with `float32: true`, for numbers read from a glTF
file) is a zero scale on that axis, and the rotation is completed from the nonzero columns, so their split is the one
`splitTRS` gives. Nonzero columns that are dependent still return `singular`, and ones that are not perpendicular `shear`.

```ts
import {composeMatrix} from '@margoengine/math/mat4';
import {splitNodeMatrix} from '@margoengine/math/quat';
const flat = composeMatrix([1, 2, 3], [0, 0, 0, 1], [2, 0, 4], new Float64Array(16));
const parts = splitNodeMatrix(flat);
if (parts.ok) console.log(parts.scale); // [2, 0, 4]
```

Oriented boxes (`OBB`, also `@margoengine/math/obb`): `center`, `halfSize` and a pure-rotation `rotation` (Matrix3).
`fromBox3(box)` starts from an axis-aligned box and `applyMatrix4(world)` moves it (rotation, translation, mirroring,
and scale along the box's own axes, folded into `halfSize`). Queries: `containsPoint`, `clampPoint`, `distanceToPoint`,
`intersectsBox3`, `intersectsSphere`, `intersectsPlane`, `intersectsOBB(other, epsilon = 1e-6)` (separating-axis test
over the 15 face and edge axes; `epsilon` keeps near-parallel edges from reporting a false gap), and `intersectRay(ray,
out)` / `intersectsRay(ray)` (the nearest entry point, the origin when the ray starts inside, null on a miss). Touching
boxes intersect. A ray through a corner, edge or a box of zero size hits: hit or miss is decided on the box grown by
8 machine epsilons of its farthest corner from the ray origin, as `Ray.intersectBox` does, and the distance is the exact one. `set`, the constructor, `fromBox3` and `applyMatrix4` throw `TypeError` or `RangeError` with the fix
for non-finite values, a negative half size, a rotation that is not orthonormal, an empty box, a projective or
zero-scale matrix, or a scale that would shear the box.

```ts
import {Box3, Matrix4, OBB, Quaternion, Ray, Vector3} from 'margoengine/math';
const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 4);
const crate = new OBB()
  .fromBox3(new Box3(new Vector3(-1, 0, -1), new Vector3(1, 2, 1)))
  .applyMatrix4(new Matrix4().compose(new Vector3(5, 0, 0), turn, new Vector3(1, 1, 1)));
const door = new OBB(new Vector3(6.2, 1, 0), new Vector3(0.1, 1, 0.5));
console.log(crate.intersectsOBB(door)); // true
console.log(crate.intersectRay(new Ray(new Vector3(0, 1, 0), new Vector3(1, 0, 0)), new Vector3())); // entry near x = 3.59
```

Segments and triangles (`Line3`, also `@margoengine/math/line3`; `Triangle`, also `@margoengine/math/triangle`). `Line3`
holds `start` and `end`: `at(t, out)`, `getCenter`, `delta`, `distance`, `closestPointToPointParameter(p, clampToLine)`,
`closestPointToPoint(p, clampToLine, out)`, `distanceToPoint` and `distanceSqToLine3(other, outThis?, outOther?)`, which also
writes the nearest point of each segment. A zero-length segment acts as a point. `Triangle` holds `a`, `b`, `c`
(counter-clockwise faces the viewer): `getNormal`, `getArea`, `getMidpoint`, `getPlane`, `getBarycoord(p, out)` (weights for
a, b, c in x, y, z), `getInterpolation(p, va, vb, vc, out)`, `containsPoint(p, epsilon = 0)`, `closestPointToPoint(p, out)`,
`distanceToPoint`, `isFrontFacing(direction)`, `intersectsBox(box)` (separating axes, touching counts, boxes may be unbounded) and
`setFromPositions(positions, ia, ib, ic)` to read a mesh. A degenerate triangle (corners in a line) has area 0, a zero normal
and null weights; its closest-point queries still answer for the segment it collapses to. For a ray, call
`ray.intersectTriangle(t.a, t.b, t.c, false, out)`.

`Cylindrical` (also `@margoengine/math/cylindrical`) holds `radius`, `theta` (azimuth around +y from +z, as in `Spherical`) and
height `y`: `setFromVector3(v)`, `setFromCartesianCoords(x, y, z)` and `toVector3(out)`.

```ts
import {Box3, Cylindrical, Line3, Triangle, Vector3} from 'margoengine/math';
const rail = new Line3(new Vector3(0, 0, 0), new Vector3(10, 0, 0));
const ramp = new Triangle(new Vector3(0, 0, 0), new Vector3(4, 0, 0), new Vector3(0, 0, -4));
console.log(rail.distanceToPoint(new Vector3(5, 3, 0))); // 3
console.log(ramp.getNormal(new Vector3()).toArray()); // [0, 1, 0]
console.log(ramp.closestPointToPoint(new Vector3(9, 2, 0), new Vector3()).toArray()); // [4, 0, 0]
console.log(ramp.intersectsBox(new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1)))); // true
const seat = new Cylindrical(3, Math.PI / 2, 1).toVector3(new Vector3()); // (3, 1, ~0): a quarter turn round the column
console.log(seat.toArray());
```

Project and unproject (also `@margoengine/math/project`), against anything with a view-projection `matrix`, such as
`engine.camera` once it has drawn a frame: `projectPoint(point, camera, out)` writes normalized device coordinates (x and y run
-1..1, +y up), `unprojectPoint(ndc, camera, out)` goes back, `worldToScreen(point, camera, width, height, out)` writes pixels
from the top-left corner, and `screenToWorld(x, y, depth, camera, width, height, out)` goes back. z is the camera's own depth:
on WebGPU near = 1 and far = 0, on WebGL near = -1 and far = 1, so a depth from `projectPoint` always round-trips. A point on or
behind the camera plane has no place on screen: the project functions return null instead of a mirrored position, and leave
`out` alone. `out` may be the input. `unprojectPoint` and `screenToWorld` throw `RangeError` for a matrix with no inverse, as in
a camera that has not drawn yet. Orthographic views from `@margoengine/cameras` work the same.

```ts
import {Vector3, screenToWorld, worldToScreen} from 'margoengine/math';
import {Engine} from 'margoengine/core';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas);
const {clientWidth: width, clientHeight: height} = canvas;
const spot = worldToScreen(new Vector3(0, 2, 0), engine.camera, width, height, new Vector3());
const label = document.querySelector<HTMLElement>('#label')!;
if (spot) label.style.transform = `translate(${spot.x}px, ${spot.y}px)`; // null: behind the camera, hide the label
const atSameDepth = spot && screenToWorld(spot.x + 10, spot.y, spot.z, engine.camera, width, height, new Vector3());
```

Spherical harmonics (`SH3`, also `@margoengine/math/sh`): three bands of RGB radiance, for light probes and irradiance on the CPU.
`coefficients` is a Float64Array of 27 numbers, `k * 3 + channel`, in the order and with the signs of
`@margoengine/environment` radiance coefficients. Build one with `addAmbient(color)` and `addSample(direction, color, weight = 1)`,
where `weight` is the solid angle the sample stands for (`4 * Math.PI / count` for uniform samples, 1 for a distant light of that
irradiance). Read it with `getAt(direction, out)` (radiance) and `getIrradianceAt(normal, out)` (the clamped cosine applied;
multiply by albedo / PI for reflected light). Blend with `add`, `addScaledSH`, `scale` and `lerp`; `fromArray` and `toArray` move
the numbers. `shBasis(direction, out?)` gives the nine basis values. Directions need not be unit length; a zero or non-finite one
throws `RangeError`. Colours are any `{r, g, b}`. Three bands ring around a bright point of light, so a result can be a little
above the truth or below 0; results are not clamped.

```ts
import {Color, SH3, Vector3} from 'margoengine/math';
const sky = new SH3().addAmbient({r: 0.2, g: 0.3, b: 0.5}).addSample(new Vector3(1, 2, 0), {r: 3, g: 2.8, b: 2.4});
const room = new SH3().addAmbient({r: 0.4, g: 0.35, b: 0.3});
const probe = sky.clone().lerp(room, 0.25); // blend two probes as the player walks between them
const light = probe.getIrradianceAt(new Vector3(0, 1, 0), new Color());
console.log(light.r, light.g, light.b);
const upload = probe.toArray(new Float32Array(27));
```

`rotate(quaternion)` turns the stored light in place, so a probe baked on a moving object follows it without projecting again.
The quaternion need not be unit length; a zero or non-finite one throws a `RangeError`. Bands 0 and 1 stay exact and band 2 is
rebuilt from five fixed directions, so a turn and its inverse return the same coefficients within 1e-12.

Capsules (`Capsule`, also `@margoengine/math/capsule`): every point within `radius` of the segment `start` to `end`, the usual
collider of a character. `new Capsule()` stands 2 tall on the origin with radius 0.5; `axis` is the `Line3` between the ends.
Queries: `containsPoint`, `distanceToPoint` (0 inside), `clampPoint`, `getBoundingBox`, `getBoundingSphere`, `intersectsSphere`,
`intersectsCapsule`, `intersectsPlane`, `intersectsBox`, `intersectsOBB`, `intersectsTriangle`, `intersectRay(ray, out)` and
`intersectsRay(ray)`, all exact, touching counts (`intersectsBox` also takes an unbounded box, with infinite sides). `pushOutOfTriangle(triangle, out)` writes the move that takes the capsule off a
triangle, or returns null when they do not overlap; its direction is the contact normal. `translate` moves the capsule and
`applyMatrix4` takes rotation, translation and uniform scale (the radius scales too); any other matrix throws `RangeError`, as
does a negative or non-finite radius in the constructor or `set`.

```ts
import {Capsule, Triangle, Vector3} from 'margoengine/math';
const hero = new Capsule(); // 2 tall, radius 0.5, feet on the origin
const push = new Vector3();
const ground = new Triangle(new Vector3(-9, 0, 9), new Vector3(9, 0, 9), new Vector3(0, 0, -9));
hero.translate(new Vector3(0, -0.2, 0)); // gravity for this step
if (hero.pushOutOfTriangle(ground, push)) hero.translate(push); // back up by 0.2
console.log(hero.start.y); // 0.5
```

Core interop: `toArray()` with no target returns a tuple that `setPosition`, `setScale`, `setRotation`, `setQuaternion`, `camera.position` and `fitToBoundingBox` accept. `copy()` reads any `{x, y, z}`, including `mesh.position`; `Euler.setFromVector3(mesh.rotation)` reads core's XYZ angles. `Matrix4.fromArray` reads `camera.matrix` and world matrices from `@margoengine/core/extension`. `Frustum.fromArray(camera.planes)` and `setFromProjectionMatrix` use core's plane order and WebGPU depth range ([0, 1], reversed-Z included); pass `false` for WebGL [-1, 1]. `Frustum.intersectsBox` is conservative (it may keep a box just outside a corner), takes unbounded boxes, and drops an empty one. `Box3.getCenter` and `getBoundingSphere` take unbounded boxes too: an axis with an infinite bound has centre 0, the other axes the midpoint, and the sphere radius is `Infinity`; an empty box has centre (0, 0, 0) and radius -1. `Color` stores linear sRGB; hex, CSS and HSL inputs are decoded from sRGB.

`Euler.setFromQuaternion` and `setFromRotationMatrix` keep the exact orientation in all six orders, also at and next to ±90° (the middle angle is in [-π/2, π/2]). At a pole many angle triples give the same rotation, so compare orientations, not angles.

Angles saved in degrees (editors, file formats): `degreesToQuaternion([x, y, z], order)` returns `[x, y, z, w]` for the
same intrinsic convention as `Euler` (default `'XYZ'`), and `quaternionToDegrees(q, order)` normalizes `q` and returns
degrees. Both throw `RangeError` for non-finite input.

`gradeSRGB(rgb, {brightness, contrast, hue, tint, tintStrength}, out?)` grades a display-space (sRGB, 0..1) colour as
palette editors do: hue rotation in degrees through HSL, contrast about 0.5, added brightness, then a multiply by
white blended toward `tint`. The result is not clamped.

Shared types and errors (type-only, 0 runtime bytes for the types): every Margo package takes its tuple and colour types from here (`Vec2`, `Vec3`, `Vec4`, `Quat`, `MutableVec2`, `MutableVec3`, `Mat4`, `ColorInput`, `HeightField`, the `*Like` shapes), and throws `MargoError` (`code`: `disposed`, `attached`, `state`, `unsupported`, `failed`, `timeout`, `version`) for everything that is not an argument `TypeError`/`RangeError`; see [docs/conventions.md](../../docs/conventions.md). `@margoengine/math/mesh` has `meshWorldMatrix(engine, mesh)`, the live world matrix of a visible core mesh (or null), which lines, points and text re-export; it is the one entry that imports `@margoengine/core/extension` at runtime.

Billboards (`@margoengine/math/billboard`, Crocotile-style object billboards; the mesh's front faces its local +Z):
`billboardRotation(cameraWorld, position, {mode, lockY, snap, parent})` returns the `[x, y, z, w]` rotation that turns
the mesh toward the camera. `mode: 'direction'` (default) matches the camera's orientation (parallel to the view
plane), `'position'` points +Z at the camera position; `lockY` keeps up at +Y (yaw only); `snap` rounds the yaw to that
many degrees; `parent` (its world matrix) makes the result the local rotation. `billboardDirection(facing, toCamera,
available?)` picks the 8-direction animation suffix (`'N'` ... `'NW'`) sprite-sheet style: a camera in front of the
object shows `'S'`, behind it `'N'`, at the object's left (its local +X) `'W'`; `available` limits it to the suffixes
an animation has. Per frame, for unparented meshes:

```ts
import {Matrix4, Vector3} from 'margoengine/math';
import {billboardDirection, billboardRotation} from 'margoengine/math/billboard';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
const c = engine.camera,
  eye = new Vector3(...c.position),
  cameraWorld = new Matrix4().lookAt(eye, new Vector3(...c.target), new Vector3(...c.up)).setPosition(eye).elements;
const billboards = [engine.createMesh()], heading: [number, number, number] = [0, 0, 1];
const play = (clip: string) => console.log(clip);
for (const mesh of billboards) {
  const p: [number, number, number] = [mesh.position.x, mesh.position.y, mesh.position.z];
  mesh.setQuaternion(billboardRotation(cameraWorld, p, {lockY: true, snap: 45}));
  play(`walk_${billboardDirection(heading, [eye.x - p[0], eye.y - p[1], eye.z - p[2]])}`);
}
```

`@margoengine/math/color-space` names the colour spaces and converts between them. `convertColor(rgb, from, to, out?, offset?)` takes components from one space to another; `from` and `to` are `SRGBColorSpace`, `LinearSRGBColorSpace`, `DisplayP3ColorSpace`, `LinearDisplayP3ColorSpace` or the same strings (`'srgb'`, `'srgb-linear'`, `'display-p3'`, `'display-p3-linear'`). The result is not clamped, so a colour outside the target space keeps channels below 0 or above 1 and converts back unchanged; `clipToSRGB` brings one inside sRGB. An unknown name throws `TypeError`.

```ts
import { DisplayP3ColorSpace, SRGBColorSpace, convertColor } from '@margoengine/math/color-space';

const p3 = convertColor([1, 0, 0], SRGBColorSpace, DisplayP3ColorSpace); // about [0.9175, 0.2003, 0.1386]
const back = convertColor(p3, DisplayP3ColorSpace, SRGBColorSpace); // about [1, 0, 0]
```

`@margoengine/math/fields` holds the contracts of the physics framework's shared fields ([docs/physics-framework.md](../../docs/physics-framework.md), section 4) as types only, so importing it adds no code. `FlowField` is a flow of air or water you can sample anywhere: `sample(x, y, z, t, out?)` gives the velocity (m/s), density (kg/m^3) and temperature (K) at a point `cell` metres from the field's origin cell and at time `t` on the world clock, and it is pure, so any solver samples it at its own rate and a replay sees the same flow. `Wind` is the flow field of air the atmosphere owns; sails, trees, birds and the sea read it, and whatever responds to flow (a tree in the wind, kelp in a current) takes any `FlowField` with its medium's density. `FollowTarget` is the pose, velocity and acceleration of something a camera can follow, at a frame's time, in its origin cell; a `FollowSource` lists them for a frame. `Precipitation` is how much water falls anywhere, at any time: `sample(x, y, z, t, out?)` gives the total `rate` in mm/h of liquid water and, for `rain`, `snow`, `graupel` and `hail`, each one's `rate`, its exponential size distribution (`intercept` N0 in m^-4 and `slope` in 1/m), its `fallSpeed` relative to the air, its `impactRate` on level ground (1/(m^2 s)), the `energyFlux` it brings down (W/m^2) and its `waterContent` (kg/m^3), plus the `velocity` of the falling water over the ground; `PrecipitationField` of `@margoengine/weather/precipitation` is the atmosphere's. `WaveSpectrumField` is the sea's waves: `sample(x, z, out?)` gives the directional spectrum E(f, theta) in m^2/(Hz rad) over its `frequencies` and `directions`, with the water's `depth` and `density`; `WaveSolver` of `@margoengine/physics/waves` is the sea's, and the sea surface synthesises its waves from it.

```ts
import type {FlowSample, Wind} from '@margoengine/math/fields';

// A steady breeze of 5 m/s along +x in sea-level air.
const breeze: Wind = {
  medium: 'air',
  cell: [0, 0, 0],
  sample(_x, _y, _z, _t, out: FlowSample = {velocity: [0, 0, 0], density: 0, temperature: 0}) {
    out.velocity[0] = 5;
    out.velocity[1] = 0;
    out.velocity[2] = 0;
    out.density = 1.225;
    out.temperature = 288.15;
    return out;
  },
};
console.log(breeze.sample(0, 10, 0, 0).velocity); // [5, 0, 0]
```

`@margoengine/math/atmosphere` is the standard atmosphere of ISO 2533:1975 and ICAO Doc 7488, the one the whole engine shares wherever air is not simulated (the physics wind force's default density, the weather's eruption and thermal columns). `standardAtmosphere(z, seaLevel = 288.15, tropopause = 11000)` gives `[temperature K, pressure Pa]` at `z` metres above sea level through its layers (-6.5 K/km to the tropopause, isothermal 9 km, +1 K/km to 32 km, +2.8 K/km to 47 km, isothermal above, and the first layer continued below sea level); `seaLevel` and `tropopause` shift it for a warmer or colder day. Below sea level it follows ISO 2533, which tabulates the first layer down to -2 km (Dead Sea air is denser than sea-level air); it is computed with the pinned `exp` and `pow`, so every engine gives the same bits, and it is the twin of the Rust in the physics kernels (`kernel-common`'s `atmosphere.rs`), pinned to the same bits by shared vectors. `standardDensity(z)` is its density (1.225 kg/m3 at sea level) and `airDensity(T, P)` the ideal-gas density of dry air. Heights are taken as given, without the geopotential correction (under 0.2 percent below 11 km).

```ts
import {standardAtmosphere, standardDensity} from '@margoengine/math/atmosphere';

const [temperature, pressure] = standardAtmosphere(1000);
console.log(temperature, Math.round(pressure), standardDensity(0).toFixed(3)); // 281.65 89875 1.225
```

`@margoengine/math/pinned` is maths that gives the same bits on every JavaScript engine and in the physics kernels' Rust: `exp`, `ln`, `sin`, `cos` and `pow` built only from + - * /, integer operations and truncation, step for step as kernel-common's pinned functions (K01), with `hypot(x, y, z?)` (the correctly rounded square root of the squares) and fixed-order `sum` and `dot` (blocks of 256, then a balanced tree). `Math.exp`, `Math.sin`, `Math.hypot` and `**` are left to each engine and differ in the last bits, so anything that feeds a deterministic simulation's state uses these; `npm run check:pinned-math` refuses host transcendentals and `**` in the physics world and its solvers. Accuracy: `exp`, `ln`, `sin` and `cos` within 2 ulp, `pow` within 4 (for |y ln x| < 700), `sin` and `cos` for |x| below 2^20 radians. `packages/physics/kernel-common/tests/pinned-vectors.txt` pins the TypeScript and the Rust to the same bits.

```ts
import {exp, hypot, pow, sin} from '@margoengine/math/pinned';

console.log(exp(0), pow(2, 10), hypot(3, 4), Math.abs(sin(Math.PI / 6) - 0.5) < 1e-15); // 1 1024 5 true
```

`@margoengine/math/helpers` holds the small helpers that packages otherwise bundle from the repository's shared code, so an app that loads several of them holds each once (the engine's own packages that build on core take the same helpers from `@margoengine/core/extension`): `margoError(code, message)` (an `Error` named `MargoError` with `code`, which `instanceof MargoError` matches), `fault(code, message, anchor?)`, `typeError(message, anchor)` and `rangeError(message, anchor)` (the same with a link to the entry on margoengine.com/errors), and `hypot(count, a, b, c?, d?)`, `Math.hypot` of the first `count` (2 to 4) values by V8's own steps without allocating, with `hypotOf(count)` reading its terms from `hypotTerms[0..3]` and writing the result to `hypotTerms[4]`. This `hypot` is not the pinned one above: it gives V8's bits, the pinned one the same bits everywhere. Controls, environment and shadows import this entry (`SHARED_HELPERS` in `scripts/support/math-external.mjs`); core and the stage keep their own copy, because math depends on core.

```ts
import {fault, hypot, hypotOf, hypotTerms} from '@margoengine/math/helpers';

hypotTerms[0] = 6;
hypotTerms[1] = 8;
hypotOf(2);
console.log(hypot(2, 3, 4), hypotTerms[4], fault('state', 'Not ready').code); // 5 10 state
```

`@margoengine/math/fft` is the engine's FFT (K17 of the physics framework), the same bits on every engine and in the physics kernels' Rust: `new Fft(n)` plans complex transforms of any length whose prime factors are 2, 3 and 5 (mixed-radix Stockham, its twiddles from the pinned `sin` and `cos`), and `fft.transform(data, inverse?, offset?, stride?)` transforms `n` interleaved `[re, im]` values in place (the inverse divides by `n`); `new Fft3(nx, ny, nz)` transforms a grid stored x fastest along each axis in turn; `new RealFft2(nx, ny)` takes a real field to its half spectrum (`(nx / 2 + 1) * ny` complex values) and back, for spectra such as an ocean's or a turbulence box's. `packages/physics/kernel-common/tests/fft-vectors.txt` pins the TypeScript and the Rust to the same bits.

```ts
import {Fft} from '@margoengine/math/fft';

const data = Float64Array.from([1, 0, 1, 0, 1, 0, 1, 0]); // four ones, as [re, im] pairs
new Fft(4).transform(data);
console.log(Array.from(data)); // [4, 0, 0, 0, 0, 0, 0, 0]: all of it in the zero frequency
```

`@margoengine/math/random` is the engine's counter-based random numbers (also re-exported by `@margoengine/physics/world`): Philox4x32-10, word for word the physics kernels' Rust generator (K02). `new RandomStream(seed, solverNumber(id))` draws `uniform(tick, element, stream)`, `unitF64`, `unitF32`, `below` and the raw `block`, each a pure function of the seed, the solver, the tick, the element and the stream, so a draw does not depend on the order or the thread that makes it.

```ts
import {RandomStream, solverNumber} from '@margoengine/math/random';

const random = new RandomStream(42, solverNumber('rain'));
console.log(random.uniform(10, 3) === random.uniform(10, 3)); // true: the same tick and element, the same number
```

The same entry has `hashTone(x, z, options?)`: a repeatable colour tone for a place, `[r, g, b]` multipliers from a hash of the position alone, so identical props (casings, crates, sacks) fade differently and keep their paint in every frame. Options and defaults: `cellsPerUnit` 10 (places within a cell share a tone), `min` 0.85 and `max` 1.1 (the tone range), `warmth` 0.06 (the warm or cool shift).

```ts
import {hashTone} from '@margoengine/math/random';

const [r, g, b] = hashTone(12, -5.6, {min: 0.86, max: 1.08});
console.log(r > 0 && g >= 0.86 && g <= 1.08 && b > 0); // true
console.log(hashTone(12, -5.6).join() === hashTone(12, -5.6).join()); // true: a place keeps its tone
```

Limits: matrices are Float64Array (copy into a Float32Array for GPU upload). The classes do not validate their numbers, so NaN propagates; the array helpers, `OBB`, `billboardRotation`, the Euler order and the degree functions throw `RangeError`. `Color.setStyle` reads `#rgb`, `#rrggbb`, `rgb()`, `hsl()` (hue as a number of degrees or with `deg`, `grad`, `rad` or `turn`) and `color()`, but not named colors. `SRGBToLinear` and `LinearToSRGB` continue their linear segment below 0 (bit for bit as the copies they replaced); `Color` and `convertColor` mirror the curve there, as the CSS Color 4 sample code does, so an out-of-gamut channel converts as browsers convert it. `Plane` methods accept a normal of any length (`normalize()` makes `distanceToPoint` a true distance). Not included: Matrix2, `Vector3.project` and `unproject` on the base `Vector3` (use `projectPoint(v, camera, v)` and `unprojectPoint(v, camera, v)`, or the `compat` entry below, so Vector3 stays small), `Euler.reorder`, a global `ColorManagement` switch (spaces are named per call, as in `color.setRGB(r, g, b, 'display-p3')` and `color.getRGB(out, 'display-p3')`), `generateUUID`. `Sphere.setFromPoints` is a bounding-box-centered sphere, not the minimal one.

Porting and curves: `@margoengine/math/compat` has subclasses of `Matrix4`, `Vector3`, `Quaternion`, `Plane`, `Ray`, `Box3` and `Color` with the extra methods ported code expects (such as `Matrix4.makeBasis`, `extractRotation`, `makeShear`; `Vector3.applyEuler`, `project`, `unproject`; `Ray.distanceSqToSegment`; `Box3.intersectsTriangle`; `Color.getStyle`, `offsetHSL`, `lerpHSL`), so the base entries keep their size. `@margoengine/math/curve` has `Curve` and `CurveSet` (editable keyed curves: linear, step, smoothstep or cubic with natural, flat or wrap ends) and the `Interpolant` classes over sampled data; `CurveSet.type` is the mode last set on the whole set.

Apache-2.0. Optional, tree-shakable package; core peer: ^1.0.0.

Build and unit tests: npm test --workspace @margoengine/math

## Geodesy

`@margoengine/math/geo` holds the WGS84 ellipsoid (`WGS84_A`, `WGS84_F`, `WGS84_B`) and the conversions a globe needs, in
radians and metres: `cartographicToEcef(longitude, latitude, height?)` and `ecefToCartographic(x, y, z)` (Bowring's
closed form with two refinements), `geodeticNormal`, the east-north-up frame (`enuBasis`, `enuToEcef`, `ecefToEnu`), and
geodesics on the ellipsoid after Karney (2013): `geodesicInverse(lon1, lat1, lon2, lat2)` gives the distance and both
bearings for every pair, nearly antipodal ones included, and `geodesicDirect(lon1, lat1, bearing, distance)` follows a
bearing. `degToRad` and `radToDeg` convert angles. `@margoengine/controls/geospatial` steers its camera with them.

## Film clock

`@margoengine/math/clock` has `FilmClock`, the time every physics solver steps on: a frame number (and a fraction of a frame for a motion-blur sub-frame) over a rational frame rate, with `ticks(rate)`, the whole ticks of `rate` a second up to that time, computed in integers. A float sum of frame times drifts (1001/24000 added 24,000 times is not 1,001), so two solvers, or one shot rendered at 24 and at 60 fps, would disagree about how many steps have run; with the clock a tick count is a function of the frame and the rate alone. A seek is an assignment (`clock.frame = n`, or `clock.at(n, {num, den})` for a sub-frame), `alpha(rate)` is how far the frame lies between its two ticks (for drawing between them), and `time` is the seconds as a double for display and uniforms. Solver rates are the dyadic `solverRate(k)` = 60 * 2^k Hz (k from 0 to 7), so coupled solvers always meet on a shared tick. Rates and offsets are whole numbers below 2^31; a tick count past the safe integers throws a `RangeError` rather than round.

```ts
import {FilmClock, solverRate} from 'margoengine/math/clock';

const clock = new FilmClock({fps: {num: 24000, den: 1001}}); // 23.976 fps
clock.frame = 24000;                       // 1,001 seconds in
console.log(clock.ticks(solverRate(1)));   // 120120 ticks of 1/120 s, none lost
clock.at(10, {num: 1, den: 2});            // a sub-frame half-way through frame 10
console.log(clock.alpha(120));             // how far it is between two ticks of 1/120 s
```

## Core compatibility at engine boundaries

The build stamps the core version it was built for into `@margoengine/math/mesh`, the one entry that reads an engine: `meshWorldMatrix(engine, mesh)` checks the engine's core before it reads the mesh. A mismatched core version, or a second core module in the page (two installs, or one bundled twice), throws MargoError `'version'` naming both cores and the package, with the help link https://margoengine.com/errors#version. The cure is one core: dedupe or rebuild the packages against the same core build (`npm ls @margoengine/core` lists the copies); do not catch the error and go on. The check keeps no global state, and importing an entry registers nothing and attaches nothing. Details: [One core per engine](../core/README.md#one-core-per-engine-version-checks-extension) in the core README. Every other entry (`.`, the vector, matrix, colour, geodesy, curve and `errors` entries and the rest) never touches an engine, carries no check and loads no core at runtime; `errors` and the shared types are what other packages and core itself import.

## Speed

Every class here assigns its fields in the constructor and declares none before it (`useDefineForClassFields: false`). A number field declared first would start as `undefined`, and V8 would then allocate on each write of a fraction: 10,000 `quaternion.setFromEuler(euler)` calls took 0.29 ms this way and 0.48 ms before on the machine that measured it (a one-off measurement; no benchmark script in the repository repeats it), so reuse one `Euler` and one `Quaternion` in a loop:

```ts
import { Euler, Quaternion } from '@margoengine/math';

const euler = new Euler(),
  quaternion = new Quaternion();
for (let i = 0; i < 10000; i++) quaternion.setFromEuler(euler.set(0.3, i * 0.01, 0.2));
```

`setFromEuler` reads each angle once and forms the four shared pair products once: 12 multiplies instead of 16, with the same grouping and the same bits.
