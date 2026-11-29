# Physics catalog: find a solver by the name people search for

Margo ships 104 physics solvers. This page lists each one with the import that reaches it, so you do not need to know
which package holds it or what the catalog calls it. One install gives all of them: `margoengine` re-exports every
entry as `margoengine/<package>/<entry>` (for example `margoengine/physics/cloth`), and each package works alone
(`@margoengine/physics/cloth`). Nothing here is loaded until you import it, and core and the stage gain no bytes.

The IDs (SEA-12 and the like) are the work-queue names. They appear in the tables only; they are never import names.
The solver design, methods and coupling live in [physics-solvers.md](physics-solvers.md); who builds what is in
[physics-work-queue.md](physics-work-queue.md); the standard each must meet is in
[physics-parity-bar.md](physics-parity-bar.md).

## Search names

Each name is an entry of `@margoengine/physics` that re-exports the solver code, with no new logic, so it returns the
same objects as the entry that owns them (`packages/physics/tests/search-names.test.js` holds that). The original entry
names (`physics/loads`, `physics/soft`, `physics/rod`, `physics/breakable`, and the rest) are unchanged.

| You search for | Import | Holds |
| --- | --- | --- |
| buoyancy, floating | `@margoengine/physics/buoyancy` | floating bodies, hydrostatics, wave loads (`physics/loads`) |
| cloth, fabric | `@margoengine/physics/cloth` | the soft-body cloth patches and GPU cloth (`physics/soft`, `physics/gpu-cloth`) |
| rope, cable, chain, mooring | `@margoengine/physics/ropes` | rods, wrapped ropes, mooring lines (`physics/rod`, `physics/wrapped-rope`, `physics/mooring`) |
| fracture, destruction | `@margoengine/physics/fracture` | breakable bodies (`physics/breakable`) |
| vehicle, car, motorcycle, tyre | `@margoengine/physics/vehicles` | `Vehicle`, `Motorcycle`, `TrackedVehicle`, `Drivetrain`, tyre models |
| character controller | `@margoengine/physics/character` | `CharacterController`, `DynamicCharacter` |
| joint, constraint, motor | `@margoengine/physics/joints` | `PhysicsJoint`, joint presets, gears, pulleys and other mechanisms |
| soft body, FEM | `@margoengine/physics/soft-bodies` | the soft-body solver (`physics/soft`) |
| hair, fur, strands | `@margoengine/physics/hair` | strands (`physics/strands`) |
| explosion, blast | `@margoengine/physics/explosions` | blast loading, fragments, energy budgets (`physics/explosive`) |

Solvers that live outside `@margoengine/physics` (the water, vfx and ragdoll packages build on physics, so physics
cannot import them) get the same style of name in the `margoengine` and `game` installs:

| You search for | Import | Is |
| --- | --- | --- |
| liquid, particle water | `margoengine/physics/liquid` | `@margoengine/water/liquid` (`GPULiquid`) |
| ocean | `margoengine/physics/ocean` | `@margoengine/water/fft` (`FFTOcean`) |
| ripples | `margoengine/physics/ripples` | `@margoengine/water/ripples` (`Ripples`) |
| flocking, boids | `margoengine/physics/flocking` | `@margoengine/vfx/flocking` (`GPUFlock`) |
| ragdoll | `margoengine/physics/ragdoll` | `@margoengine/ragdoll` |

## Every solver

