# Reusable vehicles: build once, use in every film

Scott's goal (2026-12-05): the history and disaster channels publish at least two films a week about planes, boats,
trains, cars, trucks, air, wind, water and ground. A vehicle is built and tuned once, then reused in any film. No
film spends weeks building or tuning a vehicle that only works in that film.

## The rule

A vehicle is three things, and a film owns none of them:

| Part | Lives in | Made once by |
| --- | --- | --- |
| The asset: geometry, materials, LODs, contact intent, joints (doors, windows, hatches, flaps, rudders, wheels, props) | the asset library on the NAS, exported through the Margo Blender add-on (docs/asset-authoring.md) | Codex in Blender, or the converter for an asset that already exists |
| The runtime: how the parts move from the vehicle's state | one engine package per vehicle class (table below) | the engine lane, with tests |
| The physics: the vehicle's state over time | the solver in `@margoengine/physics` | the engine lane, with tests |

A film gives only data: which vehicle, which route (track, road, sea lane, flight path) and a schedule (where to stop,
when to open doors, speed, weather, what goes wrong). That is about a page of JSON per vehicle per film, not code.

Existing assets are converted once by the engine's converter (`tools/shot/contact-intent.mjs`) and reused. They are
never rebuilt for a new film.

What an asset may and may not hold is one rule (FORMAT.md of `@margoengine/blender`, "Library assets"): no baked
contact points, simulation bakes, keyframed part motion, seating nudges, solver tuning or one film's values, and no
unknown `margo:` tag. `tools/asset-rule.mjs` runs it at certification and export, and `loadLibraryAsset` refuses a part
that breaks it unless the asset's `asset.json` declares the exception with its gap row. Status: (G-a) the rule and its
three enforcement points, done; (G-b) the no-keyframes gate, done: glb animation channels (a node's translation,
rotation or scale outside a skin, and any `KHR_animation_pointer` channel, which has no node and used to pass unread)
fail `asset-keyframed-motion` at the export gate, certification and the loader, and
`scripts/check-film-keyframes.mjs` (run by `push:main` and `tests/film-keyframes.test.js`) fails any film module that
moves a part by film time or its camera by keyframes (`shotAt`). The only exception is a declaration with a gap row: an
asset's `asset.json` `exceptions`, or a film file's entry in `scripts/film-keyframes-declared.json`; a declaration that
matches nothing, has no gap row or names a gap that is no entry of `docs/known-bugs.md` fails, and so does a run that
scanned nothing. The film scan also follows the clock through helpers: `scripts/film-flow.mjs` is a forward taint
analysis on each module's syntax tree (sources: a clock-named value or property such as `time`, `t`, `*Time`; sinks:
a transform write or a transform or camera-pose setter; summaries per callee, closures, imports, re-exports and
namespace imports inside `examples/`), so `door.setRotation(swing(time))` with `swing` in another file is found, a clock
read for sound or fading is not, and a file that cannot be parsed fails. Not followed: control dependence (a constant
written under `if (time > 3)`), aliasing through stored objects, dynamic property names and `this` calls; a pose read
from a solver bake at film time looks like a curve to it and is declared (last-train.js). Sources: Denning and Denning
1977 (information flow by certification), Sharir and Pnueli 1981 and Reps, Horwitz and Sagiv 1995 (interprocedural
summaries), Schwartz, Avgerinos and Brumley 2010 (taint sources, propagation, sinks), Arzt et al. 2014 (FlowDroid).
The films' open declarations are KB-KEYFRAME-CAMERA1, -MACHINES1, -VEHICLES1 and -LIVING1.

## Vehicle classes

Each class gets one `load*` entry that takes a converted asset plus a route and a schedule. The solvers below are
already on main; the load-and-drive layer is what each class still needs.

| Class | Runtime entry (to build) | Solver already on main | Route | Status |
| --- | --- | --- | --- | --- |
| Trains, trams | `@margoengine/cinematic/rail` `loadTrain` | `@margoengine/physics/rail` | track centreline | being built from Last Train |
| Ships, boats | `@margoengine/scenes/library` `loadShip`, `loadFleet` | `physics/ship`, `seakeeping`, `buoyancy`, `ship-waves`, `hull-girder` | sea lane plus sea state | loader and `margo-ship-spec` built (2026-12-06, on a made-up destroyer); next: Edmund Fitzgerald |
| Cars, trucks, buses | `loadRoadVehicle` | `physics/vehicles`, `terramechanics`; `@margoengine/road` | road graph or GeoJSON | after the ship |
| Aircraft | `loadAircraft` | `physics/flight`, `turbomachinery`, `boundary-layer` | flight path | later (Scott, 2026-12-05): built when the first aircraft film is planned |
| People inside any of these | `@margoengine/humans` riders | `physics/rider-seat` (a horse saddle today), `physics/pedestrians` | seats and walk paths from the vehicle's intent | with each class |

Air, wind, water and ground are environment packages (`weather`, `water`, `terrain`, `biomes`, `sky`), set per film
by data and shared by every vehicle in the scene. Every vehicle reads the same wind, sea state and ground.

## One source of truth

Each vehicle's solver is the only source of its position, velocity and orientation, and of every part's. Picture,
sound, spray, dust, smoke, passengers and cameras all read that one state (AGENTS.md, "One source of truth").

## Work list (Scott, 2026-12-05: "stop work on the video and build all of this into the engine packages and solvers")

Film work is paused until this list is done. Items are built in order by the building lanes (up to three at once, AGENTS.md). Each item lands on
`main` with research citations, regression tests, a README example that uses no film files, and the docs it touches.
Each item is measured against the best web rivals (AGENTS.md, "No partial packages").

1. Cross-group LOD contacts: a part whose contact receiver is in another LOD group resolves at every LOD state the
   runtime can show, and the audit and export gate test mixed LOD states.
   Status (2026-12-06): done. A target `<name>` follows its `<name>_lodN` group's drawn level, the contact audit visits
   every level state (c90b8eaf9, tests/shot-contact-audit.test.js), the asset rule refuses a receiver drawn at one level
   only (90cefdbcf, packages/gltf/test/asset-rule.test.js), and the export gate runs that audit (`tools/asset-gate.mjs`).
2. Contact intent, the rest (KB-CONTACT-INTENT-REST1): travel sweep for moving parts, LOD members inherit from LOD0,
   contact face sets, seating on the ground before sampling, `terrainContactRegion` reads intent.
   Status (2026-12-06): done. Face sets are read from `_MARGO_CONTACT`, `seatSceneContacts` seats a part along gravity
   before sampling, and `terrainContactRegion` gives the ground line of a part with intent
   (packages/gltf/test/mesh-contacts.test.js); the sweep and LOD inheritance landed before.
