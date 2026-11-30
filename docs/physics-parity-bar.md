# Physics parity bar: what every solver must have

Scott, 2026-11-26: "go through all 100 and make every one on parity with Babylon and three js, not exceeds but must
meet", and name "the 10-15 that absolutely have to be perfect for max adoption". "I want the Md to contain everything
each one must have."

This replaces the 2026-11-26 "best most powerful" standard in `docs/physics-work-queue.md` for every solver except the
14 in Part 2. Catalog: `docs/physics-solvers.md` (109 rows). Status today: `docs/physics-work-queue.md`.

## How the bar was set

- **Babylon.js** means Physics V2 (Havok) plus the built-in particle, water, audio and navigation features. Legacy V1
  (Ammo) soft bodies are counted, because Babylon still documents them.
- **three.js** means its add-on helpers (AmmoPhysics, JoltPhysics, RapierPhysics) and its official examples
  (`physics_*`, `webgl_gpgpu_*`, `webgpu_compute_*`). Where an example uses Rapier, the bar is what that example shows,
  backed by Rapier's published feature list (already tracked row by row in `docs/physics-collision-parity.md`).
- Sources: official docs, example pages and `threejs.org/examples/files.json` only, read 2026-11-26. No engine source
  was read (clean room).
- **Must meet, not exceed.** Where neither rival has the feature, the bar is only the baseline below. Work beyond the
  bar is not required and should stop unless Scott asks for it or a film needs it (a film need is decided per film, not here).

## Part 1: the baseline every solver must have (all 109)

1. A public API in its optional entry: ESM, full types, no globals, no side effects on import, lazy-loaded; core and
   stage gain zero bytes.
2. A README example that runs as written (`check:readme-run`), every option documented with its default.
3. Coded errors (`MargoError` with a help link) for bad input, naming the fix. No plain `TypeError`/`RangeError`.
4. Stable across its documented range: no NaN, no blow-up, no energy gain in normal use; out-of-range input refused.
5. Deterministic: the same inputs give the same state hash, including after a snapshot and restore.
6. Tests: at least one closed-form or measured check of its main behaviour, plus the determinism test. No loosened
   bounds.
7. Honest docs: `docs/limits.md` says what it does not do; open defects in `docs/known-bugs.md`.
8. Passes the gate before it lands: `npm run quality` green for its own entries (tsdoc on every export, an importing
   test for every entry, size rows recorded, README types). Physics landings stop turning `main` red for other lanes.
9. Works on both WebGPU and the WebGL2 compatibility layer where it draws or uses the GPU.

A solver whose rivals have nothing is **finished when the baseline holds**. Its REOPENED audit list is no longer
required.

## Part 2: the 14 that must be perfect (max adoption)

These are what three.js and Babylon users reach for first. "Perfect" means: every item below, the union of both rivals
(and Rapier where three.js uses it), the baseline, plus:

- a copy-paste quick start that runs in under 10 lines;
- a three.js migration note (how the same thing is written with the Rapier/Ammo example vs Margo);
- an example page;
- a debug view;
- speed at least equal to the rival's own demo of the same scene. Measured in the quiet speed phase, per AGENTS.md; no
  timing gates before then.

**The bar for these 14 is the best on the market (Scott, 2026-11-27):** "All 14 of those need to be the absolute best on
the market today. They have to hit every point to pass. Do not half build them." This replaces "must meet, not exceed"
for Part 2 only. For each of the 14:

- The rivals are every web 3D engine and library on the market today (three.js and its ecosystem, Babylon.js,
  PlayCanvas, Rapier, the best specialised web library for the feature), not only the examples named below. The item
  has every feature any of them has, and is at least as good at each.
- Every point of its list below passes. An item is done only when none is PARTIAL, approximate, a stand-in or left
  for later; a known limit that a rival does not have is a gap to build, not a note in `docs/limits.md`.
- A row is not set DONE or VERIFIED while any point is open. Open points are listed under the item until they close.

**And the eight points (Scott, 2026-11-27: "Restart them and use the 8 points").** Each of the 14 also meets the
eight-point standard first set in `docs/physics-work-queue.md` on 2026-11-26 ("The standard: the best solver we can
build", 069f20095) and used by `docs/physics-solver-audit.md`:

1. **The strongest model.** The most accurate published model that runs at interactive and film scale, from a wide
   search of current literature. Where fidelity and cost trade off, a fast tier and a high-fidelity tier behind one
   API, each validated, chosen by an option with a documented default.
2. **Validated against the real world.** Several published measurements or exact solutions across the regimes used,
   each with its source and a derived bound, including cases not used for calibration.
3. **Broader than any rival.** Every capability of the best engines and specialised libraries for the phenomenon, and
   better where possible. A capability another tool has and this item lacks is a gap to build.
4. **Fully coupled.** Two-way coupling with every neighbour the catalog names, through fields, with a coupling test
   for each, and conserved quantities accounted across the coupling.
5. **Robust at the extremes.** No NaN, no energy gain and no blow-up across the documented range (high speeds, large
   mass ratios, tiny and huge scales, long runs). Input outside the range is refused with a coded error naming the fix.
6. **Scales.** Hot loops in Rust and Wasm with SIMD, or the GPU, threads where the work splits, large worlds through
   cells and floating origin, with work counts recorded.
7. **Directable for film.** Seeds, placed events, targets and look parameters that steer the result without breaking
   the physics, and output the renderer draws directly.
8. **Honest.** `docs/limits.md` states what it does not do; nothing is called finished while a known piece is missing.

### P1. DYN-01 3D rigid bodies and contact

- **Body types:** dynamic, static (fixed), kinematic by position and by velocity (Babylon "animated"); switch type at
  runtime.
- **Body properties:** mass and inertia overrides, centre of mass, linear and angular damping, gravity scale, per-body
  CCD, sleeping with wake on touch, lock axes (translation and rotation).
- **Motion:** forces, impulses and torques at a point, set velocity, `SetTargetTransform`-style kinematic targets.
- **Field forces (Babylon helpers):** radial explosion, gravitational field, updraft, vortex.
- **Contacts:** friction and restitution with combine rules, contact events (started, continued, ended), contact
  forces, trigger/sensor volumes with enter and exit, collision groups and filters, one-way and hook filtering.
- **Queries:** raycast (first hit, all hits), shape cast, point projection, overlap/intersection tests, filtered by
  group.
- **Instancing:** thousands of instanced bodies behind one draw call, with instance-index APIs (Babylon thin
  instances; three.js `physics_*_instancing`).
- **Terrain:** heightfield bodies (three.js `physics_rapier_terrain`, `physics_ammo_terrain`).
- **Rapier parity:** every row of `docs/physics-collision-parity.md` DONE. Today 234 DONE, 10 PARTIAL, 4 MISSING of
  254.

Status 2026-11-27 (Claude, laptop). Met: every checklist row above but Rapier parity, now with `contactcontinue`
(e09ecb054), `InstancedBodies` (03f278d5a), coded errors on every rigid input (e4b589866), the example page
`examples/physics-rigid.html` (b8fe55d3e), the quick start and three.js note (014efc5eb), and the exact-solution suite
`tests/rigid-validation.test.js` with the restitution chain fix (03202202a). Open, so the row stays CLAIMED:
- Rapier parity: the three PARTIAL rows of `docs/physics-collision-parity.md` (2D soft builders, dihedral and wire
  elements, soft recovery settings) belong to SOFT-01, SOFT-02 and SOFT-04.
- Point 6: the B-02 64-bit build is not built yet (approved by Scott, 2026-11-28; in work). Islands (684c99009), the
  narrow phase and the broad phase's boxes (2026-11-28, below) run on threads, and the contact rows go four side by side
  (2026-11-28, below); the broad phase's walks and tree moves stay serial, each following the moves before it.

- Point 2 and 3, the hung cradle at the high tier (2026-11-28): red on main since 59be68b76 (KB2161). Two causes: a strike's
  change of speed was taken as a load by the midpoint move (KB-PHYS-HUNGCRADLE2, fixed, the standard tier is green again), and
  a pendulum gains height at 32 substeps because the lock projection does not step under its 1e-6 m threshold
  (KB-PHYS-LOCKCLOSED1, open in `docs/known-bugs.md` with its repro, cause and the measurement that confirms it).

Closed since (2026-11-27, Claude, laptop):
- Point 6, four-wide contact batches over colours (2026-11-28): each pair of an island takes the colour of its level in the
  listed order, the passes visit the island by colour, and four pairs of one colour and point count (or three, the last lane
  idle) solve in four SIMD lanes: friction, the normal sweeps and the exact block solve, one program that the scalar build
  runs on arrays (PK83). The order is a function of the world's state, and it is the old sweep's: every state hash of the
  10,000-step replay fixture is unchanged in the native, SIMD and scalar builds, so every rigid validation stands as it
  stood (rerun at both tiers: the exact-solution suite, the measured dominoes, Cross 2002, the cradles, the towers, the
  couplings). Work counts over 240 steps (`kernel/tests/lanes.rs`), rows a pass solves, the same rows before and after:
  a 20-row pyramid 7,174,400, of which 6,055,680 (84 percent) side by side; a heap of 512 boxes 6,104,640, 4,620,992
  (75 percent); a mixed scene 4,255,904, 2,366,464 (55 percent); before, every row one pair at a time. Limits, in
  `docs/limits.md`: batches stay inside an island (a thousand separate boxes fill none and split over threads instead),
  joint rows and the pairs of a friction patch go one at a time, and a single tower has one pair a colour.
- Point 1: `fidelity: 'standard' | 'high'` (28b7c2b4f), each tier validated: both pass the exact-solution suite, a light box
  under 1000 times its mass sinks within 10 percent of each tier's spring depth (18 mm and 1.3 mm), and the domino wave
  agrees between tiers.
- Point 6, the broad phase's boxes on threads (2026-11-28): the awake list is split in fixed runs and each thread fits its
  bodies' boxes, marking those that moved; the main thread lists them in the single pass's order (PK62). Both broad phases,
  sweep and tree, hash as one thread at 1, 2, 4 and 8 threads with equal fitted counts (`kernel/tests/threads.rs`).
- Point 6, the narrow phase on threads (2026-11-28): `stepAsync` splits the active pairs in fixed runs over the threads,
  each found on a view of its own; mesh, compound and filtered pairs stay on the main thread (PK64). Hashes equal one
  thread's at 1, 2, 4 and 8 threads over 300 steps and the threads' pair counts are equal at every count (native
  `kernel/tests/threads.rs`; Node `tests/kernel-threads.test.js`). It found that a pair with no points kept the normal of the
  pair found before it.
- Point 2: measured material pairs (2026-11-27): a tennis ball on polished timber, Rebound Ace and emery (Cross 2002, AJP 70,
  482), restitution and sliding friction each from its own experiment and nothing fitted, bounced at 20 and 45 degrees: the
  six bounces' speed kept along the surface, time-average friction and 45-degree rebound angles match within the paper's stated
  errors, and every bounce is the rigid ball's exact solution, sliding or gripping, at both tiers (`tests/rigid-materials.test.js`).
  It found that friction was held to the cone of the compression alone, so a bounce lost mu v_n along the surface where Coulomb
  gives mu (1 + e) v_n and balls slid through bounces that grip; friction now acts through the restitution, and through a strike
  resolved pair by pair (PK60). What a rigid ball cannot do (spin after gripping up to 41 percent low, a superball's reversing
  bounce, restitution falling with speed) is in `docs/limits.md`, "Oblique bounce of a deformable ball".
- Point 2: the measured domino wave of Larham (2008), one friction fitted and four spacings held out within 0.1 sqrt(gH)
  (`tests/rigid-measured.test.js`, 28b7c2b4f).
- Point 3: the textbook Newton's cradle (2026-11-27): strikes into touching balls are resolved one pair at a time
  before the contact solve (Guendelman, Bridson and Fedkiw 2003), so one or two struck balls send as many off, spaced or
  touching, at both tiers; towers of ten boxes at restitution 0, 0.5 and 1 still stand and sleep
  (`tests/rigid-validation.test.js`).
- Point 3: the hung cradle, KB-PHYS-HUNGCRADLE1 fixed (2026-11-28): balls on revolute joints are struck with the joints
  holding them, at the strike's time of impact, so five touching hung balls swing one in, one out for 60 s at both tiers;
  at e = 0.995 the end ball rises to ((1 + e) / 2)^8, and with friction it leaves at the rigid Coulomb (1 - mu r / l)^4
  (`tests/rigid-validation.test.js`).
- Point 2: KB-PHYS-DOMINOSCALE1 fixed (2026-11-27): the separating axis test's face bias was 1 mm at every size and now
  follows shapes below a reach of 0.2 m, so rows the same in every dimensionless number topple at one speed, and real 48 mm
  dominoes with `lengthUnit: 0.05` and a 1/240 s step match all five measurements within 0.1 (`tests/rigid-measured.test.js`).
- Point 4, each two-way neighbour of the catalog row with its conserved quantity: soft rope and box, total momentum
  (`tests/coupling/rigid-neighbours.test.js`); a vehicle on a free deck with `groundReaction`, zero total momentum
  (same file; since 2026-11-29 the vehicle pushes the ground by default, `vehicle-ground-reaction.test.js`); a ragdoll hit by a crate, total momentum
  (`packages/ragdoll/tests/ragdoll.test.js`); SEA-12 buoyancy and loads, the one-cell momentum ledger
  (`tests/coupling/loads-reciprocal.test.js`); EARTH-04 and EARTH-05 terrain and soil, the mass ledger and rolling
  reactions (`tests/coupling/terramechanics.test.js`, `granular-flow.test.js`); FLUID-01 and FLUID-02, pair and plate
  momentum (`tests/coupling/dfsph.test.js`, `pbf.test.js`); FIRE-05 recoil (`explosive-gun.test.js`); fragments on a body
  (`explosive-hits.test.js`); a ship through floes, equal and opposite (`ship.test.js`).

### P2. DYN-06 Mass properties and collision geometry

- **Shapes:** sphere, box, capsule, cylinder, cone, convex hull, triangle mesh, heightfield, compound/container,
  rounded variants.
- **Mass and fitting:** mass and inertia computed from density for every shape; convex decomposition of a concave mesh
  (Rapier has it); trimesh from any glTF mesh with no extra work; scaled shapes.
- **Robustness:** open and non-manifold meshes refused or repaired with a coded error, never NaN. PA-88 (repair) and
  PA-09 (decomposition bounded by work, not the clock) are fixed; PA-87 is open.

Status 2026-11-27 (Claude, laptop). Met: every shape with its mass and inertia from density (the example page shows each
against the closed form, and a rolling ball checks the inertia at 5/7 g sin t), convex decomposition with a deterministic
bound (PA-09, 7f4117272), trimesh from any glTF mesh (`addModel`), scaled shapes, and coded errors linking
errors#physics-meshes for every bad mesh (e4b589866). Open: PA-87 (Blender-tagged bodies get only box, sphere, capsule
and cylinder fitted to the bounds, with no hull, mesh or decomposition tag and no density or material preset); the
default density is 1 kg/m³ as in Rapier, not a real material's. Closed since: PA-87 and named material densities
(f45c74238): Blender `margo:collider` hull, mesh and decomposition with `margo:density`, and `densities` in the API, the
default staying 1 kg/m³ and documented as Rapier's.
Point 2 (2026-11-27): a measured inertia carried through contact. A tennis ball given its shell's inertia (`setMassProperties`,
I = 2 m R1^2 / 3) leaves a gripping bounce at vx1 / (1 + I / m R^2) = 0.645 vx1 on timber, Rebound Ace and emery, within twice
the scatter of Cross's five measured bounces (2002), and a solid ball rolls down a slope at 5/7 g sin t
(`tests/rigid-materials.test.js`, `tests/rigid-validation.test.js`).

