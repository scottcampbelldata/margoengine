# Lake Superior, 10 November 1975

The storm-lake place of the Edmund Fitzgerald film: the open lake in the NW gale, at dusk and at the time of the
sinking (about 7:10 pm EST). One page draws every storm-lake and night-sinking shot of the film by its shot-list row.
The shot list, script and plan live in the channel-films project (`Docs/fitzgerald-*`).

```powershell
node examples/fitzgerald/shots.mjs   # writes tools/shot/shots/fitzgerald-fz001.json ... fz008.json from course.js
$env:MARGO_ASSET_LIBRARY = 'C:/Development/Assets/blender-library'
node scripts/run-with-timeout.mjs --max=12 -- node tools/shot/cli.mjs tools/shot/shots/fitzgerald-fz001.json --stills --out test-results/fitzgerald/fz001
```

Open `/examples/fitzgerald/?shot=fz006&t=1` on the Vite dev server to look at one shot; `state=dusk|night`,
`ev`, `kelvin` and `lamps` override the exposure, the white balance and the ship lamp scale.

## What is in it

- **The sea.** A short-crested JONSWAP storm sea (Hasselmann et al. 1973) of 6.7 m significant height and a 10 s peak,
  spread about the wind by Donelan, Hamilton and Hui (1985), in fresh water 200 m deep: `SpectralSea`
  (`@margoengine/physics/sea`) drawn by `Water` (`sea`), with the wind's chop and glints. The wind is a NW gale of
  24 m/s; the NWS Marquette hindcast and the Anderson's log give NW 43 to 52 knots and seas of 12 to 25 ft.
- **The ships.** The Fitzgerald is the asset library's Blender model (matched to the 1971 photos) under a `Floater`
  (`@margoengine/water/ships`) that rides `water.sample` on a fixed 1/120 s grid from 40 s before the shot, so a
  frame's pose depends on its film time alone. Her running lights, cabin lights and deck lamps are the model's
  `KHR_lights_punctual` lights through `Clustered`; the cargo floodlights stay off under way. Her two radar scanners
  turn at about 22 rpm. `ShipWakes` draws both wakes and bow waves; `ShipSplash` drives a `VFX` bow spray. `Spindrift`
  (`@margoengine/water/spindrift`) tears spume and spindrift off the breaking crests, and the sea's whitecaps break white. The Arthur
  M. Anderson stands in as lights only (masthead, range, sidelights, stern light) on her own `Floater` about 6 km
  astern, until her model is built.
- **The sky and the snow.** A Preetham sky with the real sun and moon for the date and place (`@margoengine/sky/astro`),
  a closed stratocumulus deck at 420 to 2,400 m (`VolumetricClouds`), falling snow driven by the gale
  (`@margoengine/sky/weather`) and the squall's air as froxel fog (`VolumetricFog`) with 1.8 km visibility at dusk.
- **The camera.** AgX tone mapping balanced to 4,300 K, bloom and TAA. The deck shot (fz002) rides the ship: its keys are
  in the world of her unlifted path and the page adds her heave, pitch and roll.

## Assets

The ship is `edmund-fitzgerald/SS Edmund Fitzgerald - exterior v2 (1971-75).glb` from the asset library, its lamps in
real candela (masthead and range 94 cd, sidelights and stern 12, deck lamps 2,500, floods 20,000, cabin glow 130). The
pilothouse is dark: no lamp or lit material is in or on it, and the floods on the Texas deck stay off. The assets never
go in git.

## Known weak spots

- No green water on the deck (KB-WATER-GREENWATER1): the deck shots are framed not to depend on it.
- The bow spray (`ShipSplash`) follows the frame cadence (KB-WATER-SPLASHCADENCE1); the open-water spume and spindrift
  (`Spindrift`) are exact at any frame.
- The Anderson is lights only.
