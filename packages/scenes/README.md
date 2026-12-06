# @margoengine/scenes

Ready places in one call. Each scene composes the engine's own packages (terrain, sky, water, scatter, procedural,
shadows, post) at their best settings, and every look value is a documented setting with a default, a range and a
unit. The root is the catalogue, plain data that loads no package; each scene is its own entry.

```ts
import {scenes, sceneInfo} from 'margoengine/scenes';
console.log(scenes.map((s) => s.name), sceneInfo('dune-coast').settings.hour.default); // ['dune-coast'] 10.6
```

## Assets by id and per-shot settings: `@margoengine/scenes/library`, `@margoengine/scenes/shot-settings`

A scene asks for a model or a sky by id; the library says where its file is. `node tools/library-index.mjs <folder>` writes `library.json` in an asset folder (`<subject>/<kind>/<id>/<id>_2k.gltf` for models, `<subject>/hdri/<id>_2k.hdr` for skies; textures sit beside their model; the folder is never in git). `fetchLibrary(root, {signal})` reads and checks it, `parseLibrary(data, root)` checks an index you already have (a repeated id, an unknown type, or a path that is absolute or climbs out of the root throws `RangeError` naming the asset), `assetUrl(library, id)` gives the file URL and `findAssets(library, {subject, kind, type})` lists. With no library a scene draws its procedural pieces and fetches nothing.

One layout for every asset a lane exports: each asset in a folder of its own, `<lane>/<id>/`, holding its parts (one or several `.margo` or glTF files that load together as one asset), an optional JSON of the lane's data (placement, build order, motion) and an `asset.json` manifest naming them: `{"format": "margo-asset", "version": 1, "id": "c14-hydro-chain", "parts": ["c14-dam-penstock.margo", "c14-powerhouse.margo", "c14-yard-line.margo"], "data": "c14.json"}`. `fetchAssetManifest(folder, {signal})` reads `<folder>/asset.json` and gives the parts' and data's URLs (a folder without one fails at once naming the URL), `parseAssetManifest(data, folder)` checks one you already have (a missing id or parts, or a path outside the folder, throws `RangeError` naming the asset), and `tools/library-index.mjs` lists each manifest folder, at any depth, as one model with `parts` and `data` in `library.json`.

```ts
import {fetchAssetManifest} from 'margoengine/scenes/library';

const fetch = async (url: string) => new Response(JSON.stringify({format: 'margo-asset', version: 1, id: 'c14-hydro-chain', parts: ['c14-dam-penstock.margo', 'c14-powerhouse.margo']}));
const asset = await fetchAssetManifest('/asset-library/alpine-railway/explainers/machines/c14-hydro-chain/', {fetch});
console.log(asset.parts); // the two .margo URLs, to load together
```

A library asset's manifest also carries `meta`, what it is, checked by `parseAssetManifest` and searched by the library: `kind` (lower case, required), `class`, `power`, `era` (a year or `[from, to]`), `region`, `owner` (railway, navy or owner), `skins`, lower-case `tags`, `source` (`{title, author, url, licence}`, the licence one of `ASSET_LICENCES`: CC0-1.0, CC-BY-4.0, CC-BY-3.0), `imperfection` (`{seed, maintenance, serviceYears?}`, the maintenance one of `MAINTENANCE_PRESETS`: the inputs of the wear pass, never its results) and `certification` (written by `node tools/asset-gate.mjs --certify`). A rail vehicle (a kind in `RAIL_KINDS`) also needs `gauge`, `coupler` and `spec`, its `margo-rail-spec` file in the folder. The Blender add-on's library export and the batch import cleanup write it; `tools/asset-gate.mjs` is the export gate they run (FORMAT.md of `@margoengine/blender`, "Library export gate").

```ts
import {parseAssetManifest, RAIL_KINDS} from 'margoengine/scenes/library';

const coach = parseAssetManifest({format: 'margo-asset', version: 1, id: 'rhb-coach', parts: ['coach.glb'], meta: {kind: 'coach', era: [1929, 1960], gauge: 'metre', coupler: 'buffers-chain', spec: 'rail-spec.json', tags: ['alpine'], imperfection: {seed: 7, maintenance: 'fair'}}}, '/asset-library/rhb-coach');
console.log(RAIL_KINDS.includes(coach.meta!.kind), coach.meta!.spec); // true '/asset-library/rhb-coach/rail-spec.json'
```

A manifest may list `variants`, named selections of the options and parameters the asset's glTF declares (its scene's `margo:variants`, applied by `@margoengine/gltf/scene` `AssetVariants`): `{"No. 12 (1931)": {"preset": "Series B (1931)", "lamps": "off"}}`. A named historical vehicle is then a row of its family's manifest, not a new build. `parseAssetManifest` checks their shape (an object of non-empty selections, each value a choice name or finite metres, `preset` a preset name); `assetVariant(manifest, name)` gives the selection to pass to `select`, and an unknown name throws `RangeError` naming those listed. Whether a choice or value is one the asset declares is checked by `AssetVariants` against the loaded asset.

```ts
import {assetVariant, parseAssetManifest} from 'margoengine/scenes/library';

// A made-up coach family: its glTF declares the roof and lamps slots, a length parameter and two presets.
const family = parseAssetManifest({format: 'margo-asset', version: 1, id: 'made-up-coach', parts: ['variant-coach.gltf'], variants: {'No. 12 (1931)': {preset: 'Series B (1931)', lamps: 'off'}, 'Short brake coach': {length: -1.2}}}, '/asset-library/made-up-coach');
console.log(assetVariant(family, 'Short brake coach')); // { length: -1.2 }
```

A fleet comes from the library by query, never a list of files: `resolveFleet(query, manifests)` takes `{ fleet: [entries] }` (or the entries alone), each `{ find: { kind, navy, class, hull, region, era, tags }, count, role, skin }` or the same fields inline, or a bare kind, and returns the ships in the query's order (`{ manifest, meta, entry, copy, role, skin }`). `navy` matches the manifest's `owner`, an `era` year or `[from, to]` must overlap the ship's, and every tag must be the ship's. `count` ships of an entry take the matching assets in turn. The first ship is the guide unless one entry has the `guide` role; `screen` ships form the screen of a `@margoengine/physics/ship` `Fleet`. An entry that matches nothing, or matches an asset whose kind is not in `SHIP_KINDS`, a skin a match lacks or an unknown key throws `RangeError` naming the entry.

```js
import { parseAssetManifest, resolveFleet } from '@margoengine/scenes/library';

// Each ship's manifest names her margo-ship-spec, as a ship's must.
const ship = (id, meta) => parseAssetManifest({ format: 'margo-asset', version: 1, id, parts: [id + '.glb'], meta: { spec: 'ship-spec.json', ...meta } }, 'ships/' + id + '/');
const library = [
  ship('north-carolina', { kind: 'battleship', owner: 'US', era: [1941, 1947] }),
  ship('yorktown', { kind: 'carrier', owner: 'US', era: [1937, 1942] }),
  ship('fletcher', { kind: 'destroyer', owner: 'US', era: [1942, 1971] }),
];
const fleet = resolveFleet({ fleet: [{ find: { kind: 'battleship', navy: 'US', era: [1939, 1945] } }, 'carrier', { kind: 'destroyer', count: 4, role: 'screen' }] }, library);
console.log(fleet.map((s) => s.manifest.id + ' ' + s.role).join(', '));
// north-carolina guide, yorktown main, fletcher screen, fletcher screen, fletcher screen, fletcher screen
```

