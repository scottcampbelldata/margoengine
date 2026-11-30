# @margoengine/physics2d

Import `margoengine/physics2d` from the `margoengine` package, or `@margoengine/physics2d` from this package alone; the two are the same module. Neither is on npm yet: the [Install](../../README.md#install) section lists the two routes that work today (run in a clone, or install local tarballs).

2D rigid-body physics for Margo Engine on its own 2D kernel (Rust compiled to Wasm with SIMD): a fixed-step engine plugin with interpolation, bodies that drive sprites, box, circle, capsule, polygon (convex or concave) and polyline colliders, joints, scene queries, collision and contact force events, sensors, collision groups, continuous collision, a character controller and tile map colliders in one call. Nothing else to install: the kernel's WebAssembly is a file of this package, `dist/physics2d.wasm`.

World units are sprite pixels, y points down and angles are radians, clockwise on screen. `pixelsPerMeter` (default 32) maps them to the kernel's metres, so a 16 pixel tile is half a metre. Mass, density, force and impulse use kernel units (kilograms, metres, seconds).

```ts
import {Physics2D} from 'margoengine/physics2d';

await Physics2D.load();
const physics = new Physics2D(null); // or new Physics2D(engine, ...) to step with the engine

// A tile map: tiles with collision shapes (or a `solid: true` property) become one fixed body.
physics.addTileMap({
  tileWidth: 16, tileHeight: 16,
  tilesets: [{firstGid: 1, tileCount: 1, tileWidth: 16, tileHeight: 16, tiles: [{id: 0, properties: {solid: true}}]}],
  layers: [{type: 'tile', name: 'ground', width: 8, height: 4, data: new Uint32Array(32).fill(1, 24)}],
});

// A body that drives a sprite: each frame the interpolated pose is written to sprite.x, sprite.y and sprite.rotation.
const sprite = {x: 64, y: 0, rotation: 0};
const crate = physics.addBody(sprite, {colliders: {shape: 'box', width: 16, height: 16, restitution: 0.2}});
physics.on('contactstart', ({bodyA, bodyB}) => {});
physics.update(1 / 60); // or let the engine call it every frame
crate.applyImpulse([0, -2]);
physics.raycast([64, 0], [0, 1])?.point;

// A hinge with limits, and a character on a kinematic body.
const pole = physics.addBody(null, {type: 'fixed', position: [32, 8], colliders: []});
physics.addJoint(pole, crate, {type: 'revolute', anchorB: [-8, 0], limits: [-1, 1]});
const hero = physics.addBody({x: 20, y: 40, rotation: 0}, {type: 'kinematicPosition', colliders: {shape: 'capsule', radius: 5, height: 20}});
const controller = physics.createCharacterController(hero, {snapToGround: 2});
physics.on('beforestep', dt => controller.move([60 * dt, 200 * dt]));
```

It exports `Physics2D`, `Body2D`, `Joint2D`, `CharacterController2D`, `interactionGroups` and `tileMapColliders`, the collider list `addTileMap` builds. `addTileMap` accepts a `TileMapData` from `@margoengine/tilemap`, or any object of the `TileMapSource` shape. Whole-cell solid tiles merge into outline loops so bodies slide across tile seams without catching; other collision shapes (rectangles, ellipses, polygons, polylines), tile flips and layer offsets are kept. Very fast bodies on a tile map need `ccd: true`, because outlines have no thickness.

**One load per app.** `await Physics2D.load()` compiles the kernel, then `new Physics2D(engine)` stays synchronous. Later calls resolve at once, calls during a load share it, a failed load is tried again by the next call, and `{signal}` stops one caller's wait; when no other call waits on the load, it also cancels the download. The loader is a dynamic import and the Wasm a separate file (`dist/physics2d.wasm`) that bundlers emit as an asset and the browser compiles while it downloads when served as `application/wasm`. `{wasm}` points at another copy: a URL (your server or a CDN), a fetched `Response`, its bytes or a compiled `WebAssembly.Module`. It must be the bundled build; any other Wasm rejects with a `MargoError` of code `failed`, as does a missing file, and nothing is loaded. The package carries two builds of the kernel, each a file of its own: `dist/physics2d.wasm` with Wasm SIMD and `dist/physics2d-scalar.wasm` for engines that cannot compile it. `Physics2D.load()` probes the engine and fetches the one it can run (`load({simd: false})` forces the scalar one, to test it; `wasm` still names any file yourself, and a page then loads whichever you name). They are one kernel and step a world to the same bits, which a test holds on the hash of a 600-step world's snapshot; the scalar build takes its square roots from integer arithmetic that matches the hardware instruction bit for bit, and is larger and slower, never different.

```ts
import {Physics2D} from '@margoengine/physics2d';

// The package's own copy found through Node's resolver; in a page, pass the URL your server or CDN serves it from.
const wasm = new URL('physics2d.wasm', import.meta.resolve('@margoengine/physics2d'));
await Physics2D.load({wasm, signal: AbortSignal.timeout(30_000)});
const physics = new Physics2D(null, {gravity: [0, 320]});
physics.dispose();
```

`body.maxAngularSpeed` caps a body's spin (default 0, none: Rapier's default cap, which its `allowFastRotation` lifts, is not needed because a fast spinner with `ccd` is swept along its turn). `physics.setSolver({ maxCcdSubsteps: n })` lets a `ccd` body keep going after an impact inside one step, up to `n` impacts (default 1: it stops where it touches; 0 turns continuous collision off). `body.additionalSolverIterations = n` gives the body's island `n` more substeps each step (Rapier's `additional_solver_iterations`: solved as a world at that substep count would solve it, the other islands untouched). `body.additionalPgsIterations = n` gives the body's island `n` more solver passes each substep over its own contacts and joints (Rapier's `additional_pgs_iterations`; the island runs the most any of its awake bodies asks for, no other island is touched, and with none asking the step is unchanged). `body.enabled = false` takes a body out of the simulation (it keeps its pose and velocity, touches nothing, no query finds it, its joints rest) and `true` puts it back. `body.setAdditionalMassProperties(mass, centre, inertia)` adds a solid to what the colliders weigh by the parallel axis theorem (the older `additionalMass` adds in proportion), and `raycastAll(origin, direction)` lists every collider a ray meets, nearest first, and a filter's `excludeCollider` leaves one collider out where `exclude` leaves a body. Queries (`raycast`, `overlapPoint`, `overlapShape`, `castShape`) see every collider added or moved since the last step, and a `teleport` or `moveTo` at once. `castShape` and `overlapShape` take a box, circle, capsule, segment or a convex polygon of at most 8 points.

