# @margoengine/cinematic

Virtual cameras with priorities and blends, framing, dolly tracks, group framing, camera noise, confiners and focus tracking, on top of damped follow, look-at and shake.

`Cinematic` and `CameraBrain` detach from the scene where their actual plugin
instance was registered. Direct disposal, removing the owning plugin or scene,
and engine disposal all release the registration. Repeated disposal preserves
same-name replacements. Both plugins can attach to another scene after disposal;
later cleanup follows that new registration.

Import `margoengine/cinematic` from the `margoengine` package, or `@margoengine/cinematic` from this package alone; the two are the same module. Neither is on npm yet: the [Install](../../README.md#install) section lists the two routes that work today (run in a clone, or install local tarballs).

`rig.setOrbitOffset(yaw, pitch, distance, height = 0)` writes the retained camera
offset in place from orbit angles (no new vector is created). The sandbox uses this
public method after its shared locomotion step.

A virtual camera with analytically integrated critically damped follow and look-at springs plus additive screen shake.

```ts
import {Cinematic} from 'margoengine/cinematic';
import {Engine} from 'margoengine/core';
import {boxGeometry} from 'margoengine/geometry';
import {PbrMaterial, createMesh} from 'margoengine/materials';
const engine = await Engine.create(document.querySelector('canvas')!);
const player = createMesh(engine, boxGeometry(0.5, 1.8, 0.5), new PbrMaterial()).root;
const rig = Cinematic.attach(engine, {offset: [0,3,6], damping: 6});
rig.follow(player);
rig.shake(0.2, 0.4);
```

follow accepts a live mesh from the attached engine or a world-position tuple. Mesh targets use world transforms. Shake amplitude is in world units and duration is seconds; it does not alter the settled spring position. The frame plugin owns camera position/target while attached, so disable competing camera controls. dispose detaches it.

Film time: `rig.advanceTime(delta)` is one frame of the rig with no draw (springs, shake, `rig.time`), so `seek` from
`@margoengine/cutscene/seek` starts a film scene where a continuous run's follow and shake are. A `CameraNoise` stage
moves its clock with `noise.advanceTime(delta)`; pass it to `seek` as an `extra` clock when no attached `CameraBrain`
runs it as a stage (the brain's own clock steps its stages).

Scope the rig with `using` (it calls `dispose()` and returns the camera to your controls):

```ts
import {Cinematic} from 'margoengine/cinematic';
import {Engine} from 'margoengine/core';
import {Physics} from 'margoengine/physics';
const engine = await Engine.create(document.querySelector('canvas')!);
await Physics.load();
const physics = Physics.attach(engine);
{
  using rig = Cinematic.attach(engine, {offset: [0, 3, 6]});
  rig.follow([0, 1.6, 0]);
  rig.update(1 / 60);
}
```

Errors name their fix: a bad argument throws `RangeError` or `TypeError` (for example `Invalid camera delta; pass a finite delta of 0 or more seconds`), and attaching a rig twice throws `MargoError` with code `attached`.

Set `ground: (x,z) => height` to keep the camera arm above a CPU heightfield.
`clearance` defaults to 0.65 world units. The rig checks both its desired arm and
the resulting damped/shaken camera, without changing your requested `offset`.
For a below-target orbit, it raises the rendered aim point by as much as the ground
lifted the camera, so terrain clearance preserves upward look instead of forcing the
view back down; shake and spring lag never move the aim point.
Six samples along each arm suit broad terrain; narrow ridges and buildings need
collision geometry. Heights must be finite. Ground handling is disabled by default.

Walls and ceilings: set `collide: (origin, direction, distance) => hitDistance | null`. Each frame
the rig asks for the first obstacle along the arm from the look-at point to the (damped, shaken,
ground-lifted) camera; on a hit the camera moves in at once to `clearance` short of it, and once the
arm is clear it eases back out at the follow damping. The spring state and your `offset` are
unchanged. The arrays passed in are reused each frame. Any scene query fits, for example a sphere
cast against the physics world (so the near plane does not clip into the wall):

```ts
const rig = Cinematic.attach(engine, {offset: [0, 3, 6], clearance: 0.3,
  collide: (o, d, max) => physics.shapeCast({shape: 'sphere', radius: 0.2}, [o[0], o[1], o[2]], [0, 0, 0, 1], [d[0], d[1], d[2]], {maxDistance: max, excludeDynamic: true})?.distance});
```

or `@margoengine/bvh`'s Raycaster (`firstHitOnly`, `far = max`) over the level. Exclude the followed
character from the query, and start it above the floor if the look-at point sits on it (the arm
starts at the target, usually the character's feet).

## Camera priorities and blends

`@margoengine/cinematic/brain` runs many virtual cameras and shows one. Every enabled `VirtualCamera` keeps moving; the `CameraBrain` puts the highest `priority` on screen and blends when that changes. Raise a priority to take the shot:

```ts
import {CameraBrain} from 'margoengine/cinematic/brain';
import {Engine} from 'margoengine/core';
const engine = await Engine.create(document.querySelector('canvas')!);
const brain = CameraBrain.attach(engine, {
  blend: {duration: 1.5},
  rules: [{from: 'wide', to: 'boss', duration: 0}],
});
brain.add({name: 'wide', priority: 10, position: [0, 8, 20], target: [0, 1, 0], fov: 50});
const boss = brain.add({name: 'boss', priority: 0, position: [3, 2, 6], target: [0, 2, 0], fov: 35});
brain.on('change', ({from, to}) => console.log(from?.name, 'to', to.name));
boss.priority = 20; // The next frame cuts to it, by the rule. Set it back and it blends out over 1.5 s.
```

| Option | Default | Meaning |
| --- | --- | --- |
| `blend` | `{duration: 1}` | Used when no rule matches. `duration` in seconds, 0 is a cut; `ease` takes and gives 0..1 (any tween easing), default smoothstep; `style` `'direct'` moves straight across, `'orbit'` swings around the subject. |
| `rules` | none | `{from, to, ...blend}` with camera names or `'*'`. The exact pair wins, then `from` to `'*'`, `'*'` to `to`, `'*'` to `'*'`. |
| `camera` | `engine.camera` | The camera written. |
| `aspect` | the canvas's | Width / height, read by stages. |
| `name` | `'cinematic-brain'` | Plugin name, so each view of a split screen can have a brain. |

On a tie the camera on screen stays; with none on screen the one added last wins. A switch in the middle of a blend starts from what is on screen, and every camera in a blend keeps moving. `brain.cut()` ends a blend now. `camera.enabled = false` takes a camera out of the running and stops its work; its stages start fresh when it comes back.

A camera starts each frame from its `base` pose and runs its `stages` in order; `brain.stages` run after them on the blended pose. A stage is a function `(pose, delta, context) => void` or an object with `update` and `reset`. `rigStage` makes a `Cinematic` rig a stage, so the spring follow of this package drives a virtual camera. Do not attach that rig to the engine:

```ts
import {Cinematic} from 'margoengine/cinematic';
import {CameraBrain, rigStage} from 'margoengine/cinematic/brain';
const brain = new CameraBrain();
const rig = new Cinematic({offset: [0, 3, 6]});
rig.follow([0, 1, 0]);
brain.add({name: 'follow', stages: [rigStage(rig)]});
console.log(brain.update(1 / 60).position);
```

Film time: `brain.advanceTime(delta)` is one update with no listener call (the cameras and their stages, the blend, `brain.stages` and the camera write), so `seek` from `@margoengine/cutscene/seek` starts a film scene where a continuous run's blend, camera moves and focus pulls are. A live `update` sends its `change` and `blended` events after its step, so a listener reads that frame's pose; the steps a seek replays send none.

```ts
import {CameraBrain} from 'margoengine/cinematic/brain';
const brain = new CameraBrain({camera: {position: [0, 0, 0], target: [0, 0, 0], up: [0, 1, 0], fov: 60}});
brain.add({name: 'wide', position: [0, 4, 12]});
for (let step = 0; step < 600; step++) brain.advanceTime(1 / 60);
console.log(brain.live?.name, brain.pose.position);
```

Cutscenes have their own timed cameras in `@margoengine/cutscene/shots`; the brain is for play, where what happens decides the shot.

## Framing composer

`FramingComposer` keeps a subject on a chosen spot of the screen the way a camera operator does: small moves leave the picture still, bigger ones are caught up with, and the subject never leaves the frame. It is a stage, so it goes after whatever places the camera. It only turns the camera:

```ts
import {CameraBrain} from 'margoengine/cinematic/brain';
import {FramingComposer} from 'margoengine/cinematic/composer';
import {Engine} from 'margoengine/core';
import {boxGeometry} from 'margoengine/geometry';
import {PbrMaterial, createMesh} from 'margoengine/materials';
const engine = await Engine.create(document.querySelector('canvas')!);
const player = createMesh(engine, boxGeometry(0.5, 1.8, 0.5), new PbrMaterial()).root;
const brain = CameraBrain.attach(engine);
brain.add({
  position: [0, 4, 12],
  stages: [new FramingComposer(player, {screen: [0.4, 0.6], deadZone: [0.15, 0.1], lookahead: 0.4})],
});
```

The target is a mesh, a world point or a function giving one. Sizes are shares of the screen, and `screen` counts from the top left.

| Option | Default | Meaning |
| --- | --- | --- |
| `screen` | `[0.5, 0.5]` | Where the subject sits. `[1 / 3, 0.5]` is the rule of thirds. |
| `deadZone` | `[0.1, 0.1]` | Full width and height of the box around `screen` where the camera does not move. |
| `softZone` | `[0.8, 0.8]` | The box the subject never leaves. Between the two the camera catches up. |
| `damping` | `4` | Catch-up rate in 1/seconds, or `[horizontal, vertical]`. Higher is stiffer. Any frame rate gives the same motion. |
| `lookahead` | `0` | Seconds to aim ahead of the subject along its velocity. |
| `lookaheadSmoothing` | `6` | How fast the measured velocity follows, in 1/seconds. Lower is calmer. |
| `lookaheadVertical` | `true` | Turn it off for a platformer, so a jump does not nod the camera. |

`composer.onScreen` says where the subject is, and `composer.reset()` snaps it back to `screen`, as after a teleport. The camera's `reset()` does the same for all its stages.

## Dolly tracks

`DollyTrack` puts the camera on a rail: any `Spline` from `@margoengine/splines`. Give it a target and the cart goes to the point of the track nearest that target, so the camera keeps pace with the subject without keyframes. It is a stage and goes first; aim afterwards with `FramingComposer`, or let `lookAlong` look down the track.

```ts
import {CameraBrain} from 'margoengine/cinematic/brain';
import {FramingComposer} from 'margoengine/cinematic/composer';
import {DollyTrack} from 'margoengine/cinematic/dolly';
import {Engine} from 'margoengine/core';
import {boxGeometry} from 'margoengine/geometry';
import {PbrMaterial, createMesh} from 'margoengine/materials';
import {Spline} from 'margoengine/splines';
const engine = await Engine.create(document.querySelector('canvas')!);
const runner = createMesh(engine, boxGeometry(0.5, 1.8, 0.5), new PbrMaterial()).root;
const rail = new Spline([[-20, 3, 8], [0, 4, 10], [20, 3, 8]]);
const brain = CameraBrain.attach(engine);
brain.add({stages: [new DollyTrack(rail, {target: runner, lead: 2}), new FramingComposer(runner)]});
```

| Option | Default | Meaning |
| --- | --- | --- |
| `target` | none | A mesh, point or function. Without one the cart stays at `position`; write `dolly.position` to move it. |
| `position` | `0`, or nearest to `target` | Start, in world units along the track. |
| `lead` | `0` | Stay this far ahead of the nearest point; below 0 is behind. |
| `damping` | `4` | Catch-up rate in 1/seconds. |
| `window` | whole track | Search only this far either side of the cart. Set it when the track passes close to itself. |
| `lookAlong` | `false` | Look down the track. |

A closed track wraps and the cart takes the short way round; an open one stops at its ends. `dolly.reset()` puts the cart back on the subject at once. The tests use generated curves as a stand-in for a track from a real level.

## Group framing

`GroupFraming` keeps several subjects in one shot. It aims at their centre and moves or zooms until all of them fit. The angle of the shot comes from the pose, so set that with the camera's `position` and `target`, or an earlier stage:

```ts
import {CameraBrain} from 'margoengine/cinematic/brain';
import {GroupFraming} from 'margoengine/cinematic/group';
import {Engine} from 'margoengine/core';
import {boxGeometry} from 'margoengine/geometry';
import {PbrMaterial, createMesh} from 'margoengine/materials';
const engine = await Engine.create(document.querySelector('canvas')!);
const player = (x: number) => {
  const mesh = createMesh(engine, boxGeometry(0.5, 1.8, 0.5), new PbrMaterial()).root;
  mesh.setPosition([x, 0, 0]);
  return mesh;
};
const brain = CameraBrain.attach(engine);
const group = new GroupFraming(
  [{target: player(-4), radius: 1}, {target: player(4), radius: 1, weight: 2}],
  {mode: 'both', maxDistance: 40},
);
brain.add({position: [0, 8, 14], target: [0, 1, 0], fov: 45, stages: [group]});
```

| Option | Default | Meaning |
| --- | --- | --- |
| `mode` | `'dolly'` | `'dolly'` moves along the view; `'zoom'` stands still and changes the field of view; `'both'` moves, then zooms for what the distance limits left. |
| `padding` | `0.1` | Share of the screen kept clear at each side. |
| `minDistance`, `maxDistance` | `1`, `Infinity` | How near and far the camera goes from the centre. |
| `minFov`, `maxFov` | `10`, `100` | Limits of the zoom, in degrees. |
| `damping` | `4` | How fast the shot follows, in 1/seconds. |

A member is a mesh, a point, a function or `{target, radius, weight}`. `radius` is a sphere that stays in view; `weight` pulls the centre, and 0 leaves the member out. `group.members` can change at any time. `group.fits` is false when the limits stop the shot, and `group.center` can feed a `FramingComposer`: `new FramingComposer(() => group.center)`.

## Noise profiles

`CameraNoise` makes a camera feel held, carried or driven. A profile is plain data, so it can live in a JSON file: bands of smooth noise on each axis, each with a `frequency` in hertz, the middle of its power, and an `amplitude` that is the most it can add. It is a stage and goes after the stages that aim:

```ts
import {CameraBrain} from 'margoengine/cinematic/brain';
import {CameraNoise, handheld, type NoiseProfile} from 'margoengine/cinematic/noise';
const brain = new CameraBrain();
const shaky = new CameraNoise(handheld, {gain: 1.5, seed: 7});
brain.add({name: 'documentary', position: [0, 2, 6], target: [0, 1, 0], stages: [shaky]});

const boat: NoiseProfile = {
  position: {y: [{frequency: 0.2, amplitude: 0.3}]},
  rotation: {roll: [{frequency: 0.15, amplitude: 0.05}], pitch: [{frequency: 0.2, amplitude: 0.02}]},
};
brain.add({name: 'deck', position: [0, 3, 6], target: [0, 2, 0], stages: [new CameraNoise(boat)]});
console.log(brain.update(1 / 60).position);
```

| Export | What it is |
| --- | --- |
| `handheld` | Slow sway of the arms and a little hand tremor near 8 Hz. |
| `walking` | A walk at 1.3 m/s from measured gait: the step at 1.98 Hz up and down 4.1 cm, side to side 4.9 cm at half that, and the small turns that keep a point 4 m ahead in view. |
| `vehicle` | Body bounce near 1 to 2 Hz and the buzz of the wheels near 12 Hz. |

| Option | Default | Meaning |
| --- | --- | --- |
| `gain` | `1` | Scales every amplitude. Change it at any time, or tween it to fade the noise. |
| `speed` | `1` | Scales every frequency. Tie it to a vehicle's speed. |
| `seed` | `0` | The same seed gives the same motion. |

`position` moves along the camera's own axes in world units; `rotation` is `pitch`, `yaw` and `roll` in radians. The motion is a function of time, so it does not change with the frame rate; set `noise.time` to replay a moment. `walking` carries measured gait values (the sources are under [First-person walk](#first-person-walk)); the amplitudes of `handheld` and `vehicle` were chosen by eye and their frequencies follow published ranges, so treat them as starting points. Keep a band below half the frame rate. For one short hit, use `Cinematic.shake`. For a walk that starts, stops, steps down and makes footsteps, use `GaitCamera`; for a ride in a rail vehicle, `VehicleRide`.

## First-person walk

`GaitCamera` is the eye of someone walking a path: it starts from standing, walks at `speed` and stops at the end, the eye bobbing by measured human gait, and it gives the time and place of every footstep for sounds. An edge in `ground` is a step: the eye drops or rises by its height over the step after the foot lands. The gaze holds a point `gazeDistance` ahead along the path, as the vestibulo-ocular reflex does, so the image bobs less than the head.

```ts
import {CameraBrain} from 'margoengine/cinematic/brain';
import {GaitCamera} from 'margoengine/cinematic/gait';
// Down the tram aisle, out of the door and onto the platform 0.3 m below.
const walk = new GaitCamera({
  path: [[0, 0], [6, 0], [7.2, 1.5], [9, 4]],
  ground: (x, z) => (z < 0.9 ? 0.3 : 0),
  speed: 1.2,
  seed: 4,
});
for (const step of walk.footsteps()) console.log(step.time.toFixed(2), step.foot, step.position[1]);
const eye = walk.at(2.5);
console.log(eye.position, eye.target, eye.speed, walk.duration);

// Or as the first stage of a camera: it sets the position and target, later stages (noise, a confiner) follow.
const brain = new CameraBrain();
brain.add({name: 'pov', position: [0, 1.9, 0], target: [0, 1.9, 4], stages: [new GaitCamera({path: [[0, 0], [0, 12]]})]});
console.log(brain.update(1 / 60).position);
```

| Option | Default | Meaning |
| --- | --- | --- |
| `path` | required | Points on the ground seen from above, `[x, z]`, at least two. The walk follows the line; past the end the gaze runs on along the last leg. |
| `speed` | `1.3` | Walking speed once under way, up to 2.2 m/s (the measured range). |
| `ground` | `() => 0` | Ground height at `(x, z)`. |
| `stature` | `1.75` | The walker's height in metres; the eye is at 0.936 of it. |
| `gazeDistance` | `4` | How far ahead along the path the eyes look, metres. |
| `stabilisation` | `1` | How much of the head's bob the eyes cancel: 1 holds the point looked at still, 0 moves it with the head. |
| `variability` | `0.018` | Stride-to-stride variation (coefficient of variation). |
| `seed` | `0` | The same seed gives the same walk. |
| `walls` | none | Wall segments `[x0, z0, x1, z1, ...]` seen from above that the walker's body may not pass. |
| `radius` | `0.25` | The body's radius: it slides along a wall it meets and stops this far from one across its way. |

The walker has a body: with `walls` it is a vertical capsule of `radius` about the eye, held off every wall segment as
it follows the path, so a first-person camera never walks through a carriage wall, a partition or a closed door; a path
into a wall stops the body at its radius, one along a wall slides on it. Each 1/240 s step moves the body at most its
walk (9 mm at 2.2 m/s), far under its radius, so it is pushed back to the side it came from, never through. The walk
stays a pure function of time and seed. `wallsFromTriangles(positions, indices, {floor, heights})` cuts a mesh's walls
at body height (knees, hips and shoulders above the floor, by default 0.3, 1.0 and 1.4 m, so a doorway lower than the head but above the shoulders lets the walker through, ducking): every triangle that crosses one
of those planes gives a segment, so walls, partitions, seat backs and doors come out, the floor and ceiling do not.
The walls are filed in a grid of cells half the radius across, so a step tests only the few near the body (a carriage's
thousands of wall pieces cost a step a handful of tests); `wallTests` counts the tests so far.

```ts
import {GaitCamera, wallsFromTriangles} from 'margoengine/cinematic/gait';
// A 2 x 3 m room standing on a 1.05 m carriage floor (two triangles a face), and a walk sent out through its far wall.
const p = [0, 1.05, 0, 2, 1.05, 0, 2, 1.05, 3, 0, 1.05, 3, 0, 3.45, 0, 2, 3.45, 0, 2, 3.45, 3, 0, 3.45, 3];
const quad = (a: number, b: number, c: number, d: number) => [a, b, c, a, c, d];
const indices = [...quad(0, 1, 5, 4), ...quad(1, 2, 6, 5), ...quad(2, 3, 7, 6), ...quad(3, 0, 4, 7)];
const walls = wallsFromTriangles(p, indices, {floor: 1.05});
const walk = new GaitCamera({path: [[1, 1.5], [1, 6]], ground: () => 1.05, stature: 1.72, walls, radius: 0.25});
console.log(walk.at(walk.duration).position); // [1, 2.66, 2.75]: the eye 1.61 m over the floor, held a radius inside
```

`postureEye({posture, stature, seat})` gives a first-person camera its height from measured anthropometry instead of a
raw number: standing, 0.936 of stature (Drillis and Contini 1966, as Winter 2009 tabulates them); seated, the seat's top
plus 0.458 of stature, the sitting eye height of ANSUR II (US Army 2012 survey, public data: men 804.5 mm over 1,756.2
mm, women 747.7 mm over 1,628.5 mm). A 1.72 m passenger on a 0.38 m bench sees from 1.17 m, standing from 1.61 m.

```ts
import {postureEye} from 'margoengine/cinematic/gait';
console.log(postureEye({posture: 'seated', stature: 1.72, seat: 0.38}).toFixed(3)); // 1.168
```

`walkableGround(meshes, {maxStep, maxSlope, start, fallback, cell})` is the ground of a walk through modelled floors: the
meshes' own triangles (a carriage's floor and entrance steps, a platform, a station's floors), each point the highest
surface no steeper than `maxSlope` (default 40 degrees) that lies at most `maxStep` (default 0.45 m) over the last
footfall, which `GaitCamera` passes its `ground` as a third argument, so the roof over a floor is never stood on and a
step down is walked as modelled. `start` is the height the walk sets out from; `fallback` answers open ground with no
mesh under it (the measured terrain). The triangles are filed in a grid of `cell` metres (default 1) and each point is
a vertical ray through the few in its cell.

```ts
import {GaitCamera, walkableGround} from 'margoengine/cinematic/gait';
// A carriage floor at 1.05 m under a roof at 3.6 m, its step at 0.62 m and a platform at 0.35 m, two triangles each.
const quad = (x0: number, x1: number, y: number) => ({positions: [x0, y, -8, x1, y, -8, x1, y, 8, x0, y, 8], indices: [0, 1, 2, 0, 2, 3]});
const ground = walkableGround([quad(0, 2.6, 1.05), quad(0, 2.6, 3.6), quad(2.6, 2.9, 0.62), quad(2.9, 8, 0.35)], {start: 1.05, fallback: () => 0});
const walk = new GaitCamera({path: [[1, 0], [6, 0]], ground, stature: 1.72});
console.log(walk.at(0).position[1], walk.at(walk.duration).position[1]); // 2.66 over the floor, 1.96 over the platform
```

`at(time)` returns the eye `position`, the `target`, the head's `bob`, `speed`, `distance`, `phase` (steps, with the fraction) and `finished`; its arrays are reused. The walk runs on a fixed 1/240 s clock from its start, so a moment is the same at any frame rate, and reading an earlier time replays it. `stepFrequency(speed)` and `headExcursion(speed)` give the measured curves.

The motion is measured, not chosen:

- Steps a second: 1.4 Hz at 0.6 m/s and 2.5 Hz at 2.2 m/s, near 2.0 Hz from 0.8 to 1.8 m/s (Hirasaki et al. 1999); the power law through the end points gives 1.98 Hz at 1.3 m/s, and step length grows as speed^0.55, the power-law form Grieve and Gear (1966) and Kuo (2001) report.
- Up and down 2.74 cm and side to side 6.99 cm peak to peak at 0.7 m/s, 4.83 and 3.85 cm at 1.6 m/s, the body's centre of mass (Orendurff et al. 2004), which the head rides on. Linear between them; the vertical rises on past 1.6 m/s, the side-to-side holds; both fade to 0 when standing.
- Lowest at each heel strike, two a stride; to the side of the foot in stance, one a stride.
- Steady speed by the end of the third step, starting and stopping (Miller and Verstraete 1996).
- Stride time varies by 1.8 percent (Beauchet et al. 2005).
- Walking does not blur a target 4 m ahead (Peters et al. 2008): the reflexes hold gaze on it.
- Eye height 0.936 of stature (Drillis and Contini 1966).

Head roll and the small pitch of the head itself are left out: the gaze holds still, so they do not show. The left foot takes the first step.

## Riding a vehicle

`VehicleRide` carries a camera, a prop or a rider in a rail vehicle. Give it the vehicle's pose over time, from a spline or a physics car; it reads the accelerations from it and gives the car body's frame in the world: the body rolls out of curves and pitches when braking on its springs, floats on the track, and a standing rider sways with starts and stops. Points of the car are in its model space as glTF has it: +z forward, +y up, +x to its left.

```ts
import {GaitCamera} from 'margoengine/cinematic/gait';
import {VehicleRide} from 'margoengine/cinematic/ride';
// A tram on a 60 m curve at 8 m/s.
const tram = (t: number) => {
  const a = (8 * t) / 60;
  return {position: [60 * Math.cos(a), 0, 60 * Math.sin(a)], forward: [-Math.sin(a), 0, Math.cos(a)], up: [0, 1, 0]};
};
const ride = new VehicleRide({vehicle: tram, seed: 2});
// Walk the aisle in the car's own space: along +z on its 0.9 m floor.
const aisle = new GaitCamera({path: [[0, -8], [0, 8]], ground: () => 0.9, speed: 1.1});
const eye = new Float64Array(3), target = new Float64Array(3);
for (let t = 0; t < 3; t += 1 / 30) {
  ride.at(t);
  const walker = aisle.at(t);
  ride.toWorld(walker.position, eye);
  ride.toWorld(walker.target, target);
}
console.log(eye, target, ride.roll, ride.gravity);

// A standing passenger by the door: the eye leans with the starts and stops.
ride.at(4);
console.log(ride.eye([0.6, 0.9, 3]), ride.lean);
```

| Option | Default | Meaning |
| --- | --- | --- |
| `vehicle` | required | `(time) => {position, forward, up}`: the track centre at rail level and its directions. Smooth paths only: the second differences are its accelerations. |
| `rollCoefficient` | `0.225` | Body roll out of a curve per unit of lateral acceleration over g. |
| `pitchCoefficient` | `0.0106` | Body pitch forward per unit of braking over g. |
| `bodyFrequency` | `1` | The body's roll and pitch frequency on its springs, hertz. |
| `bodyDamping` | `0.2` | Their damping ratio. |
| `comfort` | `1.5` | EN 12299 mean comfort index of the track's vibration at `ratedSpeed`; 0 turns it off. |
| `ratedSpeed` | `15` | The speed in m/s at which the vibration reaches `comfort`; it scales with speed. |
| `rider` | `'standing'` | `'standing'` sways with starts and stops; `'seated'` is held by the seat. |
| `stature` | `1.75` | The rider's height in metres. |
| `seed` | `0` | The same seed gives the same vibration. |

After `at(time)`: `origin`, `right`, `up` and `forward` are the car body's frame in the world; `gravity` is the gravity felt in the car on its model axes (swing `HangingStraps` from `@margoengine/physics/straps` on it); `roll`, `pitch`, `lean` and `speed`. `toWorld(local)` places a point of the car; `eye(feet)` places the rider's eye above where they stand, leaning. Like the walk, the ride runs on a fixed 1/240 s clock from its start.

Where the numbers come from:

- Roll: in a conventional car body the lateral acceleration felt is 15 to 30 percent above the track-plane value, from the outward sway of its suspension (Persson 2008), the flexibility coefficient of UIC 505-1; 0.225 is the middle. The pitch coefficient is the same springs at the bogie centres' lever, an estimate: no measurement was found.
- Body frequency: car-body bounce, pitch and yaw near 0.9 to 1.0 Hz (Isacchi et al. 2023). The damping ratio 0.2 is an assumption: no source read gives one.
- Vibration: EN 12299's mean comfort index N_MV = 6 sqrt(a_x95^2 + a_y95^2 + a_z95^2), 1 to 2 for good comfort (Dumitriu and Stanica 2021), split equally between side to side and up and down at the body's 1 Hz.
- The standing rider: an inverted pendulum on the ankles under delayed stiffness and damping control (Peterka 2002), with healthy adults' measured stiffness 1.58 and damping 0.527 s (both over m g h) and a 132 ms delay (Campbell et al. 2022). Under a steady acceleration a it leans by atan(a / g) along the felt gravity; when braking begins it tips forward first, then settles leaning back. The centre of mass is taken at hip height (Drillis and Contini 1966).

## A train on its track

`RailTrack` (from `@margoengine/physics/rail`, the one rail system the solver also runs on) and `RailConsist` put a whole train on its rails for a shot. Every wheelset rolls on the rail heads, each bogie frame sits on its wheelsets, and only the car bodies ride on their springs (`VehicleRide`), so the body leans out of a curve and dips when braking while the wheels never leave the rails. Give the track as top-of-rail points along its centreline, at any spacing (a survey's uneven samples are fine), with an optional cant at each point; the train's place is a distance along it over time.

```ts
import {RailConsist} from 'margoengine/cinematic/rail';
import {RailRun, RailTrack} from 'margoengine/physics/rail';
// 400 m of line: straight, then a 200 m radius curve to the right, canted 0.06 rad, every 2 m.
const points: number[][] = [], cant: number[] = [];
for (let i = 0, x = 0, z = 0, heading = 0; i < 200; i++) {
  points.push([x, 500 + 0.01 * i, z]);
  cant.push(i > 80 ? 0.06 : 0);
  if (i > 80) heading -= 2 / 200;
  x += 2 * Math.sin(heading);
  z += 2 * Math.cos(heading);
}
const track = new RailTrack({points, cant});
// A locomotive and a carriage, metres along the train from its front buffer (+ forward).
const train = new RailConsist({
  track,
  vehicles: [
    {bogies: [-2.9, -10.1], axles: [1.2, -1.2], wheelRadius: 0.47, origin: -6.5},
    {bogies: [-15.9, -27.9], axles: [0.9, -0.9], wheelRadius: 0.35},
  ],
  run: new RailRun({start: 0, from: 40, speed: 12}), // 12 m/s
  ride: {rider: 'seated', seed: 3},
});
train.at(14);
const carriage = train.vehicles[1];
// The body in the world; bogies and wheelsets in their parent's frame, for glTF nodes under the body and the bogie.
console.log(carriage.body.position, carriage.body.quaternion, carriage.ride?.roll);
console.log(carriage.bogies[0].local.position, carriage.wheelsets[0][1].local.quaternion);
```

To pose a train from the rail solver, the one source of its motion, give `RailConsist` a bake instead of `vehicles`, a
`run` and a `ride`: `new RailConsist({ bake })` with `loadRailBake` from `@margoengine/physics/rail`. Vehicle k is the
bake's car k and its bogies and axles come from that car's spec; each body poses from the car's solved state (its
centre, and its up and forward with the roll and pitch the suspension gives), each bogie from its solved heave, sway
and yaw, and each wheelset from its solved heave and spin (`spin` is the wheel's own angle, so a slipping wheel shows
it). The bake runs the schedule exactly, so `distance`, `speed`, `braking` and `deceleration` are the timetable's;
`felt` is gravity less the track motion's acceleration in the solved body axes. `ride` is null: the procedural
`VehicleRide` roll, pitch and vibration of the `run` mode are replaced by the solver's dynamics (the body rolls on its
secondary springs out of a curve, pitches under braking and rides each rail joint), which is why the two modes give
different body poses for the same run.

```ts
import {RailConsist} from 'margoengine/cinematic/rail';
import {loadRailBake, RAIL_EXAMPLE_CAR, RailRun, railTrack} from 'margoengine/physics/rail';
const track = railTrack(Array.from({length: 151}, (_, i) => ({centre: [0, 0, 2 * i]})));
const run = new RailRun({start: 0, from: 60, speed: 10});
const cars = [60, 45].map((distance) => ({...RAIL_EXAMPLE_CAR, track, distance}));
const bake = await loadRailBake({cars, couplers: [{front: 0, rear: 1, restDistance: 15}], timetable: run, end: 3});
const train = new RailConsist({bake}).at(2.5);
console.log(train.vehicles[1].body.position, train.vehicles[1].wheelsets[0][0].spin);
```

`TrackCamera` places a camera relative to the track, with no keyframes: beside the line at a distance along it, or
pacing the train (`at` a function of time), offset `[right, up, along]` in the track's level frame (the cant never tips
it) and aimed at any point the train's state gives (a body, a bogie, a wheelset). Its pose is a function of time
alone, so a render can seek to any frame. Give `ground` (height under x, z) to keep it `clearance` (default 1.5 m) up.

```ts
import {RailConsist, TrackCamera} from 'margoengine/cinematic/rail';
import {loadRailBake, RAIL_EXAMPLE_CAR, RailRun, railTrack} from 'margoengine/physics/rail';
const track = railTrack(Array.from({length: 151}, (_, i) => ({centre: [0, 0, 2 * i]})));
const cars = [60, 45].map((distance) => ({...RAIL_EXAMPLE_CAR, track, distance}));
const bake = await loadRailBake({cars, couplers: [{front: 0, rear: 1, restDistance: 15}], timetable: new RailRun({start: 0, from: 60, speed: 10}), end: 3});
const train = new RailConsist({bake});
// Pacing the train 12 m out on its right, 3 m up, level with the rear car; and a fixed camera low by a bogie.
const wide = new TrackCamera({track, at: (t) => train.at(t).vehicles[1].distance, offset: [12, 3, 0], aim: (t) => train.at(t).vehicles[1].body.position});
const bogie = new TrackCamera({track, at: 70, offset: [2.5, 0.6, -3], aim: (t) => train.at(t).vehicles[0].bogies[0].position});
console.log(wide.at(2).position, bogie.at(2).target);
```

| `RailTrack` option | Default | Meaning |
| --- | --- | --- |
| `points` | required | Top of rail on the centreline, two or more `[x, y, z]` (+y up), any spacing. |
| `cant` | `0` | Radians per point, positive raising the left rail. |
| `chainage` | the distance | Each point's chainage, the survey's own running metre, increasing. A survey's chainage is not always the curve's length: its pieces can meet with a gap. |
| `structures` | none | `{type, from, to}` by chainage: tunnels, viaducts, stations. |
| `designCant` | none | `{speed, max = 0.107, window = 20}`: with no `cant`, the equilibrium cant for `speed` m/s (tan = v^2 / gR, outer rail raised), at most `max` radians (EN 13803: 160 mm over 1500 mm), read over the curvature window so it ramps over the transitions. |

`at(distance)` gives the rail-top centre and the unit `forward`, `up` and `right` there, running straight on past either end; `length` is the track's length, `distances` and `chainages` each point's. `distanceAt(chainage)` and `chainageAt(distance)` convert, linear between points. `nearest(point)` is the distance of the track under a point, in plan. `curvature(distance, window = 20)` is the plan curvature per metre, positive to the left, over a window of metres. `grade(distance, window = 100)` is the climb per metre of plan distance, positive uphill along the track (0.035 is 35 per mille), over a window of metres: `track.grade(track.distanceAt(3800)) * 1000` is the line's 34 per mille there. `structures` lists the structures with their `start` and `end` distances; `structureAt(distance, type?)` finds one; `cover(distance, type, fade = 10)` says how far a point is inside one, 0 to 1, faded over `fade` metres either side of its ends (a carriage's lamps in a tunnel).