`loadLibraryAsset(folder, load, {signal})` loads such an asset whole: every part through `load(url, {signal})` (the format's own loader, which the caller picks: `loadMargo` for a `.margo`, `loadGLTF` for a glTF), all together, and the data JSON; it gives `{id, meta, models, data, exceptions}`. It takes a manifest `parseAssetManifest` already read in place of the folder. Every loaded part is held to the library asset rule (`@margoengine/gltf/asset` `assetRuleFindings`, FORMAT.md of `@margoengine/blender`, "Library assets") on its `model.asset.doc`: a finding fails the load (`RangeError`, code `asset-rule`) unless the manifest declares it in `exceptions` (`[{ code, node or what, gap }]`, each naming the gap row that tracks its fix, and each matching a finding), and a part with no document fails closed (`asset-rule-unchecked`). `node tools/library-index.mjs`'s `unresolvedAssetFolders(root, folders)` names each referenced folder a loader cannot load (no manifest, a refused one, a part or data file missing), for a check before a render.

A library ship loads ready to ride with `loadShip(folder or manifest, load, {signal, fetch, materials, read})`: her asset through `loadLibraryAsset` (held to the asset rule), her `margo-ship-spec` (the manifest's `meta.spec`, read by `@margoengine/physics/ship-ride` `readShipSpec`, which fails closed naming the value), her hull read from the parts she draws (the data objects her damage intent hides are left out) and held to the spec by `spec.rideOptions`, and her compartments, openings and hatch covers from `@margoengine/gltf/scene` `AssetDamage.ship(materials)` (`materials` default `STRUCTURAL_MATERIALS`). It gives `{id, meta, models, spec, damage, ship}`; `ship` is her ShipRide options but a `position`. A manifest whose kind is not a ship, or a ship with no spec, is refused. Ship metadata may give her `hull` number (searchable in a fleet query), and a ship kind needs her `spec`, as a rail vehicle does.

`loadFleet(query, manifests, load, {physics, sea, position, course, speed, formation, spacing, radius, orders, start})` resolves the query, loads each asset once however many ships it serves, starts the ships on the stations of `formation` (default `column`; `@margoengine/physics/ship` `formationStations`, the layout `Fleet` keeps) on `course` (rad, from +X toward +Z) at `speed` (default the slowest ship's service speed), and rides them under `orders` (the `Fleet` orders, at film times). It gives `{ships, ride, fleet, advance(t)}`; `advance` steps the ride at 60 Hz, the fleet giving its orders before each step. Each ship's top speed is her spec's, and her own rudder, propeller and hull decide how she answers.

```ts
import { Engine } from 'margoengine/core';
import { loadGLTF } from 'margoengine/gltf/pbr';
import { Physics } from 'margoengine/physics';
import { SpectralSea } from 'margoengine/physics/sea';
import { fetchAssetManifest, loadFleet, loadShip } from 'margoengine/scenes/library';

const engine = await Engine.create(document.querySelector<HTMLCanvasElement>('canvas')!);
const load = (url: string, o: { signal?: AbortSignal }) => loadGLTF(engine, url, o);
// A made-up destroyer: her model, her margo-ship-spec and her damage intent, in one folder.
const folder = '/asset-library/ships/made-up-destroyer/';
const kestrel = await loadShip(folder, load);
console.log(kestrel.meta.hull, kestrel.spec.length, kestrel.ship.compartments.map((c) => c.name)); // MU-1 100 ['fore', 'aft']
await Physics.load();
const sea = new SpectralSea({ waves: { frequencies: Float64Array.of(0.05), directions: Float64Array.of(0), energy: Float64Array.of(0), depth: Infinity, density: 1025 } });
// Three of her by query, in column on course 0, turning together 30 degrees to starboard at 2 s.
const fleet = await loadFleet({ fleet: [{ kind: 'destroyer', hull: 'MU-1', count: 3 }] }, [await fetchAssetManifest(folder)], load, {
  physics: new Physics(null, { fixedTimestep: 1 / 60 }),
  sea,
  position: [0, 0],
  course: 0,
  orders: [{ at: 2, turn: 'together', by: Math.PI / 6 }],
});
fleet.advance(4);
console.log(fleet.fleet.stations().map((s) => s.heading.toFixed(2))); // ['0.52', '0.53', '0.53']: each ordered round (a follower less her drift angle)
engine.start();
```

`checkShotSettings(block, tables, seconds)` and `shotSettingsAt(block, tables, seconds)` give each shot its own settings. A block is `{target: {row: value | {keys: [{time, value, ease}]}}}`; `tables` maps each target to a package settings table (`WEATHER_SETTINGS`, `SKY_SETTINGS`, `TONEMAP_SETTINGS`, ...), so the packages stay the only source of rows. A plain value holds for the whole shot; keys move a number through each key's ease (`linear`, `in`, `out`, `inOut`), a colour per channel in linear RGB, a gradient stop by stop when both keys have the same stops; a choice, a null and a gradient with other stops step at each key; before the first key and after the last the nearest holds. Only `live` rows can be keyed; a held row that is not live (`shotHeldRebuilds`) is written once before the warm-up. The check names the target and row for an unknown name, a value out of range (the package's own rule), a null on a row that is not nullable, a keyed row that is not live, or key times that do not rise or leave `[0, seconds]`. `SceneInfo` gains optional `looks`, `shots` (each with `settings`) and `targets` (target name to package entry).

```ts
import {checkShotSettings, shotSettingsAt} from 'margoengine/scenes/shot-settings';
import {WEATHER_SETTINGS} from 'margoengine/weather/settings';
import {TONEMAP_SETTINGS} from 'margoengine/tonemap/settings';

const tables = {weather: WEATHER_SETTINGS, tonemap: TONEMAP_SETTINGS};
const shot = {tonemap: {'tonemap.exposure': {keys: [{time: 0, value: -1}, {time: 8, value: 0.5, ease: 'out'}]}}};
checkShotSettings(shot, tables, 8);
console.log(shotSettingsAt(shot, tables, 4).tonemap['tonemap.exposure']);
```

## Places re-dressed by data: `@margoengine/scenes/place`

`dressPlace(place, {era, season, weather, time, location})` turns a reusable place (open sea, coast or harbour) into one frozen state that the sky, the water, the weather machine, the ground and every vehicle read, so two ships in one scene cannot disagree about the wind or the sea. `weather` is a Beaufort force 0 to 12 (the WMO wind bands and sea descriptions), a weather preset, or both; `time` is `'dawn'`, `'noon'`, `'dusk'`, `'midnight'`, a local solar `{hour, dayOfYear?, year?}` or a `{date}`; the sun and moon are `@margoengine/sky/astro` at the era's own year; the sea is `@margoengine/water/sea-state` over the place's fetch, with its WMO sea state code; the lamps follow the era (`eraLighting`). `applyGround(dressed, {seasons, wetGround})` drives a `BiomeSeasons` (`set({dayOfYear, weather: {snowfall, rain}})`, the snow share from Dai 2008) and a `WetGround` (`setLook`) from the same state. The tables are pinned to their sources, listed in the header of `place.ts` (Met Office Beaufort table, the WMO sea state code, Dai 2008, Meeus, JONSWAP, Pierson and Moskowitz); the era lamps say which of their years and colour temperatures are cited and which are typical. An unknown era, season, time, force or preset, a number out of range, or a dusk the latitude does not have throws a `RangeError` that names the choices.

```ts
import {dressPlace} from 'margoengine/scenes/place';
import {WeatherMachine} from 'margoengine/weather';

const harbour = {id: 'made-up-quay', kind: 'harbour' as const, location: {latitude: 47.3, longitude: -4.5}, fetch: 200000, depth: 9, eras: {1910: {year: 1910, built: ['quay', 'gaslamps']}}};
const dressed = dressPlace(harbour, {era: '1910', season: 'autumn', weather: 8, time: 'dusk'});
const weather = new WeatherMachine(dressed.weather); // the same wind as dressed.sea and every vehicle
console.log(dressed.beaufort.name, dressed.seaStateCode!.name, dressed.dayPart, dressed.era.lighting.kind, weather.state.wind === dressed.wind.speed); // gale rough twilight incandescent true
```

## Places in a library and routes through them: `@margoengine/scenes/place-route`

A place is stored like a library asset: an `asset.json` manifest whose `meta.kind` is the place kind (`harbour`, `coast`, `open-sea`) with `region`, `era` and `tags`, and whose `data` is the place's `margo-place` file (`parsePlaceData`: location, fetch, depth and what each era built). `PlaceLibrary.from(pairs)` or `PlaceLibrary.load(folders)` holds them and `find({kind, region, era, tags})` searches. `placeRun(schedule, library, legs, {dress})` divides a `Schedule`'s route (`@margoengine/physics/schedule`) into places by metres or by the schedule's marks; `run.at(time)` gives the vehicle's one state and the place dressed around it. The weather is one input for the whole run, so the wind is the same value in every place and across every boundary; the fetch and depth blend over `blend` metres (default 200) with a smoothstep, so the sea changes smoothly from a harbour to open water; the sun and moon follow the run's clock. A schedule file can name its own places (optional `place`, or `places: [{place, from?, era?}]` with `from` in metres or `{mark, plus?}`; `schedule.places` holds them resolved, the motion and bake key unchanged), and then `placeRun(schedule, library, undefined, {dress})` reads them; a `legs` argument overrides the file. Unknown places, marks and eras, legs out of order, and a first leg that does not start at 0 are refused.

**Certification.** A place is certified the way a vehicle is: `PlaceLibrary.add`, `from` and `load` and `placeRun` refuse a place without a current record (`place.certification`, `{result: 'pass', engine, date, checks, fingerprint}`). `certifyPlace(place, evidence)` runs the checks and returns the place with its record only when every one passes: `contacts` (the contact audit at every level-of-detail state, `place.lods` of them, of every era that builds something, each with at least one contact checked and none missed; `evidence.contacts`), `corridor` (the terrain corridor band under every rail route the place holds meets the formation, top of rail less 0.5 m ballast, within `tolerance` 0.25 m at the centreline and half way to the band's edge, from `evidence.drawnHeight`; a sea route's water holds the draught plus the under-keel share across the lane, from `evidence.waterDepth`) and `headless` (the place dressed in every era, two seasons, three weathers and the four named times, every number finite, no GPU). A check that cannot run (no evidence, nothing checked) is NOT RUN and certifies nothing. The fingerprint covers the whole place, so an edit after certifying is refused; it detects edits, not forgery. `node tools/place-certify.mjs <folder> [--certify] [--ground module.mjs]` runs it on a place folder (contact audit over its glTF parts; the ground module exports `drawnHeight` and `waterDepth`) and exits 1 on a failure and 2 on NOT RUN. The tool applies one audit of the folder's parts to every era and level, since the audit covers all levels of those parts.

**Routes.** A place file may hold `routes`: rail lines `{id, kind: 'rail', centreline: [[x, y, z], ...], halfWidth?}` (top of rail, on land kinds) and sea lanes `{id, kind: 'sea', waypoints: [[x, z], ...], width, draught, underKeel?}` (on water kinds). `find({route: {kind?, id?}})` finds the places holding one and `library.routes(query?)` lists `{place, id, kind, length}`.

```ts
import {certifyPlace, parsePlaceData, placeFile, PlaceLibrary, placeRun} from 'margoengine/scenes/place-route';
import {readSchedule, seaLane} from 'margoengine/physics/schedule';

// The record `tools/place-certify.mjs --certify` writes; here from stand-in audit results (4 contacts, none missing).
const certified = (data: object) => {
  const report = certifyPlace(parsePlaceData({format: 'margo-place', version: 1, ...data}), {engine: 'example0', contacts: [{era: '1910', lod: 0, checked: 4, missed: 0}]});
  return placeFile(report.place!);
};
const place = (id: string, kind: string, extra: object) => certified({id, kind, location: {latitude: 47.3, longitude: -4.5}, eras: {1910: {year: 1910, built: [id]}}, ...extra});
const manifest = (id: string, kind: string, tags: string[]) => ({format: 'margo-asset', version: 1, id, parts: [`${id}.margo`], data: 'place.json', meta: {kind, region: 'Brittany', era: [1850, 1950], tags}});
const library = PlaceLibrary.from([
  {manifest: manifest('quay', 'harbour', ['stone']), place: place('quay', 'harbour', {fetch: 3000, depth: 8})},
  {manifest: manifest('offing', 'open-sea', ['deep']), place: place('offing', 'open-sea', {depth: 3000})},
]);
const schedule = readSchedule(
  {format: 'margo-schedule', version: 1, reference: 'midship', marks: {breakwater: {at: 1500}}, entries: [{start: {time: 0, at: 0, speed: 0}}, {depart: {speed: 6, at: 2}}]},
  seaLane({waypoints: [[0, 0], [6000, 0]]}),
);
const run = placeRun(schedule, library, [{place: 'quay', from: 0}, {place: 'offing', from: {mark: 'breakwater'}}], {dress: {era: '1910', season: 'autumn', weather: 8, time: 'dusk'}});
const harbour = run.at(30), sea = run.at(800);
console.log(library.find({kind: 'harbour'}).length, harbour.place, sea.place, harbour.dressed.wind.speed === sea.dressed.wind.speed, sea.dressed.sea!.significantHeight > harbour.dressed.sea!.significantHeight); // 1 quay offing true true
```

### Rail places

`station`, `rail-line` and `town` are places on land, dressed by the same `dressPlace` (era, season, weather, time, location) and read through the same `PlaceLibrary` and `placeRun`; their `sea` is `null`. A place file gives `surface` (a row of `ROUGHNESS`, the WMO terrain table, or a roughness length in metres; default by kind: rail-line open flat 0.03, station parkland 0.5, town suburb 1) and `trackHeight` (metres above the ground around it: positive on an embankment or viaduct, negative in a cutting). `dressed.land.wind` is the wind where the train runs, from the logarithmic wind profile at `windHeight` (default 4 m) above the track: slower among houses, faster on a viaduct, a little sheltered in a cutting. The Beaufort wind, the weather, the wet ground and the snow are still one value in every place, so `applyGround` drives the biomes and the wet ground the same way. The model is first order: the speed-up over an embankment's slope and the lee of a cutting are not modelled (no readable source gave a number; see the header of `place.ts`), and a cutting is floored at a 1 m height. A schedule on `railRoute(track)` names its places in the file (`places`), and `placeRun(schedule, library, undefined, {dress})` reads them; the track height and the roughness blend across each boundary.

```ts
import {certifyPlace, parsePlaceData, placeFile, PlaceLibrary, placeRun} from 'margoengine/scenes/place-route';
import {railTrack} from 'margoengine/physics/rail';
import {railRoute, readSchedule} from 'margoengine/physics/schedule';

const track = railTrack(Array.from({length: 501}, (_, i) => ({centre: [10 * i, 0, 40 * Math.sin(i / 30)] as [number, number, number], chainage: 100 + 10 * i})));
const eras = {1903: {year: 1903, built: ['gaslamps']}};
const at = {latitude: 51.5, longitude: -0.1};
const entry = (id: string, kind: string, extra = {}) => ({
  manifest: {format: 'margo-asset', version: 1, id, parts: [`${id}.margo`], data: 'place.json', meta: {kind}},
  place: placeFile(certifyPlace(parsePlaceData({format: 'margo-place', version: 1, id, kind, location: at, eras, ...extra}), {engine: 'example0', contacts: [{era: '1903', lod: 0, checked: 4, missed: 0}]}).place!),
});
const library = PlaceLibrary.from([entry('terminus', 'station'), entry('cutting', 'rail-line', {trackHeight: -9}), entry('viaduct', 'rail-line', {trackHeight: 22}), entry('town', 'town')]);
const schedule = readSchedule(
  {format: 'margo-schedule', version: 1, reference: 'front buffer', marks: {cut: {at: 1800}, viaduct: {at: 3200}},
   places: [{place: 'terminus'}, {place: 'cutting', from: {mark: 'cut'}}, {place: 'viaduct', from: {mark: 'viaduct'}}, {place: 'town', from: 4400}],
   entries: [{start: {time: 0, at: 0, speed: 0}}, {depart: {speed: 20, at: 2}}]},
  railRoute(track),
);
const run = placeRun(schedule, library, undefined, {dress: {era: '1903', season: 'winter', weather: 7, time: {hour: 8, dayOfYear: 20}}});
const onViaduct = run.at(200), inTown = run.at(245);
console.log(onViaduct.place, inTown.place, onViaduct.dressed.wind.speed === inTown.dressed.wind.speed, onViaduct.dressed.land!.wind.speed > inTown.dressed.land!.wind.speed); // viaduct town true true
```

```ts
import {certifyPlace, parsePlaceData, PlaceLibrary} from 'margoengine/scenes/place-route';

// A station with a 200 m rail line (top of rail 12 m, so the formation is 11.5 m) and a harbour with a 7 m draught lane.
const station = parsePlaceData({format: 'margo-place', version: 1, id: 'depot', kind: 'station', location: {latitude: 51.5, longitude: -0.1},
  eras: {1903: {year: 1903, built: []}}, routes: [{id: 'main', kind: 'rail', centreline: [[0, 12, 0], [200, 12, 0]]}]});
const harbour = parsePlaceData({format: 'margo-place', version: 1, id: 'quay', kind: 'harbour', location: {latitude: 47.3, longitude: -4.5}, fetch: 3000, depth: 9,
  eras: {1910: {year: 1910, built: []}}, routes: [{id: 'channel', kind: 'sea', waypoints: [[0, 0], [400, 0]], width: 60, draught: 7}]});
const ok = certifyPlace(station, {engine: 'example0', drawnHeight: () => 11.5});
const shoal = certifyPlace(harbour, {engine: 'example0', waterDepth: (x) => (x > 200 ? 6 : 20)}); // 6 m of water, 7.7 m needed
console.log(ok.result, shoal.result, shoal.checks[1].details[0]);
// pass fail route channel at 250 m of leg 0, left edge: depth 6.0 m, needs 7.7 m
const library = PlaceLibrary.from([{manifest: {format: 'margo-asset', version: 1, id: 'depot', parts: ['d.margo'], data: 'place.json', meta: {kind: 'station'}}, place: {format: 'margo-place', version: 1, ...ok.place!}}]);
console.log(library.find({route: {kind: 'rail'}}).length, library.routes().map((r) => `${r.id} ${r.length}`).join()); // 1 main 200
```

## Dune coast: `@margoengine/scenes/dune-coast`

A winter barrier-island coast. The defaults are Kill Devil Hills, North Carolina, on 17 December 1903 at 10:35, the
morning of the first powered flight: a bare sand flat around the launch rail, low hummocks with sparse winter grass
around it, the big dune 430 m to the south (30 m, windward side toward the camp), two smaller dunes, the camp's two
board sheds, the 60 ft launch rail, the foredune and the winter Atlantic surf 900 m to the east, under a grey sky
with a north wind. x is east, z south, y up, metres, sea level at y = 0; the rail's south end is at the origin.

```ts
import {Engine} from 'margoengine';
import {attach} from 'margoengine/scenes/dune-coast';
const canvas = document.querySelector('canvas')!;
const engine = await Engine.create(canvas, {camera: {near: 0.3, far: 30000}});
const scene = attach(engine, {weather: 'overcast', wind: 11, blownSand: 0.5});
await scene.ready; // the blown sand loads on demand; await before the first frame you keep
scene.view('first-flight');
console.log(scene.height(0, 0).toFixed(1), Object.keys(scene.anchors).length); // ground at the rail, anchors
```

`attach(engine, settings)` builds the ground (one mesh, from `@margoengine/terrain/dunes`: hummocks, `duneHill` dunes,
the foredune and a beach of 1 in 28 above the water and 1 in 50 below), sand colours with a wet band that follows the
surf (`TerrainColors` wetness), the sky, fog, bloom and tone curve of the weather's `PresetScene` with the sun put
where it was for the date and hour (`sunPath`), shadows, the sea (`Water` coupled to the beach), the dune grass
(`GrassScatter` from `@margoengine/scatter/grass`: clumps of 30 arching blades, 0.4 to 1 m, straw with olive bases,
swaying in the wind, on a grid that follows the camera out to 230 m) and the camp (`generatePlankShed`, `generateLaunchRail` from `@margoengine/procedural/sheds`). The handle
gives `height(x, z)`, named `anchors` and `views` (`view(name, fov)` moves the engine camera there),
`advanceTime(seconds)` for film frames (sky, sea and grass sway), the `parts` (the PresetScene, the water, the
shadows, the grass, the occlusion pass) and `dispose()`. A gltf/pbr model placed in the scene joins the shadows with
`scene.parts.shadows.add(model.root, {})` and the occlusion with `scene.parts.occlusion?.add(model)`. `ground(settings)` gives the same height function with no engine, for placing
subjects and cameras, and `grassCover(settings)` where the grass grows, 0 (bare sand) to 1 (a full clump):

```ts
import {ground} from 'margoengine/scenes/dune-coast';
const height = ground();
console.log(height(0, 0).toFixed(1), height(-40, 430).toFixed(1), height(900, 0).toFixed(1)); // rail, big dune crest, waterline
```

```ts
import {grassCover} from 'margoengine/scenes/dune-coast';
const cover = grassCover({grass: 0.5});
console.log(cover(-40, 0).toFixed(2), cover(-40, 430), cover(900, 0)); // the flat, the bare dune crest, the wet beach
```

The camp yard is bare, trodden sand: no grass grows inside the hangar and the shed or within a metre of them
(x -98 to -60.5, z 26 to 34), also when `camp: false` leaves the buildings to a film's own models at the same place.

The grass follows the ecology of American beachgrass (Ammophila breviligulata): it grows where blown sand buries it
and spreads in clumps, and the sand it traps builds the hummocks, so hummock tops carry the most and the hollows the
least (Hesp 2002, "Foredunes and blowouts: initiation, geomorphology and dynamics", Geomorphology 48; Maun 2009, *The
Biology of Coastal Sand Dunes*). None grows on the beach and wet band below 1.2 m or on the dunes above about 9 m,
which were bare moving sand in 1903 (LC-W86-120, LC-W85-110). Clumps stand in patches 3 to 10 m across, in groups,
with a lone clump between them; `grass` sets the share of ground in patches.

The page `examples/dune-coast/index.html` shows the scene and is ready for the shot tool (tools/shot): it takes
`view`, `fov` and any setting as URL options, sets `#viewport[data-ready="true"]` 30 frames after `scene.ready` and exposes
`window.duneCoast = {engine, scene}` (shot `page.engine`: `duneCoast.engine`).

| Setting | Default | Range or values | Meaning |
| --- | --- | --- | --- |
| `date` | `'1903-12-17'` | `YYYY-MM-DD` | the day, for the sun's place |
| `hour` | 10.6 | 0 to 24 h | local solar time (10:35 eastern time at 75.67 W) |
| `latitude` | 36.02 | -90 to 90 deg | degrees north |
| `weather` | `'overcast'` | `'overcast'`, `'clear'` | the photographs' grey sky and soft light, or sun and broken cloud |
| `visibility` | 6000 | 500 to 50,000 m | haze distance |
| `wind` | 11 | 0 to 25 m/s | wind speed: grass sway, whitecaps, chop and the wind sea |
| `windFrom` | 0 | 0 to 360 deg | compass direction the wind blows from; dunes face away from it |
| `sand` | [0.52, 0.46, 0.35] | linear RGB | dry sand albedo |
| `grass` | 0.5 | 0 to 1 | share of the ground in grass patches, most on the hummocks (0 removes it) |
| `grassColor` | [0.36, 0.31, 0.16] | linear RGB 0 to 1 | dune grass albedo (winter straw with olive bases) |
| `grassHeight` | 0.8 | 0.2 to 2 m | tallest grass leaf |
| `grassBlades` | 30 | whole number 4 to 64 | leaves to a clump |
| `grassVariety` | 0.035 | 0 to 0.2 | hue spread between clumps: straw and olive clumps side by side |
| `grassTranslucency` | 0 | 0 to 1 | sunlight seen through the leaves (`GrassScatter` `blades.translucency`), so a field against a low sun reads as thin leaves |
| `grassWidth` | 0.016 | 0.004 to 0.05 m | leaf width at the root |
| `hill` | 30 | 0 to 40 m | crest of the big dune above the flat |
| `crest` | 0 | 0 to 1 | sharpness of the big dune's brink: 0 rounds it over a third of its height (a settled crest), 1 over a twentieth (a crest the wind is building) |
| `sandBands` | 0 | 0 to 1 | broad scour bands along the wind on the sand (`TerrainColors` `sandSurface.broad`), seen at any distance |
| `surf` | 1.2 | 0 to 3 m | swell height at the beach (0 removes the sea) |
| `camp` | true | | the sheds and the rail |
| `boards` | [0.258, 0.205, 0.147] | linear RGB 0 to 1 | albedo of the sheds' wall boards and the rail (the `weatheredWood` preset) |
| `roof` | [0.258, 0.205, 0.147] | linear RGB 0 to 1 | albedo of the sheds' roof boards |
| `shedOverhang` | 0.2 | 0 to 1 m | roof overhang past the shed walls |
| `shedWeathering` | 0.5 | 0 to 1 | board tilts, uneven ends and gaps |
| `shedWindows` | false | | two windows in the hangar's back wall and one in each shed's end wall |
| `occlusion` | 1.5 | 0 to 10 m | reach of the ambient occlusion (`GTAO` of `@margoengine/post`, first in the post stack; 0 for none): the eaves, battens, rail and grass feet shut out the grey sky's light |
| `heights` | built landform | `{samples, width, depth, cellSize, origin, sea}` | real heights, such as a USGS 3DEP 1 m bare-earth grid (heights at or below `sea` are lowered under the water) |
| `footprints` | 1 | 0 to 1 | footprints trodden between the sheds, to the launch rail and along it, 4.5 cm deep at 1 (`TerrainDeformation` of `@margoengine/terrain/deform` on the ground mesh; they show within 45 m of the camera and need `camp`; `scene.parts.footprints?.walk(points)` lays more) |
| `scour` | 1 | 0 to 1 | sand the wind has shaped (`windScour` of `@margoengine/terrain/scour`): with `camp`, a moat along the sheds' windward walls and flanks, a deposit horseshoe in front and two tails; with `grass`, shadow dunes behind grass clumps round the camp and the rail; none at 6.6 m/s or less. `scene.height` includes it, and the ground mesh is split finer there |
| `blownSand` | 0 | 0 to 1 | sand blowing off the crests and over the dry sand (`BlownSand` from `@margoengine/vfx/blown-sand`), wherever the wind with its gusts is over 6.6 m/s; none on the wet beach or in the grass |
| `quality` | `'film'` | `'film'`, `'preview'` | ground cells, sea segments, shadow map and grass count |
| `seed` | 1903 | | seed of the hummocks and small dunes |

Presets (`info.presets`): `first-flight` (the defaults), `clear-morning`, `calm-summer`. Anchors: `rail`, `camp`,
`flightLine`, `bigHill`, `beach`. Views: the six Library of Congress photographs' camera places (`first-flight`,
`camp-buildings`, `killdevil-from-flat`, `flyer-on-rail`, `killdevil-back`, `landing-rail-view`), `surf` and `crest` (the big dune's crest seen side on, the wind blowing across the view).

Sources for the layout: Library of Congress, Wright Brothers negatives LC-W861-35, LC-W86-15, LC-W86-21, LC-W86-38,
LC-W86-120 and LC-W85-110 (public domain, https://www.loc.gov/pictures/collection/wri/); USGS 3D Elevation Program
1 m bare-earth heights (public domain, https://www.usgs.gov/3d-elevation-program) for the distances from the camp flat
to the hill and the shore; McFarland (ed.) 1953, *The Papers of Wilbur and Orville Wright*, for the hangar and the
rail. The ground, the sky and the sea come from their packages' own sources (terrain/dunes, sky/sun, water).

## Fauld tunnels: `@margoengine/scenes/fauld-tunnels`

The RAF Fauld underground bomb store in Staffordshire (the explosion of 27 November 1944): the arched gypsum bays with
their racks of 1,000 lb and 500 lb bombs, the narrow-gauge rails and trolleys, the brick blast walls, the work bay, the
timbered Old Mine roadways beyond, and the portal yard in the hillside. Plan metres (+x into the hill, +y north, z up)
map to Margo as (x, z, -y). Every model is a library glTF with full PBR maps (`<library>/fauld-1944/tunnels/<id>`,
converted from the film's kit in Blender), drawn once each and repeated by GPU instancing.

```ts
import {dressState, FAULD_STATE_EV, FAULD_TUNNEL_STATES} from 'margoengine/scenes/fauld-tunnels';
const working = dressState('working');
console.log(FAULD_TUNNEL_STATES.length, working.lamps.length, FAULD_STATE_EV.working); // 10 55 2
```

`attach(engine, settings)` (async) loads the state's models and draws them with clustered lights: each bulkhead bulb
a 2700 K lamp of the lighting plan's catalogue (40 W 400 lm, 60 W 690 lm, 100 W 1,250 lm, light output 0.65, lower
hemisphere only) in candela, hand lamps as 40 lm cones standing on the floor in their `tn_handlamp` fitting (the film has
no people, so no lamp hangs in the air at chest height; `HANDLAMP_ASSET`, `HANDLAMP_STAND`), the nearest and brightest lamps shadowed (`LocalShadows` with
`shadowBudget`, 16 in `film`, 8 in `preview`), one `LightBounce`, a glowing bulb at each fitting (`flameEmission`),
lamp-lit `VolumetricFog` (gypsum dust, or smoke after the blast and in the fire), `Fire` and `Smoke` of the state
(each smoke column added to the fog, so the lit air lies in front of it: `packages/scenes/test/fauld-smoke-fog.mjs`),
and a `PostStack` of `GTAO`, `DOF`, `Bloom`, an AgX `Tonemap` white-balanced to 3200 K at the state's one metered
exposure (`FAULD_STATE_EV`, EV100) and `SMAA`. The yard states use the overcast `PresetScene` sky. `frame(position,
target, focal, stop)` sets the camera, its field of view on a 36 mm gate and the focus; `advanceTime(seconds)` runs
the fires; `counts`, `parts` and `dispose()` as the other places. Every fire stands on clear floor: `dressState`
returns the state's `solids` (the plan boxes of the stacks, bomb rows, trolleys, walls and other solid pieces, from the
measured `FAULD_SOLIDS` bounds), and `clearFire` moves a fire that would stand in one the least way out of it:

```ts
import {clearFire, dressState} from 'margoengine/scenes/fauld-tunnels';
const {solids} = dressState('fire');
console.log(clearFire(61, -9, 0, 0.6, solids)); // [61, -8.4]: beside the casing stack, not inside it
```

The page `examples/fauld` draws one row of the
film's shot list (`tools/shot/shots/fauld-frNNN.json`) and `examples/fauld/stills.mjs` renders their stills.

| Setting | Default | Range or values |
| --- | --- | --- |
| `state` | `working` | `working`, `blast`, `fire`, `after`, `flooded`, `sealed`, `yard_day`, `yard_night`, `yard_fire`, `yard_sealed` |
| `time` | 0 | 0 to 600 s of fire and smoke |
| `quality` | `film` | `film` (16 shadowed lamps, 1,024 maps), `preview` (8, 512) |
| `library` | `/asset-library/` | the URL root of the asset library |

Sources: the film's reference bible and lighting plan (fauld-reference-bible.md and fauld-tunnel-lighting-plan.md);
the store's records at Kew (AIR 17/8, 17/10, 17/12, plan MFQ 1/1003); McCamley, *Disasters Underground* (2004);
Waltham 2001, *Mercian Geologist* 15(2), 123 to 125, for the white gypsum about 35 m down; the Osram-GEC 60 W 240 V
coiled-coil lamp, 690 lm at 2700 K (lamptech.co.uk); Lagarde and de Rousiers 2014, *Moving Frostbite to PBR*, s5.1,
for EV100 metering. Fauld's own lamp wattage and spacing are not on record online, so the rig follows period practice.

## Timber valley: `@margoengine/scenes/timber-valley`

A northern Rockies mountain valley in the 1910 fires (the Big Burn of 20 and 21 August 1910, Idaho and Montana). The
defaults are the blowup afternoon of 20 August 1910 round Wallace, Idaho: a level floor 870 m up with the creek and the
rail grade on it, walls of about 30 degrees cut into side gulches (`rockiesValleyWorld` of `@margoengine/biomes`, a
4 km world), western white pine, larch, red cedar, Douglas-fir and grand fir on them, a mining and railway town laid out
as lots in two places along the line, and a fire that has run for 30 minutes under a 20 m/s south-west gale, with smoke
columns, flames on the hottest stretches of the front and embers. x is east, z south, y up, metres; the valley drains
west out of the world's west edge.

```ts
import {layout, world} from 'margoengine/scenes/timber-valley';
const w = await world({seed: 1910});
const plan = layout(w, {houses: 48});
console.log(plan.structures.length > 0, plan.rail.length > 100); // true true: town lots, and the rail line up the valley
w.dispose();
```

`attach(engine, settings)` (async) builds the world and draws it with `BiomeView` (terrain, the forest by species with
LOD rings, the creek's water, rocks and ground cover; nothing is placed on the rail, the creek or the lots), the sky,
bloom and tone curve of a `PresetScene` with the sun where it was for the date and hour, `VolumetricClouds`, shadows, a
`GTAO` occlusion pass, one `WeatherMachine` and a `WeatherDrive` that writes the wind, cloud and smoke haze into every
part and dries the fire's dead fuel from the weather's humidity and temperature, the fuel map of the forest
(`fuelMap`, Anderson's models 8 and 10 under timber, 1, 2 and 5 in the openings, none on the rail, the creek and the
streets) and a `FireFront` on it with the town lots as structures. The look family (`look`, default `animatedFeature`)
is written through each package's settings (the sky and clouds, the ground materials, the creek's water and the fire).
The cumulus stand 2.5 to 4 km over the valley floor, and the terrain's fine rings follow the camera, so a view
anywhere along the valley keeps the creek's channel. The handle gives `height`, `anchors`, `views` and `view(name, fov)`,
`shots` (eight, from the catalogue) and `tracks` (a camera track per shot for `shotFilesFromScene` of `tools/shot`),
`targets`, `layout`, `applyLook(name)`, `applySettings({weather, sky, fire})` for per-shot rows, `advanceTime(seconds)`
(fire and sky), `settle()` (the forest tiles around the camera), the `parts` and `dispose()`.

At `film` quality the scene attaches `TAA` from `@margoengine/taa` (`parts.taa`, its defaults: history weight 0.9 and
the silhouette history of KB-TAA-EDGE1) on the post stack's depth, and gives it every swaying scatter of the forest
(`BiomeObjects.swaying`) as a `ScatterVelocity` pass from `@margoengine/scatter/velocity`, so swaying needles and grass
keep their history. The flames, smoke, rain and the creek mark their own pixels reactive, so they show each frame as
drawn, and the clouds' march moves its start each frame (`temporal: 'auto'`). History needs about 53 frames to settle
(`ln 255 / ln(1 / 0.9)`): a film render draws that many from the shot's first instant before frame 0.
After TAA's resolve, `MotionBlur` from `@margoengine/post/motion-blur` (`parts.motionBlur`, the reconstruction filter of
McGuire et al. 2012) blurs the frame along TAA's velocity with a 180 degree shutter (`options.shutter` 0.5). A shot drawn
in sub-frames sets that shutter per sub-frame through the shot tool's `page.shutter` hook (`timberShot.shutter`), so each
sub-frame blurs over its own slice of the shutter and a fast near branch shows one smear, not eight stepped copies
(KB-LOOK-TV-SUBSTEP1).

| Setting | Default | Range or values |
| --- | --- | --- |
| `date`, `hour`, `latitude`, `longitude` | `1910-08-20`, 16, 47.47, -115.93 | the sun's place by `sunPath` and the moon's by `moonPosition`; with the sun below the horizon the sky is a moonlit night (`sunScene`) |
| `look` | `animatedFeature` | `animatedFeature`, `natural` |
| `weather` | `blowup` | `calm` (2 m/s), `redFlag` (9 m/s, 15 percent humidity, 32 C), `blowup` (20 m/s gusting, 12 percent, 30 C), `smoke` (a day under wildfire smoke, the load of `WEATHER_LOOKS.wildfireSmoke`: about 1.6 km of visibility) |
| `windFrom` | 225 | 0 to 360 degrees, the compass direction the wind blows from |
| `fire` | `running` | `none`, `running` (for `fireTime` seconds), `burnt` (run until nothing burns: `burnOut`, days of fire time; the film grid takes about 11 minutes to build) |
| `fireTime` | 1,800 | 0 to 21,600 s |
| `grassMoisture` | 0.3 | 0.3 to 2.5, live herbaceous fuel moisture (dry weight): the share of cured, straw blades (`herbaceousCuring` of `@margoengine/biomes/fuel`; 0.3 all cured, the 1910 drought; 1.2 and above all living) |
| `houses` | 48 | 0 to 256 lots |
| `meshes` | none | library models by species key (`BiomeViewOptions.meshes`) |
| `quality` | `film` | `film` (2 km of objects, 4 m fire cells, temporal anti-aliasing), `preview` (1 km, 8 m, none) |
| `seed` | 1910 | the valley, the forest, the town and the embers |
| `standSeed` | 0 | 1 or more restocks the forest on the same valley (where trees stand and their meshes, `BiomeViewOptions.standSeed`); 0 the valley's own |

Presets: `blowup` (the defaults), `calm-august` (no fire, late morning), `red-flag` (ten minutes of fire on a red-flag
afternoon), `aftermath` (two days later, the fire burned out, under smoke). The town draws no buildings: its 1910 frame
and brick blocks, depot, mine works and locomotive have no models yet; the lots are laid out, burn as structures and
keep the forest off. `libraryMesh(url, options)` of `@margoengine/scenes/library` loads a library glTF as one mesh part
(base on the ground) for `meshes`, so a rock or plant model draws by key. A model whose material has a base colour map
keeps its maps: the part carries `textures` (its uvs and its base colour, normal and occlusion-roughness-metal images)
and draws textured; one of several textured materials goes to `libraryParts` (a coded `unsupported` error says so).
Pass `color` to draw it as one flat colour instead, as here:

```ts
import {libraryMesh} from 'margoengine/scenes/library';
const files: Record<string, unknown> = {
  'r.gltf': {asset: {version: '2.0'}, buffers: [{uri: 'r.bin', byteLength: 78}],
    bufferViews: [{buffer: 0, byteLength: 72}, {buffer: 0, byteOffset: 72, byteLength: 6}],
    accessors: [{bufferView: 0, componentType: 5126, count: 3, type: 'VEC3'},
      {bufferView: 0, byteOffset: 36, componentType: 5126, count: 3, type: 'VEC3'},
      {bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR'}],
    meshes: [{primitives: [{attributes: {POSITION: 0, NORMAL: 1}, indices: 2}]}], nodes: [{mesh: 0}]},
};
const bin = new ArrayBuffer(78);
new Float32Array(bin, 0, 18).set([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
new Uint16Array(bin, 72, 3).set([0, 1, 2]);
const fetch = async (url: string) =>
  ({ok: true, status: 200, json: async () => files[url], arrayBuffer: async () => bin});
const rock = await libraryMesh('r.gltf', {fetch, color: [0.3, 0.29, 0.27]});
console.log(rock.geometry.indices.length / 3, rock.kind); // 1 stone
// attach(engine, {meshes: {'procedural:rock': [rock]}}) draws it in place of the procedural rock.
```

`libraryParts(url, options)` loads a scanned model with its textures instead: one part per glTF material, each with its
TEXCOORD_0 (KHR_texture_transform applied), base colour, normal and metallic-roughness images (R read as occlusion, the
packing of Poly Haven scans), MASK and BLEND materials and names with twig, leaf or needle as `foliage` with an alpha
cut-out. Three URLs (near, middle and far levels of one model) give each part a geometry per LOD ring. Or give one URL
and `foliageTriangles: [near, middle, far]`: each foliage part's levels are made by `foliageLODs` of
`@margoengine/scatter/foliage`, which removes whole needles and grows the rest until each level covers what the model
covers, where an edge-collapse decimation leaves a skeleton; `node` reads one model of a file holding several (the whole
scan: `libraryParts('/asset-library/big-burn-1910/plants/fir_tree_01/fir_tree_01_2k.gltf', {node:
'fir_tree_01_a_LOD0', foliageTriangles: [76000, 8000, 2000]})`, a 480 MB download). Scans are heavy:
decimate their wood into levels first (the 1910 conifer is `plants/fir_tree_01/forest/fir_tree_01_a_{near,middle,far}.gltf`
in the asset library, 90,000, 20,000 and 11,371 faces).

```ts
import {libraryParts} from 'margoengine/scenes/library';
const base = '/asset-library/big-burn-1910/plants/fir_tree_01/forest/fir_tree_01_a';
const load = () => libraryParts([base + '_near.gltf', base + '_middle.gltf', base + '_far.gltf']);
// attach(engine, {meshes: {'procedural:douglas-fir/pole': await load()}}) draws the scanned fir as every Douglas-fir.
console.log(typeof load); // function
```

Sources: Pyne, *Year of the Fires: The Story of the Great Fires of 1910*, 2001 (the blowup, the south-west gale, the
burning of part of Wallace); Koch, "History of the 1910 forest fires in Idaho and western Montana", USDA Forest Service,
1942. The valley, forest, fuel and fire come from their packages' own sources (biomes docs/relief-and-hydrology.md and
docs/fuel.md, vfx fire-front).

## Fauld, Staffordshire: `@margoengine/scenes/fauld-countryside` and `@margoengine/scenes/fauld-crater`

The hills round Hanbury and Fauld on the real ground (Ordnance Survey OS Terrain 50, tiles SK12, SK13, SK22 and SK23,
resampled to 5 m; Open Government Licence v3.0, "Contains OS data (c) Crown copyright and database right"), the farm
quilt of `@margoengine/biomes/farmland` (hedged fields, hedge oaks, ashes and hollies, lanes that end at a junction, the
edge or a gate), hedgerows and woods grown by the biome view from library trees with Poly Haven bark maps, fields,
lanes, mud and woodland floor from Poly Haven ground scans (CC0) at their own repeats, and an overcast late-November
sky, clouds and weather calibrated to photographs of the area; the haze lies in the boundary layer, thinning by e
every 500 m over the ground round the subject (`FAULD_HAZE_SCALE_HEIGHT`, the sky fog's `scaleHeight`), so drone views
look down through thin air. The fields' albedo is measured (`FAULD_GROUND_LOOKS`: @margoengine/materials' ECOSTRESS green
grass for the pasture, dry grass for the stubble, half each for the rough meadow, and the Mercia Mudstone's reddish soil
for the plough, the mud and the earth the blast throws over the fields) and the soil is wet: November ground at field
capacity keeps `FAULD_WET_SOIL`, 0.62, of its dry albedo (Lekner and Dorf 1988; Lobell and Asner 2002). Set by eye,
the pasture had been about twice the measured grass. `fauld-crater` shows the 1944 crater (`era: '1944'`, bare marl and gypsum) dug by physics
into the filled ridge and settled (`fauldDig` with the ground: EARTH-06's crater, its blocks' secondaries and its
blanket's rays, drawn by the terrain's GroundChange, cameras and props standing on the changed ground), or the wooded
hollow today (`era: 'today'`) stamped into the terrain from its model's heights. The blocks it threw lie where they came
to rest, half buried: one in five the store's white gypsum (`fauldGypsum`), drawn with the library's four gypsum blocks
scaled to each (white alabaster with thin marl partings, baked onto them by
`examples/assets/blender-library/fauld/bake_gypsum.py`), the rest red-brown mudstone as rock_07's rough variant. The
spoil's clods are twelve angular lumps of broken Mercia Mudstone (`examples/assets/blender-library/fauld/bake_marl.py`:
a block cut by seven to eleven fracture planes, flattened along its bedding by a random share, its faces pitted and
crumbled, with faint bedding bands and pale reduction spots, baked to base colour, normal and roughness maps on about two
thousand triangles), dealt round in turn and tinted by the ground each was thrown from. `FAULD_ROCK_MODELS` names every rock
model, and `requireMaps` of `@margoengine/gltf/require-maps` refuses one whose primitives lack a base colour or normal map, so no block or clod
draws as a bare slab. A short screen-space contact shadow (`ContactShadows` of `@margoengine/post`, half a metre toward
the sun) seats them on the ground where the shadow map's texels miss the last centimetres. In 1944 the clipmap has
twice its default vertices, so the rim seen from the bowl is not cut into straight segments. Every 1944 shot is
sight-checked by `tools/shot/fauld-shots.mjs` over this dug ground, its landed blocks and the plants its covers leave.
fr062 starts inside the bowl, looking across its floor to the far wall. fr065 starts at the nearest gypsum block of
about a tonne alone in its field (no block within 15 m and fewer than one spoil clod its size expected there), from
its far side from the crater, aimed so the horizon crosses the frame's upper third. The generator finds its shot list,
asset library and height grid from a worktree too (`tools/shot/fauld-paths.mjs`: the flag, else `FAULD_SHOT_LIST`,
`FAULD_LIBRARY` or `FAULD_DEM`, else this checkout's or the main checkout's `private/` folder). Both then go through the normal search. In 1944 the column's sand lies on the
fields as well, grey where it is thick (the terrain's `fall` event):
- The lofted mass is graded by the Mercia Mudstone's measured grading into four sand classes, 0.06 to 4 mm
  (`FAULD_SAND`).
- `fauldExplosion({ dust: true })` carries it up FIRE-03's column and down through ATMO-06's deposit field, in the scene's
  wind with the day's boundary-layer turbulence.
- `node tools/shot/fauld-dustfall.mjs` runs that for 30 minutes of film and writes `src/fauld-dustfall-grid.ts`.

The column's colour comes from its load. FIRE-03's `plumeAlbedo` takes all the TNT's soot (Ornellas's yield) and
the dust its yield lofts as red-brown dust (physics/plume `burstDust`, NRC 1985's 0.3 kg a kg: 1,200 t, `FAULD_LOAD`'s
0.04 % of the crater's mass; iron oxide 3 %, a model choice; see docs/limits.md, Plumes), giving a near-black cloud
(albedo about 0.1). The sand and silt that fall from it (`FAULD_SAND`, `FAULD_FINES`) are that same share. It is lit so that a puff's colour is its reflectance: a white puff's
top matches the overcast sky at the horizon and no more, as a matte surface under an even sky does (the Clouds' light at a
fifth of the scene's old setting). So the column reads darker than the sky, as the witnesses' smoke did.

The scene's wind is the day's (`FAULD_WIND`), from the Met Office's Daily Weather Report for 27 November 1944. A ridge of
high pressure was crossing the Midlands and the night's northerly was dying. Honiley and Cranfield had N to NNW at force
1 to 2, and Ashbourne, 19 km north, was calm at noon. The scene takes 1.5 m/s from 345 degrees, so the column drifts
slowly south-south-east. The silt (0.006 to 0.06 mm, `FAULD_FINES`, `fauldExplosion({ dust: 'fines' })`) falls over hours.
`node tools/shot/fauld-dustfall.mjs --grains=fines` runs four hours of film and keeps the ground as it lay an hour after
the blast, which the 1944 places lay beside the sand. By then 2,545 t is down, on 1.6 km^2 of the rising fields 0.8 to 3
km south-south-east (at most about 10 kg/m^2), 5,479 t is aloft and 2,527 t has drifted past the
world's edge; by four hours none is aloft and 8,006 t is gone. The sand by 30 minutes: 8,470 t down on 1.5 km^2 round the
crater and south-south-east of it, 1,305 t still aloft. The finer clay and fine silt stays aloft for days and is not
carried. Hanbury, the works and the farms north of the crater get none of either: the dust that fell for hours over
miles, in the accounts, falls south-south-east of these places in the day's light north-north-west wind. Before the blast
(`era: 'before'`, the default) there is no crater: the survey is modern and holds today's hollow, so the disc 200 m round
the centre is filled with the harmonic surface its edge sets (the Poisson integral, 128 samples of the ground round it),
easing back into the survey from 160 m, and the farm stands on its ridge. Models, scans and
the height grid are served from `library` (default `/asset-library/`, which holds `margo-library/fauld/` and `dem/`);
the buildings, the fire tender, the WVS van and a grazing herd stand in their slots (`FAULD_SLOTS`, each with its eras),
from Tripo models decimated to real size in `margo-library/fauld/buildings/`, drawn by `@margoengine/gltf/textured`
with their base colour maps and stood on the ground; shots keep them 150 m or more away. Origin: the crater's centre,
OS grid E 418225, N 327725; x east, z south.

```ts
import { Engine } from 'margoengine';
import { attach, FAULD_PLACES, FAULD_SLOTS } from 'margoengine/scenes/fauld-countryside';

// Needs the asset library served at /asset-library/ (the OS Terrain 50 grid and the crater and tree models).
async function show(canvas: HTMLCanvasElement) {
  const engine = await Engine.create(canvas, { camera: { far: 40000 } });
  const scene = await attach(engine, { sky: 'dawn', focus: [...FAULD_PLACES.hanbury] });
  const [x, z] = FAULD_PLACES.hanbury;
  scene.look([x + 900, scene.height(x + 900, z + 1200) + 120, z + 1200], [x, scene.height(x, z) + 20, z], 30);
  engine.start();
  return scene;
}
console.log(typeof show, FAULD_PLACES.hanbury, Object.keys(FAULD_SLOTS).length); // function [-1225, -175] 9
```

| Setting | Default | What it does |
| --- | --- | --- |
| `era` | `before` (countryside), `1944` (crater) | `before`, `1944` or `today` |
| `sky` | `lowSun` | `dawn`, `lowSun`, `overcast`, `grey`, `dusk`, `night`, `snow`, `rain` or `mist` |
| `hour` | by `sky` | local solar time on 27 November |
| `focus` | `[0, 0]` | the shot's subject (the shot files keep it) |
| `radius` | 2,500 | how far round the camera the view grows plants (hedges, trees, woods), 200 to 3,000 m |
| `dem`, `library` | under `/asset-library/` | the height grid and the model library |
| `buildings` | `true` | draws the `FAULD_SLOTS` models of the era (church, inn, cottages, kiln works, guard hut, tender, van, cattle) |
| `lens` | `{stop: 8, focusDistance: 1000}` | the lens's f-number and focus distance (metres), drawn by `DOF` of `@margoengine/dof` on a Super 35 sensor (24.89 mm across), so its focal length follows the camera's field of view; the handle's `dof` is that effect |

Shot files for the film's crater and countryside rows: `node tools/shot/fauld-shots.mjs` (from the recut shot list).
Each lens is on the film's 24.89 x 14 mm filmback inside a named band (wide 18 to 24 mm, natural 35 to 50, portrait 85
to 135; a 28 or 200 mm row takes the nearest band edge), the aim drifts across the subject by 7 percent of the frame
width, and the page query carries the lens (`stop` f/8 or f/11, `focusDistance` at the harmonic mean of the subject's
near and far faces, so the thin-lens depth of field covers it);
every camera is checked against the scene's own ground, trees and hedges (`tools/shot/fauld-sight.mjs`,
`sightClearance`) and, where blocked, turned about its subject, stepped in towards the crater rim or lifted, the least
that works (`tools/shot/fauld-sight.json` records each row);
stills through the shot tool, which adds the page's ground under each camera (`shot.page.ground`):
`node tools/shot/cli.mjs tools/shot/shots/fauld-fr008.json --stills --out <folder>`, or by hand
`node packages/scenes/test/fauld-still.mjs --shots=fr008,fr074 --out=<folder>`.

