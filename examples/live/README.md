# The films page

[margoengine.com/examples](https://margoengine.com/examples/) lists the films made with Margo Engine. The page is static
HTML: every card and list entry is in the file, and script only adds search. Its design notes are in
[DIRECTION.md](DIRECTION.md).

| File | What it does |
| --- | --- |
| [films.mjs](films.mjs) | The list: title, group, one sentence, source, the live page or none, and the shot file frame used as the picture |
| [scripts/build-examples.mjs](../../scripts/build-examples.mjs) | Writes `site/examples/index.html`; `npm run build:site` also builds the live films into `site/dist/examples/` |
| [scripts/examples-thumbnails.mjs](../../scripts/examples-thumbnails.mjs) | Renders each picture from the film's own shot file |

After changing the list, write the page again, from the repository root:

```sh
node scripts/build-examples.mjs
```

Render a picture again after a film changes (packages built first with `npm run build:packages`, ffmpeg with libwebp on
the PATH):

```sh
node scripts/examples-thumbnails.mjs the-kiln-shift
```

## Which films run on the site

A film is live only when the repository holds everything it loads. The others read models and textures that are never
committed: they live in the asset library on the maker's computer (`MARGO_ASSET_LIBRARY`, served locally at
`/asset-library/`), and the page lists them as "Not hosted yet". Nothing uploads those files anywhere.

To render the picture of a film that needs them, set `MARGO_ASSET_LIBRARY` first. First Wake still reads
`examples/first-wake/assets/` (ignored by git), so copy the library's `underwater-first-wake` files there for the
render and remove them afterwards.

`tests/examples-page.test.js` fails when the committed page is stale, a shot file's film is missing from the list, a
picture is not a probe of its film, or a live film reaches for a file git does not hold.
