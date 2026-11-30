// The films on margoengine.com/examples/, in the order the page shows them. scripts/build-examples.mjs writes
// site/examples/index.html from this list and builds the hosted ones; scripts/examples-thumbnails.mjs renders each
// picture from the film's own shot file. Plain data: no browser, no imports.
//
// A film is hosted only when the repository holds everything it loads. A film that reads the asset library (or any
// other file git does not hold) has `hosted: null` and the page says "Not hosted yet" (Scott, 2026-11-30: the heavy
// assets stay on the maker's computer until hosting is decided).
//   id      the card's anchor and its thumbnail's name (site/examples/thumbs/<id>.webp)
//   source  the film's entry file or folder in the repository
//   hosted  the page's address under /examples/ and the Vite root and page that build it, or null
//   still   the shot file and probe the thumbnail is a frame of

const showcase = 'examples/showcase-films';
const showcaseFilm = (id, title, group, description, probe, extra = {}) => ({
  id,
  title,
  group,
  description,
  source: `${showcase}/${extra.file ?? id}.js`,
  hosted: null,
  still: { shot: `${showcase}/${extra.file ?? id}.shot.json`, probe },
});
/** A showcase film whose whole scene is in the repository, built from its own page. */
const hostedShowcase = (film, page = film.id) => ({
  ...film,
  hosted: { url: `films/${page}.html`, root: showcase, page: `${page}.html` },
});

/** The page's theme groups, in order. */
export const groups = ['Water and sky', 'City and night', 'Landscape', 'Machines', 'Rooms'];

/** Every film on the page. The first is the one the page opens with. */
export const films = [
  {
    id: 'event-horizon',
    title: 'Event Horizon',
    group: 'Water and sky',
    description: 'A spinning black hole with its disk, bent light and jet. Drag to orbit.',
    source: 'examples/event-horizon',
    hosted: { url: 'event-horizon/', root: 'examples/event-horizon', page: 'index.html' },
    still: { shot: 'tools/shot/shots/eh-long-approach.json', probe: 'near' },
  },
  {
    id: 'the-glass-bench',
    title: 'The Glass Bench',
    group: 'Rooms',
    description: 'An optical test station with a glass lens, a micrometer and a calibration grid.',
    source: 'examples/glass-bench',
    hosted: { url: 'the-glass-bench/', root: 'examples/glass-bench', page: 'index.html' },
    still: { shot: 'examples/glass-bench/shot.json', probe: 'focus-after' },
  },
  hostedShowcase(
    showcaseFilm(
      'the-kiln-shift',
      'The Kiln Shift',
      'Machines',
      'A firing door opens on glowing brick and ceramic vessels.',
      'inside',
    ),
  ),
  hostedShowcase(
    showcaseFilm(
      'the-robot-cell',
      'The Robot Cell',
      'Machines',
      'A robot arm carries a housing through a gauge and seats it.',
      'wide',
      { file: 'robot-cell' },
    ),
    'robot-cell',
  ),
  hostedShowcase(
    showcaseFilm(
      'lantern-courier',
      'Lantern Courier',
      'City and night',
      'A pixel courier carries a lantern up to a workshop.',
      'beat-5',
    ),
  ),
  hostedShowcase(
    showcaseFilm(
      'the-voxel-night-shop',
      'The Voxel Night Shop',
      'City and night',
      'A small repair shop after dark, built from voxels and path traced.',
      'beat-1',
    ),
  ),
  hostedShowcase(
    showcaseFilm('the-paper-aviary', 'The Paper Aviary', 'Rooms', 'Folded paper birds in a bright room.', 'beat-4'),
  ),
  {
    id: 'below-the-swell',
    title: 'Below the Swell',
    group: 'Water and sky',
    description: 'A survey ship, a submarine and two divers at a cable joint on the seabed.',
    source: 'examples/underwater-cable',
    hosted: null,
    still: { shot: 'examples/underwater-cable/shot.json', probe: 'joint' },
  },
  {
    id: 'first-wake',
    title: 'First Wake',
    group: 'Water and sky',
    description: 'A survey ship leaves its berth at dawn and the camera follows her wake.',
    source: 'examples/first-wake',
    hosted: null,
    // Without a baked voyage the page asks for a file that is not there; voyage=live sails it in the page.
    still: { shot: 'examples/first-wake/shot.json', probe: 'stern', query: { voyage: 'live' } },
  },
  showcaseFilm(
    'city-to-street',
    'City to Street',
    'City and night',
    'From a survey of Grant Park in Chicago down to street level.',
    'establishing',
  ),
  showcaseFilm('last-tram', 'Last Tram', 'City and night', 'A tram arrives at North Yard in the rain.', 'wide'),
  showcaseFilm('opening-night', 'Opening Night', 'City and night', 'A crowd arrives at a lit hall.', 'approach'),
  showcaseFilm(
    'the-projectionist',
    'The Projectionist',
    'City and night',
    'A projection booth threads and runs a reel.',
    'gate',
  ),
  showcaseFilm(
    'above-the-treeline',
    'Above the Treeline',
    'Landscape',
    'One rising shot from bunchgrass to the forest edge above a mountain valley.',
    'edge',
  ),
  showcaseFilm(
    'horse-at-the-ridge',
    'Horse at the Ridge',
    'Landscape',
    'A bay horse walks a trail along a ridge.',
    'walk',
  ),
  showcaseFilm(
    'the-observatory-dome',
    'The Observatory Dome',
    'Landscape',
    'A dome opens and its telescope slews across the night sky.',
    'dome',
  ),
  showcaseFilm(
    'the-solar-field',
    'The Solar Field',
    'Landscape',
    'Rows of solar trackers tilt through the afternoon.',
    'array',
  ),
  showcaseFilm(
    'the-village-that-builds-itself',
    'The Village That Builds Itself',
    'Landscape',
    'Road tiles and houses fill a lot by matching open edges.',
    'beat-6',
  ),
  showcaseFilm(
    'inside-turbofan',
    'Inside a Turbofan',
    'Machines',
    'The camera follows the air through a cutaway jet engine.',
    'inlet',
  ),
  showcaseFilm(
    'inside-concert-hall',
    'Inside the Concert Hall',
    'Rooms',
    'From the seats of a concert hall up into its roof framing.',
    'seats',
  ),
  showcaseFilm(
    'inside-a-meteorite',
    'Inside a Meteorite',
    'Rooms',
    'A Martian meteorite as a surface scan, slices and isosurfaces.',
    'surface',
  ),
  showcaseFilm(
    'the-scanned-workshop',
    'The Scanned Workshop',
    'Rooms',
    'A daylight potting bench with two scanned plants.',
    'bench',
  ),
];