3. Joints as data: doors, windows, hatches, flaps, rudders, wheels and props are declared joints in the asset. The
   converter writes them into existing assets.
   Status (2026-12-06): `@margoengine/gltf/scene` `JointRig` binds every declared travel (no axis, hinge point or range
   in film code; outside the range throws; `physicsJoint` gives the matching revolute or prismatic joint) and
   `JointActuator` drives parts from any intent source (`intent(group, t)`, a schedule as it is) on minimum-jerk paths,
   seekable. `@margoengine/machinery/mechanisms` `WalschaertsGear` and `StephensonGear` pose a locomotive's valve gear
   from the driving axle's turn and the reverser. `ShipJoints` poses a ship's rudder and screw from `ShipSolver`'s
   status (the rudder angle, and the shaft angle the solver now sums from the revolutions each step ran), and her
   hatches are intent groups of `shipState(ride, { schedule })` through `JointActuator`. Open: a `margo:jointGroup`
   tag so intent groups live in the asset (FORMAT.md and the add-on), and binding the valve gear poses to a locomotive
   asset's rod nodes.
4. The shared vehicle layer, used by every class:
   - a route: a track, road, sea lane or flight path, made from splines, `@margoengine/road` graphs, GeoJSON or
     survey data;
   - a schedule format (JSON with a schema): stop at, depart, speed profile, open or close an intent group, crew and
     passenger actions, damage triggers;
   - one state API that picture, sound, effects, riders and cameras read.
5. Damage intent in the asset format, with the solvers that drive it: break lines and fracture pieces, crumple
   zones, flood compartments, detachable parts. It is declared in FORMAT.md, exported by the add-on and checked by the
   gate.
   Status (2026-12-06, reading side and solvers): `@margoengine/gltf/scene` `AssetDamage` reads `margo:compartment`,
   `margo:opening` (with `margo:damage`, `margo:collapse`), `margo:fracture` (cells or pre-cut pieces, with break lines),
   `margo:crumple`, `margo:detach` and `margo:swap` into the inputs of `ShipRide` (its `compartments` and `openings`,
   which a schedule `damage` opens), `BreakableBody`, the crush solver's ground patches and `StructureSolver`, and swaps
   the pre-damaged parts in; tested by feeding a real ShipRide, StructureSolver and BreakableWorld
   (`tests/asset-damage.test.js`). Open: the tags in FORMAT.md and the add-on's panels (the laptop lane), splitting the
   hull at a girder break (`splitHull`, the ship-split lane), and a `ShipRide` hook for steel hatch covers (the
   ship-split lane). Steel hatch covers (`margo:hatchCover`, `hatchCovers(materials)`) give way by `HatchCoverSolver`
   when their own steel yields, tested holding below and failing above their collapse load; `STRUCTURAL_MATERIALS` holds
   the IACS hull grades A, B, D, E, AH32 and AH36 and ASTM A7 mild steel for older hulls.
6. Trains: `loadTrain` in `@margoengine/cinematic/rail`. The Last Train consist is converted and becomes the first
   library vehicle, giving the same numbers and frames as the film code it replaces.
7. Ships and boats: `loadShip`, on `physics/ship`, `seakeeping`, `buoyancy`, `ship-waves`, `hull-girder` and flood
   volume, with flooding, listing, breaking up and sinking. Built 2026-12-06: `loadShip` and `loadFleet` in
   `@margoengine/scenes/library` and `readShipSpec` in `@margoengine/physics/ship-ride` (see "Ships and fleets").
8. Later (Scott, 2026-12-05): Cars, trucks and buses: `loadRoadVehicle`, on `physics/vehicles`, `terramechanics` and `@margoengine/road`, with
   suspension, tyres on any ground, trailers, and crash crumple.
9. Later (Scott, 2026-12-05): built when the first aircraft film is planned. Aircraft: `loadAircraft`, on `physics/flight`, `turbomachinery` and `boundary-layer` (`airborne` is sea spray), with control surfaces, gear,
   propellers or jets, and structural failure.
10. Families and variants: one base asset plus declared variant parameters (length, superstructure, era parts,
    livery), so a named historical vehicle is a variant, not a new build.
    Status (2026-12-06): the asset's scene declares `margo:variants` (option slots, length parameters, presets) and its
    objects take part by `margo:option`, `margo:stretch` and `margo:shift`; `@margoengine/gltf/scene` `AssetVariants`
    applies a selection (shown and hidden parts, stretched sections, shifted ends, from the rest pose), and a manifest's
    `variants` (`@margoengine/scenes/library` `assetVariant`) name the historical vehicles. Liveries stay
    KHR_materials_variants. Open: the three tags and the scene declaration in FORMAT.md and the add-on's panels.
11. Location library (Scott, 2026-12-05: part of the train and boat films, built alongside `loadTrain` and `loadShip`, limited to what they need): reusable places (harbour, coast, highway, airfield, rail line, town) re-dressed by data for era,
    season, weather and time of day. Every vehicle in a scene reads the same wind, sea state and ground.
12. Later (Scott, 2026-12-05): (beyond train and ship crews and passengers) People in vehicles: crews, drivers and passengers from `@margoengine/humans`, seated and walking by the vehicle's
    intent (`physics/rider-seat`), reading the vehicle's one state.
13. The Blender add-on authors all of the above (contact, joints, damage, variants) and runs the engine's checks as
    its export gate.

### What main has and what each item still needs (2026-12-05)