### The Fauld ground without an engine

Tools that must know where the hills, hedges and trees stand without rendering them (shot cameras kept clear with
`@margoengine/cameras/clearance`) build the same ground on the CPU: `layFauldGround({ dem, era, crater })` gives the
biome world, farm, planting exclusions and height, `fauldDem(meta, heights)` reads the height grid and
`FAULD_PLANT_MODELS` names the plant models. All three are exported by `/fauld-countryside`.

```js
import { BiomePlacement } from '@margoengine/biomes/placement';
import { fauldDem, layFauldGround } from '@margoengine/scenes/fauld-countryside';

// Needs the asset library served at /asset-library/ (the OS Terrain 50 grid).
async function trees(url = '/asset-library/dem/os-terrain-50/fauld_sk12_sk23') {
  const meta = await (await fetch(`${url}.json`)).json();
  const dem = fauldDem(meta, new Float32Array(await (await fetch(`${url}.f32`)).arrayBuffer()));
  using ground = await layFauldGround({ dem, era: 'before' });
  const placement = BiomePlacement.attach(ground.world, { exclusions: ground.exclusions });
  return { plants: (await placement.tile(12, 12)).count, height: ground.height(0, 0) };
}
console.log(typeof trees); // function
```

## The Fauld explosion: `@margoengine/scenes/fauld-blast`