A train's place over time is a `RailRun` (a start time, a distance and a speed, and speed changes `{at, over, by}` that ease in and out) or a `RailTimetable` of runs (at any time, the last run started). Give `(t) => timetable.distance(t)` as a consist's `distance`:

```ts
import {RailRun, RailTimetable, RailTrack} from 'margoengine/physics/rail';
// A surveyed line: a point every 2 m of chainage, but two survey pieces meet 3 m apart at chainage 100.
const points: number[][] = [];
for (let i = 0, x = 0; i < 200; i++, x += i === 50 ? 3 : 2) points.push([x, 600 + 0.02 * x, 0]);
const track = new RailTrack({
  points,
  chainage: points.map((_, i) => 2 * i),
  structures: [{type: 'tunnel', from: 250, to: 330}],
});
// Into the station at 15 m/s, braking over 15 s (about 1 m/s^2) from 10 s, to stand at chainage 380.
const from = track.distanceAt(380) - 15 * 10 - (15 * 15) / 2;
const timetable = new RailTimetable([new RailRun({start: 0, from, speed: 15, changes: [{at: 10, over: 15, by: -15}]})]);
const d = timetable.distance(12);
console.log(track.chainageAt(d), timetable.speed(12), track.cover(d, 'tunnel'), track.structureAt(d)?.type);
console.log(track.chainageAt(timetable.distance(40))); // 380, standing
```