| Item | On main | Gap |
| --- | --- | --- |
| 4 Route, schedule, state | `physics/schedule` (2026-12-06): `railRoute`, `pathRoute`, `seaLane`, `networkRoute` (road graphs, GeoJSON and OSM through `@margoengine/road/geojson`, with each road's speed limit); the `margo-schedule` file (`readSchedule`, `MARGO_SCHEDULE_SCHEMA`, `fromRailSchedule`); the one state (`Schedule.state`, `intent`, `events`, `actions`, `damage`; `shipState` for a ship); `ShipRide` ships take `route` (steerTrack) and `schedule` (telegraph). Also `@margoengine/splines`, `@margoengine/road` graphs, `importGeoJSON`, `importOSM`, `RoadDriver`; `physics/rail` `RailTrack`, `RailRun`, `RailTimetable` | no flight path (built with aircraft); road limits (OSM `maxspeed`, GeoJSON properties) are checked against a schedule but conditional and per-class limits are not read; `RailSolver` and `cinematic/rail` do not yet take a `Schedule`'s events (doors) |
| 5 Damage | `fracture`/`breakable`, `structure`, `explosions`, `crush`, `hull-girder`, `crater`; `gltf/scene` `AssetDamage` reads the damage tags into their inputs and swaps pre-damaged parts (2026-12-06) | the tags are not yet in FORMAT.md or the add-on; explosions and craters take no asset tags |
| 6 Trains | `cinematic/rail` `RailConsist`, `RailVehiclePose`; `physics/rail` `RailSolver` | the two rail states are not linked (one source of truth: `RailSolver` must be the authority `cinematic/rail` poses from); no glTF nodes, doors, interiors or riders |
| 7 Ships | `physics/ship` `ShipSolver`, MMG, `ship-ride` `ShipRide` + `readHull`, `seakeeping` `Flooding` + `splitHull`, `hull-girder` | `ShipRide` floods, lists and sinks through the hull solver's `Flooding` (compartments and openings in the model's frame, openings bound to schedule `damage`; `condition` and `shipState`'s `ship`, 2026-12-06); her `girder` (`HullGirderSolver`) is loaded by her weight, the sea and her floodwater and breaks, opening girder-bound openings; at the break she is split into pieces (`splitHull`), each floating, flooding, sinking and loaded on its own body (`condition(i).pieces`, `shipState`'s `ship.pieces`); her steel hatch covers (`hatchCovers`, `AssetDamage.hatchCovers`) keep their openings shut until their own steel gives way under her green water and head (`condition(i).covers`); a ride bake keeps each piece and its deck water from the frame of the break (`RideBake.shipPieces`, `pieceDeck`) |
| 8 Road vehicles | `physics/vehicles` `Vehicle`, tyres, `Drivetrain`, `TrackedVehicle`; `terramechanics`; `crush`; `road/driving` `addRoadVehicle` | no trailers, crush not coupled to `Vehicle`, a single box chassis, no traffic |
| 9 Aircraft | `physics/flight` `WingForce`, `RotorForce`; `turbomachinery`; `boundary-layer` | no aircraft assembly, control surfaces, gear, thrust on a body or flight path |
| 10 Variants | KHR_materials_variants (`model.selectVariant`), `humans/cast` `castVariants`, `scenes/library` | material variants only: no geometry, visibility or parameter variants |
| 11 Locations | `scenes`, `sky` day presets, `weather` `WeatherMachine`, `biomes` seasons, `terrain` `WetGround` | no single re-dress call, no era outside outfits |
| 12 People in vehicles | `humans` `addPerson`, `castCrowd`; `physics/pedestrians`; `cinematic/ride` `VehicleRide` | no seated, driver or passenger rig, no boarding; `rider-seat` is a horse saddle |

A class is done when a README example drives the library vehicle along a made-up route with a made-up schedule,
using no film files (`tests/no-film-imports.test.js`).

### Order now (Scott, 2026-12-05: "Let's make getting the train and all its cars converted and working the number one priority once that's done make the add on the priority then once it's done continue the rest of the list")

1. Last Train's train and every car converted and working: the contact-intent converter turns `margo:moving` and
   `margo:cloth` into joints and cloth intent; the audit's missing contacts (bogies, floors, linen, trunks) and the
   rolling contacts that need `--place` fixed at their root cause (in the converter or engine, or a Codex brief where
   the asset itself is wrong); `train-lod0.glb` (contact intent since the 2026-12-06 conversion) passes the contact audit and the asset rule; installed in the NAS and
   dev-PC libraries with SHA-256 checks; baked from `readRailSpec` as a dev-PC job, and a probe job poses every car
   from that bake.
2. The Blender add-on (item 13): authoring and the export gate that writes asset.json metadata, the spec, contact
   intent and joints, and runs the asset rule, the contact audit and certification at export. It comes before
   `loadTrain`.
   It includes (Scott, 2026-12-06: thousands of assets are needed and cannot be bought) a headless batch import
   cleanup for Tripo and CC0 files, run as a dev-PC render-runner job over a whole folder: fix scale and facing, remesh
   or reduce a dense mesh, repair UVs, remove baked lighting where it can, fix materials, generate LODs, apply Margo
   naming and contact intent, then run the asset rule, the contact audit and certification. Failures are rejected
   automatically with a report, so a person only sees what a script cannot judge. It checks each file's licence and
   writes its `THIRD-PARTY-NOTICES.md` entry.
   Status: asset.json metadata (`meta`, `@margoengine/scenes/library`) and the export gate `tools/asset-gate.mjs`
   (manifest, LOD names, asset rule, contact audit, `readRailSpec`, `--certify`) done; the add-on's library panels and
   export through the gate, and the batch import cleanup (`tools/asset-import.mjs`, `cleanup.py`) done, with their
   Blender run on the dev PC (`tools/blender-addon/tests/blender_library.py`); the whole-scene integration job next.
3. The parametric rolling-stock generator (Scott, 2026-12-06: "let's build a generator and see how it goes but make it
   the best there is that we can build"): library assets built from a spec beside the existing
   `@margoengine/procedural/vehicles` `generateLocomotive` (coaches, sleepers, diners, cabooses, wagons by type; ship
   hulls from lines plans and principal dimensions later, for item 7), each carrying asset.json, spec and intent and
   passing certification, placed by `loadTrain` and `loadShip`.
   (3b) Imperfections (Scott, 2026-12-06: every library asset has imperfections and must not look too clean, regular
   or identical), built in the generator's shared base, its gate applying to every library asset (converted, cleaned
   or generated). The bar (Scott, 2026-12-06) is the top 10% of YouTube: on par with the CG of history and disaster
   channels with a million or more subscribers, named by Scott as fern (calm narrated Blender reconstructions, air
   disasters), Mustard (lighting and framing of the hero machine) and Hoog (large Blender environments and camera
   paths); match their quality, not their style, and never copy their footage. Judged at YouTube viewing distance and
   framing, stopping where returns
   diminish (where a viewer at that framing can no longer tell the difference); not artist-perfect. Hero close-ups
   (bogies, couplers, handrails, rivets under 3 m) get the full scanned detail; distant LODs carry no more than
   viewers can see. Kept lean:
   - Physically placed wear, seeded by asset id plus livery, no hand placement: the solver decides where from physical
     causes (sun exposure, water runoff over the actual geometry in the spirit of Dorsey et al. 1996, accessibility,
     touch and step zones, wheel spray, soot downwind of stacks); real CC0 scanned textures (ambientCG, Poly Haven:
     rust, paint chips, grime) decide what it looks like. No pure-noise grime.
   - How much wear comes from a small preset table per class (era, maintenance level), not statistical calibration
     against reference photos. The presets are tuned until the class's frames hold up side by side with those
     channels' CG at the same framing; Scott's eye on real frames of the first asset of each class signs them off.
   - Service history is only a few seeded patched or replaced panels (mismatched paint), not a history model.
   - Seeded per-instance variation, so no two instances in a consist or fleet match.
   - Reuse first: `physics/ageing`, `materials` layered and soot, `post/decals` and `post/material-decals`; extend
     them. Research cited in the change: Dorsey and Hanrahan (1996 on), Miller 1994 accessibility shading, Chen et
     al. 2005 gamma-ton tracing.
   - A fail-closed gate for the obvious tells: no wear data, perfectly clean surfaces, identical instances in a
     consist or fleet, uniform grime everywhere. Planted-defect tests: a clean asset, an identical pair and an
     over-grimed asset are refused. The rule goes into AGENTS.md's ten rules when the gate lands.
