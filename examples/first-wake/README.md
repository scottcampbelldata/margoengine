# First Wake

A 97-second Margo Engine film. A survey ship leaves Berth 04 at dawn. The camera follows its wake as it spreads and thins behind the stern.

Play the scene with the repository's Vite server and open `/examples/first-wake/`. Render the master with the shot runner.

```powershell
node tools/shot/cli.mjs examples/first-wake/shot.json --once --out test-results/first-wake-master
node examples/first-wake/sound.mjs test-results/first-wake.wav
```

The scene uses the public Margo packages for camera, glTF PBR, materials, geometry, environment lighting, fog, screen-space reflection, filtered water, Kelvin wakes, underwater optics, tonemapping, and titles. The picture is rendered entirely in the engine. The soundtrack uses [CC0 harbor, engine, water and hydrophone recordings](../demo-audio/README.md) cued to the shot timeline.

Private asset inputs are kept under `assets/`:

- `tripo-vessel.glb` is Scott's Tripo survey vessel. Blender removed the fused propeller from the textured hull and rebuilt it as a four-blade bronze screw on the original shaft axis. The exports are `survey-hull.glb` and `survey-screw.glb`. Margo animates the screw.
- `dawn.hdr` is the 4K Radiance HDR version of [Qwantani Sunrise (Pure Sky)](https://polyhaven.com/a/qwantani_sunrise_puresky), by Greg Zaal and Jarod Guest, CC0.
- `concrete-*.jpg` are the 1K diffuse, OpenGL normal, and ARM maps from [Concrete](https://polyhaven.com/a/concrete), by Rob Tuytel, CC0.
- The harbor uses pinned LOD0 [Quay Wall Straight](https://tevy.dev/models/quay-wall-straight) and
  [Quay Wall Straight with Bollard](https://tevy.dev/models/quay-wall-straight-bollard) v1, the
  [Harbour Container Crane](https://tevy.dev/models/harbour-crane) v2, the [Harbour Control Office](https://tevy.dev/models/harbour-office) v1,
  the [20 ft Shipping Container](https://tevy.dev/models/shipping-container-20ft) v1, and the [Steel Warehouse](https://tevy.dev/models/warehouse) v2.
  These tevy models are CC0 1.0.
- The berth sign, signals, mooring lines, camera tracks, titles, and sound were made for the film.

The master enables live foam, surface contact and wet paint. For the same take in the interactive page, use
`?foam=1&contactFoam=surface&wetHull=1`. FoamSolver reads the authored course and design waterline, with the existing
9.5 s wake persistence. SeaFoamSurface displays the signed coverage field. ShipWakes supplies the wave
displacement, and depth contact foam follows the imported hull. The foam world uses vessel time at 60 Hz
and restores its saved checkpoints when film time jumps backward. Its 1.5 m grid covers the course and
stern trail. The 12.14 m stern width comes from the dense hull's first aft waterline section near
x = −34.136 m. The reduced reconstruction measured 11.53 m at the same station. The scene comparison
keeps the authored cameras, the two exposure times and the accepted physics state fixed when toggling
display of the field.

Use the shot's surface contact mode to shorten the foam rail under the flared bow. It estimates proximity to
the actual hull surface. Wave displacement, refracted colour and absorption retain their own inputs.
The hull's PBR material blends to a smoother, slightly darker wet finish 0.5–1.5 m above the moving
waterline. Its 1 m height grid follows the ship heading and samples the authored swell and wake on their
respective clocks. Thin-film optics and the small coordinate difference between the public wake sample
and the rendered wake are approximations.

The master captures a native 3840×2160 frame. Hull and crane textures use glTF's optional 8× anisotropic
filtering on the authored trilinear samplers. A 256-texel environment reflection cube preserves smaller highlights.
The post package's contact lighting samples within 0.32 m and shades the ambient contribution under the bridge
and between crane members. The hull and crane have 2048×2048 source normal maps for their textured surfaces.
[GTAO paper by Jimenez, Wu, Pesce and Jarabo, 2016](https://www.activision.com/cdn/research/PracticalRealtimeStrategiesTRfinal.pdf)

With the original private assets staged under `assets/`, run the focused comparison on both backends:

```powershell
node scripts/run-with-timeout.mjs --max=4 -- node packages/water/test/first-wake-foam-proof.mjs
node scripts/run-with-timeout.mjs --max=4 -- node packages/water/test/first-wake-foam-proof.mjs --compat
```

Add `--master` to either command to keep the authored 4K resolution and compare contact lighting
on and off. Set `MARGO_KEEP_FIRST_WAKE_FRAMES=1` to retain the lossless images in
`test-results/first-wake-4k-proof`.

Water reads the opaque hull geometry to place contact foam. ShipWakes supplies the swept bow crest and stern trail. The camera-following water grid uses 0.375 m cells along the channel in the close shots. The wake hull is fitted to the GLB's 68.68 m waterline, with its center 1.02 m aft of the model's midpoint. The 71.9 m overall length includes the rake of the bow above water. The film adds a slow roll around the ship's longitudinal axis at a period consistent with the [2008 IMO Intact Stability Code](https://www.imo.org/en/ourwork/safety/pages/shipdesignandstability-default.aspx). A continuous tracking shot travels down the submerged starboard side to the turning propeller and rudder. Its camera carries a floodlight.

Run `prepare-propeller.py` with Blender in background mode. Pass the source `tripo-vessel.glb` and the destination asset directory after `--`.