Apache-2.0. Optional, tree-shakable package; core peer: ^1.0.0. The kernel is Margo's own, written from papers (`docs/clean-room.md`); it holds no third-party code.

Build and unit tests: npm test --workspace @margoengine/physics2d

## Parity with Rapier 2D

`Physics2D` runs on Margo's own 2D kernel (`kernel/`, Rust to Wasm); it no longer uses Rapier. The capabilities below are listed from Rapier 2D's public user guide (rapier.rs/docs), never from its source. Status: **full** (kernel, facade and a test), **partial** (what is missing is named), **missing**. Docs: [limits](../../docs/limits.md), [known bugs](../../docs/known-bugs.md).

| Area | Rapier 2D capability | Where in Margo | Status |
| --- | --- | --- | --- |
| Shapes | ball, cuboid, capsule, segment | `box`, `circle`, `capsule`, `segment` colliders | full |
| Shapes | convex polygon, convex decomposition of concave or large input | `polygon` (convex hull to 8 corners; concave or larger split by ear clipping and Hertel-Mehlhorn) | full |
| Shapes | polyline | `polyline` (chains with ghost vertices: bodies slide over the joins) | full |
| Shapes | triangle, round (border radius) cuboid, triangle and convex polygon, trimesh with its flags | `triangle`, `borderRadius` on `box`, `polygon` and `triangle`, `trimesh` (triangles by index, `fixInternalEdges` and the clean-up flags) | full |
| Shapes | heightfield, halfspace, compound, voxels, shared shapes | `heightfield` (a smooth chain), `halfspace` (a polygon 200,000 units across), `compound` (parts with their own placement), `voxels` (merged outlines for contact, the cells themselves for queries); shape options are plain values, so one can be reused on any number of colliders | full, with the accepted differences in limits |
| Shapes | oriented (one-sided) polyline | `polyline` with `oneSided: true` | full |
| Collision | broad phase, narrow phase, manifolds, islands, sleeping | kernel box tree, SAT and clipping, SIMD solver | full |
| Collision | continuous collision detection | `ccd` against fixed, kinematic and dynamic bodies (a dynamic one it meets is put back to the same time) | full |
| Collision | soft CCD (a prediction distance per body) | `softCcd` (world units a body's contacts reach ahead) | full |
| Collision | sensors | `sensor: true` (senses fixed and kinematic bodies too) | full |
| Collision | collision groups, solver groups, active collision types | `collisionGroups`, `solverGroups`, `activeCollisionTypes` | full |
| Collision | collision events, contact force events | `contactstart`, `contactend`, `intersectionstart`, `intersectionend`, `contactforce` (`contactForceThreshold`) | full |
| Collision | physics hooks (filter and modify contact pairs, one-way platforms) | `physics.hooks = {filterPair, filterIntersection, modifyContact}` for colliders with `hooks` set (`filterPair` for a pair of solids, `filterIntersection` for a pair with a sensor in it; `collider.setActiveHooks` changes what a collider asks); `oneWay`, `friction`, `restitution`, `tangentVelocity` (conveyors), `solverActive` per contact | full |
| Queries | ray cast with normal (solid or not), every hit along a ray (`raycastAll`, nearest first), point, shape intersection, shape cast, project point, box intersection, filters | `raycast`, `overlapPoint`, `overlapShape`, `castShape`, `projectPoint`, `intersectionsWithBox`, `QueryFilter2D` | full |
| Queries | contact pairs of a collider, the contact between two colliders, intersection pairs of sensors | `contactPairs(collider)`, `contactPair(a, b)`, `intersectionPair(a, b)`, `intersectionPairsWith(collider)` | full |
| Bodies | dynamic, fixed, kinematic position, kinematic velocity | `type` | full |
| Bodies | damping, gravity scale, locked rotation, can sleep, dominance, body type changes | `BodyOptions2D`, the same names as setters on `Body2D`, `setType` | full |
| Bodies | forces, torques, impulses (at the centre or a point), forces at a point, resetting the torque or both, velocities, wake and sleep | `applyForce`, `applyForceAtPoint`, `applyTorque`, `applyImpulse`, `applyImpulseAtPoint`, `applyTorqueImpulse`, `resetForces`, `resetTorques`, and the velocity setters | full |
| Colliders | rolling resistance (Box2D): a contact resists the bodies' relative turn by up to a coefficient times its normal force times the rolling radius, so a rolling ball slows and stops and holds on a gentle slope | `rollingResistance` on a collider, `setRollingResistance`, `rollingResistance()`; of two colliders the larger applies | full |
| Collision | a contact's start with its normal, points and approach speed (Box2D's hit events, Planck.js's world manifold, Matter.js's collision) | `contactstart`'s `contact` (a `ContactPair2D`), `ContactPair2D.approachSpeed` | full |
| Bodies | sleep and wake events (Matter.js's `sleepStart`, `sleepEnd`; Box2D's move events' fell-asleep flag) | `physics.on('sleep' \| 'wake', ({body}) => ...)`, watched only while a listener is on | full |
| Bodies | explosions (Box2D): a radial push by the width a shape shows the blast, with a falloff and a filter | `physics.explode({position, radius, falloff, impulsePerLength, filter})`, which returns the colliders it pushed | full |
| Tools | composites (Matter.js): stack, pyramid, chain, mesh, Newton's cradle, car, soft body, a group that moves, turns and removes as one | `@margoengine/physics2d/composites` (`stack`, `pyramid`, `chain`, `mesh`, `newtonsCradle`, `car`, `softBody`, `Composite2D`) | full |
| Bodies | additional mass | `additionalMass` | full |
| Bodies | locked translation axes, locked rotation after creation | `lockTranslation` (an exact joint constraint that follows teleports), `lockRotation(locked)` | full |
| Colliders | collision types, events and the contact force threshold, changed after creation | `setActiveCollisionTypes`, `setActiveEvents`, `setContactForceEventThreshold` and their readers | full |
| Joints | fixed, revolute, prismatic, rope, spring, limits, motors in the force or the acceleration model (`motor: {model}`; the force model is the default, the acceleration model per unit of effective mass so a light body and a heavy one follow it alike), contacts between jointed bodies | `addJoint` | full |
| Joints | a joint's reaction force and torque; breaking on a force or torque threshold, with an event (Box2D's joint force threshold) | `joint.force`, `joint.torque`; `breakForce`, `breakTorque` and the `jointbreak` event | full |
| Joints | mouse joint (Box2D, Planck.js), mouse constraint (Matter.js): a body pulled to a moving target by a spring of its own frequency, capped at a force | `type: 'target'` (`target`, `hertz`, `damping`, `maxForce`), `joint.setTarget` | full |
| Joints | motor joint (Box2D, Planck.js): a body driven by force to an offset and angle from another, capped; friction joint (Box2D, Planck.js): a top-down ground's friction, the relative speed and spin held at zero up to a force and torque | `type: 'motor'` (`linearOffset`, `angularOffset`, `maxForce`, `maxTorque`, `correctionFactor`, default 0.3), `type: 'friction'` (`maxForce`, `maxTorque`). A motor joint is a velocity servo: capped below what stopping in time needs, it overshoots and swings about its offset, as Box2D's does; give it the force to spare or a lower `correctionFactor` | full |
| Joints | wheel joint (Box2D, Planck.js): a wheel on a line with a suspension spring of a frequency, travel limits and a motor on its turn | `type: 'wheel'` (`axis`, `hertz` default 1, `damping` default 0.7, `limits`, `motor`), `setLimits`, `setMotor` | full |
| Joints | distance joint (Box2D, Planck.js): a length held rigidly or by a spring of a frequency, between a minimum and a maximum, with a motor on it | `type: 'distance'` (`length` default the anchors' distance now, `spring: {hertz, damping}`, `limits`, `motor`), `setLimits`, `setMotor` | full |
| Joints | pulley joint (Box2D, Planck.js): a rope over two pulleys fixed in the world, with a ratio for a block and tackle | `type: 'pulley'` (`groundA`, `groundB`, `ratio` default 1, `length` default the strands' lengths now); `force` reads the pull on B | full |
| Joints | gear joint (Planck.js): two revolute or prismatic joints geared at a ratio (meshing gears, rack and pinion), wound past any number of turns | `type: 'gear'` (`jointA`, `jointB`, `ratio` default 1); each joint's carrier is a fixed body; removing either joint removes the gear | full for fixed carriers (Planck's also runs on moving ones) |
| Joints | soft weld (Box2D, Planck.js): a weld as a spring on its point and its angle | `type: 'fixed'` with `linearHertz`, `angularHertz`, `linearDampingRatio`, `angularDampingRatio` (default 0, 0, 1, 1: rigid) | full |
| Joints | generic joint (any mix of the x, y and angle locks, in turned frames), pin-slot | `type: 'generic'`, `type: 'slot'` | full |
| Joints | multibody joints: joint space, joint motors and limits, kinematics, inverse kinematics | `addArticulation` (`Articulation2D`: positions and velocities, motors, limits, forward and inverse kinematics, Jacobian) over exact maximal-coordinate trees: chains and branched trees solve in one sweep, so a 1000:1 mass ratio across a branch keeps every joint closed | full, see limits |
| Tools | PID controller | `PidController2D` | full |
| Character | kinematic character controller: slide, autostep (`maxHeight`, `minWidth`, `includeDynamic`), snap to ground, slope climb and slide, push dynamic bodies, up vector, a query filter (`filter` option, `move(delta, filter)`) | `createCharacterController` | full |
| World | fixed timestep, interpolation, determinism (bit-identical native and Wasm) | `Physics2D`, kernel tests | full |
| World | snapshots (serialise and restore the world) | `snapshot()`, `restore()`: a restored world steps bit for bit as the original | full |
| World | debug render data: shapes, joints, contacts, boxes, body axes, solver contacts, a colour style (`rgba` a line) and a body filter | `debugRender({axes, solverContacts, style, filter})` | full |
| Tools | tile map and sprite outline colliders | `addTileMap`, `outlineColliders` | full |

## Lists of what a world holds

`physics.getBodies()`, `getColliders()` and `getJoints()` list what the world holds (bodies and joints in the order they were added, colliders in the order their shapes were made), and `bodyCount`, `colliderCount` and `jointCount` count them; a removed body leaves the lists with its colliders and joints. Any number of worlds run side by side in the one Wasm instance, each with its own `name` and nothing shared:

```ts
import {Physics2D} from 'margoengine/physics2d';

await Physics2D.load();
const earth = new Physics2D(null, {gravity: [0, 400]});
const moon = new Physics2D(null, {gravity: [0, 40], name: 'moon'});
const stone = earth.addBody(null, {colliders: {shape: 'circle', radius: 1}});
moon.addBody(null, {colliders: {shape: 'circle', radius: 1}});
earth.step();
moon.step();
console.log(earth.bodyCount, moon.bodyCount, earth.getColliders().length, stone.position[1] > 0); // 1 1 1 true
earth.dispose();
moon.dispose();
```

## Solver settings

`physics.setSolver(options)` changes the solver and `physics.solver` reads it, with the names the 3D world uses: `substeps` a step (default 4), `iterations` (pushing passes a substep, each followed by as many relaxing ones, default 1), the contact spring `contactHertz` and `contactDamping`, `contactMaxPush` (the fastest a depth is pushed out), `restitutionThreshold` (under this approach speed a contact does not bounce), `sleepThreshold` and `sleepTime` with `canSleep`, `blockSolver` (Rapier's block solver: the two points of a contact solved together as one 2 by 2 problem, on by default; off, one point at a time), the joint spring `jointHertz`, `jointDamping`, `jointMaxPush` with `jointGeometricStiffness`, `maxCcdSubsteps` (how many impacts continuous collision handles in a step: default 1, 0 for off; see below), the sweep's `minCcdDt`, `ccdTolerance` and `ccdMaxAdvances` with the 3D world's names and meanings, `warmStart` (the share of last step's contact impulses a step starts from, 0 to 1, default 1), `allowedPenetration` (how deep a contact may overlap before it is pushed apart, default 0), `predictionDistance` (how far apart two colliders get contact points, default 2 cm) and a contact spring for contacts with fixed and kinematic bodies, `staticContactHertz` and `staticContactDamping` (default `null`: the contact spring; a softer one lets bodies settle into the ground while stacks keep the stiff spring). Speeds and distances are in world units. A name left out keeps its value, and a refused one (a count that is not a whole number from 1 to 65535 (0 to 65535 for `maxCcdSubsteps`), a negative or non-finite number, a `warmStart` outside 0 to 1) throws a `RangeError` and changes nothing. The settings are part of a snapshot.

```ts
import {Physics2D} from 'margoengine/physics2d';

await Physics2D.load();
const physics = new Physics2D(null);
physics.addBody(null, {type: 'fixed', position: [0, 100], colliders: {shape: 'box', width: 1000, height: 20}});
physics.addBody(null, {position: [0, 80], colliders: {shape: 'box', width: 20, height: 20}});
physics.setSolver({substeps: 8, blockSolver: false, allowedPenetration: 0.5, staticContactHertz: 10});
for (let i = 0; i < 30; i++) physics.step();
const {substeps, blockSolver, staticContactDamping} = physics.solver;
console.log(substeps, blockSolver, staticContactDamping, physics.counts.blockSolves); // 8 false null 0
physics.dispose();
```

## Casts, projections and continuous collision

`castShape(shape, position, direction, maxDistance, filter, rotation, {targetDistance, stopAtPenetration})` slides a shape until it is `targetDistance` from a collider (default 0: touching) and returns the hit with the closest points of both shapes (`witnessA`, `witnessB`), their normals, the `gap` between them and a `status`; with `stopAtPenetration` false, a collider the shape already overlaps and is leaving is not a hit. `projectPoint(point, filter, solid)` puts a point inside a collider on its own spot (`solid`, the default) or on the nearest point of its surface. A body with `ccd` is stopped by what it would pass through in a step; `setSolver({maxCcdSubsteps: n})` lets it bounce off up to `n` impacts inside one step.

```ts
import {Physics2D} from 'margoengine/physics2d';

await Physics2D.load();
const physics = new Physics2D(null, {gravity: [0, 0], pixelsPerMeter: 1});
physics.addBody(null, {type: 'fixed', position: [0, 0], colliders: {shape: 'box', width: 20, height: 2}});
const hit = physics.castShape({shape: 'circle', radius: 0.5}, [0, 5], [0, -1], 20, undefined, 0, {targetDistance: 0.25});
console.log(hit?.distance, hit?.gap); // 3.25 0.25: stopped a quarter above the box's top face
console.log(physics.projectPoint([0.5, 0.2], undefined, false)?.point); // [0.5, 1]: the top face, not the point itself
physics.dispose();

// A ball at 1000 m/s between two thin walls 6 m apart: with 4 impacts a step it bounces three times inside the one step.
const corridor = new Physics2D(null, {gravity: [0, 0], pixelsPerMeter: 1});
for (const x of [-3, 3]) corridor.addBody(null, {type: 'fixed', position: [x, 0], colliders: {shape: 'box', width: 0.1, height: 10, restitution: 1}});
corridor.setSolver({maxCcdSubsteps: 4});
const ball = corridor.addBody(null, {ccd: true, linearVelocity: [1000, 0], colliders: {shape: 'circle', radius: 0.1, restitution: 1}});
corridor.step();
console.log(Math.round(ball.position[0] * 10) / 10, ball.linearVelocity[0]); // 0.4 -1000: now going left
corridor.dispose();
```

## What a step did and how long it took

`physics.counts` reads the work the last step did as whole numbers that do not depend on the machine: `awake` bodies, `islands` (groups of dynamic bodies with an awake body in them; a fixed body is no island and a sleeping group is no work), `boxesCompared`, `pairs`, `manifolds`, `coldPoints` (manifold points that found no point in the last manifold and start with no impulse), `contactsSolved`, `blockSolves` and `sequentialSolves` (two-point contacts solved together or one point at a time), `colours` and `uncoloured`, `treeJoints`, `events` and `steps`. `physics.timing` reads how long the phases took in milliseconds, Rapier's `timingStep` and its siblings: `step` is the whole of it, then `begin`, `broad`, `narrow`, `islands`, `solver`, `ccd` and `events`, which add up to it; `assembly`, `resolution`, `update` and `writeback` split `solver` and `ccdBroad`, `ccdToi` and `ccdSolver` split `ccd`, as sums over the substeps and the bodies. Everything reads zero before the first step. The clock is not part of the world: a snapshot and the replay hash leave timings out, and two worlds built the same way give the same counts.

```ts
import {Physics2D} from 'margoengine/physics2d';

await Physics2D.load();
const physics = new Physics2D(null);
physics.addBody(null, {type: 'fixed', position: [0, 100], colliders: {shape: 'box', width: 1000, height: 20}});
for (let i = 0; i < 4; i++) {
  physics.addBody(null, {position: [0, 70 - i * 21], colliders: {shape: 'box', width: 20, height: 20}});
}
for (let i = 0; i < 30; i++) physics.step();
const {awake, islands, contactsSolved, steps} = physics.counts;
console.log(awake, islands, contactsSolved > 0, steps); // 4 1 true 30
console.log(physics.timing.step >= physics.timing.solver); // true
physics.dispose();
```

## Triangle meshes

A `trimesh` collider takes triangles by index into its vertices. Each triangle collides alone, so a body sliding over the
edge two triangles share can catch on it; `fixInternalEdges: true` joins them into one solid for contacts (Rapier's
`TriMeshFlags.FIX_INTERNAL_EDGES`, which in Rapier 2D changes nothing: its box catches on the same strip with the flag or
without it). A shared edge then makes no contact, and a contact on a triangle takes only the normals the mesh's outline has
there, so boxes and balls slide across the joins and still meet the mesh's real corners. Shared edges are found by exact
positions. The clean-up flags run first, in Rapier's order: `mergeDuplicateVertices`, `deleteDegenerateTriangles` (a flat
triangle otherwise collides along its line, as in Rapier), `deleteDuplicateTriangles` and `deleteBadTopologyTriangles`.
All are off by default.