4. Then the rest in order: the rest of the rail merge below (c2, d), the no-keyframes gate (G-b), items 2b to 2d,
   joints as data (item 3), the route, schedule and state layer (item 4), `loadTrain` with reskinning, library
   metadata and search, the physical spec, consist by query and certification (item 6), places (11a, 11b), then
   boats: ship damage intent (item 5) and `loadShip` as one ship state (item 7). Items 8, 9 and 12 (beyond crews and
   passengers) are later.

### Bulk free asset sources (Scott, 2026-12-06)

Poly Haven, ambientCG, Smithsonian Open Access 3D (CC0, historical objects), Kenney and Quaternius (CC0); Tripo batch
generation only for props. Every file goes through the batch import cleanup (item 13) and gets its
`THIRD-PARTY-NOTICES.md` entry.

### Rule 10 is now "Right first, then fast" (Scott, 2026-12-06)

AGENTS.md's tenth rule replaced "Deliver fast" (a rough film within hours): films are made only on engine, physics,
solvers and assets that work together as built, never on pieces patched per film, and the target once this library is
done is one finished film in about 3 days. No GPU locks; full GPU.

### Milestones end in a whole-scene integration job (Scott, 2026-12-06: "take whatever time it needs")

The purpose is high-quality YouTube films, which needs the engine, physics, solvers and assets running together as
they are meant to. Each milestone (the train conversion, the Blender add-on, the first generated class, `loadTrain`,
places, `loadShip`) ends with one whole-scene integration job on the dev PC (a render-runner job on a pinned snapshot):
terrain, sky and light, the milestone's asset or assets, the physics bake, engine camera rigs and the sound, all read
from one source of state, rendering a short clip that the existing gates check (stale footage, lighting intent,
contacts, no keyframes). A milestone is not done until that job passes.

## Imperfections (lane C, 2026-12-06)

Every generated, converted or cleaned vehicle carries the wear of a working life, built by
`@margoengine/vehicles/wear` and checked by `tools/too-clean.mjs` (AGENTS.md rule 7). The bar is the top 10% of
YouTube environment artists: their quality, not their style, stopping at diminishing returns.

- **Where** comes from physical causes, per vertex (COLOR_0: grime, wear, soot, fade): accessibility grime (Miller 1994),
  runoff streaks from ledges (Dorsey, Pedersen and Hanrahan 1996), wheel spray along the travel axis, chips on convex
  edges, touch and step zones the parts declare, soot from each stack along a buoyant plume leaned by speed (Morton,
  Taylor and Turner 1956), fade by sky view, rust by the ISO 9223 climate and ISO 9224 years.
- **Look** comes from real CC0 scans (Poly Haven, `WEAR_SCANS`, credited in THIRD-PARTY-NOTICES), blended by height
  through materials `layered()`; never noise alone.
- **Per instance**: seeded by `wearSeed(id, livery)`; every preset amount varies by up to a quarter and washing varies
  per panel, so two cars of one class never match. A few seeded patched panels in mismatched paint, dents on steel,
  sag on flexible spans and a small misalignment of fitted detail.
- **Presets**: `WEAR_PRESETS[class][well-kept | average | worn]`. The rail-steam rows were checked against Gemini's
  period summary (C:\MargoRenders\gemini-gen-research-out.md on the dev PC, section 3): a caboose is "average" at 2 to 4
  years and "worn" at 5 or more, a boxcar 3 to 6 and 8 to 15; soot heaviest on roofs and behind the stack; chalking
  streaked down below eaves and sills. Its sources are the Car-Builder's Dictionaries (1879, 1895), the Master Car and
  Locomotive Painters' Association proceedings and Dudley's 1897 PRR paint papers (archive.org); its paper DOIs were
  checked against Crossref on 2026-12-06 and one of ours was wrong (Dorsey 1996 is 10.1145/237170.237280).
- **Gate**: `node tools/too-clean.mjs <library folder>` (asset folders at any depth) exits 0, 1 (wear-missing, wear-invalid, wear-clean, wear-uniform,
  wear-identical, wear-stale) or 2 (could not check). Tests plant a clean asset, an identical pair, an over-grimed asset
  and one with no wear data, and each is refused.
- **Not modelled yet**: varnish crazing and alligatoring (a scan job, not a mask), cast-iron brake-shoe dust on trucks
  (today wheel spray stands in). Codex batch-1 parts are read straight from the library by `libraryPart` (part.json plus .glb; checked on the real grab iron, which built into the test caboose and passed the gate); their own textures are replaced by livery plus wear, which is the fix for their too-new, uniform paint.

## The rail generator (lane C2, 2026-12-06)

`@margoengine/vehicles/rail` `railBody(spec)` builds a wooden car from its spec (generator-design 4.1): profile roofs
(arch, monitor, gable), V-beaded board sheathing, open-platform or closed ends, cupola, sills, needle beams and truss
rods, a split-rule window and door rhythm (`pier 15x{window pier}`), part sockets and a margo-rail-spec v2 read back
through `readRailSpec` before it returns. The first class is four specs in `packages/vehicles/specs/rail`: coach (PRR
Class PF), baggage (PRR Class BD), caboose (CB&Q 14073) and boxcar (V&T 1011/1013).

- **Sources, spot-checked 2026-12-06** against Gemini's research: the PRR PF figures (46 ft 10 in, 53 ft 6 in over the
  platforms, 9 ft 4 in, 9 ft 10 in at eaves, 10 ft 5 5/8 in high, 15 windows a side, about 53,000 lb) and CB&Q 14073
  (38 ft 9 in, 9 ft 7 in, 14 ft 6 in, 41,800 lb) were confirmed on the museum pages and are `measured`; Gemini's links
  for both were wrong (404) and the specs carry the working URLs. The V&T boxcar page did not load and no other source
  gave its figures, so every boxcar dimension is `assumed`, as is everything taken from a source not re-read (PRR BD,
  UP CA, Trautwine, MCB). Truck height, wheelbase and wheel radius are `geometry` from the Codex arch-bar truck.
- **Physics** the specs do not give (suspension, damping, brakes, conicity, centre of mass) are `assumed` with their
  reasoning: bounce 1.2 Hz passenger, 2.5 Hz freight, with the Manchester Benchmarks coach's spring ratio.
