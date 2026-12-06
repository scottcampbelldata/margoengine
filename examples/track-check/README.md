# Track check

The whole-scene check of `@margoengine/vehicles/track`: a 420 m reverse curve (radius about 280 m each way) climbing
1 in 90 with cant through each curve, the `RailTrack` the rail physics would run, built as an 1880s American railway
(`?era=`, default `us-1880-standard-light`; `?seed=` varies every sleeper). `trackGround` grades the rolling natural
ground into a formation with cut and fill slopes, `heightfieldTerrain` draws that same ground, and `buildTrack` builds
the track on it; `trackFindings` must return nothing before anything draws. The track is parsed in memory by
`@margoengine/gltf/pbr`, `installWear` shows each material's scanned base (CC0 Poly Haven scans, `TRACK_SCANS`) with
its wear masks over it, `lodSwitch` switches its levels and `bindGLTFCollisionSurfaces` gives it collision.

Its sleepers are the track kit's library parts (asset library `track/kit/sleeper/<id>/`, installed by the
track-kit jobs; `?kit=` names another root, `?kit=none` keeps the generated sleepers): `buildTrack` picks one per
sleeper by its seeded state and `placeTrackKit` draws them as instances. The ground is the graded terrain under a dry
soil scan (`brown_mud_dry`) with `GrassScatter` grass up to the ballast toe (`trackCorridor` as a kept-clear path),
(the shot renders with `kit: none` until KB-TRACK-KITCONTACT1 binds the library sleepers as solver boundaries), lit by the sky's sun and environment with `Shadows`, `GTAO`, an AgX `Tonemap` and `SMAA`, at 4x MSAA.

The camera reads the route: rail level running ahead, three-quarter beside the line, then wide (`?seconds=`, default 12).

The scans live in the asset library, never in git. Fetch them once on the machine whose library the page server serves,
then render the shot as a render-runner job (never on the laptop):

```sh
node examples/track-check/assets.mjs                 # <library>/track/textures/<id>/<id>_{diff,nor_gl,disp}_1k.jpg
node tools/shot/cli.mjs examples/track-check/shot.json --once
```

`?scans=` names another scan root.