| `RailConsist` option | Default | Meaning |
| --- | --- | --- |
| `track` | required | The `RailTrack`. |
| `vehicles` | required | `{bogies, axles, wheelRadius, origin}` per vehicle, metres along the train from its reference point, + forward. |
| `vehicles[].bogies` | required | Bogie centres, front first, two or more. A two-axle wagon gives its axles here and `axles: [0]`. |
| `vehicles[].axles` | `[1.25, -1.25]` | Each axle's offset from its bogie centre, front first. |
| `vehicles[].wheelRadius` | `0.46` | Wheel radius on the tread, metres. |
| `vehicles[].origin` | midway between the end bogies | Where the body model's origin (at rail level) is along the train. |
| `run` | required | A `RailRun` or `RailTimetable` (or any `{distance, speed, acceleration}` of time): how the reference point moves. The ride starts at its `start` and reads its velocity and acceleration. |
| `ride` | `{}` | `VehicleRide`'s options for the bodies (vehicle k's seed is `seed + k`), or `null` for bodies fixed on their bogies. |

After `at(time)`, each of `vehicles` has `body`, `bogies` and `wheelsets` (per bogie), each with a world `position` and `quaternion` (`[x, y, z, w]`, the part's +x left, +y up, +z forward) and the same in its parent's frame as `local` (the body's is the world): a bogie's origin is at rail level under its pivot, a wheelset's on its axle, turned by the distance rolled. Every part also has its world `velocity` and `acceleration` from the run; a wheelset its `spin` and `spinRate`. Each vehicle has its `distance`, the track's `cant` under it, its `roll` from level (cant plus its ride), `felt` (gravity felt in the body on its axes: what straps, curtains and a cup hang or slide along) and `lateral`, the uncompensated lateral acceleration (`felt[0]`). The consist has the train's `time`, `distance`, `speed`, `acceleration`, `braking` and `deceleration`, for sound and particles. `ride` is the body's `VehicleRide` (`toWorld`, `roll`, `pitch`), or null.

How it is built:

- The vehicle is the chain of a railway vehicle: wheelsets on the rails, the bogie frame on the wheelsets through the primary suspension, the car body on the bogies through the secondary suspension (Iwnicki, ed., *Handbook of Railway Vehicle Dynamics*, 2006, ch. 3). The bogie frame lies on the chord of its axles; the body on the chord of its end bogies' pivots, then rides. The primary suspension's few millimetres of travel are left out.
- The track is a cubic Hermite curve through the points with knots at their chord distances and three-point (Bessel) slopes (de Boor, *A Practical Guide to Splines*, 1978), so it has no step in height or grade and its distance is the arc length to within about 1e-5, even across uneven spacing. A curve through the points by their index instead runs faster across a long gap, and a riding body lurches there.
- Cant turns the track's up and right about its centreline, linearly between points.
- A run's speed change blends by a smoothstep over its seconds, so the acceleration has no step: it peaks at 1.5 |by| / over and the jerk stays at or under 6 |by| / over^2; its distance is the exact integral. Keep them inside passenger comfort limits (Powell and Palacín 2015).
- `nearest` takes the nearest point, then a golden-section search (Kiefer 1953) over the curve either side of it.

## Confiner volumes

`CameraConfiner` keeps the camera inside a box or an area of the level, however it got out. The camera keeps looking at the same point. Put it last on a camera, after noise, or in `brain.stages`, where it holds blends between cameras too:

```ts
import {CameraBrain} from 'margoengine/cinematic/brain';
import {CameraConfiner} from 'margoengine/cinematic/confine';
const brain = new CameraBrain();
brain.stages.push(new CameraConfiner({min: [-50, 0.5, -50], max: [50, 30, 50]}, {margin: 1}));
const room = new CameraConfiner(
  {area: [[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [10, 10], [10, 30], [0, 30]], bottom: 1, top: 6},
  {margin: 0.5},
);
const camera = brain.add({position: [15, 3, 25], target: [15, 2, 0], stages: [room]});
console.log(camera.update(1 / 60).position, room.clamped);
```

| Shape | Meaning |
| --- | --- |
| `{min, max}` | A box, aligned to the world axes. |
| `{area, bottom, top}` | An outline of `[x, z]` points on the ground, convex or not, either way round, with optional height limits. |

`margin` (default 0) is the space kept from every wall. `confiner.clamped` says whether the last update moved the camera and `confiner.correction` how far. For walls between the camera and its subject use the `collide` option of `Cinematic`.

## Focus tracking

`FocusTracker` is a focus puller and a zoom operator. It sets the pose's focus from a followed subject, measured along the view as a lens does, and with `size` it also sets the field of view that holds the subject at one size on screen. `focusOutput` goes in `brain.stages` and hands the focus to the lens, so a blend racks focus from one camera to the next:

```ts
import {PhysicalCamera} from 'margoengine/cameras/physical';
import {CameraBrain} from 'margoengine/cinematic/brain';
import {FocusTracker, focusOutput} from 'margoengine/cinematic/lens';
const brain = new CameraBrain();
const physical = new PhysicalCamera({focalLength: 85, aperture: 1.8});
brain.stages.push(focusOutput({physical}));
const hero = [0, 1.6, 0] as const;
brain.add({position: [0, 1.6, 6], target: [0, 1.6, 0], stages: [new FocusTracker(hero, {size: 1.8, screenHeight: 0.6})]});
brain.update(1 / 60);
console.log(physical.focusDistance, brain.pose.fov);
```

Pass `dof` as well to drive a `DOF` effect from `@margoengine/dof`.

| Option | Default | Meaning |
| --- | --- | --- |
| `focusDamping` | `6` | How fast focus follows, in 1/seconds. Lower is a slow rack. |
| `focusOffset` | `0` | Added to the distance, to focus on a face rather than the feet. |
| `minFocus` | `0.1` | Nearest focus. Keep it beyond the focal length. |
| `size` | none | Height of the subject in world units. Turns on the field of view. |
| `screenHeight` | `0.5` | Share of the screen height the subject fills. |
| `fovDamping` | `4` | How fast the field of view follows. |
| `minFov`, `maxFov` | `10`, `100` | Limits, in degrees. |

Keep `minFocus` above the lens's focal length: `DOF` refuses a focus at or inside it. Focus comes from the point you give it. To focus on whatever a pixel shows, use `Autofocus` from `@margoengine/dof/autofocus`.

Apache-2.0. Optional, tree-shakable package; core peer: ^0.1.0 || ^1.0.0.

Build and unit tests: npm test --workspace @margoengine/cinematic