- **The building bay solver** (procedural `building-bays.ts`) builds projecting bay windows, not repeats along a length,
  so the rhythm is its own small split-rule solver (Wonka 2003, Müller 2006).
- **Not yet**: the period wood-beam passenger truck (the coach rides the arch-bar truck), door and window joints,
  interiors, steel cars, vestibules and locomotives.
- **Physics-ready by default** (lane D2, 2026-12-06): every kit vehicle's nodes are kinematic triangle-mesh colliders
  with contact intent (packages/vehicles/README.md): the trucks roll on `rail` of the model their wheelsets name
  (`rail_track` for the Codex arch-bar truck), the bearing piece (`bears`, the generator's frame) sits on the trucks'
  `bogie`, and everything else is attached to a `rail_mount`. On a plain two-rail track the test caboose holds every
  contact at every LOD (`tests/vehicle-kit-contacts.test.js`). Open: the track the pages stand on draws no rails until
  lane D3's track generator lands, so both vehicle pages fail their per-frame contact check until then; the boxcar's
  roof walk part hangs its ladder past the car end (KB-RAILBODY-ROOFWALK1; the other sockets were fixed by lane D4:
  grab irons on the wall clear of the corner posts, steps from the floor, parts seated on their faces, the roof bearing
  on the wall at every level and the proxy on the treads, KB-RAILBODY-SOCKETS1); and the trucks are welded to the body
  (they roll, but neither pivot nor spin): binding them to `RailConsist` needs the wheelsets as their own nodes.

## Trains: one rail system (Scott, 2026-12-05: "Merge all the train stuff into 1")

`@margoengine/physics/rail` is the only rail simulation: the track (`RailTrack`, the C1 Hermite curve with chainage,
cant and structures, which replaced the solver's C0 `RailRoute`), the schedule (`RailRun`, `RailTimetable`) and
`RailSolver` (adhesion, braking, couplers, every car, bogie and wheelset). `@margoengine/cinematic/rail` only reads it:
posing, felt gravity, ride frames and, later, `loadTrain`. A film supplies data only: the survey's track points, the
consist, the schedule JSON and its story timing. Landings: (a) one track (done); (b) the scheduled solver: each car's
longitudinal motion follows the schedule exactly, the solver computes the effort that needs and reports, as a coded
finding naming run, time, car and shortfall, any traction, braking or coupler force adhesion or limits cannot deliver
(never clamped); a deterministic per-run bake gives picture, sound and cameras random access; (c) the cinematic
readers and the film's copies (`last-train-line.js` `CHAINAGE_RUNS`/`frontChainage`, the sound's walks and doors,
KB-SOUND-ONESOURCE1) moved onto the API; (d) a `check:merge` gate: nothing outside `packages/physics/src/rail` imports
the track or schedule internals, films do not import the run maths, and a pattern scan as a second net.

### Rail merge status (the building lane updates this at each landing)

| Landing | Status |
| --- | --- |
| (a) one track: `RailTrack` in physics/rail, `RailRoute` deleted | done, 31b48b0aac |
| (b1) scheduled `RailSolver` (`schedule`), coded findings (`rail-adhesion`, `rail-traction`, `rail-brake`, `rail-coupler-tension`, `rail-coupler-compression`), coupler types with standard limits, `loadRailBake` per-run bake | done |
| (b2) general running gear: any number of bogies and axles, per-axle drive and brake, coupled drivers (side rods), gauge presets, rack drive, articulated units; library specs fail closed on a missing value (`RAIL_EXAMPLE_CAR` for tests and examples) | done |
| (c1) `RailConsist` poses from the solver's bake (`new RailConsist({ bake })`): bodies, bogies and wheelsets from each car's solved state, geometry from its spec, no procedural `VehicleRide` | done |
| (c2) Last Train on the API: its consist as cited `RailCarSpec`s, its timetable as JSON, `CHAINAGE_RUNS`/`frontChainage` deleted, the sound's crossings, walks, doors and squeal on the API (KB-SOUND-ONESOURCE1), the `run` and `ride` mode of `RailConsist` removed | in progress: bake key by track content done (2f3371acc8); spec reader `readRailSpec` with source kinds and consistency checks done, Last Train's `rail-spec.json` at version 2 with every vehicle complete (66 typical, 8 assumed values); the bake's disk cache done (`RailBake.encode` and `baked`, `tools/shot/rail-bake.mjs`, keyed by track content, spec, schedule and engine commit; a missing or stale bake fails with its key); the schedule file `margo-rail-schedule` read by `readRailSchedule`, Last Train's timetable as `last-train-timetable.json` (the same numbers as the old code, checked to 0 m); the bake job (988d5306) and probe (4fad77f5) passed; the picture poses from the bake (`RailConsist({ bake })` from `/film-cache/rail/<key>.railbake`, the key browser-safe on Web Crypto, `tools/shot/rail-bake-key.mjs`, the same as node's); next the sound on the bake, then removing run and ride mode |
| (d) `check:merge` gate and pattern scan | todo |

### What the rail system must cover (Scott, 2026-12-05: Orient Express, Old West, the Rockies), as data with tests

- Gauge as a parameter: standard, narrow, broad.
- Steam: side rods and valve gear driven from wheelset spin as declared joints; drivers that slip; a tender; smoke and
  steam reading exhaust beats from the one state (cylinder strokes per wheel turn).
- Articulated and geared locomotives: Mallet or Big Boy engine units swivelling under one boiler; Shay geared drive.
- Mountain lines: helpers and double-heading (powered units anywhere in the consist), sanding, grades from the survey,
  switchbacks with reversing.
- Rack (cog) railways: a rack drive beside adhesion, which is not the only drive.
- Couplers by type, each with its slack and limits: buffers and chain (European), knuckle (US), link-and-pin.
- Structures: wooden trestles, snow sheds, tunnels, viaducts, stations (`RailTrack` structures).

Since (b2) a car declares any running gear (bogies, engine units and axles, per-axle drive, brake and rack, coupled
drivers, named gauges); the visual side rods and valve gear driven from wheelset spin (on `machinery/kinematics`
`PistonCoupling` and `GearCoupling`) are item 3, and Jacobs bogies shared between two bodies, a geared (Shay) drive,
sanding, exhaust beats and switchbacks are follow-ups inside item 6, each with its own test.

### One asset per vehicle type, reused in 100 films (Scott, 2026-12-05)

The library holds one asset per type: a steam locomotive, an electric, a diesel, and coaches and wagons by type. Last
Train's train becomes the first library electric. A film reskins and recombines them by data in its consist JSON, the
asset untouched:

- Reskinning: livery and colours as parameters (base colour or palette, lining, roof), past fixed
  `KHR_materials_variants` slots; lettering and numbers (railway name, running number, class) as decals or text per car;
  weathering and age (soot, rust, dirt, faded paint); era and regional parts as geometry or visibility variants
  (smokestack, cowcatcher, headlamp, couplers matching the coupler type, pantograph or none); composition.
- Library metadata and search: each vehicle's `asset.json` (extending `scenes/library` `fetchAssetManifest`,
  `findAssets`, `loadLibraryAsset`) holds kind (locomotive, coach, sleeper, dining, boxcar, hopper, caboose, tender),
  power (steam coal or wood, diesel, electric), era, region, original railway, gauge, coupler type, variants and skins,
  and source references; a query returns ranked matches.
- The physical spec travels with the asset, from its cited period source: mass and axle loads, wheel diameters and
  wheelbases, tractive effort and power curve, brake force, adhesion, coupler slack and limits, bogie and suspension
  data, and the item 3 joints. `loadTrain` reads it; a missing value fails closed by name, never defaulted.
  The spec file (version 2, 2026-12-05), `rail-spec.json` beside the asset's `consist.json`, read by
  `@margoengine/physics/rail` `readRailSpec`:
  `{ "format": "margo-rail-spec", "version": 2, "railway", "fictional", "statement", "gauge", "sources": { id: { title, publisher, url, read } }, "vehicles": { node: { "modelledOn", "values": { name: { value, unit, kind, source | from + derived | assumed, note? } }, "missing": [names] } } }`.
  Every value carries a `kind`, in order of preference: `measured` (a published figure of the real class),
  `geometry` (read from the asset; for a fictional vehicle geometry follows the model, and the real class's figures
  stay in the notes), `typical` (a cited handbook, standard or benchmark value for the vehicle type) or `assumed` (a
  reasoned assumption where no source is found, its reasoning in `assumed`; Scott, 2026-12-05: "Trains need to run").
  The reader refuses a value with no kind or unknown source, an assumption without reasoning, a needed value absent or
  in the wrong unit, and values that break its consistency checks (parts summing to the stated total mass, axle load
  within the stated limit, body bounce 0.5 to 4 Hz); it counts `typical` and `assumed` values for certification.
- The schedule file (version 1, 2026-12-05), read onto a `RailTrack` by `@margoengine/physics/rail` `readRailSchedule`:
  `{ "format": "margo-rail-schedule", "version": 1, "reference", "marks": { name: { "nearest": [x, y, z] } }, "runs": [ { "name"?, "note"?, "start", "chainage": metres | { "mark", "plus"? }, "speed", "changes"?: [ { "at", "over", "by" } ], "film"? } ] }`.
  A run's chainage places the `reference` (for example the leading vehicle's front buffer) and is read once as a
  distance; `film` is the production's own data and is never read by the engine. Unknown keys, unknown marks,
  non-finite values and two runs at one start refuse the file with the run named.
  Last Train's spec (the fictional Sorvetta-Bahn, modelled on the Rhaetian Railway Ge 4/4 I and the RhB heavy steel
  stock of 1929-32) is the first: geometry from train-lod0.glb and consist.json; mass splits, centre heights and
  suspension of the carriages from the Manchester Benchmarks coach (Bezin and Palsson 2023, Vehicle System Dynamics
  61(3), appendix), scaled by mass to keep its static deflections; brakes from braked weight (the locomotive's measured
  45 t; lambda 100 for the carriages, Minde 2007) through the Swiss AB-EBV 52.2 definition (100 lambda is a 252.8 m
  stop from 80 km/h); conicity 0.05 for a 1 in 20 tread; the locomotive's mass split, centre height and suspension
  assumed (8 values, each with its reasoning). 66 values are typical.