```ts
import { Physics2D } from '@margoengine/physics2d';

await Physics2D.load();
const physics = new Physics2D(null, { pixelsPerMeter: 100 });
const vertices: [number, number][] = [],
  indices: number[] = [];
for (let i = 0; i <= 20; i++) vertices.push([i * 50, 0], [i * 50, 100]);
for (let i = 0; i < 20; i++) indices.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
physics.addBody(null, { type: 'fixed', colliders: { shape: 'trimesh', vertices, indices, friction: 0, fixInternalEdges: true } });
const box = physics.addBody(null, {
  position: [30, -10],
  linearVelocity: [200, 0],
  colliders: { shape: 'box', width: 20, height: 20, friction: 0 },
});
for (let i = 0; i < 120; i++) physics.step();
console.log(Math.round(box.linearVelocity[0]), Math.abs(box.rotation) < 0.05); // 200 true
physics.dispose();
```

## Vehicles (`@margoengine/physics2d/vehicle`)

`new Vehicle2D(physics, chassis, { wheels })` is Rapier's ray cast vehicle seen from the side: a hill-climb car, a cart or
a truck. Each wheel casts a ray from its `position` on the chassis along its `direction` (default down on screen); a
spring (`suspensionStiffness`, default 5.88 as Rapier's) and dampers (`suspensionCompression` 0.83, `suspensionRelaxation`
0.88) on the suspension (`suspensionRestLength` default 0.3 m, `maxSuspensionTravel` 5 m, `maxSuspensionForce` 6000 N) hold
the chassis up, and the tyre drives and brakes along the ground inside what its load can hold (`frictionSlip`, default
10.5). `engineForce` and `brake` (newtons per wheel, or `setInput({ throttle, brake })` against `maxEngineForce` and
`maxBrakeForce`) drive it; `speed` is the chassis's speed along `forward` (Rapier's `currentVehicleSpeed`), and
`vehicle.wheel(i)` gives `inContact`, `contactPoint`, `contactNormal`, `ground`, `hardPoint`, `suspensionLength`,
`suspensionForce`, `forwardImpulse` and the wheel's `rotation`; `wheelCenter(i)` is where to draw it. The pushes are held on
the chassis (and on a dynamic body under a wheel, unless `groundReaction: false`) as forces over each step, so they act in
every substep as gravity does. There is no steering and no sideways grip: in a side view the axle points out of the screen.
`body.inertia` reads a body's moment of inertia (Rapier's `principalInertia`).