### P3. DYN-03 Joints and motors

- **Joint types:** fixed (lock), ball-and-socket, hinge (revolute), prismatic (slider), distance, rope, spring, generic
  6-DoF.
- **Limits:** per-axis on every joint (not just 6-DoF; Babylon's weak spot).
- **Motors:** velocity and position on each free axis, with max force; break force; enable or disable collision
  between connected bodies.
- **Reduced-coordinate chains:** multibody chains (Rapier has them) for robot arms and ragdolls.
- **Today (2026-11-27):** every joint kind of the list is built (fixed, spherical, cone, revolute, prismatic, pin-slot,
  rope, spring, generic, motor, and `DistanceJoint` with a range), Rapier rows J-01 to J-28 DONE. `setAxisLimits` and
  `setAxisMotor` now work on every free axis of every joint (ball joints per turn, a spring's least and greatest length,
  a rope's least length), with `axisLimits` to read them; motors take velocity or position targets and `maxForce`;
  break limits, `contactsEnabled` and multibody chains were already in. Joint, multibody and mechanism errors are coded
  `MargoError`s linked to `#physics-joints`. Quick start (9 lines), three.js and Rapier migration note and the
  `jointFrames` debug view (frame axes, limit arcs and bars, cone rims) are in the physics README "Joints and motors";
  example page `examples/physics-joints.html` (hinged door, motorised arm, chain). Tests:
  `packages/physics/tests/joint-axes.test.js`. Speed against the rival's demo waits for the quiet speed phase.
- **Score (2026-11-29, Claude laptop, under the rules of 2026-11-28): DONE, 8 of 8.** Each point, its commit and its
  test: 1 4343dd92ab (`joint-swing-twist.test.js`); 2 6e4b988e88 (`joint-measured-pendulum.test.js`); 3 80f055ff82,
  9a00f15ba0 (`joint-axes.test.js`); 4 1cf99a0425 (`tests/coupling/joint-actuator.test.js`); 5 c2f31aa5ce
  (`joint-extremes.test.js`); 6 b307bae1f9 (`joint-work.test.js`); 7 499f79601a, f47a927e6b (`joint-cues.test.js`,
  `joint-motor-frequency.test.js`); 8 docs/limits.md "Joints and motors", "Joint work counts", "Joint extremes", "Joint
  cues and target tracks" and "Measured double pendulum". Point 2 met 2026-11-29 against a real double pendulum. The
  IBM Double Pendulum Chaotic films (Asseman et al. 2018, 400 Hz) give the data; the rigid Lagrange model with joint
  friction is fitted on runs 0 to 10 only; runs 11 to 20 are held out. Two hinges on either tier follow the film for
  one Lyapunov time (0.43 s, lambda 2.32 1/s from the fitted model). They depart from the best model (the fitted
  equations by RK4) by a third or less of the scatter floor, the miss a perfect model still shows from the camera's
  own scatter grown by the chaos, on the high- and low-energy halves alike. The best model itself misses by 2.2 to 3.3
  times that floor, the state of the art (docs/limits.md "Measured double pendulum"). Point 1
  met 2026-11-29: a ball joint's three turns are its twist about X and the two parts of its swing across X (Dobrowolski
  2015), each on its exact rate, so a limit holds at its edge however far the others reach, and `physics.addJointTree(root,
  links, { tier })` puts the same tree on the impulse tier (default, ordinary joints) or the multibody tier (reduced
  coordinates), both resting at a three-limit corner within the soft limit's sink |T| / (I w^2) of each other and of the
  limits (`joint-swing-twist.test.js`). Point 7
  met 2026-11-29: `directJoints(physics)` places cues on joints at times (a motor, limits, on and off, contacts, a break
  with its `jointbreak`, a repair) and drives keyed target tracks through each joint's own capped motor with the curve's
  slope fed forward, so a hinge follows within its derived lag of |x''| / (2 pi f)^2 and never past its cap, replaying bit
  for bit from a snapshot (`joint-cues.test.js`); on the way a paced (`frequency`) motor on an offset body now rings at its
  stated frequency about the joint, not about the body's centre (`joint-motor-frequency.test.js`). Point 5
  met 2026-11-29: end masses 1/100 to 10,000, chains of 1 to 512 links, links of 2 mm to 200 m, 20,000-step runs and
  whirls to 1,000 rad/s stay finite with anchors within 0.1% of a link and no energy gained beyond 0.1% of m g L n; a
  non-finite motor target, stiffness or damping is now refused like the rest (`joint-extremes.test.js`, docs/limits.md
  "Joint extremes"). Point 4
  met 2026-11-29 under the rule of 2026-11-28 (the neighbours on main today): the joint side of LIFE-07's "actuator force
  and load" is a capped motor torque in and the joint's load and speed out each step, with the angular and linear
  momentum of the two bodies held at zero, each body gaining the torque impulse, and a DC motor's torque-speed line closed
  through the joint on its own discrete solution (`tests/coupling/joint-actuator.test.js`). LIFE-07 on main has no
  actuator of its own on a joint (the projector holds no bodies; the machinery rigs drive their input as a servo,
  PA-80), so its builder plugs into this hand-off. Point 6
  met 2026-11-29: one joint solve per awake joint a step, linear in the joints, 64 islands for 64 chains, a multibody
  alike, nothing while asleep, and contact rows outnumbering joint rows in a jointed pile, so no SIMD joint rows
  (`joint-work.test.js`, docs/limits.md "Joint work counts"). Point 3 met
  2026-11-29: a limit can be taken away again (`clearLimits`, `clearAxisLimits`), a motor on a spring's distance sets
  the spring anew or makes it a winch, and the debug view draws a generic joint's shared (`coupled`) limit as its circle
  or swing rim (`joint.coupled` reads it; `joint-axes.test.js`).

### P4. DYN-07 Character controller and ragdoll

- **Controller:** a kinematic capsule controller with slopes (max climb angle, slide), autostep over small ledges, snap
  to ground, moving platforms, pushing dynamic bodies, ground and support detection, jump (Rapier
  KinematicCharacterController plus Babylon PhysicsCharacterController).
- **Ragdoll:** built from a skeleton with per-bone shapes and rotation limits; starts kinematic, switches to dynamic on
  hit or death and back; sizes computed automatically from the skin (Babylon does not do this, but setup must not be
  manual).
- **Today:** PA-67, PA-77 and PA-78 are open, and "characters never enter the world".
- **2026-11-27 (Claude, laptop):** controller complete against the list: slopes, slide, autostep, snap, platforms, pushing,
  ground and support readings (`grounded`, `platform`, `groundNormal`, `slopeAngle`, `platformVelocity`), and `walk`/`jump`
  with gravity (a jump rises v^2 / 2g, `tests/character-walk.test.js`); coded errors and a state for snapshot replay. Ragdoll
  from a skeleton with per-bone shapes, limits, kinematic to limp and back, partial limbs and shapes from the skin
  (`@margoengine/ragdoll`, `/hulls`); the bridge from a controller to a ragdoll and back (`@margoengine/ragdoll/character`).
  Quick start, three.js migration note, example page (`examples/character-controller.html`) and the shared debug view
  (`@margoengine/physics/debug-view`) landed. Still open: PA-67 (humans, horses and armies packages do not use the world),
  PA-77 (foot locking in the animator), PA-78 in part (the controls walker has `airControl` now but no mass), and the ragdoll's `fitRagdollShapes` is a call of its
  own rather than automatic.
- **2026-11-29 (Claude, laptop), scored on the eight points:** open points, each a gap to build.
  1 PARTIAL: the fast tier (`DynamicCharacter`) and the high tier (powered ragdoll with capture-point balance) are two
  APIs joined by the bridge, not one option with a documented default; no physics-driven walking (it steps only to
  recover) and no grasping (finger wrap, grip force, friction closure). 2 OPEN: every balance test is internal; none
  checks held-out human push-recovery measurements (tether-release lean and step length and time, extrapolated centre
  of mass foot placement, quiet-standing centre of pressure). 3 PARTIAL: grasping, shapes from the skin as their own
  call, PA-78's walker without mass. 4 OPEN: PA-67 (humans, horses, armies), LIFE-05 crush forces and BREAK-04/05 hits
  not coupled. 5 PARTIAL: input errors are coded since 09952225c4; no extremes sweep (mass ratio, scale, long runs) for
  the balance. 6 OPEN: the balance is per figure in TypeScript, no crowd work counts or threads. 7 PARTIAL: hits and
  motor targets steer it; placed events and seeds are not one documented API. 8 PARTIAL: the humanoid profile's joint
  ranges are one symmetric cone per joint, uncited, where measured ranges (Soucie et al. 2011) are asymmetric (hip
  flexion past 100 degrees against extension under 30). Extras: all four present.

### P5. DYN-04 Wheeled vehicles

- **Raycast vehicle (three.js `physics_rapier_vehicle_controller`):** per-wheel suspension rest length, stiffness,
  damping and travel; wheel radius; friction slip; steering; engine force; brake; side friction; wheel transforms for
  drawing.
- **Driving:** a working arcade default that drives at once with zero tuning.
- **Today:** the full tyre-model upgrade (MF 6.x) is beyond parity and not required. Met 2026-11-27: every raycast
  option of the three.js Rapier example (`Vehicle`, checked against Rapier in `next-vehicle.test.js`), the zero-tuning
  arcade car `Vehicle.car` (`vehicle-car.test.js`: closed-form rest, 0.4 g launch, snapshot replay), the nine-line
  quick start and the three.js migration note in the physics README, the example page
  `examples/test-pages/vehicle.html` (WebGPU and the WebGL2 compatibility layer), the debug view
  `vehicle.debugRender()`, and coded errors linking margoengine.com/errors#vehicles. Open: speed against the rival's
  demo (quiet speed phase) and KB-PHYS-TRACKEDERR1 (KB-PHYS-VEHICLEREST1 fixed 2026-11-28).
- **Score (2026-11-29, Claude laptop, under the rules of 2026-11-28): DONE, 8 of 8** (points 1 to 8). Point 7 met 2026-11-29: `directVehicle(car)` places cues (controls held from a time, a gear, an impulse on the chassis, control handed back), keys throttle, brake, steer and clutch tracks and follows a path at a speed by pure pursuit (Coulter 1992), all through the car's own controls, layered by start time and replayed bit for bit from a snapshot (`vehicle-cues.test.js`, docs/limits.md "Directing a vehicle"). Point 5 met 2026-11-29: masses of 10 g to 1,000 t, cars of 2 cm to 200 m, springs to 100,000 per kilogram, braking from 400 m/s, slopes to 80 degrees and ten-minute runs hold with no NaN or energy gain; springs the step cannot carry are refused with a coded error naming the step that carries them and the share this step carries, never softened (review of 91b1d87869); a braked car holds a 30 degree slope; bad options and controls are coded errors (`vehicle-extremes.test.js`, docs/limits.md "Vehicle extremes"; a tyre model still creeps on a slope, KB-PHYS-TYRECREEP1, for the MF 6.x tier). Point 4
  met 2026-11-29: the ground's reaction is the default (`groundReaction`). It is energy-correct and stable across ground
  masses of 1/1,000 to 10 times the car's: a car driving off a free deck keeps zero momentum with it, a parked one gains
  no energy, and a car on a plank rests as on the road. The damper reads the ground's mean speed from its two poses, so
  a deck resting on a floor no longer lifts the car 4 mm. A braked car rides a moving platform, and a replay on a free
  deck is the same bit for bit (`vehicle-ground-reaction.test.js`, `tests/coupling/rigid-neighbours.test.js`). MF 6.x is
  approved as the high-fidelity tier behind `tyre`, the 1992 formula staying the fast tier (main's ruling of
  2026-11-29, replacing "beyond parity" above). Point 8 met 2026-11-29: docs/limits.md "Arcade car and vehicle debug
  lines" states the per-kilogram suspension, Rapier's defaults, the steep-normal cap, the uncited tyre defaults and the
  load-sensitivity floor. Point 6 met 2026-11-29: `vehicle.counts` records a step's casts and tyre calls, 64 cars costing exactly 64 times one in their own islands, and a parked car falls asleep and costs nothing (KB-PHYS-VEHICLESLEEP1 fixed; `vehicle-work.test.js`, docs/limits.md "Vehicle work counts"). Point 1, piece 1 of 2, landed 2026-11-29: `magicFormulaTyre`, the MF 6.1 equations of Besselink, Schmeitz and Pacejka 2010 (pure and combined slip, dfz and dpi, camber, aligning moment, rolling resistance, relaxation lengths), checked against the equations in 315 cases (`vehicle-magic-formula.test.js`); its defaults are uncited (docs/limits.md "Magic Formula 6.1 tyre"). Point 1 met 2026-11-29 with piece 2: the vehicle keeps every tyre's tread deflections through its relaxation lengths (the linear transient of equations 21 and 22), read from the chassis's real motion, with the rolling resistance held on the wheel, the aligning moment on the chassis and camber from the axle's tilt; a braked car on any built-in tyre holds still on 20 and 30 degrees and sleeps (KB-PHYS-TYRECREEP1 fixed), the Magic Formula car on 12 % and 15 % grades, the side slip follows the relaxation length's step response, the car never gains energy and replays bit for bit (`vehicle-tyre-relaxation.test.js`). The friction circle of `frictionSlip` stays the default fast tier, `pacejkaTyre` the fast tyre model, `magicFormulaTyre` the high-fidelity one. Point 2 met 2026-11-29: a real car with its own measured parameters and measured handling, the Hyundai IONIQ 5 of Schulz and Snobar's KIT dataset (2026, doi 10.35097/44a91t97pmnha1k9, CC BY-SA 4.0; free, no SAE or Pacejka data bought). Only run 3 set up the axle cornering stiffnesses and the curvature E. On the 42 held-out steady-cornering bins (runs 1 and 4 to 9, 0.11 to 0.31 rad, 4.4 to 15.6 m/s, up to 0.82 g, both directions) the yaw-rate gain is within 1.9 % RMS and the sideslip within 0.0059 rad. The linear single-track model fitted on the same run gives 2.7 % and 0.0084 rad, and the bound is three times the replicate scatter of the repeated sweeps (2.6 % and 0.017 rad) (`vehicle-measured-handling.test.js`, docs/limits.md "Measured handling of a real car", which states what it does not cover).

### P6. SOFT-01 Cloth

- **Simulation:** GPU cloth (three.js `webgpu_compute_cloth`, verlet in compute) and CPU cloth.
- **Pinning:** anchor vertices to points and to rigid bodies (Ammo cloth).
- **Collision:** with spheres, capsules, boxes and meshes.
- **Forces and drawing:** wind and gravity; stretch and bend stiffness; drawn as a skinned or updated mesh at no extra
  cost.
- **Today (2026-11-27):** every checklist item is built. GPU cloth: `GPUCloth` of `@margoengine/physics/gpu-cloth`
  (XPBD edges by colour in compute, 30 substeps a step, tethers), pinned to points and tied to rigid bodies, meeting
  spheres, capsules, boxes, planes and meshes as signed distance fields, in the world or on bodies, with wind, gravity
  and stretch, shear and bend compliance, drawn by `drawGPUCloth` (`@margoengine/gltf/soft-mesh`) from the buffer the
  compute writes (no readback, no upload); on the WebGL2 layer and in Node the same passes run in a Rust kernel with SIMD
  (`cloth-kernel.wasm`, exact work counts in `stats.work`, 8cc5b7d0e), and `wind` takes the shared `FlowField`
  (e5b36ab30). CPU cloth:
  `soft.create` of `@margoengine/physics/soft` (Wasm, two-way contact, self contact, tearing, water), drawn by
  `drawSoftBody`. Quick start, three.js migration note, debug view (`PhysicsDebugView.add(cloth)`) and the example page
  `examples/test-pages/cloth.html` (flag on a pole, cloth on a ball, the pointer pushing it) are in. Tests:
  `packages/physics/tests/gpu-cloth.test.js`, `gpu-cloth-check.mjs` (WebGPU and the WebGL2 layer). PA-06 is fixed; the
  CPU cloth's PA-05 soft-world snapshots, X-28 face aerodynamics, X-30 tethers and X-31 skinned cloth landed
  2026-11-27, with cloth vertex block descent (X-27, 5fbceae4a) and adaptive tearing; PA-29 is fixed (a sail lashed to
  a free hull drives it with the whole of its load, 7b0bfd12d). The CPU cloth bends by
  measured KES-FB2 rigidity (`material.bending`, set by `setFabric`: Bergou et al. 2006 hinge vectors gathered into each
  triangle's curvature tensor, a plate with no Poisson coupling, solved exactly with the threads), on the exact heavy
  elastica to (cell / length)^2 and within the KES-FB2 face and back band of FAST's measured cantilever in seven of the eight
  directions of four woven fabrics (linen's warp outside, `tests/soft-bending.test.js`); KB-SOFT-LASHCONTACT1 is fixed
  (41edc7d44). Point 1 closed 2026-11-28: one choice on both backends, `setSolver('constraints' | 'vertex-block')` on the
  CPU cloth and `solver: 'constraints' | 'vertex-block'` on the GPU cloth (default `'constraints'`, the fast tier;
  `'vertex-block'` the high-fidelity tier), the GPU cloth bending by the CPU cloth's measured per-triangle curvature
  elements, each tier validated on the exact heavy elastica (`tests/gpu-cloth-bending.test.js`, `tests/soft-bending.test.js`:
  the vertex-block tier within (cell / length)^2 at the defaults on both backends, the GPU XPBD tier's error second order in
  the substep and extrapolating onto it), and the CPU vertex-block cantilever's 64.7 degrees fixed (KB-SOFT-VBDBEND1).
  Point 7, 2026-11-28: placed gusts, pulls and tears on the CPU cloth's `cue`, with its target shapes, and gusts, pulls and a
  `seed` on the GPU cloth (`tests/soft-cloth-direct.test.js`, `tests/gpu-cloth-direct.test.js`); the GPU cloth's target
  shape followed on 2026-11-29 (`setTargetShape` and `cue({at, target})`, fitted every substep on the GPU by a one-sided
  Jacobi decomposition: its pull is the CPU cloth's to 1e-5 with no net force or torque). Point 2, 2026-11-28: linen's warp is the instruments disagreeing, not the model (with FAST's own B the strip hangs on
  FAST's 41.5 degrees; FAST reads it 1.65 times KES-FB2's B where the other seven read 0.95 to 1.41), so any elastic model
  fed KES-FB2's B misses it alike, at the state of the art (`tests/soft-bending.test.js`).
  Point 3 re-scored 2026-11-28 against every web rival's documented cloth features (three.js `webgpu_compute_cloth`,
  `physics_ammo_cloth` and its Ammo soft body: anchors with hardness, rigid and soft contact, cluster collision, `cutLink`,
  aero models with lift and drag, pressure and volume, damping and friction; Babylon's V1 cloth on Ammo; PlayCanvas and Rapier,
  which have none): every row is met on the CPU cloth (two-way anchors, continuous self and soft-soft contact, tearing and
  cuts, per-face lift and stall, gas pressure and volume, skinning, tethers, water, snapshots, threads, measured fabrics,
  two solvers, cues) and the GPU cloth is a superset of three.js's compute cloth (more colliders, measured bending, two
  solvers, cues, a Rust twin on WebGL2). Rows a rival has on the GPU path that the GPU cloth lacks: none; the GPU cloth's own
  gaps against the CPU cloth (self contact, tearing, per-face lift) are listed in docs/limits.md.
  Point 2, 2026-11-28 (24578e4e54): the Cusick drape coefficient of eight measured viscose wovens (Gürarda and Çeven 2017),
  nothing fitted, on a specimen cut from the woven sheet (`SoftBodyDesc.cloth(..., inside)`, d4984cd2d, which fixed
  KB-SOFT-DISKDRAPE1: a triangle mesh cannot shear): the GPU cloth with the fabric's measured shear misses by 1.2 points in
  the mean and 2.9 at worst, inside CLO 3D's published 8.8 (Kim and Lee 2024), at the state of the art
  (`tests/gpu-cloth-drape.test.js`, docs/limits.md); its vertex-block tier reads 24.3 and the CPU exact solve 29.4 against
  25.56 on the limpest.
  Score against the eight points, 2026-11-28: 1 met; 2 met on the GPU cloth's two tiers and the CPU exact solve, open on the
  CPU vertex-block solver, which creeps on a draped sheet (KB-SOFT-VBDCREEP1: its ground dashpot and its start at rest
  were fixed on 2026-11-29, so a sheet let go falls as a point does; a hanging overhang still comes down at 2 mm/s, the
  sweeps being too few for the measured threads); 3 met; 4 open; 5 met (a cloth that starts
  inside a collider leaves it at 0.1 m/s, KB-SOFT-STARTPOP1 fixed); 6 met; 7 met (the GPU cloth's target shape landed on
  2026-11-29); 8 met. The row stays open.
  Open against the eight points: (4) the GPU cloth's
  ties to dynamic bodies are two way since 2026-11-29 (each tied body solved in the cloth's substeps with its mass and
  inertia, Mueller et al. 2020: momentum whole, angular momentum to first order in the substep, the energy of a hung or
  swung box never rising, `tests/gpu-cloth-ties.test.js`; the WGSL pass not yet compiled on a GPU); its colliders on
  dynamic bodies are two way too since 2026-11-29 (`twoWay`, default true: the body solved as a tied one, a cloth falling on a
  free box giving it exactly gravity's impulse on the cloth, momentum whole, the energy never rising, the same bits on 1 and
  4 threads and after a restore, `tests/gpu-cloth-contact-ties.test.js`; its WGSL pass not yet compiled on a GPU), so
  SOFT-01 <-> DYN-01 is met both ways and ATMO -> SOFT-01 by the `FlowField` wind; still open: FIRE-04 -> SOFT-01, a
  `BlastSolver`'s overpressure loading the cloth (neither cloth reads it; the CPU cloth's `blast` cue is a placed impulse); (6) the CPU route's threads landed (`threads`, a static schedule, the same bits at 1 to 8 threads, each thread's work counted); and speed against the rival's demo (quiet speed phase).