- The shared schedule file (version 1, 2026-12-06), read onto any route by `@margoengine/physics/schedule`
  `readSchedule` (JSON Schema: `MARGO_SCHEDULE_SCHEMA`, draft 2020-12):
  `{ "format": "margo-schedule", "version": 1, "reference", "vehicle"?, "limits"?: { "accel", "decel", "jerk" }, "marks"?: { name: { "at" } | { "nearest": [x, y, z] } | { "chainage" } }, "place"? | "places"?: [ { "place", "from"?: metres | { "mark", "plus"? }, "era"? } ], "entries": [ { "name"?, "note"?, "film"?, <one verb> } ] }`.
  Verbs: `start { time, at, speed }` (a later start is a new run), `change { at, over, by }`, `speed { to, at, over? }`,
  `stop { at, dwell?, over? }`, `depart { speed, at?, over? }`, `intent { group, open, to?, at }`,
  `action { who, do, at, until?, where? }`, `damage { what, at, cause?, where? }`. A time is seconds,
  `{ "after": name, "plus"? }` or `{ "passes": place, "plus"? }`; a place is metres along the route, `{ "mark", "plus"? }`
  or `{ "chainage": metres | { "mark", "plus"? } }` on a rail route. Untimed changes take the shortest smoothstep within
  the limits, T = max(1.5 |dv| / a, sqrt(6 |dv| / j)) (defaults 1 m/s^2 and 1.5 m/s^3, Powell and Palacin 2015); a stop
  brakes so its distance v T / 2 ends exactly at the place. The motion is the rail system's `RailTimetable`, so
  `fromRailSchedule` turns a `margo-rail-schedule` into this format with the same numbers (Last Train's timetable: 0 m and
  0 m/s at every 0.37 s, `packages/physics/tests/coupling/schedule.test.js`).