The countryside above at 11:11 on 27 November 1944, with the explosion drawn into it on film time. Two releases 1.6 s
apart (`FAULD_BLASTS`, 4,000 t of TNT equivalent split 55 / 45) rise as one merging mushroom cloud (`BlastCloud` of
`@margoengine/weather/eruption` in `Clouds` of `@margoengine/vfx/clouds`, the fire inside it in a second, unlit
`Clouds`), its heat FIRE-05's air share for the store's depth, its fireball FIRE-05's and its spread FIRE-03's. The
store's rock flies and lands as physics, and the blast shakes the camera (`shake`, default true) and is the film's sound
(`scene.explosion`, below). The incendiary dump catches at `FAULD_FIRE_AT` (`Fire` of `@margoengine/vfx/fire`), and once the crater has formed
a bed of the store's magnesium incendiaries burns on its floor at each release for ten minutes (`FAULD_CRATER_FIRE`,
a model choice: 20,000 4 lb bombs over 700 m^2 lit by the blast's 6 s fire, `burningBed` and `INCENDIARY_4LB` of
`@margoengine/vfx/flame`; about 13 m flames under white MgO smoke at full burn; `fauldCraterFire`), each fire following
any seek (`fauldFireStep`); the ground heaves and the crater opens in the
terrain's own heightmap (`GroundChange` of `@margoengine/terrain/ground-change`, `scene.crater`), sized by the crater
physics (`fauldDig`, below); and with `mud: true` the store's blast cracks the reservoir's bank and its mud
pours down to the works. The mud is physics on the film clock (`fauldMud`, below). Every part is a
function of the film time, so `seek(t)` shows the same frame in any order, the mud and the surge included, and each engine frame moves
the film on by its delta unless `clock: false`. It takes the countryside's settings (the `sky` default is `overcast`) plus:

| Setting | Default | What it does |
| --- | --- | --- |
| `time` | 0 | film seconds since the first explosion, 0 to 3,600; checked before the world is built |
| `mud` | `false` | the burst reservoir's mud flows to the works |
| `surge` | `false` | the blast's base surge runs out over the fields as physics (`scene.surge`), drawn as dust in the smoke |
| `clock` | `true` | each engine frame moves the film on; `false` leaves it where `seek` puts it (a shot tool's own clock) |
| `puffs` | `{cap: 2040, stem: 1020}` | puffs of each cap and each stem drawn by `BlastCloud.draw` |
| `rocks` | 600 | pieces of the store's thrown rock flown (FIRE-05) and drawn |
| `shake` | `true` | the blast shakes the camera `look` puts, as a film camera on its tripod (`FAULD_CAMERA`) |

```ts
import { Engine } from 'margoengine';
import { attach, FAULD_BLASTS, FAULD_CLOUD_DECK } from 'margoengine/scenes/fauld-blast';

// Needs the asset library served at /asset-library/, like the countryside.
async function show(canvas: HTMLCanvasElement) {
  const engine = await Engine.create(canvas, { camera: { far: 40000 } });
  const scene = await attach(engine, { time: 30 });
  scene.look([-1800, 150, 900], [0, 900, 0], 30);
  scene.seek(60); // the column a minute after the first explosion
  engine.start();
  return scene;
}
console.log(typeof show, FAULD_BLASTS.length, FAULD_CLOUD_DECK.bottom); // function 2 1000
```

The explosion (`scene.explosion`, or `fauldExplosion({height, blasts})` alone) is the engine's `detonation`
(`@margoengine/physics/detonation`, documented with the physics package) called with Fauld's numbers: one
`PhysicsWorld` at 30 Hz. This scene holds only the numbers below and the call:

- **The charges:** each release is a buried charge of FIRE-05's `ExplosionSolver`, `FAULD_STORE.depth` (35 m) down in
  the waterlogged mudstone, its crater the one EARTH-06 digs there. Its rock flies as `pieces` pieces (default 600,
  shared by TNT) at the crater ejecta's point-source speeds and Roth's flyrock speed. The pieces' sizes follow Kuz-Ram for
  the store's rock (`FAULD_ROCK`: unweathered Mercia Mudstone, 2,480 kg/m^3, Young's modulus 250 MPa and blocky, from
  the BGS's 2002 report RR/01/02), and they land on a `TerrainBed` of the scene's ground. `explosion.rocks()` gives them.
- **The blast:** FIRE-04's `BlastSolver`. `explosion.pressure(point)` is its overpressure now, and
  `explosion.sound(point, start, seconds, rate)` samples it for the film's sound track.
  `explosion.shake(point, t)` is a camera's shake: a film camera (`FAULD_CAMERA`: 10 kg, a 0.05 m^2 face, an 8 Hz
  tripod mount with 5 % damping, model choices) driven by the blast's pressure on its face, along the way the blast
  travels.
