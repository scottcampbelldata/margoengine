# Library check

One library asset on terrain under a sky: the whole-scene check that what the library takes in (the Blender add-on's
library export, `tools/asset-import.mjs`) draws in an engine scene. The page loads the folder named by `?asset=`
(an `asset.json` beside its parts) through `@margoengine/scenes/library` `loadLibraryAsset` with
`@margoengine/gltf/pbr` `loadGLTF`, so the library asset rule holds at load. The asset stands on its origin on a gentle
terrain (`@margoengine/terrain` `heightfieldGeometry`, `TerrainColors`) under `@margoengine/sky`, its `_lodN` groups
switched by `lodSwitch`, and the camera circles it once over `?seconds=` (default 8).

On the dev PC the add-on's Blender test keeps the asset it cleaned, and the shot renders it:

```sh
node tools/blender-run.mjs tools/blender-addon/tests/blender_library.py --keep   # $MARGO_FILM_CACHE/library-check/lamp-post
node tools/shot/cli.mjs examples/library-check/shot.json --once                   # /film-cache/library-check/lamp-post/
```

Both run as render-runner jobs (`tools/shot/queue.mjs`), never on the laptop. Any other asset folder the dev server
serves works the same way: `examples/library-check/index.html?asset=/asset-library/<folder>/`.