- How a schedule opens an intent group (the dev coordinator's ruling, 2026-12-06, merging the schedule and joints
  lanes' proposals): an `intent` entry names the asset's intent group as a plain string, with an optional `to`, how far
  open (0 to 1, for a window lowered part way); `intent(group, t)` gives `{ open, to, since, changes }` (`to` 1 when
  open by default, 0 when closed) and `events(from, to)` the one-shots for sound and effects. The joints lane's
  `JointActuator(rig, source, { groups })` reads any source with `intent(group, t)` and drives each joint's travel from
  the asset's own joint data; a schedule never carries a duration, speed, angle or travel.
- Consist by query, no code:
  `[{ "find": { "kind": "locomotive", "power": "steam", "era": [1935, 1945], "region": "US" }, "count": 2 }, { "kind": "coach", "count": 7 }, "sleeper", "dining", "caboose"]`,
  each entry with an optional skin. `loadTrain` resolves it, joins couplers (failing closed on incompatible coupler
  types or gauges unless a convertible coupler is declared) and builds the `RailSolver` consist from the specs.
- Certification: an asset enters the library only after contacts at every LOD state, joints over their travel, a
  complete physical spec, every variant, and a headless run on a made-up track through a curve and a stop all pass; the
  result and its engine sha are recorded in `asset.json`.

Tests: one asset as two railways' liveries and numbers from two consist files with no asset change, contact and joint
checks passing for every variant; a consist from queries (two engines, seven coaches, sleeper, dining car, caboose)
from fixture assets runs a schedule with no film code; a missing spec value fails; a gauge mismatch fails.

## Ships and fleets (step 6; Scott, 2026-12-05: "build me a WWII fleet or a WWI fleet ... Nothing is controlled by the video directly")

- Ship library metadata, as for trains: kind (battleship, carrier, cruiser, destroyer, submarine, freighter, ore
  carrier, liner, tug), navy or owner, era, class, hull number, skins (camouflage, hull numbers), and a cited physical
  spec (displacement, dimensions, hull form or MMG coefficients, power and propellers, top and cruising speed, turning
  circle, compartments, armour belt) that fails closed on a missing value.
- A fleet by query, as data, resolved by `loadFleet` beside `loadShip`:
  `{ "fleet": [{ "find": { "kind": "battleship", "navy": "US", "era": [1939, 1945] }, "count": 2 }, { "kind": "carrier", "count": 1 }, { "kind": "destroyer", "count": 6, "role": "screen" }] }`.
- Fleet behaviour from orders and times only, never positions: formations (column, line abreast, carrier screen),
  station-keeping, turn together, turn in succession, zigzag and speed changes, each ship limited by its own solver,
  power, rudder and turning circle.
- Ship to ship: wakes, waves and close-passing interaction felt by each ship, collisions with damage, one sea state.
- Damage from outside in the engine: shell, torpedo, mine or bomb (physics `ballistics`, `explosive`, `detonation`)
  opens declared compartments and openings, feeding `Flooding`, list and trim, fire and smoke, and `HullGirderSolver`
  break-up and sinking.
- A carrier's aircraft are deck props reading the carrier's state until aircraft are built.

Status (2026-12-06): `@margoengine/scenes/library` `resolveFleet` resolves the query from manifest metadata
(packages/scenes/test/fleet-query.test.js), and `@margoengine/physics/ship` `Fleet` steams a `ShipSolver`'s ships by
formation, speed, turn and zigzag orders through each ship's own autopilot and telegraph (packages/physics/tests/fleet.test.js).
`loadShip` (scenes/library) loads a library ship by her manifest: the asset, held to the asset rule; her
`margo-ship-spec` (physics/ship-ride `readShipSpec`, every value sourced as a rail spec's, failing closed on a missing
value, a wrong unit, values that disagree with each other, a GM under the 2008 IS Code's 0.15 m, or a model whose hull is
not the spec's ship); and her compartments, openings and hatch covers (gltf `AssetDamage.ship(materials)`). `loadFleet`
resolves the query, loads each ship once per asset, starts them on the stations of the first formation and rides them
under `Fleet`'s orders. Ship metadata gains `hull` (the hull number), searchable in a fleet query, and a ship kind now
needs her `spec`. Tests: packages/scenes/test/load-ship.test.js on a made-up destroyer (fixtures/made-up-ship); armour
belt, turning circle and power are not in the spec yet.

Test: a fixture fleet query forms a column, turns together and keeps station from orders alone; a torpedo hit on one
fixture ship floods it, lists it and sinks it through the solvers, with no film code.

## Track (Scott, 2026-12-06: one reusable track generator; no film hand-builds track again)

`@margoengine/vehicles/track` `buildTrack(route, { era, ground })` builds the whole visible railway from the one
`RailTrack` the rail physics runs (AGENTS.md "One source of truth": the asset records the route's content key, and
`trackFindings` refuses a track built from another route). Owner: the vehicles package, because the track is a library
asset built like the kit's (glTF with `margo:` contact intent, COLOR_0 wear masks, LOD groups, `asset.json` with
`meta` and its imperfection record) and reads the vehicles wear layer and too-clean gate; it depends on
`@margoengine/physics` already and not on terrain (it takes the ground as a function and gives the corridor band).

- Rails swept along the route's banked frames (curves, grades, cant), rail-head centres on the solver's contact base
  (`RAIL_GAUGES[gauge] + RAIL_HEAD_OFFSET`), no seam between chunks; jointed (staggered or square, bars and bolts) or
  welded (weld collars).
- Sleepers, fastenings (spikes, plates, chairs and keys, clips and pads) and crib per chunk, each sleeper seeded (yaw,
  offsets, hewn top, rot, cracks, a missing spike now and then); ballast bed, shoulder and slope down to the graded
  ground (`trackGround`: formation, cut and fill), a skirt buried in it for the `embedded` contact.
- LODs per 60 m chunk: lod0 full, lod1 plain sleepers and a simple rail, lod2 coarse.
- Era presets as data (`TRACK_ERAS`), every number `measured`, `typical` (with its source) or `assumed` (with the
  reason): US narrow gauge 1880s, US standard gauge light rail 1880s, UK 95 lb bullhead 1920s, modern 60E1 CWR on
  concrete.
- Checked: `packages/vehicles/tests/track.test.js` (gauge on the canted graded curve, spacing, determinism per seed,
  repeats, planted defects of every gate code, era provenance) and `tests/track-contacts.test.js` (the engine's contact
  audit passes for every era at every LOD state, and fails on ground other than the one it was built for).
- Kit: Codex makes rail profiles per era, sleeper and tie variants, plates, spikes, clips, joint bars and the hero parts
  (turnouts, crossings, buffer stops) in Blender (brief on the NAS, `codex/2026-12-06_track-kit/brief.md`); until those
  land the generator draws its own parts from the era numbers.
- Sources: W. M. Camp, "Notes on Track: Construction and Maintenance", 1903 (https://catalog.hathitrust.org/Record/012296058);
  ASCE, "Final report of the committee on standard rail sections", 1893; BS 9 bull-headed rails (1905); C. Esveld,
  "Modern Railway Track", 2001; EN 13674-1:2011; EN 13230-2:2016.

## Places (item 11; Scott, 2026-12-05: places are part of the train and boat films)

- A place library with metadata and search, like vehicles: kind (mountain valley, gorge, plains, desert, prairie,
  forest, coast, harbour, open sea, Great Lakes, town, station), region, real or invented, size, survey source, and the
  routes it holds (rail lines, sea lanes). Certified like vehicles: contacts at every LOD state, the terrain corridor
  band, a headless run. Last Train's valley (rev 10, with the LOD-name re-export) is the first library place.
- Re-dress by data through one API: era (what is built), season, weather, time of day and date (sun and moon), on
  `sky` day presets and sun position, `weather` `WeatherMachine`, `biomes` `BiomeSeasons`, `terrain` `WetGround` and
  `GroundChange`, `scenes` `applyLookFamily`. Everything in a scene reads the same wind, sea state and ground.
- Status (11a, ship side): `@margoengine/scenes/place` `dressPlace(place, {era, season, weather, time, location})` is on
  main for open sea, coast and harbour. One frozen result holds the Beaufort row (WMO code 1100) and its wind, the
  `WeatherState` for a `WeatherMachine`, the `seaState` wave field over the place's fetch with its WMO code 3700
  sea state, the real sun and moon at the era's own year (`sky/astro`), twilight, the era's lamps, wetness and snow
  targets for the ground and the visibility, so every vehicle reads one wind, sea and ground. Unknown eras, seasons,
  times, forces and presets, bad numbers and a dusk the latitude lacks are refused. `applyGround(dressed, {seasons,
  wetGround})` drives `BiomeSeasons.set` and `WetGround.setLook` from the same state. Every table is pinned to the
  source read (Met Office Beaufort page, the WMO sea state code, Dai 2008; listed in the file header); era lamp years
  and colour temperatures say which are cited and which are typical. Not yet: rail and highway places, the place
  library and search, routes (11b).
- Status (11b, ship side, places and runs): `@margoengine/scenes/place-route`. A place is a library asset (`asset.json`
  with `meta.kind` harbour, coast or open-sea, `region`, `era`, `tags`, and `data` the `margo-place` file);
  `PlaceLibrary` finds places by kind, region, era and tags. `placeRun(schedule, library, legs, {dress})` divides a
  `Schedule`'s route (read through `@margoengine/physics/schedule`'s public exports) into places by metres or marks;
  `run.at(time)` gives the vehicle state and the dressed place. The weather is one input for the run, so the wind is
  one value in every place; fetch and depth blend by smoothstep over `blend` metres (Khronos OpenGL smoothstep), so
  the sea does not jump at a boundary. Not yet: highway places, and engine-laid routes by depth (cuttings, bridges,
  sea lanes through charted water).
- Status (places in the schedule, rail places, 2026-12-06): a `margo-schedule` file may carry `place` or
  `places: [{place, from?, era?}]` (`schedule.places`; the motion and bake key never change), and `placeRun(schedule,
  library, undefined, {dress})` reads them, an explicit `legs` overriding. Rail kinds `station`, `rail-line` and `town`
  are dressed by `dressPlace` (era, season, weather, time) with `sea` null and `land.wind`, the wind where the train
  runs, from the log wind profile over the place's `surface` (WMO roughness rows) and `trackHeight` (embankment,
  viaduct, cutting); wind, wet ground and snow are one value across every place. Not yet: the speed-up over an
  embankment's slope and the lee of a cutting (no source with a number could be read), station or town models
  (Last Train's place files are lane A2's).