- **The column:** FIRE-03's `PlumeSolver`, the thermal each release's heat lifts in the scene's wind.
  `explosion.column()` gives each one's centre, radius and top.
- **The landings:** `explosion.landings()` gives each piece's first ground contact (FIRE-05's `landings()`): its film
  second, place and energy, and its dust puff's radius, the ejecta blanket (4 crater radii) of the crater that energy digs
  in wet soil (`craterSize`, EARTH-06). The scene draws each puff in the smoke for 12 s, growing and fading.
- **The sound:** `explosion.recording(point, start, seconds)` and the scene's `soundtrack(start, seconds)` (at the camera
  `look` put) are the blast as a microphone records it (`FAULD_MICROPHONE`: full scale 632 Pa, 150 dB SPL, a high-SPL
  studio microphone's limit, a model choice; louder clips). It is a mono `MixSound` for a cutscene's `sounds`. The drawn cloud, given the same heat, fireball and
  spread, stays within 10 % of these thermals from half a minute to four.
- **Scrubbing:** snapshots every ten film seconds let `seek` go back as well as on.

Measured on a test slope (the engine's `packages/physics/tests/detonation.test.js`, with Fauld's numbers checked to give the
same world in `test/fauld-explosion.test.js`): nothing before the store goes off; the rock flies and is all
down on the ground within a minute, out past 300 m; a camera 2 km off hears silence and then the shock, over 1 kPa, and
shakes by under 5 cm; each landing's puff is the crater law's and the recording mixes in a cutscene's audio track; each release's column passes 1.5 km in two minutes, toward the history's column of about 3 km. Any
film second is the same reached in any order.

```ts
import { FAULD_BLASTS, fauldExplosion } from 'margoengine/scenes/fauld-blast';

const boom = await fauldExplosion({ height: (x) => 90 - 0.02 * x, blasts: FAULD_BLASTS, pieces: 100 });
boom.seek(30);
console.log(boom.rocks().length, Math.round(boom.column()[0].top)); // 100 and the first column's top, m
```

The mud (`scene.mud`, or `fauldMud({height, grid, outlet, toward, at})` alone) is one `PhysicsWorld` at 60 Hz:

- **The reservoir:** a `DamBreach` of `@margoengine/physics/breach` (HYDRO-05), holding `FAULD_RESERVOIR.volume` (27,300 m^3, the six million gallons the local histories give) in the 58 by 58 m pond the OS six-inch map shows 280 m NNW of the crater's centre, behind an 8 m ring bank.
- **The blast:** with `blasts` (the scene passes `FAULD_BLASTS`) and the pond's centre `pond`, the releases go off as one buried charge of their summed TNT (`ExplosionSolver`, FIRE-05) at their energy-weighted centre, `CraterSolver` (EARTH-06) digs its crater, and the side of the ring nearest it fails by that crater's zones: the charge's crater is the one EARTH-06 digs in the store's wet soft rock (`crater` on the ExplosionSolver), so FIRE-05, EARTH-06 and the breach agree. In the scene the bank stands 250 m from the charge, 1.87 apparent crater radii (134 m; the rim's crest at 1.25 radii, near the just over 250 m across Waltham measured), inside the 2.5-radius plastic zone and outside the 1.5-radius rupture zone (Glasstone and Dolan 1977), so it cracks at the blast, pipes, and breaches by Froehlich's 2008 law. On flat ground the pond lets out 23,100 m^3 in ten minutes, peaking at 176 m^3/s 3.5 minutes after the blast. Without `blasts`, the bank is cut at film second `at` and the breach widens over 40 s (the standalone example below). The 450,000 m^3 some accounts give (After the Battle, 1977, quoted by Wikipedia) is not used: it is unverified, and in the mapped pond it would stand more than 100 m deep.
- **The mud:** its outflow and the torn bank run down the slope as a `GranularFlowSolver` of `@margoengine/physics/granular-flow` (EARTH-02). The flow takes the breach's mud through an inflow and picks up the loose soil it runs over (`FAULD_MUD`).
- **Scrubbing:** snapshots every ten film seconds let `seek` go back as well as on.
- **Drawing:** `ShallowWaterSurface` of `@margoengine/water/shallow-surface` draws it on Water from `mud.surface` and `mud.sediment`.

Measured on a test slope (`test/fauld-mud.test.js`), a blast 2.1 crater radii from the bank cracks it and the pond lets out more than 80 percent of its water, one beyond 2.5 radii leaves it standing, and a cut reservoir lets out more than 80 percent of its water within 400 s, every cubic metre of it on the slope as mud, and the mud at a film second is the same reached in any order. The bank's height, the cut and the mud's friction are model choices; no source gives the bank's height or how the dam failed (Waltham 2001: it "failed").

```ts
import { fauldMud, FAULD_RESERVOIR } from 'margoengine/scenes/fauld-blast';

const mud = await fauldMud({
  height: (x, z) => 60 + 0.06 * z, // a slope falling south
  grid: { cells: 40, origin: [-50, -500], size: [400, 400] },
  outlet: [150, -140],
  toward: [150, -480],
  at: 5,
});
mud.seek(120);
mud.seek(60); // back a minute: the same mud as a straight run to 60 s
console.log(mud.breach.read().phase, FAULD_RESERVOIR.volume); // open 27300
```

The base surge (`scene.surge`, or `fauldSurge({height, blasts})` alone) is one `PhysicsWorld` at 10 Hz:

- **The charge:** the releases as one buried charge of their summed TNT at their energy-weighted centre, `FAULD_STORE.depth` down (`ExplosionSolver`, FIRE-05), as the mud and the crater take them.
- **The surge:** a `GravityCurrentSolver` of `@margoengine/physics/gravity-current` (EARTH-03) reading that charge. When it goes off, its ejecta column falls back over the crater it digs in the wet mudstone and pours out as a dusty current over the ground, `FAULD_SURGE.size` (3.2 km) square in 96 cells. The column's height, its dust and how long it pours are the solver's defaults, calibrated on Pre-Schooner's surges and checked on Dugout's. The dust is silt (`FAULD_SURGE.grain`).
- **The deposit:** the dust it drops lands on a `TerrainBed` through `bedChange`; `surge.deposit(x, z)` is the bed's rise.
- **Scrubbing:** snapshots every ten film seconds let `seek` go back as well as on.
- **Reading it:** `surge.sample(x, z, out)` gives the depth, dust, velocity and the dust's optical depth (1 or more reads as a dark cloud).
- **Drawing:** `fauldSurgeDust(surge, height)` is a `DustCurrent` of `@margoengine/vfx/dust-current`: after each `seek`, `draw(smoke)` puts one puff in the smoke `Clouds` for each visible patch of the surge, standing on the ground as tall as it is deep, sized by the share of light its dust stops. The scene does this with `surge: true`.

Measured on a test slope (`test/fauld-surge.test.js`): nothing moves before the store goes off; its column's dust falls back from some 3 km for about 25 s, and by 60 s the surge has run more than 500 m out both ways, the bed holds exactly the dust the surge laid, and the surge at a film second is the same reached in any order. No survey of the real surge's reach or deposit is known, so neither is checked.

```ts
import { FAULD_BLASTS, fauldSurge } from 'margoengine/scenes/fauld-blast';

const surge = await fauldSurge({ height: (x) => 90 - 0.02 * x, blasts: FAULD_BLASTS });
surge.seek(60);
const at = surge.sample(500, 0, { depth: 0, dust: 0, velocity: [0, 0], opacity: 0 });
console.log(surge.time, at.opacity >= 1); // 60 true
```

The crater (`scene.dig`, or `fauldDig(releases)` alone) is the releases as one charge of their summed TNT at their
energy-weighted centre, `FAULD_STORE.depth` (35 m) down in waterlogged mudstone, wet soft rock whose walls slump, by
`craterSize` of `@margoengine/physics/crater` (EARTH-06, Holsapple and Housen's scaling). It sets the terrain's crater
event (its radius and depth, its formation time 0.8 sqrt(V^(1/3) / g), the bulked share thrown beyond the rim) and the
clods' and gypsum's launch speed at the rim, 0.78 sqrt(g R). For the scene's 4,000 t its rim (`dig.lip`) is 288 m
across where the survey's is 220 by 270 m, and it is 50 m deep where the survey found about 30 m. The scene's 4,000 t is
its own choice for the cloud; Fielder and Guest's 2,422 t TNT equivalent digs a 260 m rim, 44 m deep.

```ts
import { fauldDig, FAULD_BLASTS } from 'margoengine/scenes/fauld-blast';

const dig = await fauldDig(FAULD_BLASTS);
console.log(Math.round(2 * dig.lip), dig.event.kind, Math.round(dig.launch)); // 288 crater 28
```

Given the ground (`fauldDig(releases, gravity, { height })`, as the scene does), the crater throws its blocks too (EARTH-06's `ejectaBlocks`, 2 m and up). Each lands on that ground (`blockLanding`) and digs a secondary crater where it strikes the wet soil (`impactCrater`). They make `dig.secondaries`, one terrain `craters` event. The crater's blanket takes its `rays` from the mass that landed in each of 32 sectors, leaving its noise pits and blocks to the real ones. `dig.landed` gives where each block came to rest, and the 1944 places draw them there as library rocks, half buried, a fifth of them white gypsum:

```ts
import { fauldDig, FAULD_BLASTS } from 'margoengine/scenes/fauld-blast';

const dig = await fauldDig(FAULD_BLASTS, 9.80665, { height: () => 0 });
console.log(dig.blocks, dig.secondaries.craters.length, dig.event.rays.length); // 14144 14144 32
```

The crater's walls show the ground the store lay in, cut and slumped. `FAULD_STRATA` are its beds: under the soil
the red Mercia Mudstone with a green-grey band, then the gypsum bed as the mudstone spotted with pale gypsum nodules,
a pale band and not a white line. `FAULD_BEDS` dips them gently south and lets each top wander, so the thin band comes
and goes. `fauldSlumps(dig)` gives six slide scars crowned at the rim, sized by the ring the walls slumped back by. The talus at
each wall's foot is the spoil's clods and rubble as `settleSpoil` heaps them at repose, drawn on the crater's profile:

```ts
import { fauldDig, fauldSlumps, FAULD_BLASTS, FAULD_BEDS } from 'margoengine/scenes/fauld-blast';

const dig = await fauldDig(FAULD_BLASTS, 9.80665, { height: () => 0 });
console.log(fauldSlumps(dig).length, FAULD_BEDS.bedDip); // 6 2
```

The 1944 places fell the trees the blast's wind could. `fauldGroundLoad(height, grid)` is the blast over the ground
(`groundLoad` of `@margoengine/physics/explosive`, open field) from the two releases, each 35 m down with Ford et al.'s
airborne share of its energy. `fauldTreeFate(height, grid = FAULD_LOAD_GRID)` reads that field's peak dynamic pressure,
bilinear between 25 m cells over 3 km, through `blastFate` of `@margoengine/biomes/view`. Oak snaps, leaving its stump
and laying its stem down, ash is uprooted or snapped, whichever comes first, and every other species stands. Each
felled tree falls `toward` the way the strongest wave's wind blew over it, away from its charge. An uprooted tree tore its
root plate out of the wet clay (`rootPlateSize`, waterlogged), and the 1944 places sink a pit of the plate's size where
it stood. Every felled tree within the ground load's grid lies where it came to rest through the physics
(`settleFelled` of `@margoengine/biomes/felled`): baked once by `node tools/shot/fauld-felled.mjs` into
`FAULD_FELLED` (1,122 trees, about 12 minutes), so the places load them as they lie and a shot seeks to them exactly.
`felled: 'settle'` in the settings drops them all at load instead, as the bake does. `fauldFelledPoses(FAULD_FELLED)`
decodes the bake. The result goes to the view's
`setBlastFate`. On flat ground, oak breaks to about 720 m west of the first release and ash is uprooted to about
1,330 m. The peak pressure is taken as steady, so these reaches are an upper bound (docs/limits.md):

```ts
import { fauldTreeFate } from 'margoengine/scenes/fauld-blast';

const fate = await fauldTreeFate(() => 0);
console.log(fate(-300, 10, 'hedge-oak', 1).fate, fate(-1000, 10, 'hedge-ash', 1).fate, fate(-1000, 10, 'hedge-oak', 1).fate); // broken uprooted standing
```

The blast rows of the shot list (`margo:scenes/fauld-blast`) come from the same `node tools/shot/fauld-shots.mjs`. Every
blast camera stays over the 6.4 km world and 150 m or more under the overcast deck's base in world height; the
generator records the OS Terrain 50 ground under each camera key in `packages/scenes/test/fauld-blast-ground.json`
for the scenes test, so the world and the weather are never moved for one camera.

## Look families: one call, every package

`applyLookFamily(name, targets)` (`@margoengine/scenes/look-family`) applies a look family by name through each package's own
apply function, for each part of the scene you give it. `LOOK_FAMILIES` is `['natural', 'animatedFeature']`. `natural` writes
every row at its default (each part draws as it does with no settings); `animatedFeature` is the animated-feature picture
style: a fuller zenith and warm horizon, a larger sun disc and rounder clouds in the sky; clear blue-green water with wide
soft foam; larger colour masses on the ground; air at 0.6 of the clear-air visibility; soft pale sand and smoke; one warm
grade with the saturation up 12 percent, no grain and dither on; a gentle bloom, a 180 degree shutter and GTAO and SSGI on.
A family is a picture style for any hour, never a time of day: the sky keeps the scene's clock (`hours`, `timeScale`)
and sun direction, so a night scene stays night and an afternoon keeps its sun under either family. Nor is it an
exposure: the sky's and the tonemap's displays keep the exposure the scene gave them (a sky preset opens golden hour 1.5
stops and the night 2), unless the family sets `tonemap.exposure` itself (neither does).

`applyFamilySky(name, target, rows)` writes a shot's sky rows over a family: the family's sky values with `rows` on top,
so a row left out keeps the family's value (its warm key, saturation and air) instead of the row default, the sky keeps
the scene's clock and sun unless `rows` name a clock or sun row, the clouds keep the layer the scene placed unless
`rows` name it, and the display keeps its exposure unless `rows` give `tonemap.exposure`. Timber Valley writes its
shots' `sky` rows this way, and gives its look family both the sky target and the `tonemap` target with a `Grade`, so
the family's AgX curve, vignette, dither and saturation reach its frame (`lookTargets`, KB-SCENES-TVTONE1).
Both families live in each package's own table, `natural` (no rows: the defaults) beside `animatedFeature`
(`SKY_LOOKS`, `WATER_LOOKS`, `TERRAIN_LOOKS`, `WEATHER_LOOKS`, `ENVIRONMENT_LOOKS`, `SAND_LOOKS`, `SMOKE_LOOKS`, `FLAME_LOOKS`
(a `fire` target), `TONEMAP_LOOKS`, `POST_LOOKS` and the ground-material multipliers `BIOME_LOOKS`), so a page can also pick
one package's family alone. The `biomes` target is the options of a `BiomeView` before `BiomeView.attach` (the ground
materials are read when the view is built): its `materials` becomes `biomeMaterials(name)`.

| Target | Package apply function | Notes |
| --- | --- | --- |
| `sky` | `applySkySettings` | `{ sky }`, optionally its tonemap, grade and volumetric clouds |
| `water` | `applyWaterSettings` | a `Water`; a wind or chop the family set goes back to the Water's own under `natural` |
| `terrain` | `applyTerrainSettings` | a `TerrainColors` |
| `weather` | `applyWeatherSettings` | writes the family's state: give it only when nothing else owns the weather |
| `environment` | `applyEnvironmentSettings` | `{ air }` (a `VolumetricFog`) and/or the scene `fog`, `environment`, `background` |
| `sand`, `smoke`, `fire` | `applySandSettings`, `applySmokeSettings`, `applyFlameSettings` | a `BlownSand`, a `Smoke` or a `FireFront` (its smoke columns keep their heat and radius), a `Fire` or a `FireFront` |
| `tonemap` | `applyTonemapSettings` | `{ tonemap, grade }`: the family's `grade.saturation` needs a `Grade` in `grade`; the family's display curve (`tonemap.curve`, AgX under `animatedFeature`) reaches a scene only through this target |
| `post` | `applyPostSettings` | `{ bloom, gtao, ssgi, dof, lens, motionBlur }`: the family turns GTAO and SSGI on, so it needs both |
| `biomes` | `biomeMaterials` | `{ materials }` of a `BiomeView` not yet attached |

Every part is proved on the CPU (test/look-family-parts.test.js: the family by name gives the package's own table values,
`natural` gives the defaults back byte for byte) and on a real GPU on WebGPU and the WebGL2 layer
(test/look-family-gpu.mjs: the family changes the picture and `natural` gives back the first frame).

```ts
import { Sky } from '@margoengine/sky';
import { applyFamilySky, applyLookFamily } from '@margoengine/scenes/look-family';

const sky = new Sky();
const smoke = { options: {} }; // any target with an options object, such as a Smoke
applyLookFamily('animatedFeature', { sky: { sky }, smoke });
console.log(sky.options.look); // { cloudDensity: 1.2, zenithStrength: 0.35, horizonStrength: 0.3, sunDiscSize: 0.33235714285714285, sunDiscSoftness: 0.6 }
const tonemap = { options: { curve: 'agx', exposure: 1.5 } }; // a Tonemap's options
applyFamilySky('animatedFeature', { sky, tonemap }, { 'tonemap.contrast': 1.1 });
console.log(tonemap.options.curve, tonemap.options.exposure, tonemap.options.temperature); // agx 1.5 5800
applyLookFamily('natural', { sky: { sky }, smoke }); // every row back at its default
```