### P7. SOFT-02 Ropes and chains

- **Rope (Ammo `physics_ammo_rope`):** anchored at either end to a point or a rigid body; collides with rigid bodies;
  length, stiffness and segment count; drawn as a line or tube.
- **Chains:** chains of rigid links through joints.
- **Today (2026-11-29, Claude):** `Rod` (`@margoengine/physics/rod`) anchors either end to a point or a body, collides
  through its capsule links, takes length, stiffness and segment count, and draws from `rod.points()`; chains of rigid
  links are multibody joints. Quick start, the `physics_ammo_rope` migration note and the debug view
  (`PhysicsDebugView`, a rod's links and joints) are in `packages/physics/README.md`; the example page is
  `examples/test-pages/rods.html` (a rope with a crate, a strumming cable, a mooring line and a capstan, each button
  checked, on WebGPU and the WebGL2 layer). Speed against the rival's demo waits for the quiet speed phase.

### P8. SOFT-04 and SOFT-06 Soft volumes (counted as one item)

- **Soft volume (Ammo `physics_ammo_volume`):** a deformable closed mesh that keeps its volume or pressure, collides
  with rigid bodies and the ground, and takes impulses (Babylon V1 soft bodies cannot take forces; Margo must).
- Anchoring and stiffness options.
- **Today:** both are landed and REOPENED. Fracture, FEM tissue and bursting are beyond parity.
- **Today (2026-11-27, Claude laptop):** `SoftBodyDesc.volume(mesh, options)` makes one from any closed mesh (a geometry
  primitive, a core `Geometry`, a loaded glTF primitive), welded at its seams, holding its volume or a sealed gas;
  impulses and forces move it at J / M and F t, it trades momentum with rigid boxes, anchors by pinned particles,
  targets and `attachParticle`, and draws through `drawSoftBody` with its own UVs; quick start, migration note,
  example page (`examples/test-pages/soft-volumes.html`) and debug view (`PhysicsDebugView.add(body)`) in
  `packages/physics/README.md`. (2026-11-28) The surface and cell tiers sit behind `volume(mesh, {tier})`, default `'surface'`; `'cells'` fills the
  mesh by isosurface stuffing and meets Hertz contact within 6% at the default passes, on a held-out load too (fixing
  KB-SOFT-FORCEKICK1, KB-SOFT-CONTACTSPLIT1 and KB-SOFT-VBDGUESS1 on the way). (2026-11-28) `volume(mesh, {pressure, membrane})` makes the shell an incompressible neo-Hookean sheet solved with its gas by vertex block descent; a pressurised ball meets the thin-sphere closed form and its stiffness against pressure, on a held-out sheet too. `body.openVent` lets the gas out by compressible orifice flow (choked blowdown on its closed form, the jet's thrust moving the shell) and a membrane's `burstStretch` bursts it. `body.cue({at, ...})` places impulses, pokes, blasts, vents and targets on the soft clock, replaying after a snapshot, and `setTargetShape` draws a body toward a shape with no net force or torque. (2026-11-28) `membrane.network` makes the sheet the Davidson-Goulbourne nonaffine network, which stiffens at large stretch: fitted to Treloar's 1944 uniaxial test alone, the kernel's sheet gives his held-out equibiaxial and pure-shear stresses within the fit's 95% prediction interval at all 26 points (`packages/physics/tests/soft-membrane-treloar.test.js`; neo-Hookean stays the fast default). (2026-11-28) `membrane.relaxation` makes the sheet a standard linear solid (one Prony term): a held sheet relaxes on its closed form, and a basketball fitted to three of Allen and Allen's (2022) measured drops follows the ten held-out pressures from 2 to 13 psi within twice their uncertainty, at the state of the art against the paper's own model (`packages/physics/tests/soft-membrane-relaxation.test.js`). (2026-11-29) Cells take the same two: `CellMaterial.network` gives Treloar's held-out equibiaxial and pure-shear stresses within the uniaxial fit's 95% prediction interval at all 26 points, and `CellMaterial.relaxation` follows the standard linear solid's closed form on a neo-Hookean and a network cell (`packages/physics/tests/soft-cells-network.test.js`). (2026-11-29) Gas inside a shell of cells: `setGasPressure` on a vertex-block body of cells fills the cavity they close around, solved in the cells' sweep; a hollow sphere meets Lame's thick-walled sphere, the error halving as the cells halve (`packages/physics/tests/soft-cells-gas.test.js`). Open: a measured drop for the cells' relaxing arm (the basketball on cells was built: a thin wall of linear tetrahedra locks in bending, `docs/limits.md`; the arm is the membrane's law, validated there); the float32 momentum loss (KB-SOFT-F32MOMENTUM1). (2026-11-29) Point 6, threads: `SoftBodies.attach(physics, {threads})` sweeps the bodies of cells on 1 to 8 threads, a body whole to one thread on a fixed schedule, with a shared-memory build of the soft kernel; 14 blocks step to the same hash and particle bits on 1, 2, 4 and 8 threads, with the work counted (`packages/physics/tests/soft-threads.test.js`). One large body stays one thread's (`docs/limits.md`). Point 6 is met for many-body scenes.
- **Score (2026-11-29, Claude laptop): REOPENED, 7 of 8 points met; KB-SOFT-NODALBLOWUP1 fixed (afe9eb6e65) and KB-SOFT-CRACKRES1 closed (a duplicate of KB-SOFT-LADDERCRACKS1); point 5 open for KB-SOFT-STIFFMODE1.** Point 2 met at the state of
  the art: against Diani et al.'s (2014) measured bounce, RMS 0.120 and worst 0.192 since afe9eb6e65's symmetric sweep (0.122 and 0.194 before) against their finite element model's
  0.147 and 0.248 on its 14 temperatures (`tests/soft-cells-diani.test.js`), after KB-SOFT-LOCKING1 and `refine`.
  - Met: point 1 (the surface and cells tiers); point 3 (every Ammo `btSoftBody` volume feature the rivals expose,
    and more); point 4 (rigid both ways, water loads and wind, each with a test); point 5
    (`packages/physics/tests/soft-volume-extremes.test.js`, plus the KB-SOFT-VBDEDGES1 fix); point 6 (for many-body
    scenes); points 7 and 8.
  - Fixed: KB-SOFT-F32MOMENTUM1 (2026-11-29): a free body is solved in a frame at its centre of mass moving with it, and
    keeps its momentum to float32 rounding wherever it is (`packages/physics/tests/soft-volume.test.js`).
  - Fixed: KB-SOFT-LOCKING2 (2026-11-29): the rubber curve, the network and orthotropic cells hold their bulk at the
    particles as the neo-Hookean ones do, each 0.4998 ball within 3% of Hertz (`packages/physics/tests/soft-cells-locking.test.js`).
  - Fixed: KB-SOFT-NODALBLOWUP1 (2026-11-29, afe9eb6e65): passes start no higher in incremental potential than where
    the body was and sweep in alternating directions, so a free block of 0.4998 nudged at a corner loses energy
    (`packages/physics/tests/soft-cells-locking.test.js`). KB-SOFT-CRACKRES1 closed as KB-SOFT-LADDERCRACKS1 (8fa00a0154).
  - Open: KB-SOFT-STIFFMODE1 (a stiff undamped surface volume's internal mode grows in free flight; point 5), in
    `docs/known-bugs.md`. The row stays REOPENED until it closes.
  - The audit entry (`docs/physics-solver-audit.md`, SOFT-04) has each point.

### P9. BREAK-01 Breakable objects

- **Convex breaker (three.js `physics_ammo_break`):** a convex object breaks on impact above a threshold into convex
  pieces around the impact point; the pieces become rigid bodies with the right mass; works with any convex glTF mesh.
- Pre-fractured pieces as an option.
- **Today:** `@margoengine/physics/breakable` (landed b63a217ba): convex breaker, pre-fractured or at the hit, pieces as rigid bodies of the exact mass, any convex glTF mesh, quick start, three.js migration note, example page (`examples/physics-breakable.html`) and debug view (`debugRender`). X-40 and X-43 DONE, X-41 and X-42 PARTIAL (a concave mesh breaks as itself through `parts`, its `convexDecomposition`, since 2026-11-28, the decomposition being a build-time step; rigid bonds hold an impulse, not a strain). Scored against the eight points in `docs/physics-solver-audit.md` (BREAK-01): all eight are met (the score below). PA-40, 41 and 44 (voxel collapse and block damage, BREAK-02) and PA-50 (vfx ejecta into rigid bodies) are open in their own packages. Speed against the rival's demo waits for the quiet speed phase. Since 2026-11-28 it has two tiers behind `criterion`: the impulse breaker (fast, default) and an energy tier from Tavares' measured single-particle breakage model, with Grady's fragment size for fast runtime splits (`tests/breakable-energy.test.js`).

- **Score (2026-11-29, Claude laptop, under the rules of 2026-11-28): DONE, 8 of 8.** Each point with its commit and
  test (`packages/physics/tests/`; the full text is in `docs/physics-solver-audit.md`, BREAK-01):
  1. Tiers behind `criterion` (default `'impulse'`, the fast tier; `'energy'`, Tavares' measured model): 6c8b3554ea;
     `breakable-energy.test.js`.
  2. Measured validation, at the state of the art: 6c8b3554ea; `breakable-energy.test.js` (the breakage probability,
     the measured size curves of two stones and, held out, the drop-weight result of Tavares' Fig. 17).
  3. Breadth past three.js `ConvexObjectBreaker`: b63a217ba3 (bonds, anchors, debris policy, blast, snapshots) and
     4cb678a9c8 (a concave mesh through its convex parts); `breakable.test.js`, `breakable-concave.test.js`.
  4. Coupling with the neighbours on main, through the impacts and fragments fields: 91f66ca30a;
     `coupling/breakable.test.js`. Explosives that push the body themselves refuse the `BreakableWorld`
     itself, which would push it twice (KB-BREAK-BLASTTWICE1, fixed 2026-11-30).
  5. Robust over the documented range, coded errors outside it: b02c283f8f, 96a8e79eea and e46e5536a8;
     `breakable-extremes.test.js`.
  6. Scale: e46e5536a8 (work counts) and fdd3f8751b (the fracture worker, bit for bit, and the bounding-box cull);
     `breakable.test.js` ("a fracture reports its work counts"), `breakable-worker.test.js`, and the worker in a
     browser by `npm run test:physics-breakable-page`. No Rust/Wasm port, by measurement. Not moved off the stepping
     thread: the hit (the kernel builds and steps the pieces there) and an `'impact'` body's cut.
  7. Direction for film (seed, sites, pattern, a break placed at a time and place): 7fac780f01;
     `coupling/breakable.test.js`.
  8. Honest: docs/limits.md ("Breakable objects") and docs/known-bugs.md, kept with each commit above.
  Extras: quick start, three.js migration note and debug view (b63a217ba3), the example page checked in a browser on
  WebGPU and the WebGL2 layer (7317a43bab).

### P10. SEA-02 Ocean surface

- **Rendering (three.js `webgpu_ocean`, `webgl_shaders_ocean`, the Water add-on, Babylon `WaterMaterial`):** FFT or
  Gerstner waves; wind speed and direction; wave height and length; choppiness; reflection and refraction.
- **Physics:** a height and normal query at any point (on the CPU or one frame behind on the GPU), so things can float.
- **Today (2026-11-27, Claude laptop):** both parity items are built: `FFTOcean.sample` and `Water.sample` answer on the
  CPU with no readback (matching the GPU frame to 7e-6 m on WebGPU and the WebGL2 layer), `FFTOcean.setWind` re-tunes
  live, `setDebug` is the debug view, `seaSurface` floats bodies through SEA-12, with a quick start, migration note and
  `examples/ocean.html` (`packages/water/README.md`). Open: `FFTOcean` reflects a sky gradient, not the scene (`Water`
  has reflection and refraction); speed is unmeasured (speed phase).
- **Point 4, the trade with floating bodies (2026-11-29, Claude laptop, on Scott's order of 2026-11-27):** met. The sea
  gives a floating body (SEA-12) its buoyancy and Froude-Krylov work, and the body gives work back through its own waves
  (the coupled radiation memory) and its displaced volume to SEA-04 (`displacing`, `bodyWakes`, volume kept to 2e-9 m³).
  `LoadSolver.bodyLoad(i).waves` accounts the waves' side each settled step: `given` = change of `held` + `radiated`
  exactly, `radiated` never negative, and their `force` (the sea takes the opposite impulse), on both the TypeScript
  and native paths. `tests/coupling/sea02-floating-exchange.test.js`: Kramer's sphere heaving near resonance in a 2 mm
  swell keeps nothing over 25 periods (the sea's work equals what it radiates, 0.5 %), radiates the stepped memory's
  damping times its measured heave squared (0.5 %; the stepped damping is the kernel's to w dt), and its waves' load
  averages to zero (2 % of its swing; the drift force is second order). Heave alone in the test: a free sphere drifts down
  the swell and pitches with almost no damping, so it never reaches a steady swing to judge.
- **Point 1, the high-fidelity tier (2026-11-29, Claude laptop):** first piece landed. `SpectralSea` `order: 2` (default
  1, the fast linear tier) adds the second-order bound waves of every pair of waves up to 2.5 f_p (Sharma and Dean 1981,
  Dalzell 1999), refused past 2048 paired waves or an Ursell number of 40; `tests/sea-order2.test.js` holds it to
  Stokes's harmonic over a bottom, Longuet-Higgins's deep pairs, Longuet-Higgins and Stewart's set-down and Rayleigh's
  standing wave. Second piece (2026-11-29): the crest check closes point 2's crests: a sea made from CDIP buoy 100's
  spectrum at `order: 2` gives the buoy's mean crest and highest third and tenth (held out) within a 3-hour record's
  scatter, or no farther off than Forristall's (2000) second-order crest model, which reads them 3 to 8 % high
  (`tests/sea-measured.test.js`); and `choppiness` (0 to 1) moves the surface's particles along their orbits with a
  query for the particle over a place (`tests/sea-choppy.test.js`: Gerstner's trochoid with Stokes's second harmonic,
  the particle's velocity, the moved surface's normal). Third piece (2026-11-29, with point 6's second): met. The bound
  potential (derived from Sharma and Dean's free-surface condition) adds to the water's velocity, the surface velocity and
  the pressure, with Bernoulli's -rho |grad phi1|^2 / 2 and its constant, consistent to second order up to the crest
  (`tests/sea-order2-flow.test.js`: Stokes's second order over a bottom and Longuet-Higgins and Stewart's (1960) deep
  difference potential to 1e-12, the pressure at the second-order surface 0 to third order in any directions and depth),
  so a hull's pressure integral carries the incident waves' second-order loads, their mean drift and slow drift included
  (a submerged box's mean lift is the closed form to 1e-9); `waveComponents` writes the strongest bound waves into the
  room a renderer gives (all of them reproduce `elevation` to f32; Water's 896 hold 34 to 40 % of a storm sea's bound
  variance, `docs/limits.md`). The drift a body's own scattered waves make is the hull's, not the sea's.
- **Point 3, broader than the rivals (2026-11-29, Claude laptop):** first of three pieces landed. `SpectralSea` `across:
  {min, max, nodes}` reads the wave field at the nodes of a grid and blends each wave's amplitude bilinearly between them,
  every place keeping every wave's wavenumber and phase (a slowly varying wave train, Whitham 1965 and Bretherton and
  Garrett 1968; Jeschke et al. 2018's amplitude field), so one continuous sea is calm in a bay and rough beyond it, at
  order 1 and 2, choppy or not, natively with the TypeScript bits (`tests/sea-across.test.js`: a node's sea is its own
  spectrum's to 1e-12, a uniform field the sea with no grid, the exact bilinear amplitudes, the normal the height's
  central difference to its derived bound). Piece 2a (2026-11-29): `ride: true` makes the waves ride a uniform current,
  each Doppler-shifted to sigma + k . U at a fixed place (Bretherton and Garrett 1968; Peregrine 1976; Jonsson 1990), the
  sea the still sea at x - U t at order 1 and 2 and choppy, natively with the TypeScript bits (`tests/sea-ride.test.js`).
  Piece 2b (2026-11-29): `ride: {direction, stations}` rides a current varying along one direction: refraction
  (Snell's law and the Doppler dispersion relation's root), wave action conservation, blocking and turning, and the
  Miche cap, Longuet-Higgins and Stewart's (1961) collinear and shear closed forms to 1e-13 and blocking at
  U = -g / (4 omega), natively with the TypeScript bits (`tests/sea-ride-varying.test.js`; order 2 refused there, no
  reflected wave at a turning point, docs/limits.md). Piece 3 (2026-11-29): the spectrum families `tma` (Bouws et al.
  1985), `ochiHubble` (1976) and `torsethaugen` (Torsethaugen and Haver 2004, DNV-RP-C205 A.2), Pierson-Moskowitz and
  Bretschneider as JONSWAP at peakedness 1 (an identity test), and the spreads cos^n, cos-2s with Mitsuyasu's s(f),
  Donelan-Banner sech^2 and Poisson beside cos^2, each to its closed-form moments, mean resultant lengths and DNV's
  published PM periods, and summed natively with the TypeScript bits (`tests/sea-spectra.test.js`). Piece 4
  (2026-11-30): `phillips` (Tessendorf 2001), `sumSpectra` (a wind sea and any swells, moments adding), Hasselmann's s(f)
  and `blend` toward every direction, from the rival check below.
- **Point 3, the row-by-row rival check (2026-11-30, Claude laptop, from public docs, API pages, live example GUIs and
  papers only, no source):** rivals three.js `Water`, `WaterMesh`, `Water2` and the ocean examples (T-W, T-WM, T-W2),
  Babylon `WaterMaterial` (B-WM) and its WebGPU OceanDemo (B-OD, Horvath 2015's spectra), PlayCanvas (PC, no ocean
  example), luma.gl's spectral ocean (LU), web-ocean (WO), Three.js Water Pro (WP), WebTide (WT) and `webgl-fft-ocean`
  (NPM). SS = `SpectralSea` and the `physics/waves` writers, FO = `FFTOcean`, W = `Water`.

  | Capability | Rival (public docs) | Margo |
  |---|---|---|
  | JONSWAP spectrum, fetch-limited | WO, B-OD, FO-class | met: `jonswap` (physics/waves); W `wind {speed, fetch}`; FO `spectrum: 'jonswap'` |
  | Pierson-Moskowitz | Horvath / B-OD | met: `jonswap` `peakedness: 1` |
  | Phillips spectrum | LU, WT, NPM, Tessendorf 2001 | met: SS `phillips` (Tessendorf's PM identity, peak sqrt(2/3) / L, `tests/sea-spectra.test.js`); FO `'phillips'` |
  | TMA finite-depth spectrum | B-OD "Ocean depth", Horvath | met: SS `tma` (Kitaigorodskii's factor to its definition); FO deep only (W and SS carry shallow water) |
  | Unified short-wave spectrum (Elfouhaily) | none (WO capillary term only) | met beyond rivals: `elfouhaily`, `tests/sea-slopes.test.js` |
  | Bretschneider, Ochi-Hubble, Torsethaugen | none on the web | met beyond rivals: `jonswap` peakedness 1, `ochiHubble`, `torsethaugen` (`tests/sea-spectra.test.js`) |
  | Directional spread width on the wind sea | B-OD "spread blend", Horvath | met: `spread` on every family (cos^2, cos^n, cos-2s, Donelan-Banner, Poisson, Hasselmann) |
  | Donelan-Banner spread | WO, Horvath | met: `spread: 'donelan'` (r1 to the circle integral) |
  | Mitsuyasu / Hasselmann frequency-dependent s(f) | Horvath (B-OD's method) | met: `{s}` (Mitsuyasu) and `{hasselmann}` (r1 = s / (s + 1)) |
  | Spread blend toward isotropic | B-OD "spread blend" | met: `blend` (r1 times 1 - blend exactly) |
  | Swell, long-crested, own period/direction/spread | WO, B-OD "Swell" | met: SS `look.swell` (share, period, direction, spread s 1-100, peakedness), `tests/sea-look.test.js`; WaveSolver open-edge swell |
  | Two full spectra summed (local + swell, each own wind, fetch, spread, peak, fade) | B-OD | met: `sumSpectra` (any families, moments add); SS `look.swell` too |
  | Short-wave fade / band cut | B-OD "short waves fade", FO cascades | met: frequency grid, FO `minWavelength`, W footprint fade |
  | Wind speed + direction live | all | met: W/FO `setWind`, SS `refresh()` from WaveSolver, `setLook` |
  | Wave height / length controls | T-W, B-WM (waveHeight, waveLength) | met: W `waves`, `setWaveHeight`; SS `jonswap` height/period |
  | Choppiness (horizontal displacement) | LU, WO, WT, B-OD lambda | met: SS `choppiness` (`tests/sea-choppy.test.js`), FO `setChoppiness` |
  | Second-order bound waves | none | met beyond rivals: SS `order: 2` (`tests/sea-order2*.test.js`, CDIP crests) |
  | Capillary dispersion | WO | met: SS `surfaceTension` |
  | Fold / Jacobian at a query place | LU, WO (foam source), FO.sample `jacobian` | in progress in a separate lane (SS choppy `sample`); FO.sample `jacobian` met |
  | Whitecaps / foam from crests | LU, WO, WP, B-OD | met: FO Jacobian foam + lifetime; W `whitecaps` (Callaghan 2008); `FoamSolver` + `SeaFoamSurface` (physics) |
  | Foam drift / streaks / persistent crest foam | WO, WP | met: W residual foam streaks along flow (Dupuy-Bruneton) |
  | Contact foam round objects | B-OD "foam contact" | met: W `contactFoam`, `foamDistance` |
  | Shallow water, depth | B-OD depth | met: SS finite-depth dispersion, Miche/McCowan caps, Ursell refusal; W terrain flow |
  | Shore / surf / run-up | none of the FFT rivals (WP unconfirmed) | met: W surf (eikonal refraction, shoaling, breaking), `breakerLine` |
  | Spectrum varying across the scene | none | met beyond rivals: SS `across` (`tests/sea-across.test.js`) |
  | Currents (Doppler, refraction, blocking) | none (T-W2 flow map is texture scroll) | met: SS `ride` uniform and varying (`tests/sea-ride*.test.js`) |
  | Flow map / flow direction (river look) | T-W2 | met: W terrain flow / rivers (`./flow`), SS `current` |
  | LOD / cascades | WO CDLOD, B-OD clipmap, FO-class cascades, WP | met: FO 1-4 cascades, `followCamera`, `lodRings` debug; W `horizon` to 10,000 km |
  | Tiling / repetition avoidance | WO 6 cascades | met: SS is a non-periodic sum (no tile); FO disjoint bands |
  | Curved-Earth / sphere ocean | WT, Babylon forum ocean | **gap** (rendering, `packages/water`: W horizon is a flat plane; not built here) |
  | Planar reflection, render list | T-W, T-WM, B-WM, PC | met: W `WaterReflection` + Reflector (FO reflects the sky only; W is the reflecting path) |
  | Refraction | T-W2, B-WM | met: W `sceneColor` Snell ray |
  | Normal-map input (waterNormals, bumpTexture) | T-W, T-WM, B-WM | met by procedural ripples (W `chop`); no texture input (not needed) |
  | Glitter / roughness at distance (LEAN) | WO | met: W Toksvig footprint + Cox-Munk lobe (`test/glitter.browser.mjs`) |
  | Subsurface scattering on crests | WO, B-OD SSS | met: `@margoengine/water/scatter` (W only; not FO: **water**) |
  | Underwater, caustics | WP, PC toon tutorial (under-water pass) | met: `water/underwater`, `water/caustics`, W fog |
  | Buoyancy | WP, B-OD, PC tutorial | met: `floating` + `seaSurface` (SEA-12 DONE) |
  | Height query on CPU | B-OD (readback), WP | met: SS/W/FO `sample` on CPU, no readback |
  | GPU readback | B-OD | met: FO `readFrame({signal})` |
  | Kelvin / ship wakes | LU (hook only) | met: `WakeSolver`, `steadyShipWaves`, `water/ships`, `WaterWake` (SEA-04 DONE) |
  | Determinism, seed, absolute time | LU seed + time, WP multiplayer | met: SS `seed`, pure bits, native same bits; FO `seed`, `setTime`, `settle` |
  | Presets / artist controls | WP 8 presets, B-OD GUI | met: `water/settings` 13 live rows + 11 looks; SS `look`, `waveHit` |
  | Spray, rain | WP | met (W `spray`, rain ripples; SEA-13) |
  | Wind-gust ripple patches | WO | met: W `chop` travelling wind patches |
- **Point 6, scales (2026-11-29, Claude laptop):** first piece landed. `SpectralSea.load(options, {threads})` sums the
  sea in Rust/Wasm SIMD (the sea-surface-kernel crate, plain and shared builds in `scripts/wasm-blueprints.mjs`): the
  linear waves, a choppy sea's particle search and the order-2 pair sum two pairs to an f64x2 lane, with the TypeScript
  sea's bits on every query (the pair sum's two running sums are now the TypeScript order too). `sampleMany` splits a
  batch of places among 1, 2 or 4 participants; `readNativeWork()` counts places, wave terms, pair terms and lane terms
  (`tests/sea-native.test.js`, near the cell and 1e8 m out in it). Second piece (2026-11-29): met. The bound potential's
  velocity and -d phi2 / dt run natively with the TypeScript bits on every query (an exponential a pair below the still
  level, a lane each, the rest two pairs to an f64x2 lane), and the work counts count both pair sums.
- **Point 7, directable for film (2026-11-29, Claude laptop):** met. A seed picks the sea, `waveHit` of the loads places
  a NewWave, and `SpectralSea` `look` (or `setLook` live) steers the look: `steepness` scales every height at its length
  and `swell` mixes a share of the variance into a long-crested JONSWAP band (cos^(2s) spread), the height kept and every
  wave keeping its phase, drawn directly through `waveComponents`. A look steeper than DNV-RP-C205's limiting average
  steepness (times tanh(k_p D), Miche 1944) is refused with a coded error naming the largest that passes
  (`tests/sea-look.test.js`: the factor exact, m0 kept to f32 rounding, the swell's mean cosine s / (s + 1), the limit at
  the derived height in deep and 10 m water).
- **DONE 2026-11-30 (Claude laptop, on Scott's order of 2026-11-27): 8 of 8 met.**
  1. Tiers: met. Fast linear `SpectralSea` (the default, `order: 1`) and the high-fidelity `order: 2` with its bound
     potential, and `choppiness` (9656ae0bbd, a2e2005ca5, 9f888d46e0; `tests/sea-order2.test.js`,
     `tests/sea-order2-flow.test.js`, `tests/sea-choppy.test.js`).
  2. Validation: met. Held-out CDIP storm records' wave heights and, at `order: 2`, their crests within a 3-hour
     record's scatter or no farther off than Forristall (2000) (b9ef4e18c7, c4c9c0298e, a2e2005ca5;
     `tests/sea-measured.test.js`).
  3. Rivals: met. A spectrum across the scene, currents riding and varying, every spectrum and spread family, the
     row-by-row rival table above (d908c76073, a074d7279a, 67adc5492a, 0e029d578e, c3a504a2f5; `tests/sea-across.test.js`,
     `tests/sea-ride.test.js`, `tests/sea-ride-varying.test.js`, `tests/sea-spectra.test.js`), and the choppy sea's
     fold, its Jacobian and squeeze axis in `SpectralSea.sample` (gap 4, 2c0525d65c, `tests/sea-fold.test.js`).
     Open as rendering, not this row: `Water`'s flat horizon (no Earth curvature, `docs/limits.md`).
  4. Coupling: met. The trade with floating bodies accounted (81463585c2,
     `tests/coupling/sea02-floating-exchange.test.js`).
  5. Extremes: met (83be4a6181, KB-SEA-EXTREMES1, `tests/sea-extremes.test.js`).
  6. Scale: met. Rust/Wasm SIMD sums with the TypeScript bits, threads and work counts (97838dc778, 9f888d46e0;
     `tests/sea-native.test.js`).
  7. Film: met. Seed, `waveHit`, `look` and `setLook` (bffde9ab40, `tests/sea-look.test.js`).
  8. Honest: met. `docs/limits.md` "Sea surface" and "Drawn sea" (23838f9c75) and KB-WATER-FARROWS1 fixed: `Water`
     draws its own continuous `windSea` on the open sea, not eight trains in rows (f5f01a6f6d,
     `packages/water/test/far-rows.test.js`); `docs/known-bugs.md` holds no open SEA-02 entry.
  Extras: quick start, three.js migration note, `examples/ocean.html` and the debug view (`SpectralSea.debugRender`,
  `FFTOcean.setDebug`), as listed under "Today" above.

### P11. SEA-04 Interactive water ripples

- **Ripples (three.js `webgl_gpgpu_water`, `webgpu_compute_water`):** a GPU heightfield; objects and the pointer push
  ripples; ripples spread, reflect and fade; floating objects ride them.
- **Today (2026-11-27, Claude laptop):** `Ripples` reflects off obstacles, takes the pointer (`disturbRay`) and moving
  bodies (`trackBody`), and with `cpu: true` floats bodies on the ripples this frame (`sample`, `seaSurface` with
  SEA-12), with snapshot and restore; `RippleField` is the same field without a GPU. Tested against the dispersion
  relation, the method of images and exact damping (`packages/water/test/ripple-field.test.js`), CPU against GPU to
  3e-6 m. A body's splash and wake are rated from its speed, not its displaced volume; PA-13, 17 and 23 (hull wakes,
  shot entry, rain) are other rows' parts.

- **DONE 2026-11-29 (Claude laptop; point 5 judged by the coordinator): 8 of 8 met.**
  1. Tiers: met. Fast `Ripples` / `RippleField` (the default) and fine `WakeSolver`; the advancing hull's own
     boundary by `steadyShipWaves` (6697d379a9, `tests/ship-waves.test.js`), behind `HullSolver`'s wake option
     `panels` (165aad29d6, `tests/coupling/sea04-panels.test.js`), with `surface: 'nonlinear'` (48b2e34048, dfce747dfd).
  2. Validation: met at the state of the art (`docs/limits.md`): Kajitani's held-out Wigley crest 9.8 % and 8.4 % low
     at Froude 0.316 and 0.267 against Raven's 11 % (`tests/ship-waves.test.js`, "the nonlinear tier against
     Kajitani"); seven tank wavelengths at 1.30 % RMS (`sea-wake-modes.test.js`).
  3. Rivals: met (b2084bbc39, audit "SEA-04 point 3", `packages/water/test/ripple-field.test.js`).
  4. Coupling: met; the hull wake reaction with roll and pitch (f947346b5e, KB-LOADS-WAKEWORK,
     `tests/coupling/seakeeping.test.js`) and the four-point record (166bf67f94).
  5. Extremes: met (166bf67f94, `tests/coupling/sea04-accepted.test.js`; 9bc340fd29, KB-SEA04-FINE1, nonlinear
     cells finer than the difference holds refused at the derived limit, `tests/ship-waves.test.js`).
  6. Scale: met (166bf67f94, `tests/coupling/sea04-workers.test.js`, `tests/sea04-workers.browser.mjs`).
  7. Film: met (166bf67f94, `packages/water/test/quay-diffraction-film.browser.mjs`).
  8. Honest: met (`docs/limits.md` "Steady ship waves by panels" and the wake rows; `docs/known-bugs.md`).
  Extras: quick start in 7 lines (`packages/water/README.md`, "Interactive ripples"); three.js note
  (`docs/from-threejs.md`, "Ripples"); example page `examples/water-ripples.html`; debug view `Ripples.setDebug`
  and `WakeSolver.debugRender` for `@margoengine/physics/debug-view` (`tests/sea-wake-debug.test.js`). Still a
  stated limit, not needed for DONE: `panels` with `reaction`.

### P12. SEA-12 Buoyancy

- **Floating (three.js `webgl_gpgpu_water` floats spheres):** any rigid body floats on SEA-02 or SEA-04 water with
  buoyancy from its submerged volume, plus drag and angular drag; works on boxes, spheres, capsules, hulls and meshes;
  one call to make a body float.
- **Today (2026-11-27, Claude laptop, on Scott's order):** the checklist is built. `floating(physics, bodies)` (`@margoengine/physics/loads`) floats any body from its own colliders in one call: spheres, boxes and capsules as their analytic shapes, hulls, closed meshes, cylinders, cones and compounds by exact integration below the water, with drag and angular drag, on SEA-02 (`Water`, `FFTOcean`, `SpectralSea`) or SEA-04 ripples through `seaSurface`; a quick start under 10 lines and a three.js note (`packages/physics/README.md`, `docs/physics-buoyancy-migration.md`); `examples/floating.html` (two crates, a capsule, a hull buoy and a glTF model on a swell with pointer ripples); `LoadSolver.bodyLoad` and `debugRender` through `PhysicsDebugView` (waterline, submerged edges, centre of buoyancy, load arrows). Tested against closed-form Archimedes drafts of every collider kind, a cylinder's wall-sided GM and a box's heave and roll periods; the buoyancy is now taken at the rigid step's energy-neutral pose (an undamped float gained 20 % of its heave a cycle at 60 steps a second, KB-LOADS-HEAVEGAIN1). Since 2026-11-27 floating bodies make waves by default: `radiation: 'fast'` (or `'fine'`) bakes each wet part with the SEA-08 panel method at the body's draft and steps it as coupled radiation memory; Kramer et al. (2021)'s measured sphere decays at its measured 0.76 s period (fine 0.2 %, fast 1 %) with WAMIT's heave coefficients (2 % and 6 %), and its held-out 0.5 D drop lengthens its period as measured (`tests/loads-floating-radiation.test.js`); the 0.3 D and 0.5 D drops follow the measured series to 0.043 and 0.069 H0 root mean square since the carried water's rate terms (0.056 and 0.14 before), short of the fully nonlinear models' 1 to 3 %, and stopped there on Scott's stop rule (`docs/physics-solver-audit.md`, 2026-11-28). Not DONE; open against the eight points: roll decay against a measured model test: met 2026-11-28 at the state of the art (`rollDamping`, default on: Ikeda's eddy making, with Ikeda, Fujiwara and Katayama's barge formula for sharp-cornered sections, and Kato's skin friction from the body's own sections; Jung, Chang and Jo's box, held out, rolls at 0.928 s against 0.93 s and decays with K 0.342 against 0.333 once the flume's two-dimensional waves are given back, 0.307 in open water; `tests/loads-floating-roll.test.js`); bodies make SEA-04 ripples by their displaced volume since 2026-11-27 (`Ripples.trackBody` `volume`: the field gains exactly the body's submerged-volume change, `packages/water/test/ripple-displace.test.js`; a height field carries no momentum, so volume is the conserved quantity) and since 2026-11-28 `displacing(bodies)` feeds the physics-side `WakeSolver` through SEA-04's `WakeBodySource` with the same volume account, a second floating body riding the first one's wake (`tests/coupling/loads-floating-wake.test.js`); and since 2026-11-28 two floating bodies rock each other through the wake (`bodyWakes`, KB-LOADS-OWNWAKE1 fixed): one submerged source and wake a body, each body reading the sum less its own through the footprint its own radiation sets by Haskind's relation, volume kept to 2e-9 m³ and no energy gained in a basin with no absorbing border (`tests/coupling/loads-floating-wake.test.js`); heave only, limits in `docs/limits.md`; robustness at the extremes since 2026-11-28 (`tests/loads-floating-extremes.test.js`: spheres from 1 cm to 100 m and 120 to 11,340 kg/m³ with no NaN and no energy gained, a 31 m/s entry, an hour afloat replayed bit for bit, a step that cannot resolve a body's heave refused with a coded error; and since 2026-11-28 the carried water's rate terms, Lamb's Lagrangian form stepped as a variational integrator, so an undamped body and its water keep their energy to the stepping's ripple with no trend, KB-LOADS-ADDEDRATE1 fixed: point 5 met); hydrostatics of many bodies: met 2026-11-28 in the Rust/Wasm loads kernel (`LoadSolver.load({threads})`: meshes, ellipsoids and capsules in one batch, the same bits as the TypeScript path and at 1, 2, 4 and 8 threads, rows and triangles counted; `tests/loads-hydrostatics-native.test.js`), and the drag of every wet body in a second batch of the same kernel (`drag.rs`: incident push, quadratic drag by Reynolds number, spin damping; one row a body, `dragRows` and `dragShares` counted, the same bits on both paths and at 1, 2, 4 and 8 threads, in still water and in a current), and the windage in rounds of a third (`wind.rs`: the silhouettes above the water of boxes, meshes, ellipsoids and capsules to the relative wind, the air sampled in JavaScript between rounds; rows, silhouettes, rounds and heights counted, the same bits on both paths and at 1, 2, 4 and 8 threads in a wind that veers with height); directing tools since 2026-11-27: `waveHit` (a NewWave crest placed at a time and place, or a seeded constrained NewWave in a random sea, drawn by `Water` through `waveComponents`), `ballast` (mass and centre of mass for a target draft, heel and trim, an equilibrium of the same buoyancy) and the LoadSolver's placed `impulses` (`tests/loads-floating-film.test.js`); speed against the rivals' demos in the speed phase.
- **DONE 2026-11-29 on Scott's call** ("Mark it as complete if we aren't going to do the last one"): 7 of the 8
  points met, and point 2's one gap, the large sphere drops, accepted as below. Nothing else is open.
- **Score (2026-11-29, Claude laptop, under the rules of 2026-11-28): 7 of 8 met (point 2's large drops accepted).**
  1. Tiers: met (the analytic fast tier and the fine tier behind one option, each validated).
  2. Validation: **open, and it cannot pass as it stands.** Roll decay is at the state of the art on a held-out case
     (Jung's box, `tests/loads-floating-roll.test.js`). The large sphere drops are not: against Kramer et al.'s
     measured series the 0.3 D and 0.5 D drops are 0.043 and 0.069 H0 root mean square off, where the published
     fully nonlinear and RANS models reach 1 to 3 % of H0 (the 0.1 D drop, 0.015 H0, is at the series' level). The
     work was stopped under the stop rule and is recorded in the audit; closing it needs a drag that follows the
     Keulegan-Carpenter number with its own measured data, or nonlinear radiation.
     **Scott, 2026-11-29: stop at 7 of 8.** Kramer et al. (2021, Energies 14(2) 269, section 4) state their model
     error as the largest deviation at troughs and crests, not root mean square: the RANS models up to 1, 2 and 4 mm
     (up to 3 % of H0) for the three drops, the fully nonlinear potential-flow model alike at 0.1 D and 0.3 D and up to
     8 mm (5 % of H0) at 0.5 D, and the linear potential-flow models an order of magnitude above RANS at 0.5 D. Margo's
     floating bodies are a linear-radiation (Cummins) model with body-exact hydrostatics and Froude-Krylov; their
     largest trough or crest deviations are 0.13 H0 at 0.3 D and 0.23 H0 at 0.5 D, within the linear class's band and
     short of FNPF and RANS. A body-exact radiation tier (radiation baked at 9 to 12 drafts, about 11 agent hours) was
     scoped and not built: 0.5 D might still miss, and the gain is a few percent of a 15 cm drop that no shot shows.
  3. Breadth: met.
  4. Coupling: met for every neighbour on main a film uses; heave reaches the wake both ways (`bodyWakes`). Sway,
     surge, roll and pitch do not feed the wake and bodies do not scatter waves (docs/limits.md).
  5. Extremes: met.
  6. Scale: met (2026-11-29). The hydrostatics, the drag, the windage and the radiation memory (exponential,
     resonant and six-axis coupled modes) of every compact body run in the Rust/Wasm loads kernel with SIMD, split
     over 1 to 8 threads, bit for bit the TypeScript path at 1, 2, 4 and 8, with work counts
     (`tests/loads-hydrostatics-native.test.js`). The sea and the wind are JavaScript fields, sampled a body at a
     time between the batches, and each body's wrench is added to its rigid row in body order in TypeScript (the
     order keeps the sum's bits). No GPU path is built (the loads are needed inside the same step); both are in
     docs/limits.md.
  7. Film controls: met.
  8. Honest: met (docs/limits.md, docs/known-bugs.md and the audit carry each of the above).

### P13. FLUID-02 and FLUID-03 Real-time particle liquid (counted as one item)

- **Liquid (three.js `webgpu_compute_particles_fluid`, MLS-MPM in compute):** a GPU particle liquid at interactive
  rates, with tens of thousands of particles or more; container walls; pushed by the pointer and by rigid bodies;
  drawn as a fluid surface.
- **Drawing:** the surface pass also draws other particle systems as fluid (Babylon `FluidRenderer`).
- **Today:** the GPU path landed 2026-11-27: `GPULiquid` in `@margoengine/water/liquid` steps 65,536 MLS-MPM particles
  by default (the check; up to 1,048,576) in five compute passes a substep with no readback, held by the container's
  walls, stirred by the pointer, pushed by up to 8 sphere and box colliders that read back the liquid's force on them,
  and drawn as a liquid surface by `ParticleLiquid` from its particle buffer; `ParticleLiquid` draws any other particle
  system the same way. Deterministic with snapshot and restore; a quick start, a three.js note, `examples/gpu-liquid.html`
  and a debug view (particles by speed or density, the grid, the container, colliders); on the WebGL2 layer its CPU twin
  steps it (`packages/water/test/gpu-liquid-check.mjs` passes on both). Since 2026-11-27 also capsule, plane and
  triangle-mesh colliders (`bakeLiquidMesh`, a distance field) and `link(body, collider)`, one call that couples a
  `PhysicsBody` both ways (a linked 500 kg/m³ box floats at its Archimedes draft within the check's bound), and
  `surfaceTension` (continuum surface force on the grid; a drop holds the Laplace pressure 2 sigma / R within the grid's
  bound) with `adhesion` to walls and colliders (a film hangs from the ceiling exactly when adhesion beats gravity), and up
  to 4 `liquids` of their own density, viscosity and colour (a heavier one sinks, the floor carries both weights) whose
  colours blend at `mixing`, drawn in their colours by the surface (`ParticleLiquid` `colorOffset`, which any particle
  system can use), and `emitters` and `drains` that add and remove particles while it runs (exactly rate * time
  particles, the rest kept in order by a GPU prefix-sum compaction; GPU and twin agree on the live count), and a floating
  origin for large worlds (`originCell`, `shiftOrigin`: the tank steps in its world cell's frame and a shift of the
  world's origin changes no bit and draws the same picture), and two profiles behind one option (`profile`, default
  `'fast'`): the fast one weakly compressible (Tait), the accurate one incompressible, a pressure projection on the GPU
  staggered grid each substep by conjugate gradients with no readback (since 2026-11-28 the velocity lives on the cells'
  faces and the free surface is the ghost fluid method's with a face's own mass as its liquid share, so nothing is
  copied past the surface and a sliding layer keeps its momentum to the rounding of the sums, KB-LIQUID-SURFMOM1 fixed;
  still water holds rest density and rho g d within 2 Pa, the floor its weight; GPU and twin agree to 1.8e-7 m a frame). The CPU solvers `physics/pbf`, `physics/dfsph`
  and `physics/flip` stay the route for liquids coupled inside a physics `World`. Against the wider rival set (three.js and its ecosystem,
  Babylon, PlayCanvas, LiquidFun and the WebGPU MPM and SPH liquid libraries) one measurement waits: speed against
  the rivals' demos, timed in the speed phase, which only Scott ends (the like-for-like scene is recorded in
  docs/limits.md, "GPU particle liquid"); the work counts of point 6 stand in until then. Since 2026-11-27 both profiles are checked against Martin and Moyce's (1952) dam-break
  tables (each station inside the spread of their runs, table 2 and held-out tables 1 and 3) and the accurate profile
  against Lobovsky et al.'s (2014) front speed at 300 mm and, held out, 600 mm (`gpu-liquid-dambreak.test.js`). Since
  2026-11-28 the walls are smooth by default (`walls`: no-slip by Launder and Spalding's wall function, as the MPM
  traction condition; `'slip'` per axis for symmetry planes), which slows the late run-out to the runs (table 1 to
  Z = 13, table 2 to Z = 12; past that table 2's front lags by a little more than the bound, docs/limits.md) and brings
  both profiles inside Lobovsky's measured front speeds (the fast one read 1.758 at 300 mm with free-slip walls, 1.672
  now; the accurate one reads 1.558 against their 1.56 since the staggered grid, its Martin and Moyce runs at a / 12
  cells, docs/limits.md; and its pressure solve is preconditioned by a multigrid V-cycle on the GPU, 7 iterations and
  29.9 applications of the operator on the falling column against Jacobi's 65, `stats.pressureWork`, KB-LIQUID-MGPCG1
  fixed; and the far wall's pressure impulse in Lobovsky's tank, from the walls' push on the liquid
  (`LiquidState.wall`), is inside the spread of their 100 tests at 300 mm and, held out, 600 mm, 27% and 21% under
  their medians as the mean over a cell where their sensor is 4 mm). Point 2's last two items closed on 2026-11-28
  under the rule of that day (docs/physics-work-queue.md, "How two of the eight points are judged"), both recorded in
  docs/limits.md as at the state of the art: the peak of the wall face's mean pressure is inside what Lobovsky's
  sensors on that face allow (57.7 mbar at 300 mm, 173.0 held out at 600 mm) and nearer sensor 1's median than the
  best published model found (Zhang, Adams and Hu 2024, twice the measurement); table 2's front past Z = 12 (3.1% of
  T late at Z = 14) is nearer than the one published model run over the whole range (Leakey, Glenis and Hewett 2021,
  5.1 to 6.0% at Z = 14). The default pressure solver follows the grid's size (Jacobi under 4,096 cells, where its
  work count is the lower one).
- **Score (2026-11-28): DONE, 8 of 8.** Each point with its commits and tests (`packages/water/test/`):
  1. Strongest model, two tiers behind `profile` (default `'fast'`): e0b5555a7 (MLS-MPM), 5d27aae88 and 289132342
     (the incompressible staggered-grid projection); `gpu-liquid.test.js` ("accurate profile: still water...",
     "accurate profile against fast..."), `gpu-liquid-check.mjs` on WebGPU and the WebGL2 layer.
  2. Validated against measurements with held-out cases: 1c25857d7, 024e08fb8, 500c5fec7, 4b82807fc;
     `gpu-liquid-dambreak.test.js` (Martin and Moyce's table 2, tables 1 and 3 held out; Lobovsky et al.'s front
     speed, wall pressure impulse and peak, 600 mm held out), and the closed forms in `gpu-liquid.test.js` (Laplace
     pressure, hydrostatic pressure, the wall function, the lone particle). Two items are at the state of the art,
     not better than it (docs/limits.md).
  3. Broader than the rivals: 55e5b9fce (capsule, plane and mesh colliders), a49ee3a28 (surface tension, adhesion),
     b11c7fc26 (four liquids), da7acaded (emitters and drains); their tests in `gpu-liquid.test.js`.
  4. Coupled both ways with rigid bodies, the neighbour on `main` a film uses: 55e5b9fce (`link(body, collider)`);
     "GPULiquid.link takes a body..." and "a floor collider's force balances the column's weight..." in
     `gpu-liquid.test.js`, the floating box in `gpu-liquid-check.mjs`, `npm run check:coupling`.
  5. Robust: coded errors for every bad option and a snapshot checked whole before a restore (e0b5555a7,
     5d27aae88); "every bad option is a coded error...", "GPULiquid.restore checks the whole snapshot...".
  6. Scales: compute passes with no readback to 1,048,576 particles (e0b5555a7), a floating origin (e5a2c11ad),
     the multigrid solve (25f11a6af) and the default by work count (8f7b2d731); "a floating origin...", "the
     multigrid preconditioner reaches Jacobi's residual in less work...", "the default pressure solver is the one
     that does less work...". Wall-clock speed against the rivals waits for the speed phase.
  7. Directable: seeds, emitters and drains, the pointer, colliders, look parameters, drawn from its own buffer by
     `ParticleLiquid` (e0b5555a7, da7acaded, b11c7fc26); "the same options give the same state...", "emitters add
     exactly rate * time particles...".
  8. Honest: docs/limits.md, "GPU particle liquid"; docs/known-bugs.md holds no open GPULiquid entry.

### P14. LIFE-04 Flocking

- **Flocks (three.js `webgl_gpgpu_birds`, `webgpu_compute_birds`):** GPU boids with separation, alignment and cohesion;
  thousands of agents; a predator or pointer avoidance; drives instanced or animated glTF birds or fish.
- **Today:** sound on CPU (`@margoengine/physics/schooling`). The GPU path landed 2026-11-27: `GPUFlock` in `@margoengine/vfx/flocking` flies 16,384 boids on WebGPU (the check; up to 262,144) with the three rules, a vision cone, predators or the pointer, attractors and obstacles, as one instanced draw of built-in or glTF birds or fish, with a quick start, a three.js note, `examples/gpu-flocking.html` and a debug view; on the WebGL2 layer its CPU twin steps it. Open: speed against the rival demo, measured in the speed phase.
- **DONE 2026-11-29 on Scott's call ("ok close flocking and note the limits"): 7 of 8 met. Point 2's misses are
  accepted and stated in docs/limits.md:**
  - **Birds:** polarization 0.9995 against 0.982 measured; alpha 1.47 to 1.65 against 1.73 +- 0.07; D 1.5 to 1.8
    times measured; the fast tier's speed correlation length; and StarDisplay's roost, which is not reproducible from
    its published equations.
  - **Fish:** milling does not grow with group size, and no published model reproduces it in numbers.

  No published element closed these without fitting to the held-out data. The visible cases (a milling school, a
  murmuration's turns) are directable through `path`, `cue` and `wander`.
- **Eight points, 2026-11-29: 7 met, 1 open (point 2, accepted above).**
  1. Met: one flock API, two tiers behind `fidelity` (default `'fast'`, Reynolds, the rivals' model; `'high'` for
     birds StarDisplay, Hildenbrandt et al. 2010, with fixed-wing flight and banked turns, since 2026-11-29; `'high'`
     for fish the zonal rule of `SchoolSolver` in f32: one step heads where the school's kernel steers the same 400 members within
     f32 rounding, through its repulsion, predator and social branches, `tests/flock-tiers.test.js`); `SchoolSolver`
     stays the f64 world solver with SI locomotion and ports. Both default to topological neighbours, the 7 nearest visible (Ballerini et al. 2008), ranked by distance and then index:
     `GPUFlock` gives the same bits whatever the boid order ("topological: ..." in `packages/vfx/test/flocking.test.js`)
     and `SchoolSolver` ranks exactly the 7 nearest of each member's zone ("LIFE-04 scale: ..." in
     `tests/coupling/schooling-scale.test.js`).
  2. Open. Held out and passing: both tiers' polarization against the 24 starling flocks of Cavagna et al. 2010
     (Table S1, mean 0.9645 +- 2 SD 0.0347), and both tiers stay one group in free flight (fixed 2026-11-29,
     KB-FLOCK-FASTSPLIT1 and KB-FLOCK-HIGHSPLIT1, the bird high tier now StarDisplay; "GPUFlock held out: ..." and
     "GPUFlock cohesion: ..." in `packages/vfx/test/flock-cohesion.test.js`, data in
     `packages/vfx/test/fixtures/starling-flocks.json`); the high tier, now on StarDisplay's 2015 social forces, holds
     the velocity and speed correlation lengths of Cavagna et al. 2010 (KB-FLOCK-SD2015) and misses polarization
     (0.9995 against 0.982), alpha (1.47 to 1.65 against 1.73 +- 0.07) and D (1.5 to 1.8 times measured) of Cavagna
     et al. 2010 and 2013, each stated in docs/limits.md beside the 2015 model's own figures; the fast tier holds the
     velocity correlation length and misses the speed one (its speed sits on the `minSpeed` floor). Still open: StarDisplay's roost, the setup its shape was validated in, is not reproducible from
     the published equations (its printed roll law saturates at its own Table 1 forces; the authors' 2015 coordinated
     roll cannot turn the flock back over the roost; docs/limits.md "StarDisplay's roost and its shape check",
     docs/physics-solver-audit.md LIFE-04), so its shape check (thin along gravity, Ballerini 2008 Table 1) is not claimed, nor are r_n against r1 n^(1/3) and the
     decay of g(n) (Ballerini PNAS 2008) in it; the fast tier's rework. Fish (2026-11-29, held out on Tunstrom et al. 2013's
     30 to 300 golden shiners; the preset's turn cap and zones re-read from Calovi 2018, KB-FLOCK-FISHTURN1): the high tier
     holds the polar and swarm fractions at 30 to 150 fish and milling at 70 and 150 (`packages/vfx/test/flock-fish-schools.test.js`);
     it misses milling growing with group size and the polar fraction of 300; Tunstrom's own Couzin model, rebuilt
     as published, misses them too (KB-FLOCK-FISHMILL1, Scott decides the bar); the fast tier is too ordered and never mills; speed and spacing wait for a measured set
     (`groupMeasures.rows` in `packages/vfx/test/fixtures/fish-schools.json`). All in docs/limits.md, fish preset row.
  3. Met: obstacles of any shape are in (`fields`, distance fields of meshes baked by `bakeSDF`, placed or carried
     by a body; "GPUFlock fields: ..." in `packages/vfx/test/flock-fields.test.js`) and the scene's lights (`lit`: the engine's sun and
     ambient, `Clustered` lights, `Shadows` sun shadows; "GPUFlock lit: ..." in `packages/vfx/test/flock-lit.test.js`);
     member defaults are measured animals in metres (`FLOCK_PRESET_DEFAULTS`: the starling of Ballerini et al. 2008,
     the rummy-nose tetra of Calovi et al. 2018; "GPUFlock defaults: ..." in `packages/vfx/test/flock-defaults.test.js`).
     Rival re-check (2026-11-29): three.js `webgl_gpgpu_birds` / `webgpu_compute_birds`: the three rules, a pointer
     predator, flapping birds: all in. Babylon and PlayCanvas ship no flocking (Babylon's navmesh crowd is a Part 3
     row). Yuka, the best web steering library: seek (attractors), flee (predators), obstacle avoidance (`obstacles`,
     `fields`), evade (the `'high'` tier's predicted closest approach), wander (`wander`, seeded, "GPUFlock wander: ..."
     in `packages/vfx/test/flock-wander.test.js`), path following (Yuka `FollowPathBehavior`: `path`, a stateless
     Reynolds (1999) tube along a polyline of up to 16 points, open or looped, live through `setPath`; "GPUFlock path:
     ..." in `packages/vfx/test/flock-path.test.js`): in. Arrive and offset pursuit do not apply to a flock whose
     members never stop (`minSpeed > 0`); interpose is a single-agent game behaviour.
  4. Met: `SchoolSolver` is coupled both ways with the medium (`writeWake`: the medium takes minus the
     members' momentum change), with rigid bodies (`readBodies`: avoidance, plastic contacts whose opposite impulse
     goes through `bodyImpulses`, members + body + water momentum kept to f32 rounding) and with real LIFE-03
     `SwimSolver` fish (each steers the other; the intent carries no momentum), "LIFE-04 couple: ..." in
     `tests/coupling/schooling-couple.test.js`. `GPUFlock` reads a `flow` (carried by a trilinear lattice) and live
     `body` obstacles and predators ("GPUFlock flow: ..." and "GPUFlock bodies: ..." in
     `packages/vfx/test/flock-couple.test.js`); its boids are massless by design, so the momentum both ways is the
     `SchoolSolver`'s (docs/limits.md, the `GPUFlock` row).
  5. Met: every `SchoolSolver` setting has an enforced range and a coded refusal, and each end of the range is stepped
     (f00042ab08; "LIFE-04 extremes: ..." in `tests/coupling/schooling-extremes.test.js`); `GPUFlock` errors were coded
     already.
  6. Met: the Wasm SIMD kernel is checked at 10,000 and 100,000 members with its work counts, 176 and 196 distances a
     member (679623a8c5; "LIFE-04 scale: ..." in `tests/coupling/schooling-scale.test.js`); `GPUFlock` covers 262,144.
     Threads: `SchoolSolver.load({ threads })` splits the member queries over 1 to 8 workers with the same bits and
     work counts ("LIFE-04 threads: ..." in the same file).
  7. Met: `SchoolSolver` takes `noise` (Couzin 2002 wrapped Gaussian), a `seed` and placed `events` (targets and
     startles), all steering the intent only, and writes `poses()` for `engine.writePoses` and `matrix()` for
     `DynamicInstances`; `demos/the-coral-garden` swims its 24 fish this way ("LIFE-04 direct: ..." in
     `tests/coupling/schooling-direct.test.js`: replay at 24, 30 and 60 fps and through restore, no speed gain, the
     noise's measured deviation). The demo's look is still to be judged on frames.
  8. Met: docs/limits.md, "Collective animal motion" and the `GPUFlock` row.

Not in the 14, but rivals have them, so they meet parity under Part 3: crowds on a navmesh (Babylon), particles with
forces (both), spatial audio (Babylon), N-body gravity (three.js protoplanet).

## Part 3: every solver, what it must have

**Key to the table:**
- "B" is Babylon; "T" is three.js.
- "Base" means the Part 1 baseline only. Rivals have nothing here, so no further work is required.
- "P#" means the Part 2 list.

**Verdicts:**
- **MEETS:** done once the baseline holds.
- **GAP:** the rival feature named is missing or not proven.
- **PERFECT:** in Part 2.
- **DON'T BUILD:** OPEN, the rivals have nothing, so it is not built unless Scott or a film asks.

### Rigid, articulated and vehicles

| ID | Solver | Rivals | Must have | Status today | Verdict |
|---|---|---|---|---|---|
| DYN-01 | 3D rigid body and contact | B Havok; T Rapier/Ammo/Jolt | P1 | CLAIMED, 234/254 Rapier rows | PERFECT |
| DYN-02 | 2D rigid body | none | Base | REOPENED (4/8) | MEETS |
| DYN-03 | Articulated bodies, joints, motors | B constraints; T rapier joints | P3 | DONE 2026-11-29, 8 of 8 (see P3) | PERFECT |
| DYN-04 | Wheeled vehicles | T rapier vehicle | P5 | DONE 2026-11-29, 8 of 8 (see P5) | PERFECT |
| DYN-05 | Rail vehicle dynamics | none | Base | REOPENED | MEETS |
| DYN-06 | Mass properties, collision geometry | B shapes; T helpers | P2 | CLAIMED, partial | PERFECT |
| DYN-07 | Character, balance, ragdoll | B controller and ragdoll; T rapier controller | P4 | OPEN (Codex) | PERFECT |
| DYN-08 | Large-scale GPU rigid dynamics | B thin-instance bodies; T instancing demos | The rival instanced-body counts behind one draw call (covered by P1 instancing). 10^5 to 10^6 bodies is beyond parity | OPEN | MEETS via P1; the 10^6 part is DON'T BUILD |

### Soft bodies

| ID | Solver | Rivals | Must have | Status today | Verdict |
|---|---|---|---|---|---|
| SOFT-01 | Cloth and thin shells | T compute cloth, ammo cloth; B V1 cloth | P6 | CLAIMED, partial | PERFECT |
| SOFT-02 | Rods, ropes, cables, chains | T ammo rope; B V1 rope | P7 | REOPENED | PERFECT |
| SOFT-03 | Hair, fur, spring bones | none official (three-vrm is a community add-on) | Base | REOPENED | MEETS |
| SOFT-04 | Volumetric solids (FEM) | T ammo volume; B V1 soft body | P8 | REOPENED | PERFECT |
| SOFT-05 | Muscle, fat, skin tissue | none | Base | OPEN | DON'T BUILD |
| SOFT-06 | Pressure bodies | T ammo volume (pressure) | P8 | REOPENED | PERFECT |

### Breaking and ballistics

| ID | Solver | Rivals | Must have | Status today | Verdict |
|---|---|---|---|---|---|
| BREAK-01 | Fracture and destruction | T ammo convex break | P9 | DONE 2026-11-29, 8 of 8 (physics/breakable; see P9) | PERFECT |
| BREAK-02 | Structural collapse | none | Base | LANDED 2026-11-29: `StructureSolver`, `masonryWall`, `brickHouse`; faces loaded by FIRE-04; Jarrett's categories. 2026-11-30 (Fitzgerald J4): joint sections (`StructuralConnection.section`), `hatchCover` and `HatchCoverSolver` under lateral pressure, 8 and 16 M_p / L^2 within 3 percent; the Yao (2003) held-out check is open | MEETS |
| BREAK-03 | Ductile crushing | none | Base | REOPENED | MEETS |
| BREAK-04 | Exterior ballistics | none (projectiles are rigid bodies with CCD under P1) | Base | DONE 2026-11-29, 8 of 8 (physics/ballistics; each point's commit and test in docs/physics-solver-audit.md, BREAK-04; extras complete: quick start, three.js note, `examples/physics-ballistics.html` and the `BallisticsDebug` source for `physics/debug-view`) | DON'T BUILD |
| BREAK-05 | Terminal ballistics | none | Base | DONE 2026-11-29, 8 of 8 (physics/ballistics; each point's commit and test in docs/physics-solver-audit.md, BREAK-05; extras complete: quick start, three.js note, `examples/physics-ballistics.html` with its strikes and the `BallisticsDebug` source's strike records for `physics/debug-view`) | DON'T BUILD |

### Living things and machines

| ID | Solver | Rivals | Must have | Status today | Verdict |
|---|---|---|---|---|---|
| LIFE-01 | Legged animal locomotion | none | Base | REOPENED | MEETS |
| LIFE-02 | Limbless and small-animal locomotion | none | Base | REOPENED | MEETS |
| LIFE-03 | Aquatic locomotion | none | Base | REOPENED | MEETS |
| LIFE-04 | Flocks, schools, herds | T GPU birds | P14 | DONE 2026-11-29 on Scott's call, 7 of 8 met, point 2's polarization, diffusion and fish-milling misses accepted (see P14) | PERFECT |
| LIFE-05 | Pedestrians and crowds | B navmesh crowd agents | Crowd agents on a navmesh: target, speed, separation, avoidance of obstacles and each other, add and remove agents at runtime | REOPENED | GAP until a crowd-on-navmesh test exists |
| LIFE-06 | Formations, cavalry charge | none | Base | OPEN | DON'T BUILD |
| LIFE-07 | Machines with actuators | none beyond P3 motors | Base | OPEN | DON'T BUILD |

### Air

| ID | Solver | Rivals | Must have | Status today | Verdict |
|---|---|---|---|---|---|
| AERO-01 | Aerodynamic loads | none | Base | REOPENED | MEETS |
| AERO-02 | Sails, flags, membranes | none (cloth wind is under P6) | Base | REOPENED | MEETS |
| AERO-03 | Flight dynamics | none | Base | REOPENED | MEETS |
| AERO-04 | Turbomachines | none | Base | 4/8: axial mean line and film evidence | Film scope |
| AERO-05 | Falling light bodies | none | Base | REOPENED | MEETS |

### Sea

| ID | Solver | Rivals | Must have | Status today | Verdict |
|---|---|---|---|---|---|
| SEA-01 | Wave spectrum | B and T wave controls (wind, height, length) | Wind speed and direction drive the spectrum (with SEA-02) | REOPENED | MEETS when PA-16 closes |
| SEA-02 | Ocean surface and query | T ocean, Water; B WaterMaterial | P10 | DONE (8/8, 2026-11-30) | PERFECT |
| SEA-03 | Nonlinear and rogue waves | none | Base | REOPENED | MEETS |
| SEA-04 | Local dispersive surface | T GPGPU water | P11 | DONE (8/8, 2026-11-29) | PERFECT |
| SEA-05 | Surf zone | none | Base | REOPENED | MEETS |
| SEA-06 | Tsunami | none | Base | REOPENED | MEETS |
| SEA-07 | Tides and surge | none | Base | REOPENED | MEETS |
| SEA-08 | Ship seakeeping | none (floating is P12) | Base | REOPENED | MEETS |
| SEA-09 | Manoeuvring, sailing hull | none | Base | REOPENED | MEETS |
| SEA-10 | Flooding and sinking | none | Base | REOPENED | MEETS |
| SEA-11 | Slamming, green water | none | Base | REOPENED | MEETS |
| SEA-12 | Hydrodynamic loads, buoyancy | T floating spheres | P12 | DONE 2026-11-29 on Scott's call, 7 of 8 met, point 2's large-drop gap accepted (see P12) | PERFECT |
| SEA-13 | Whitewater and foam | none (foam is drawing, under water) | Base | REOPENED | MEETS |
| SEA-14 | Water entry and exit | none | Base | REOPENED | MEETS |
| SEA-15 | Tracers and slicks | none | Base | REOPENED | MEETS |

### Fluids

| ID | Solver | Rivals | Must have | Status today | Verdict |
|---|---|---|---|---|---|
| FLUID-01 | SPH, accurate | none (B FluidRenderer draws only) | Base | 4/8: recoverable pressure workers and live flume | User scope |
| FLUID-02 | Position based fluids | T MLS-MPM compute fluid | P13 | DONE 2026-11-28, 8 of 8 (water/liquid GPULiquid; see P13) | PERFECT |
| FLUID-03 | FLIP/APIC liquids | T MLS-MPM compute fluid | P13 | DONE 2026-11-28, 8 of 8 (water/liquid GPULiquid; see P13) | PERFECT |
| FLUID-04 | Smoke and gas | none (both have smoke particles only) | Base; smoke particles are the VFX package | OPEN | DON'T BUILD |
| FLUID-05 | Compressible flow, blast | none | Base | OPEN | DON'T BUILD |
| FLUID-06 | Viscoplastic fluids | none | Base | REOPENED | MEETS |
| FLUID-07 | Thin films, droplets | none | Base | REOPENED | MEETS |

### Rivers, floods and land

| ID | Solver | Rivals | Must have | Status today | Verdict |
|---|---|---|---|---|---|
| HYDRO-01 | Shallow water | none | Base | REOPENED | MEETS |
| HYDRO-02 | Rainfall-runoff | none | Base | REOPENED | MEETS |
| HYDRO-03 | Sediment transport | none | Base | REOPENED | MEETS |
| HYDRO-04 | Landscape evolution | none | Base | REOPENED | MEETS |
| HYDRO-05 | Dam and levee breach | none | Base | LANDED 2026-11-28: `DamBreach`, its mud into EARTH-02 with entrainment, the blast from FIRE-05 and the outflow's momentum; validated on held-out failures and the USDA-ARS breach tests; bound into the Fauld scene (`fauldMud`) | MEETS |
| HYDRO-06 | Groundwater | none | Base | REOPENED | MEETS |
| HYDRO-07 | Pipe flow and hydraulic machines | none | Base | LANDED | MEETS |

### Weather and air

| ID | Solver | Rivals | Must have | Status today | Verdict |
|---|---|---|---|---|---|
| ATMO-01 | Wind field | B wind on WaterMaterial only | A shared wind that cloth, particles, plants and water read | REOPENED | MEETS |
| ATMO-02 | Turbulence and gusts | B particle noise; T none | Noise or gust variation on the shared wind | REOPENED | MEETS |
| ATMO-03 | Clouds and convection | none (sky is drawing) | Base | REOPENED | MEETS |
| ATMO-04 | Precipitation | T compute rain and snow particles | Rain and snow particles that fall, drift with the wind and hit the ground (VFX side) | REOPENED | MEETS when the rain/snow example runs |
| ATMO-05 | Cyclones and vortices | B vortex and updraft force helpers | A vortex and updraft force field acting on bodies and particles | REOPENED | MEETS |
| ATMO-06 | Airborne particles | B GPU particles with gravity, drag, noise, attractors, flow maps; T compute particles, attractors | Particles with gravity, drag, wind, noise, attractors and flow maps; GPU at the rivals' particle counts | REOPENED | GAP until attractors and flow maps are proven on the GPU path |
| ATMO-07 | Lightning | none | Base | REOPENED | MEETS |
| ATMO-08 | Fog drainage | none | Base | REOPENED | MEETS |
| ATMO-09 | Surface energy balance | none | Base | REOPENED | MEETS |
| ATMO-10 | Synoptic weather | none | Base | REOPENED | MEETS |

### Ground

| ID | Solver | Rivals | Must have | Status today | Verdict |
|---|---|---|---|---|---|
| EARTH-01 | MPM continuum | T MLS-MPM fluid (liquid only) | Base; liquid MPM is under P13 | OPEN | DON'T BUILD |
| EARTH-02 | Granular flow | none | Base | OPEN | DON'T BUILD |
| EARTH-03 | Gravity currents | none | Base | CLAIMED (Fauld film) | MEETS |
| EARTH-04 | DEM rubble | none (rubble is instanced rigid bodies under P1) | Base | OPEN | DON'T BUILD |
| EARTH-05 | Terramechanics | none | Base | REOPENED | MEETS |
| EARTH-06 | Cratering | none | Base | CLAIMED (Fauld film) | MEETS |
| EARTH-07 | Aeolian transport | none | Base | REOPENED | MEETS |
| EARTH-08 | Seismic | none | Base | REOPENED | MEETS |
| EARTH-09 | Eruption column | none | Base | OPEN | DON'T BUILD |
| EARTH-10 | Lava flow | none | Base | REOPENED | MEETS |

### Ice

| ID | Solver | Rivals | Must have | Status today | Verdict |
|---|---|---|---|---|---|
| ICE-01 | Snowpack | none | Base | REOPENED | MEETS |
| ICE-02 | Glaciers | none | Base | REOPENED | MEETS |
| ICE-03 | Icebergs | none | Base | REOPENED | MEETS |
| ICE-04 | Pack ice | none | Base | REOPENED | MEETS |
| ICE-05 | Ice thermodynamics | none | Base | REOPENED | MEETS |

### Fire and explosions

| ID | Solver | Rivals | Must have | Status today | Verdict |
|---|---|---|---|---|---|
| FIRE-01 | Wildfire spread | none | Base | OPEN | DON'T BUILD |
| FIRE-02 | Flame and fireball | none (fire is particles in both) | Base | OPEN | DON'T BUILD |
| FIRE-03 | Plumes and thermals | none | Base | CLAIMED (Fauld film) | MEETS |
| FIRE-04 | Blast loading | B radial explosion helper | A radial explosion impulse on bodies in range, with falloff (also under P1 field forces) | LANDED (Fauld film) | MEETS |
| FIRE-05 | Explosive source, fragments | none | Base | LANDED (Fauld film) | MEETS |
| FIRE-06 | Heat conduction | none | Base | REOPENED | MEETS |
| FIRE-07 | Burning structures | none | Base | OPEN | DON'T BUILD |

### Sound

| ID | Solver | Rivals | Must have | Status today | Verdict |
|---|---|---|---|---|---|
| SOUND-01 | Outdoor propagation | B spatial audio | Spatial sources attached to meshes, distance attenuation, panning, listener on the camera | REOPENED | MEETS |
| SOUND-02 | Rooms and urban acoustics | none | Base | REOPENED | MEETS |
| SOUND-03 | Underwater acoustics | none | Base | REOPENED | MEETS |
| SOUND-04 | Contact and modal sound | none | Base | REOPENED | MEETS |
| SOUND-05 | Fluid, fire, wind sound | none | Base | 4/8: bubble pressure and live audio replay | Film and user scope |

### Plants, materials and space

| ID | Solver | Rivals | Must have | Status today | Verdict |
|---|---|---|---|---|---|
| BIO-01 | Plants in wind and water | none | Base | REOPENED | MEETS |
| BIO-02 | Plant growth | none | Base | REOPENED | MEETS |
| BIO-03 | Forest ecosystems | none | Base | REOPENED | MEETS |
| BIO-04 | Material ageing | none | Base | REOPENED | MEETS |
| SPACE-01 | N-body and orbits | T GPGPU protoplanet gravity | N-body gravity with merging at the rival demo's body count | REOPENED | MEETS when an N-body example matches it |
| SPACE-02 | Ephemeris and rotation | none | Base | REOPENED | MEETS |
| SPACE-03 | Accretion disks | none | Base | REOPENED | MEETS |

## What this means for the work queue

- **Required:** the 14 in Part 2, the four GAP rows in Part 3 (LIFE-05, ATMO-06, SPACE-01's example, ATMO-04's
  example), and the baseline on every landed row, item 8 first so `main` stops going red.
- **Not required:** every other REOPENED upgrade list in `docs/physics-solver-audit.md`; DON'T BUILD rows stay unbuilt.
- **Largest gaps in the 14:** SEA-04 (interactive ripples), DYN-07 (character and ragdoll),
  SEA-02 (`setWind`, sync query), and DYN-01's 14 open Rapier rows.