- Status (place certification, 2026-12-06): `@margoengine/scenes/place-route` `certifyPlace(place, evidence)`. A place
  file holds `routes` (rail lines on land kinds, sea lanes on water kinds), `lods` and a `certification` record;
  `find({route: {kind, id}})` and `library.routes()` search and list the routes. The checks are `contacts` (the contact
  audit at every LOD state of every era that builds something, each with at least one contact checked and none
  missed), `corridor` (the terrain corridor band under every rail route meets the formation, top of rail less 0.5 m
  ballast, within 0.25 m at the centreline and half way to the band's edge; a sea lane's water holds the draught plus the
  under-keel share across its width) and `headless` (the place dressed in every era, two seasons, three weathers and the
  four named times, every number finite). PASS, FAIL and NOT RUN are separate; only PASS certifies, and no evidence or
  nothing checked is NOT RUN. The record carries the engine commit, date, checks run and a fingerprint of the place, so an
  edit after certifying voids it. `PlaceLibrary.add`, `from`, `load` and `placeRun` refuse a place without a current
  record that holds every check its content needs. `node tools/place-certify.mjs <folder> [--certify] [--ground
  module.mjs]` gathers the evidence (contact audit over the glTF parts, one audit applied to every era and level; the
  ground module's `drawnHeight` and `waterDepth`) and writes the record; exit 0 pass, 1 fail, 2 NOT RUN. Not yet: a
  per-era, per-level audit (the audit covers all levels of the parts at once), and the fingerprint is not a signature.
- Status (routes laid, 2026-12-06): `@margoengine/terrain/route-lay`. `layRail` lays a rough line on the ground within a
  standard's radius and grade, rounds each corner with clothoid transitions and an arc, cants it for the design speed
  inside the cant and deficiency limits (transition length from the cant gradient and the rates of change of cant and
  deficiency), eases the grade on sharp curves, balances cut and fill, names cutting, embankment, viaduct or trestle, bridge
  and tunnel structures as `RailTrack` structures, gives the graded ground and the corridor centreline, and reports the
  earthwork (average end area volumes, mass-haul, least-haul balance, borrow, waste, priced cost, optional least-cost
  profile). `fra-class-3/4/5` take their speed from 49 CFR 213.9 and their cant and deficiency from 213.57 (both read on
  the Cornell LII mirror); the other standards' radii and grades are secondary (Wikipedia); EU TSI, EN 13803 and AREMA were
  not readable, and the transition rates are authored. `layLane` lays a sea lane by A* through charted water (draught plus
  10 percent under the keel). Not yet: overhaul pricing, side-hill sections, tunnel portals, and the road and highway
  equivalents.
- Routes laid by the engine (the full list): a rail route from survey points or a rough line is laid on the terrain within the era's
  grade and curve limits, with cuttings, embankments, bridges, trestles and tunnels (`RailTrack` structures) and the
  corridor band under it; a sea lane through a harbour or along a coast likewise, with depth from the place's data.
- Status (geospatial, 2026-12-06): the set already existed in pieces, `decoders/geotiff` (georeference, no-data), `terrain/elevation` (geographic and projected grids, `localFrame` east-north-up) and now `@margoengine/terrain/projection` (`utm`, `utmZone`, `transverseMercator`: grid scale and convergence, Karney 2011 Kruger series). Real survey data is not in the repository; what a Lake Superior or Rockies place would need is listed in the coordinator's reply, and none is downloaded without Scott's yes.
- A reusable geospatial package: GeoTIFF or DEM import and coordinate conversion, so a real place (the Rockies, Lake
  Superior) comes from real survey data.

Order: place metadata and re-dress with `loadTrain`; routes through places and the geospatial package before `loadShip`
(the Fitzgerald needs Lake Superior).

## Why this is the fast path

The first film in each class pays for the runtime. Every later film in that class only writes a route and a schedule,
and reuses the asset, its checks and its tuning. Fixes made for one film reach every film that uses the vehicle.