How to read the columns. **Import** is the entry to import from (the first is the one to start with; later ones are
neighbours that couple to it). **Quick start** links the README section that holds the copy-paste example, so the
example is kept in one place and checked by `npm run check:readme-run`. **Status** is the work-queue row's status and
**Bar** is the rating in the parity bar, Part 3 (PERFECT, MEETS, GAP, or DON'T BUILD). The eight-point standard
([physics-parity-bar.md](physics-parity-bar.md), Part 2) is scored per row only for the 14 items of Part 2; for those the
open points are in each item's own section of that file, and for the other rows the status column is the record.

### Rigid, articulated and contact dynamics

| ID | Solver | Import | Quick start | Status | Bar |
| --- | --- | --- | --- | --- | --- |
| DYN-01 | 3D rigid body and contact | `import { Physics } from '@margoengine/physics'` | [README section](../packages/physics/README.md#rigid-bodies-quick-start) | CLAIMED | PERFECT |
| DYN-02 | 2D rigid body | `import * as physics2d from '@margoengine/physics2d'` | [package README](../packages/physics2d/README.md) | CLAIMED | MEETS |
| DYN-03 | Articulated bodies, joints, motors, robots | `import * as joints from '@margoengine/physics/joints'`<br>`@margoengine/machinery/kinematics` | [README section](../packages/physics/README.md#universal-joint-and-wheel-joint) | LANDED | PERFECT |
| DYN-04 | Wheeled vehicles on roads | `import * as vehicles from '@margoengine/physics/vehicles'` | [README section](../packages/physics/README.md#a-car-in-nine-lines) | REOPENED | PERFECT |
| DYN-05 | Rail vehicle dynamics | `import * as rail from '@margoengine/physics/rail'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| DYN-06 | Mass properties and collision geometry | `import * as decomposition from '@margoengine/physics/decomposition'` | [package README](../packages/physics/README.md) | CLAIMED | PERFECT |
| DYN-07 | Dynamic character, balance, push response | `import * as character from '@margoengine/physics/character'`<br>`@margoengine/ragdoll` | [README section](../packages/physics/README.md#character-controller-quick-start) | BUILDING | PERFECT |
| DYN-08 | Large-scale GPU rigid dynamics | `import * as gpuRigid from '@margoengine/physics/gpu-rigid'` | [README section](../packages/physics/README.md#gpu-sphere-candidate-search-margoenginephysicsgpu-rigid) | REOPENED | MEETS via P1; the 10^6 part is DON'T BUILD |

### Deformables

| ID | Solver | Import | Quick start | Status | Bar |
| --- | --- | --- | --- | --- | --- |
| SOFT-01 | Cloth and thin shells | `import * as cloth from '@margoengine/physics/cloth'` | [README section](../packages/physics/README.md#cloth-woven-fabric-as-measured) | CLAIMED | PERFECT |
| SOFT-02 | Rods, ropes, cables, chains (Cosserat) | `import * as ropes from '@margoengine/physics/ropes'` | [README section](../packages/physics/README.md#elastic-rods) | REOPENED | PERFECT |
| SOFT-03 | Hair, fur, mane, tail, feathers, spring bones | `import * as hair from '@margoengine/physics/hair'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| SOFT-04 | Volumetric solids (FEM) | `import * as softBodies from '@margoengine/physics/soft-bodies'` | [README section](../packages/physics/README.md#soft-bodies) | REOPENED | PERFECT |
| SOFT-05 | Muscle, fat and skin soft tissue | `import * as tissue from '@margoengine/physics/tissue'` | [package README](../packages/physics/README.md) | REOPENED | DON'T BUILD |
| SOFT-06 | Pressure bodies | `import * as softBodies from '@margoengine/physics/soft-bodies'` | [README section](../packages/physics/README.md#soft-bodies) | REOPENED | PERFECT |

### Fracture, structures and impact

| ID | Solver | Import | Quick start | Status | Bar |
| --- | --- | --- | --- | --- | --- |
| BREAK-01 | Brittle and ductile fracture, destruction | `import * as fracture from '@margoengine/physics/fracture'` | [package README](../packages/physics/README.md) | LANDED | PERFECT |
| BREAK-02 | Structural collapse and load path | `import * as fracture from '@margoengine/physics/fracture'` | [package README](../packages/physics/README.md) | CLAIMED | MEETS |
| BREAK-03 | Ductile crushing: hulls, car bodies, rail cars | `import * as crush from '@margoengine/physics/crush'` | [README section](../packages/physics/README.md#ductile-crashworthiness-margoenginephysicscrush) | REOPENED | MEETS |
| BREAK-04 | Exterior ballistics | `import * as gunfire from '@margoengine/vfx/gunfire'` | [package README](../packages/vfx/README.md) | OPEN | DON'T BUILD |
| BREAK-05 | Terminal ballistics and impact damage | `import * as gunfire from '@margoengine/vfx/gunfire'` | [package README](../packages/vfx/README.md) | OPEN | DON'T BUILD |

### Characters, animals, crowds and machines

| ID | Solver | Import | Quick start | Status | Bar |
| --- | --- | --- | --- | --- | --- |
| LIFE-01 | Legged animal locomotion (quadrupeds, bipeds) | `import * as legged from '@margoengine/physics/legged'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| LIFE-02 | Limbless, insect and small-animal locomotion | `import * as locomotion from '@margoengine/physics/locomotion'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| LIFE-03 | Aquatic locomotion | `import * as life from '@margoengine/physics/life'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| LIFE-04 | Collective animal motion | `import * as schooling from '@margoengine/physics/schooling'`<br>`@margoengine/vfx/flocking` | [package README](../packages/physics/README.md) | REOPENED | PERFECT |
| LIFE-05 | Pedestrian and dense-crowd dynamics | `import * as pedestrians from '@margoengine/physics/pedestrians'` | [package README](../packages/physics/README.md) | REOPENED | GAP until a crowd-on-navmesh test exists |
| LIFE-06 | Mass formations and cavalry charge | `import * as formations from '@margoengine/navmesh/formations'`<br>`@margoengine/physics/rider-seat` | [package README](../packages/navmesh/README.md) | REOPENED | DON'T BUILD |
| LIFE-07 | Machine dynamics with actuators | `import * as joints from '@margoengine/physics/joints'`<br>`@margoengine/physics/projector` | [README section](../packages/physics/README.md#universal-joint-and-wheel-joint) | REOPENED | DON'T BUILD |

### Aerodynamics and flight

| ID | Solver | Import | Quick start | Status | Bar |
| --- | --- | --- | --- | --- | --- |
| AERO-01 | Aerodynamic loads on bodies | `import * as flight from '@margoengine/physics/flight'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| AERO-02 | Membrane aerodynamics (FSI) | `import * as softBodies from '@margoengine/physics/soft-bodies'` | [README section](../packages/physics/README.md#soft-bodies) | REOPENED | MEETS |
| AERO-03 | Flight dynamics (wings, rotors, bodies) | `import * as flight from '@margoengine/physics/flight'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| AERO-04 | Turbomachines in flow | `import * as turbomachinery from '@margoengine/physics/turbomachinery'` | [package README](../packages/physics/README.md) | REOPENED | Film scope |
| AERO-05 | Falling and tumbling light bodies | `import * as falling from '@margoengine/physics/falling'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |

### Ocean, ships and marine

| ID | Solver | Import | Quick start | Status | Bar |
| --- | --- | --- | --- | --- | --- |
| SEA-01 | Wave spectrum and wave-field evolution | `import * as waves from '@margoengine/physics/waves'` | [README section](../packages/physics/README.md#sea-waves-a-spectral-wave-model-margoenginephysicswaves) | REOPENED | MEETS when PA-16 closes |
| SEA-02 | Ocean surface synthesis and query | `import * as fft from '@margoengine/water/fft'` | [package README](../packages/water/README.md) | P10 CHECKLIST MET 2026-1 | PERFECT |
| SEA-03 | Nonlinear waves, rogue waves | `import * as rogue from '@margoengine/physics/rogue'` | [README section](../packages/physics/README.md#nonlinear-and-rogue-waves-margoenginephysicsrogue) | REOPENED | MEETS |
| SEA-04 | Local dispersive free surface | `import * as ripples from '@margoengine/water/ripples'` | [README section](../packages/water/README.md#interactive-ripples-margoenginewaterripples) | REOPENED | PERFECT, GAP |
| SEA-05 | Nearshore waves and surf zone | `import * as surf from '@margoengine/physics/surf'` | [README section](../packages/physics/README.md#the-surf-zone-margoenginephysicssurf) | REOPENED | MEETS |
| SEA-06 | Tsunami and impulse waves | `import * as tsunami from '@margoengine/physics/tsunami'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| SEA-07 | Tides, storm surge and currents | `import * as surge from '@margoengine/physics/surge'` | [README section](../packages/physics/README.md#tides-storm-surge-and-currents-margoenginephysicssurge) | REOPENED | MEETS |
| SEA-08 | Ship seakeeping | `import * as seakeeping from '@margoengine/physics/seakeeping'` | [README section](../packages/physics/README.md#a-hull-on-the-sea-margoenginephysicsseakeeping) | REOPENED | MEETS |
| SEA-09 | Manoeuvring, propulsion, resistance, sailing hull | `import * as ship from '@margoengine/physics/ship'` | [README section](../packages/physics/README.md#ships-under-way-margoenginephysicsship) | REOPENED | MEETS |
| SEA-10 | Damage, flooding, capsize, sinking | `import * as seakeeping from '@margoengine/physics/seakeeping'` | [README section](../packages/physics/README.md#a-hull-on-the-sea-margoenginephysicsseakeeping) | REOPENED | MEETS |
| SEA-11 | Wave impact: slamming, green water | `import * as seakeeping from '@margoengine/physics/seakeeping'` | [README section](../packages/physics/README.md#a-hull-on-the-sea-margoenginephysicsseakeeping) | REOPENED | MEETS |
| SEA-12 | Hydrodynamic loads on arbitrary bodies | `import * as buoyancy from '@margoengine/physics/buoyancy'` | [README section](../packages/physics/README.md#loads-in-the-water-margoenginephysicsloads) | P12 BUILDING, on Scott's | PERFECT |
| SEA-13 | Whitewater, foam, bubbles, spray generation | `import * as foam from '@margoengine/physics/foam'` | [README section](../packages/physics/README.md#whitecaps-foam-and-spray-margoenginephysicsfoam) | BUILDING | MEETS |
| SEA-14 | Water entry and exit | `import * as entry from '@margoengine/physics/entry'` | [README section](../packages/physics/README.md#into-the-water-and-out-of-it-entrysolver-margoenginephysicsentry) | REOPENED | MEETS |
| SEA-15 | Tracers and slicks in water | `import * as tracers from '@margoengine/physics/tracers'` | [README section](../packages/physics/README.md#tracers-and-slicks-in-water-margoenginephysicstracers) | REOPENED | MEETS |

### General fluid solvers

| ID | Solver | Import | Quick start | Status | Bar |
| --- | --- | --- | --- | --- | --- |
| FLUID-01 | SPH, divergence-free (accurate mode) | `import * as dfsph from '@margoengine/physics/dfsph'` | [package README](../packages/physics/README.md) | REOPENED | User scope |
| FLUID-02 | Position based fluids (fast mode) | `import * as pbf from '@margoengine/physics/pbf'` | [package README](../packages/physics/README.md) | REOPENED | PERFECT |
| FLUID-03 | FLIP and APIC grid-particle liquids | `import * as flip from '@margoengine/physics/flip'` | [README section](../packages/physics/README.md#water-that-splashes-and-pours-flipsolver-deckwatersolver-margoenginephysicsflip) | REOPENED | PERFECT |
| FLUID-04 | Eulerian smoke and gas | `import * as smokeFlow from '@margoengine/physics/smoke-flow'` | [README section](../packages/physics/README.md#buoyant-vapour-and-kiln-draught-margoenginephysicssmoke-flow) | REOPENED | DON'T BUILD |
| FLUID-05 | Compressible flow, shock and blast | `import * as acousticTube from '@margoengine/physics/acoustic-tube'` | [README section](../packages/physics/README.md#acoustic-tube-margoenginephysicsacoustic-tube) | REOPENED | DON'T BUILD |
| FLUID-06 | Viscoplastic fluids at small scale | `import * as viscoplastic from '@margoengine/physics/viscoplastic'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| FLUID-07 | Thin films and droplets on surfaces | `import * as thinFilm from '@margoengine/physics/thin-film'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |

### Rivers, floods and hydrology

| ID | Solver | Import | Quick start | Status | Bar |
| --- | --- | --- | --- | --- | --- |
| HYDRO-01 | Conservative shallow water | `import * as hydro from '@margoengine/physics/hydro'` | [README section](../packages/physics/README.md#rivers-floods-and-dam-breaks-margoenginephysicshydro) | REOPENED | MEETS |
| HYDRO-02 | Rainfall-runoff and infiltration | `import * as runoff from '@margoengine/physics/runoff'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| HYDRO-03 | Sediment transport and channel morphodynamics | `import * as sediment from '@margoengine/physics/sediment'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| HYDRO-04 | Landscape evolution | `import * as landscape from '@margoengine/physics/landscape'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| HYDRO-05 | Dam and levee breach | `import * as breach from '@margoengine/physics/breach'` | [README section](../packages/physics/README.md#dam-and-levee-breaches-dambreach-margoenginephysicsbreach) | REOPENED | MEETS |
| HYDRO-06 | Groundwater and springs | `import * as groundwater from '@margoengine/physics/groundwater'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| HYDRO-07 | Pipe flow, hydraulic structures and hydraulic machines | `import * as hydraulics from '@margoengine/physics/hydraulics'` | [package README](../packages/physics/README.md) | LANDED | MEETS |

### Atmosphere and weather

| ID | Solver | Import | Quick start | Status | Bar |
| --- | --- | --- | --- | --- | --- |
| ATMO-01 | Boundary-layer wind field | `import * as boundaryLayer from '@margoengine/physics/boundary-layer'`<br>`@margoengine/weather/boundary-layer` | [README section](../packages/physics/README.md#boundary-layer-wind-margoenginephysicsboundary-layer) | REOPENED | MEETS |
| ATMO-02 | Atmospheric turbulence and gusts | `import * as turbulence from '@margoengine/weather/turbulence'` | [package README](../packages/weather/README.md) | REOPENED | MEETS |
| ATMO-03 | Moist convection and cloud dynamics | `import * as clouds from '@margoengine/physics/clouds'` | [README section](../packages/physics/README.md#clouds-moist-convection-margoenginephysicsclouds) | REOPENED | MEETS |
| ATMO-04 | Precipitation microphysics | `import * as precipitation from '@margoengine/weather/precipitation'`<br>`@margoengine/physics/falling` | [package README](../packages/weather/README.md) | REOPENED | MEETS when the rain/snow example runs |
| ATMO-05 | Tropical cyclones and large vortices | `import * as vortices from '@margoengine/physics/vortices'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| ATMO-06 | Airborne particle transport | `import * as airborne from '@margoengine/physics/airborne'` | [package README](../packages/physics/README.md) | REOPENED | GAP until attractors and flow maps are proven on the GPU path |
| ATMO-07 | Lightning and atmospheric electricity | `import * as lightning from '@margoengine/physics/lightning'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| ATMO-08 | Fog and cold-air drainage | `import * as fogVolumes from '@margoengine/environment/fog-volumes'` | [package README](../packages/environment/README.md) | REOPENED | MEETS |
| ATMO-09 | Surface energy balance | `import * as surfaceEnergy from '@margoengine/weather/surface-energy'` | [package README](../packages/weather/README.md) | REOPENED | MEETS |
| ATMO-10 | Synoptic weather and moisture transport | `import * as synoptic from '@margoengine/physics/synoptic'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |

### Granular, terrain and solid earth

| ID | Solver | Import | Quick start | Status | Bar |
| --- | --- | --- | --- | --- | --- |
| EARTH-01 | MPM continuum | `import * as granularMpm from '@margoengine/physics/granular-mpm'` | [package README](../packages/physics/README.md) | REOPENED | DON'T BUILD |
| EARTH-02 | Depth-averaged granular flow | `import * as granularFlow from '@margoengine/physics/granular-flow'` | [package README](../packages/physics/README.md) | REOPENED | DON'T BUILD |
| EARTH-03 | Particle-laden gravity currents | `import * as avalanche from '@margoengine/weather/avalanche'` | [package README](../packages/weather/README.md) | CLAIMED | MEETS |
| EARTH-04 | Discrete-element rubble and boulders | `import * as rockfall from '@margoengine/physics/rockfall'` | [README section](../packages/physics/README.md#discrete-rockfall-and-rubble-margoenginephysicsrockfall) | REOPENED | DON'T BUILD |
| EARTH-05 | Terramechanics | `import * as terramechanics from '@margoengine/physics/terramechanics'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| EARTH-06 | Impact and explosion cratering | `import * as crater from '@margoengine/physics/crater'` | [README section](../packages/physics/README.md#craters-margoenginephysicscrater) | LANDED | MEETS |
| EARTH-07 | Aeolian transport | `import * as aeolian from '@margoengine/physics/aeolian'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| EARTH-08 | Seismic waves and ground shaking | `import * as seismic from '@margoengine/physics/seismic'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| EARTH-09 | Volcanic eruption column | `import * as eruption from '@margoengine/weather/eruption'` | [package README](../packages/weather/README.md) | REOPENED | DON'T BUILD |
| EARTH-10 | Lava flow | `import * as lava from '@margoengine/physics/lava'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |

### Cryosphere

| ID | Solver | Import | Quick start | Status | Bar |
| --- | --- | --- | --- | --- | --- |
| ICE-01 | Snowpack | `import * as snowpack from '@margoengine/physics/snowpack'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| ICE-02 | Glacier and ice-sheet flow | `import * as glacier from '@margoengine/physics/glacier'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| ICE-03 | Iceberg rigid-body dynamics and calving | `import * as iceberg from '@margoengine/physics/iceberg'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| ICE-04 | Pack ice and floes | `import * as packIce from '@margoengine/physics/pack-ice'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| ICE-05 | Ice thermodynamics | `import * as ice from '@margoengine/physics/ice'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |

### Explosions, fire and heat

| ID | Solver | Import | Quick start | Status | Bar |
| --- | --- | --- | --- | --- | --- |
| FIRE-01 | Wildfire spread | `import * as wildfireHistory from '@margoengine/physics/wildfire-history'`<br>`@margoengine/vfx/fire-front` | [README section](../packages/physics/README.md#recorded-wildfire-progression-margoenginephysicswildfire-history) | REOPENED | DON'T BUILD |
| FIRE-02 | Flame and fireball | `import * as flameEmission from '@margoengine/physics/flame-emission'` | [README section](../packages/physics/README.md#radiant-kiln-plume-margoenginephysicsflame-emission) | REOPENED | DON'T BUILD |
| FIRE-03 | Integral plume and thermal model | `import * as plume from '@margoengine/physics/plume'` | [README section](../packages/physics/README.md#plumes-margoenginephysicsplume) | LANDED | MEETS |
| FIRE-04 | Explosive blast loading | `import * as explosions from '@margoengine/physics/explosions'` | [README section](../packages/physics/README.md#explosions-and-wind) | REOPENED | MEETS |
| FIRE-05 | Explosive source and fragments | `import * as explosions from '@margoengine/physics/explosions'` | [README section](../packages/physics/README.md#explosions-and-wind) | REOPENED | MEETS |
| FIRE-06 | Heat conduction and phase change | `import * as thermal from '@margoengine/physics/thermal'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| FIRE-07 | Burning of structures, ships and solids | `import * as solidExposure from '@margoengine/physics/solid-exposure'` | [README section](../packages/physics/README.md#solid-thermal-exposure-margoenginephysicssolid-exposure) | REOPENED | DON'T BUILD |

### Acoustics

| ID | Solver | Import | Quick start | Status | Bar |
| --- | --- | --- | --- | --- | --- |
| SOUND-01 | Outdoor propagation | `import * as outdoorSound from '@margoengine/physics/outdoor-sound'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| SOUND-02 | Enclosed and urban acoustics | `import * as roomSound from '@margoengine/physics/room-sound'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| SOUND-03 | Underwater acoustics | `import * as underwater from '@margoengine/physics/underwater'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| SOUND-04 | Contact and modal sound | `import * as modalSound from '@margoengine/physics/modal-sound'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| SOUND-05 | Physics-driven fluid, fire, wind and machine sound | `import * as fluidSound from '@margoengine/physics/fluid-sound'` | [package README](../packages/physics/README.md) | REOPENED | Film and user scope |

### Vegetation and ecosystems

| ID | Solver | Import | Quick start | Status | Bar |
| --- | --- | --- | --- | --- | --- |
| BIO-01 | Plant mechanics under wind and water | `import * as vegetation from '@margoengine/physics/vegetation'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |
| BIO-02 | Plant growth and morphogenesis | `import * as growth from '@margoengine/biomes/growth'` | [package README](../packages/biomes/README.md) | REOPENED | MEETS |
| BIO-03 | Forest ecosystem dynamics | `import * as forest from '@margoengine/biomes/forest'` | [package README](../packages/biomes/README.md) | REOPENED | MEETS |
| BIO-04 | Material ageing | `import * as ageing from '@margoengine/physics/ageing'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |

### Orbital and celestial

| ID | Solver | Import | Quick start | Status | Bar |
| --- | --- | --- | --- | --- | --- |
| SPACE-01 | N-body and orbital dynamics | `import * as orbit from '@margoengine/physics/orbit'` | [package README](../packages/physics/README.md) | REOPENED | MEETS when an N-body example matches it |
| SPACE-02 | Celestial ephemeris and rotation | `import * as celestial from '@margoengine/physics/celestial'` | [README section](../packages/physics/README.md#celestial-ephemeris-tides-and-insolation-margoenginephysicscelestial) | REOPENED | MEETS |
| SPACE-03 | Accretion disks and motion near compact objects | `import * as accretion from '@margoengine/physics/accretion'` | [package README](../packages/physics/README.md) | REOPENED | MEETS |

The import line is the shortest form that loads the entry; replace `* as name` with the named exports you use, which the editor lists once the entry is imported.
