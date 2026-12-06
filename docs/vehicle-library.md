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

## Vehicle classes

Each class gets one `load*` entry that takes a converted asset plus a route and a schedule. The solvers below are
already on main; the load-and-drive layer is what each class still needs.

| Class | Runtime entry (to build) | Solver already on main | Route | Status |
| --- | --- | --- | --- | --- |
| Trains, trams | `@margoengine/cinematic/rail` `loadTrain` | `@margoengine/physics/rail` | track centreline | being built from Last Train |
| Ships, boats | `loadShip` | `physics/ship`, `seakeeping`, `buoyancy`, `ship-waves`, `hull-girder` | sea lane plus sea state | next: Edmund Fitzgerald |
| Cars, trucks, buses | `loadRoadVehicle` | `physics/vehicles`, `terramechanics`; `@margoengine/road` | road graph or GeoJSON | after the ship |
| Aircraft | `loadAircraft` | `physics/flight`, `turbomachinery`, `boundary-layer` | flight path | later (Scott, 2026-12-05): built when the first aircraft film is planned |
| People inside any of these | `@margoengine/humans` riders | `physics/rider-seat` (a horse saddle today), `physics/pedestrians` | seats and walk paths from the vehicle's intent | with each class |

Air, wind, water and ground are environment packages (`weather`, `water`, `terrain`, `biomes`, `sky`), set per film
by data and shared by every vehicle in the scene. Every vehicle reads the same wind, sea state and ground.

## One source of truth

Each vehicle's solver is the only source of its position, velocity and orientation, and of every part's. Picture,
sound, spray, dust, smoke, passengers and cameras all read that one state (AGENTS.md, "One source of truth").

## Work list (Scott, 2026-12-05: "stop work on the video and build all of this into the engine packages and solvers")

Film work is paused until this list is done. Items are built in order by the one building lane. Each item lands on
`main` with research citations, regression tests, a README example that uses no film files, and the docs it touches.
Each item is measured against the best web rivals (AGENTS.md, "No partial packages").

1. Cross-group LOD contacts: a part whose contact receiver is in another LOD group resolves at every LOD state the
   runtime can show, and the audit and export gate test mixed LOD states.
2. Contact intent, the rest (KB-CONTACT-INTENT-REST1): travel sweep for moving parts, LOD members inherit from LOD0,
   contact face sets, seating on the ground before sampling, `terrainContactRegion` reads intent.
3. Joints as data: doors, windows, hatches, flaps, rudders, wheels and props are declared joints in the asset. The
   converter writes them into existing assets.
4. The shared vehicle layer, used by every class:
   - a route: a track, road, sea lane or flight path, made from splines, `@margoengine/road` graphs, GeoJSON or
     survey data;
   - a schedule format (JSON with a schema): stop at, depart, speed profile, open or close an intent group, crew and
     passenger actions, damage triggers;
   - one state API that picture, sound, effects, riders and cameras read.
5. Damage intent in the asset format, with the solvers that drive it: break lines and fracture pieces, crumple
   zones, flood compartments, detachable parts. It is declared in FORMAT.md, exported by the add-on and checked by the
   gate.
6. Trains: `loadTrain` in `@margoengine/cinematic/rail`. The Last Train consist is converted and becomes the first
   library vehicle, giving the same numbers and frames as the film code it replaces.
7. Ships and boats: `loadShip`, on `physics/ship`, `seakeeping`, `buoyancy`, `ship-waves`, `hull-girder` and flood
   volume, with flooding, listing, breaking up and sinking.
8. Cars, trucks and buses: `loadRoadVehicle`, on `physics/vehicles`, `terramechanics` and `@margoengine/road`, with
   suspension, tyres on any ground, trailers, and crash crumple.
9. Later (Scott, 2026-12-05): built when the first aircraft film is planned. Aircraft: `loadAircraft`, on `physics/flight`, `turbomachinery` and `boundary-layer` (`airborne` is sea spray), with control surfaces, gear,
   propellers or jets, and structural failure.
10. Families and variants: one base asset plus declared variant parameters (length, superstructure, era parts,
    livery), so a named historical vehicle is a variant, not a new build.
11. Location library: reusable places (harbour, coast, highway, airfield, rail line, town) re-dressed by data for era,
    season, weather and time of day. Every vehicle in a scene reads the same wind, sea state and ground.
12. People in vehicles: crews, drivers and passengers from `@margoengine/humans`, seated and walking by the vehicle's
    intent (`physics/rider-seat`), reading the vehicle's one state.
13. The Blender add-on authors all of the above (contact, joints, damage, variants) and runs the engine's checks as
    its export gate.

### What main has and what each item still needs (2026-12-05)

| Item | On main | Gap |
| --- | --- | --- |
| 4 Route, schedule, state | `@margoengine/splines`; `@margoengine/road` graphs, `importGeoJSON`, `importOSM`, `RoadDriver`; `cinematic/rail` `RailTrack`, `RailRun`, `RailTimetable`; `physics/rail` `RailRoute`; `physics/ship` `steerTrack` | no sea lane or flight path, no shared schedule or speed-profile type, `steerTrack` not linked to `ShipRide` |
| 5 Damage | `fracture`/`breakable`, `structure`, `explosions`, `crush`, `hull-girder`, `crater` | no damage tags in margo-tags or FORMAT.md, no pre-damaged swap |
| 6 Trains | `cinematic/rail` `RailConsist`, `RailVehiclePose`; `physics/rail` `RailSolver` | the two rail states are not linked (one source of truth: `RailSolver` must be the authority `cinematic/rail` poses from); no glTF nodes, doors, interiors or riders |
| 7 Ships | `physics/ship` `ShipSolver`, MMG, `ship-ride` `ShipRide` + `readHull`, `seakeeping` `Flooding` + `splitHull`, `hull-girder` | `ShipRide` has no route and is not coupled to `Flooding`, `HullGirderSolver` or `splitHull`; sinking is a Blender bake |
| 8 Road vehicles | `physics/vehicles` `Vehicle`, tyres, `Drivetrain`, `TrackedVehicle`; `terramechanics`; `crush`; `road/driving` `addRoadVehicle` | no trailers, crush not coupled to `Vehicle`, a single box chassis, no traffic |
| 9 Aircraft | `physics/flight` `WingForce`, `RotorForce`; `turbomachinery`; `boundary-layer` | no aircraft assembly, control surfaces, gear, thrust on a body or flight path |
| 10 Variants | KHR_materials_variants (`model.selectVariant`), `humans/cast` `castVariants`, `scenes/library` | material variants only: no geometry, visibility or parameter variants |
| 11 Locations | `scenes`, `sky` day presets, `weather` `WeatherMachine`, `biomes` seasons, `terrain` `WetGround` | no single re-dress call, no era outside outfits |
| 12 People in vehicles | `humans` `addPerson`, `castCrowd`; `physics/pedestrians`; `cinematic/ride` `VehicleRide` | no seated, driver or passenger rig, no boarding; `rider-seat` is a horse saddle |

A class is done when a README example drives the library vehicle along a made-up route with a made-up schedule,
using no film files (`tests/no-film-imports.test.js`).

## Why this is the fast path

The first film in each class pays for the runtime. Every later film in that class only writes a route and a schedule,
and reuses the asset, its checks and its tuning. Fixes made for one film reach every film that uses the vehicle.