```ts
import { Physics2D } from '@margoengine/physics2d';
import { Vehicle2D } from '@margoengine/physics2d/vehicle';

await Physics2D.load();
const physics = new Physics2D(null, { pixelsPerMeter: 1 });
physics.addBody(null, { type: 'fixed', position: [0, 1], colliders: { shape: 'box', width: 400, height: 1 } });
const chassis = physics.addBody(null, {
  position: [0, -0.2],
  colliders: { shape: 'box', width: 2, height: 0.5, mass: 800 },
});
const wheel = (x: number) => ({
  position: [x, 0.25] as [number, number],
  radius: 0.3,
  suspensionStiffness: 40,
  suspensionCompression: 4,
  suspensionRelaxation: 4,
});
using car = new Vehicle2D(physics, chassis, { wheels: [wheel(-0.8), wheel(0.8)] });
for (let i = 0; i < 60; i++) physics.step(); // settles on its springs
car.setInput({ throttle: 1 });
for (let i = 0; i < 120; i++) physics.step();
console.log(car.speed > 2, car.wheel(0).inContact); // true true
physics.dispose();
```

## Composites (`@margoengine/physics2d/composites`)

Matter.js's `Composites`, as functions that take the world and return a `Composite2D` (its `bodies` and `joints`, which
`translate`, `rotate` and `remove` as one; `using` removes it): `stack` (a grid of cells, each body from a callback that
may leave a cell empty), `pyramid` (Box2D's pyramid: a base row and one fewer a row up, each half a cell in), `chain`
(each body joined to the next at two anchors, by a revolute joint or any link), `mesh` (a full stack's neighbours joined,
cross-braced if asked; a spring's rest length defaults to the gap), `newtonsCradle`, `car` (a box on two wheel joints with
a suspension) and `softBody` (circle particles meshed by springs of a frequency on a particle's mass). The cradle's balls
hang 3 cm apart by default: two shapes get a contact within 2 cm, and touching balls are solved together in one step and
share the blow (as in Box2D and Rapier), where balls a gap apart strike one by one, as in an ideal cradle.

```ts
import { Physics2D } from '@margoengine/physics2d';
import { newtonsCradle, pyramid, softBody } from '@margoengine/physics2d/composites';

await Physics2D.load();
const physics = new Physics2D(null, { pixelsPerMeter: 1 });
physics.addBody(null, { type: 'fixed', position: [0, 0.5], colliders: { shape: 'box', width: 40, height: 1 } });
pyramid(physics, {
  position: [-5, 0],
  base: 6,
  cell: [0.5, 0.5],
  body: () => ({ colliders: { shape: 'box', width: 0.5, height: 0.5 } }),
});
softBody(physics, { position: [5, -3], columns: 4, rows: 4, radius: 0.1 });
const cradle = newtonsCradle(physics, { position: [0, -6], radius: 0.1, length: 2 });
const [, first] = cradle.bodies; // bodies[0] holds the pivots
first.teleport([-2 * Math.sin(0.5), -6 + 2 * Math.cos(0.5)], 0.5); // swing it out with its arm
for (let i = 0; i < 120; i++) physics.step();
console.log(cradle.bodies.length, Math.abs(cradle.bodies[5].linearVelocity[0]) > 1); // 6 true
physics.dispose();
```

## Forces at a point, locked rotation and collider settings

`body.applyForceAtPoint(force, point)` holds a force that acts every step and turns the body by the arm from its centre of mass, as Rapier's `addForceAtPoint` does; `resetTorques()` clears the turning and keeps the push, `resetForces()` clears both. `body.lockRotation(locked = true)` holds the angle and takes the spin away until `lockRotation(false)`. A collider's `setActiveCollisionTypes(bits)` chooses the pairs it meets (1 dynamic with dynamic, 2 dynamic with kinematic, 4 dynamic with fixed, 8 kinematic with kinematic, 16 kinematic with fixed, 32 fixed with fixed; the default is 7), `setActiveEvents({collision, contactForce})` the events it asks for, and `setContactForceEventThreshold(newtons)` how hard a contact must press to raise `contactforce`.

```ts
import { Physics2D } from '@margoengine/physics2d';

await Physics2D.load();
const physics = new Physics2D(null, { pixelsPerMeter: 1, gravity: [0, 0] });
const disc = physics.addBody(null, { colliders: { shape: 'circle', radius: 1, mass: 2 } });
disc.applyForceAtPoint([0, 4], [1, 0]); // pushes at 2 m/s^2 and turns at 4 rad/s^2
physics.step();
disc.resetTorques(); // the push goes on, nothing turns it any more
disc.lockRotation(); // and the angle is held whatever pushes at it
console.log(disc.linearVelocity, disc.angularVelocity);
physics.dispose();
```

A collider's outline can change after it is made: `collider.setShape(shape)` takes any shape a collider is
made with (`circle`, `box`, `capsule`, `segment`, `triangle`, convex or concave `polygon`, `polyline`, `trimesh`,
`heightfield`, `compound`, `voxels` or `halfspace`), at the collider's own offset and turn. Its material, density, mass mode
and filtering stay, the body's mass follows the new outline, and active contact pairs are carried across the swap without
raising a duplicate start event, as Rapier's `setShape` does.

```ts
import { Physics2D } from '@margoengine/physics2d';

await Physics2D.load();
const physics = new Physics2D(null, { pixelsPerMeter: 1 });
const body = physics.addBody(null, { colliders: { shape: 'box', width: 0.5, height: 0.5, density: 2 } });
body.colliders[0].setShape({ shape: 'circle', radius: 0.6 });
console.log(body.mass.toFixed(3)); // '2.262': 2 kg/m^2 over a disc of 0.6 m
physics.dispose();
```

A contact combines two colliders' friction and restitution by their combine rules, as Rapier's do:
`CoefficientCombineRule2D.Average` by default, or `Min`, `Multiply`, `Max`, `ClampedSum` (the sum held to 0 to 1) or
`GeometricMean`; of two colliders' rules the later in that list wins. Set them with the `frictionCombineRule` and
`restitutionCombineRule` options or `setFrictionCombineRule` and `setRestitutionCombineRule`. A ball of restitution
0.8 on a floor of 0 bounces at 0.4 by the average; give the ball `Max` to bounce at 0.8.

```ts
import { CoefficientCombineRule2D, Physics2D } from '@margoengine/physics2d';

await Physics2D.load();
const physics = new Physics2D(null, { pixelsPerMeter: 1 });
const ball = physics.addBody(null, {
  colliders: { shape: 'circle', radius: 0.25, restitution: 0.8, restitutionCombineRule: CoefficientCombineRule2D.Max },
});
console.log(ball.colliders[0].restitutionCombineRule() === CoefficientCombineRule2D.Max); // true
physics.dispose();
```

`contactSkin` (or `setContactSkin`) is Rapier's contact skin: the collider's contacts start that much farther out and
the solver holds it that far off what it touches, so two colliders rest the sum of their skins apart. It is in world
units, and queries still meet the outline itself.

```ts
import { Physics2D } from '@margoengine/physics2d';

await Physics2D.load();
const physics = new Physics2D(null, { pixelsPerMeter: 1 });
const crate = physics.addBody(null, { colliders: { shape: 'box', width: 1, height: 1, contactSkin: 0.02 } });
crate.colliders[0].setContactSkin(0.05); // rests 5 cm off what it lands on
console.log(crate.colliders[0].contactSkin().toFixed(2)); // '0.05'
physics.dispose();
```

A collider moves on its body after it is made: `setTranslationWrtParent([x, y])` and `setRotationWrtParent(angle)`, in
the body's frame, as Rapier's; the body's mass and centre of mass follow. `translationWrtParent()` and
`rotationWrtParent()` read the place back.

```ts
import { Physics2D } from '@margoengine/physics2d';

await Physics2D.load();
const physics = new Physics2D(null, { pixelsPerMeter: 1 });
const door = physics.addBody(null, { type: 'fixed', colliders: { shape: 'box', width: 2, height: 0.2 } });
door.colliders[0].setRotationWrtParent(Math.PI / 2); // the bar now stands
console.log(door.colliders[0].rotationWrtParent().toFixed(3)); // '1.571'
physics.dispose();
```

A collider's mass can be its own rather than its density's: `setMass(kilograms)` (or the `mass` option) holds whatever
the outline, its centre and inertia the outline's at that mass; `setMassProperties(mass, centre, inertia)` gives them
outright, the centre in the collider's frame; `setDensity` goes back; `mass()` reads it. As Rapier's.

```ts
import { Physics2D } from '@margoengine/physics2d';

await Physics2D.load();
const physics = new Physics2D(null, { pixelsPerMeter: 1 });
const crate = physics.addBody(null, { colliders: { shape: 'box', width: 1, height: 1 } });
crate.colliders[0].setMass(12);
crate.colliders[0].setShape({ shape: 'circle', radius: 2 }); // still 12 kg
console.log(crate.mass.toFixed(1)); // '12.0'
physics.dispose();
```

## Articulations

`physics.addArticulation(root, links)` joins bodies into a tree of revolute and prismatic joints and gives it a joint space: positions, velocities, motors, limits, forward and inverse kinematics.

```ts
import { Physics2D } from '@margoengine/physics2d';

await Physics2D.load();
const physics = new Physics2D(null, { gravity: [0, 0] });
const base = physics.addBody(null, { type: 'fixed', colliders: [] });
const link = (x: number) => physics.addBody(null, { position: [x, 0], colliders: { shape: 'box', width: 40, height: 6, collisionGroups: 0 } });
const [upper, lower] = [link(20), link(60)];
const arm = physics.addArticulation(base, [
  { body: upper, joint: { type: 'revolute', anchorChild: [-20, 0], limits: [-2.5, 2.5] } },
  { body: lower, parent: 0, joint: { type: 'revolute', anchorParent: [20, 0], anchorChild: [-20, 0], limits: [-2.5, 2.5] } },
]);
// Joint positions that put the lower arm's tip on a point, then let the motors take the arm there.
const { q, reached } = arm.solveIK(1, [20, 0], [50, 40]);
arm.driveTo(q);
for (let i = 0; i < 240; i++) physics.step();
console.log(reached, arm.pointAt(1, [20, 0]));
physics.dispose();
```

The links stay ordinary bodies and the kernel's joints hold them together, solved exactly in one sweep over the whole tree (Baraff 1996: sparse block elimination over the tree), so a 1000:1 mass ratio across a branch keeps every joint closed and contacts of any link act on the whole arm. Margo uses exact maximal-coordinate trees rather than reduced coordinates so that contacts stay in the one solver; [limits](../../docs/limits.md) has the measured accuracy against the closed forms and against Rapier 2D.

## Colliders from a sprite's alpha (`@margoengine/physics2d/outline`)

`outlineColliders(image, options)` turns the alpha of an image into colliders that follow what is drawn, holes and hollows included, so a ball can rest in a cup. `image` is RGBA8 straight alpha, row by row from the top: `ImageData` fits.

```ts
import { Physics2D } from '@margoengine/physics2d';
import { outlineColliders } from '@margoengine/physics2d/outline';

// Any drawing works; drawImage a sprite here.
const context = new OffscreenCanvas(64, 64).getContext('2d')!;
context.arc(32, 32, 24, 0, Math.PI * 2);
context.fill();
const imageData = context.getImageData(0, 0, 64, 64);

await Physics2D.load();
const physics = new Physics2D(null, { gravity: [0, 980] });
const colliders = outlineColliders(imageData, { friction: 0.4 });
physics.addBody(null, { type: 'fixed', colliders });
```

Pass `sprite` and the colliders land on the sprite's pivot and scale, and its `rect` picks the frame of an atlas: `physics.addBody(sprite, {colliders: outlineColliders(imageData, {sprite})})`. `traceOutlines(image, options)` gives the outlines alone, in pixels from the top left of the traced area, each with its holes.

| Option | Default | What it does |
| --- | --- | --- |
| `threshold` | 128 | Alpha from 1 to 255 that counts as solid; the edge is placed between pixels by their alpha |
| `tolerance` | 1 | Farthest the thinned outline may stray from the traced one, in pixels; 0 keeps every point off a straight line |
| `minArea` | 4 | Outlines and holes under this many square pixels are left out |
| `rect` | whole image | `[x, y, width, height]` in pixels |
| `sprite` | none | Places the colliders, as `addBody(sprite)` places a fitted box |
| `edges` | false | False gives filled convex `polygon` colliders; true gives one closed `polyline` per outline and hole, for fixed terrain |

Any other collider setting (`friction`, `restitution`, `sensor`, `density` and the rest) goes on every collider. Limits are in [docs/limits.md](../../docs/limits.md).

## Kernel development

The Rust kernel under `kernel/` is what the TypeScript facade above calls through `dist/physics2d.wasm` (its C interface is `kernel/src/api.rs`; rebuild the committed Wasm with `node scripts/wasm-blueprints.mjs --rebuild --only=physics2d-kernel`). Its world batches four
awake quad contacts through exact SIMD SAT and clipping. A rectangle certified from its current vertices and normals
uses support corners for SAT; separated cores can certify the original preferred clipped face from conservative
distance bounds. Uncertified cases use the complete closest-distance path. The
[floating-point proof](../../docs/architecture/physics2d-manifold-proof.md) describes the guards and fallback.
Other shapes, chains and short tails retain their collision paths. `manifold::collide_four` has a runnable Rust
example in [its API documentation](kernel/src/manifold/four.rs); every lane's manifold is bit-identical to the
scalar call, including signed zeros and unused point slots. Run the native and shipped Wasm checks from the root:

```sh
npm run test:physics2d-kernel
npm run check:rust-kernels -- --packages=physics2d
```

[Performance history](../../docs/whitepaper/perf-history.md) records the modest paired gain and the remaining Box2D
loss; the 0.35 ms narrow-phase target has not been met. Browser evidence covers Edge WebGPU/WebGL2 and Firefox
WebGL2; Firefox WebGPU has no adapter on the test installation.

Rapier 2D is not a dependency of this package. `tests/oracle-rapier.test.js` compares scenes with it live when `RAPIER2D_MODULE` names the `rapier.mjs` of a `@dimforge/rapier2d-compat` 0.21 you installed outside the repository (a black box, for comparison only); without it those tests are listed as not run.

### Checked Rust input

The raw Rust world and collision APIs return `Result<_, PhysicsError>`. Handle errors with `?` or inspect
`error.code()` and `error.help()`; the [input contract](../../docs/limits.md#own-2d-input-validation) lists the
codes and representability rules. This API belongs to `kernel/`; the TypeScript facade above
keeps its existing API and units.

```rust
use margoengine_physics2d_kernel::{
    error::PhysicsError,
    math::{V2, v2},
    shape::Core,
    world::{BodyDef, ShapeDef, World},
};

fn main() -> Result<(), PhysicsError> {
    let mut world = World::default();
    let body = world.create_body(&BodyDef {
        position: v2(0.0, 0.5),
        ..BodyDef::default()
    })?;
    let core = Core::rect(0.5, 0.5, V2::ZERO, 1.0, 0.0, 0.0)?;
    world.create_shape(body, core, &ShapeDef::default())?;
    world.step(1.0 / 60.0)?;

    let error = world.create_shape(body, core, &ShapeDef {
        density: f32::INFINITY,
        ..ShapeDef::default()
    }).unwrap_err();
    assert_eq!(error.code(), "PHYSICS2D_NOT_FINITE");
    assert_eq!(world.shapes.len(), 1); // The refused shape was never published.
    Ok(())
}
```

Body, shape and whole-chain creation refuse invalid input before publishing a partial result. Finite positive
density alone is insufficient: derived mass, inertia, centres and reciprocals must also remain representable.
The inverse metric's reciprocal and the reconstructed rounded origin are checked too. Finite friction coefficients
use an overflow-safe geometric mean; used cached normal impulses cannot be negative.
Contact normal/tangent metrics are checked before inversion, including sums of individually valid inverse masses.
Rotation normalization scales exceptional finite pairs to preserve their direction across overflow/underflow;
nonfinite integration arithmetic returns the coded error. A directly mutated zero body rotation is refused.
Genuine zero density or zero area retains its documented zero-mass behavior; positive mass or inertia rounded
to zero is refused. Before stepping, the world checks current public data and handles, including edits made
after creation. A reported arithmetic error during simulation does not promise rollback of the whole step.

Direct Rust `solver::solve` calls check the same current inputs and derived solver outputs. `World::step`
uses the private already-checked solver entry after its preflight, so a normal step checks each boundary once.
Unlike the world's nonpositive-step no-op, the direct solver requires a positive representable substep.

Collision calls (`collide`, `collide_coherent`, `collide_four` and `collide_smooth`) refuse nonfinite poses or
cutoffs and invalid current core data instead of indexing a missing face or returning an invented contact.
The existing [four-pair Rust doctest](kernel/src/manifold/four.rs) demonstrates the checked collision call.
Run `cargo test --locked --manifest-path packages/physics2d/kernel/Cargo.toml --doc` for both examples. Native
input/manifold regression commands are in [reproduce.md](../../docs/whitepaper/reproduce.md#own-2d-input-validation).
Input validation preserves the retained manifold reference and the prior valid hashes. The separate support
correction below intentionally re-pins the mixed scene. Owned-2D CCD is separate T-11 / 127.y work.

### Sustained contact support in the owned kernel

The default 3 m/s recovery cap limits recovery demand independently of sustained elastic support. The spring
root, four substeps, one pass and all accuracy thresholds remain unchanged. A certified supported contact path
uses a coupled equilibrium correction with physical masses; general graphs retain capped contact dynamics.
Sleep also observes the motion actually integrated, so relaxation cannot hide continuing correction.

The required 1:1000 centered contact stack now holds the same 3% spring-sag, 0.1 mm top drift, 10 mm post-one-second
creep and sleep predicates as 1:100. Run `cargo test --locked --manifest-path packages/physics2d/kernel/Cargo.toml --test world`.
All original physical bars remain required. The mixed-scene hash is deliberately re-pinned for this correction;
pyramid and joint-grid hashes stay unchanged. The [proof and method domain](../../docs/architecture/physics2d-support-proof.md)
distinguish axial support from the preserved soft model's [lateral bending limit](../../docs/architecture/physics2d-support-bending.md).
This is a correctness change; Box2D browser speed parity remains unproven.

The support planner rebuilds its current graph each frame and retains flat scratch buffers between steps.
It preserves contact order, eligibility decisions and floating arithmetic. Retained planner capacity follows
the largest body/contact counts seen by the world; changing component order cannot accumulate a separate
high-water allocation for every component. Accepted components still allocate local solve buffers.
The native `planner_allocations` example measures whole-step allocation requests on the unchanged 100-row
scene; [reproduce.md](../../docs/whitepaper/reproduce.md) records its paired-control procedure and timing limits.

The four-lane normal solver also omits finite predicates already implied by its exact caller expressions.
Its [IEEE proof](../../docs/architecture/physics2d-finite-certificates.md) states that contract and the checks
retained for mutable arithmetic, cap membership and scalar fallback. The compiled finite-predicate count
falls while all current hashes and physical bars remain unchanged; a browser speed gain is unproven.

Private broad-phase refits reuse the same call-stack input preflight while public bounds and every step
remain checked. The planner also skips pure eligibility predicates after rejecting a component, retaining
its entire traversal. The [frame-preparation proof](../../docs/architecture/physics2d-frame-preparation.md)
records exact work, accuracy and measurement limits; the Box2D browser loss remains open.

## Content Security Policy

Wasm initialization needs `'wasm-unsafe-eval'` in `script-src` on restricted pages and worker responses. Blocked compilation rejects with MargoError code `failed` and a help link. See [the exact header and package requirements](../../docs/csp.md).
