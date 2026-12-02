// Supply-chain record for every published package: runtime npm dependencies (direct and
// transitive, from package-lock.json), third-party code shipped inside our tarballs, the licence obligations that
// come with it, and the asset credits of the site and examples. Writes THIRD-PARTY-NOTICES.md; re-run before every
// release (docs/releasing.md):
//   node scripts/supply-chain.mjs          rewrite THIRD-PARTY-NOTICES.md
//   node scripts/supply-chain.mjs --check  exit 1 when the file is stale or a rule below is broken
// Rules: every published manifest has license/files/exports/sideEffects and is not private; every
// external runtime dependency or peer has a reason in WHY, a licence on ALLOWED (or a named exception), no install
// script, no deprecation, a registry.npmjs.org URL with an integrity hash, and is imported by the package's code
// (a build-time tool listed as a runtime dependency fails). npm audit needs the registry, so it is a release step,
// not part of this offline check.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(join(root, path), 'utf8');
const json = (path) => JSON.parse(read(path));
export const OUTPUT = 'THIRD-PARTY-NOTICES.md';
const ADDENDA_MARKER = '<!-- Asset notice addenda: retained verbatim by scripts/supply-chain.mjs. -->';
const LEGACY_END =
  'uses it through a Python virtual environment of your own, for the by-hand WebTransport proof only. It is never shipped.\n';

/** Keep separately authored asset credits without accepting stale generated records. */
export function noticeAddenda(current) {
  const text = current.replaceAll('\r\n', '\n');
  if (!text) return '';
  const marker = text.indexOf(ADDENDA_MARKER);
  if (marker >= 0) return text.slice(marker + ADDENDA_MARKER.length).replace(/^\n/, '');
  const end = text.indexOf(LEGACY_END);
  if (end < 0) throw new Error('Cannot locate the generated notice boundary; refusing to discard existing credits');
  return text.slice(end + LEGACY_END.length);
}

/** Licences any runtime dependency may carry without review. */
const ALLOWED = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'Zlib', '0BSD']);
/** Reviewed exceptions: package -> licence it may carry (see the obligations section of the output). */
const EXCEPTIONS = { 'web-ifc': 'MPL-2.0' };

/** Why each external runtime dependency or peer exists. A new one fails --check until it is added here. */
const WHY = {
  'web-ifc': 'IFC (BIM) parser; the app installs and initializes it, the package only reads its output',
  react: 'React component bindings for the stage',
  'react-dom': 'React DOM root and portal rendering for scene and HTML components',
  scheduler: 'React DOM scheduling dependency',
};

/**
 * Third-party code inside our own tarballs (not npm dependencies). `notices` are tarball paths that must ship
 * (tests/supply-chain.test.js checks the packed file lists); `source` is where the copy comes from in this repo.
 */
export const BUNDLED = [
  {
    package: '@margoengine/brep, @margoengine/cad',
    component: 'JT Data Format data structures and operators (Siemens JT File Format Reference, ISO 14306)',
    licence:
      'Siemens JT Data Format Reference Intellectual Property License Terms; patents royalty-free under the Siemens JT Data Format Reference Patent Clarification Notice',
    files: 'brep: dist/jt/*.js (the JT reader); cad: dist/workers/cad-runtime.js, which bundles it',
    source:
      'packages/brep/src/jt: written for Margo from the published JT File Format Reference and ISO 14306; no Siemens code',
    modified: 'not applicable: no third-party code, the format is read as the reference describes it',
    notices: ['NOTICE'],
  },
  {
    package: '@margoengine/decoders',
    component: 'Draco 3D decoder (Google)',
    licence: 'Apache-2.0',
    files: 'dist/draco/draco_decoder.wasm, dist/draco/draco_wasm_wrapper.js',
    source:
      'packages/decoders/vendor/draco: Draco 1.5.6 official glTF decoder, https://www.gstatic.com/draco/versioned/decoders/1.5.6/ (draco_decoder_gltf.wasm sha256 a680d927bed9cb864ddbd63521868891af2bfbe755092761b4837487618df8ac, draco_wasm_wrapper_gltf.js sha256 8bb2952d2ba7d67e1414f8df819410cb0434a666be53f671fff75f68843d76f6), byte-identical',
    modified: 'no',
    notices: ['dist/THIRD-PARTY-NOTICE.md', 'dist/LICENSE-Apache-2.0.txt'],
  },
  {
    package: '@margoengine/decoders',
    component: 'Draco 3D full decoder (Google)',
    licence: 'Apache-2.0',
    files: 'dist/draco-full/draco_decoder.wasm, dist/draco-full/draco_wasm_wrapper.js',
    source:
      'packages/decoders/vendor/draco-full: Draco 1.5.6 official full decoder, https://www.gstatic.com/draco/versioned/decoders/1.5.6/ (draco_decoder.wasm sha256 c55a594e8ffd18426d36b27fea9618af3df5e173640a3e56d46f09d76f0574f2, draco_wasm_wrapper.js sha256 e8049906ef3f8f75d3456c22a3f31bfdfe5b5b5bd09ccdec613b9e9a49d554d8), byte-identical',
    modified: 'no',
    notices: ['dist/THIRD-PARTY-NOTICE.md', 'dist/LICENSE-Apache-2.0.txt'],
  },
  {
    package: '@margoengine/decoders',
    component: 'jxl-oxide JPEG XL decoder (Wonwoo Choi)',
    licence: 'MIT OR Apache-2.0',
    files: 'dist/jxl/jxl_oxide_wasm_bg.wasm, dist/jxl/jxl_oxide_wasm.js',
    source:
      'packages/decoders/vendor/jxl: jxl-oxide-wasm 0.12.6 from npm, https://www.npmjs.com/package/jxl-oxide-wasm/v/0.12.6 (jxl_oxide_wasm_bg.wasm sha256 3336f3abd4a04fccc437e7a84f12d4b63c12f302044110867f99be14c4c75a69, jxl_oxide_wasm.js sha256 d9a314abc55d167e94e2d995ce6ab5276f86ef9de41f06df11fef3acf55ff6b7), byte-identical',
    modified: 'no',
    notices: ['dist/THIRD-PARTY-NOTICE.md', 'dist/LICENSE-Apache-2.0.txt', 'dist/jxl/LICENSE-MIT'],
  },
  {
    package: '@margoengine/decoders',
    component: 'Basis Universal transcoder (Binomial LLC)',
    licence: 'Apache-2.0',
    files: 'dist/basis/basis_transcoder.wasm, dist/basis/basis_transcoder.js',
    source:
      'packages/decoders/vendor/basis: Basis Universal v1_50_0_2 official WebGL transcoder, https://github.com/BinomialLLC/basis_universal/tree/v1_50_0_2/webgl/transcoder/build (basis_transcoder.wasm sha256 6cf17dc889352c42e9acf8897107978d127005fe3386c36a0e3845e27967630a, basis_transcoder.js sha256 8478b5b6d6b74e7d3082b89f6417321d8d1dc0307f2b30d4484bb11b441696a1), byte-identical before the build step',
    modified:
      'the .js glue only: scripts/static-embind.js swaps two `new Function` generators for closures; the file states it in its first line',
    notices: ['dist/THIRD-PARTY-NOTICE.md', 'dist/LICENSE-Apache-2.0.txt'],
  },
  {
    package: '@margoengine/post, @margoengine/tonemap',
    component:
      'Colour-transform references: AgX (Troy Sobotka, Eary Chow), ACES filmic curve (Krzysztof Narkowicz), Khronos PBR Neutral; the ACES 1.x style fit written for Margo',
    licence:
      'attribution (formulas and constants; agx.test.js re-derives every AgX matrix and constant, aces.test.js measures the own ACES fit against its sample table)',
    files:
      'AgX/ACES shader code: AgX and the Narkowicz curve also compiled into post (ImagePost) and voxel-pathtracer from packages/shared; the own ACES fit only into tonemap',
    source: 'packages/shared/agx.js, packages/shared/aces.js, packages/tonemap/src/shaders.ts',
    modified: 're-derived; ACES fit written for Margo',
    notices: ['NOTICE.md'],
  },
  {
    package: '@margoengine/sciviz',
    component:
      'Standard colour-map tables: viridis, magma, inferno, plasma (Smith and van der Walt); cividis (Nuñez, Anderton and Renslow 2018)',
    licence: 'CC0-1.0 (all five published data tables)',
    files: 'colormap shared dist chunk (src/tables.ts: data only, 256 colours per map)',
    source:
      'https://github.com/BIDS/colormap/blob/master/colormaps.py (CC0); PLOS ONE 13(7): e0199239 supporting file S2, https://doi.org/10.1371/journal.pone.0199239.s002 (CC0)',
    modified: 'published decimal values preserved as plain numeric RGB rows',
    notices: ['NOTICE.md'],
  },
  {
    package: '@margoengine/sky',
    component:
      "Mars magnitude correction tables (Mallama 2007, Icarus 192; Mallama and Hilton 2018, Eq. 6), recovered from JPL Horizons' Mars magnitudes",
    licence:
      'public-domain facts: JPL Horizons output is United States government work, and the tables were fitted by least squares from 18,786 Horizons magnitudes, not copied; no notice is required',
    files: 'dist/astro.js (src/astro.ts: 72 numbers, thousandths of a magnitude)',
    source:
      'https://ssd.jpl.nasa.gov/api/horizons.api observer tables for Mars (COMMAND 499, CENTER 500@399, QUANTITIES 9,14,15,19,20,24,44), 1985 to 2045; derivation and residuals in docs/limits.md',
    modified:
      'derived: least-squares fit, every entry within 0.00004 of a thousandth; checked against the eight values Mallama 2017 (arXiv:1609.05048) prints; origin stated in src/astro.ts',
    notices: [],
  },
  {
    package: '@margoengine/ifc',
    component:
      "IFC class inheritance (entity names and their SUBTYPE OF parents under IfcObjectDefinition) and the enumeration types of the predefined property sets' attributes, of IFC4 ADD2 TC1 and IFC4X3 ADD2, from the buildingSMART International EXPRESS schemas",
    licence:
      'buildingSMART technical documentation terms (the IFC4 and IFC4X3 files may be used in software development or translated into another computer language with full attribution); nothing is derived from the IFC2X3 TC1 file, which reserves all rights',
    files:
      'dist/query.js (src/schema-tree.ts: class names and parents only) and the readIFCData chunk (src/predefined-enums.ts: attribute and enumeration names only); no definitions, rules or text',
    source:
      'https://github.com/buildingSMART/Standards-builds IFC/RELEASE/IFC4/ADD2_TC1/EXPRESS/IFC4.exp, IFC/RELEASE/IFC4_3/HTML/IFC4X3_ADD2.exp',
    modified:
      'derived: packages/ifc/scripts/schema-tree.mjs extracts each SUBTYPE OF link and each enumerated attribute of an IfcPreDefinedPropertySet subtype; the EXPRESS files are not shipped',
    notices: ['NOTICE.md'],
  },
];

/** Credits for the assets the site, demos and examples use. None of these files is in an npm tarball. */
const ASSETS = [
  [
    'examples/demo-audio/README.md',
    "First Wake's soundtrack: seven Freesound recordings (clif_creates, Alex_hears_things, edfrederick, Pfannkuchn twice, Suhuy, blaukreuz), each CC0 1.0. `examples/demo-audio/sources.json` records the source page and preview URL of each. The previews are fetched into the git-ignored `examples/demo-audio/recordings/` on first use, then trimmed, filtered and faded; they are never committed or shipped.",
  ],
  [
    'packages/ifc/tests/fixtures/bcf/NOTICE.md',
    'buildingSMART BCF-XML test cases for the ifc /bcf tests: ten .bcf archives (BCF 3.0 and 2.1 visualization and markup cases) and the Architectural.ifc they were made on, from https://github.com/buildingSMART/BCF-XML (release_3_0, Test Cases), (c) buildingSMART International Ltd., CC BY-ND 4.0, redistributed verbatim (renamed only) with the SHA-256 of each file in NOTICE.md, checked by packages/ifc/tests/fixtures-verbatim.test.js. Standard test data only, no BCF source code read or copied; never shipped.',
  ],
  [
    'packages/ifc/tests/fixtures/ids/NOTICE.md',
    'buildingSMART IDS 1.0 test cases for the ifc /ids tests: the 334 .ids and .ifc pairs (attribute, classification, entity, ids, material, partOf, property, restriction and tolerance) from https://github.com/buildingSMART/IDS (development, Documentation/ImplementersDocumentation/TestCases), (c) buildingSMART International Ltd., CC BY-ND 4.0, redistributed verbatim (same names and folders) with the SHA-256 of each file in NOTICE.md, checked by packages/ifc/tests/fixtures-verbatim.test.js. Standard test data only, no IDS checker source code read or copied; never shipped.',
  ],
  [
    'packages/loaders/tests/fixtures/materialx-examples/NOTICE.md',
    'MaterialX example materials for the loaders toGraph test (KB3108): the 26 .mtlx files of resources/Materials/Examples of the MaterialX project at tag v1.39.5 (Academy Software Foundation, Copyright Contributors to the MaterialX Project), https://github.com/AcademySoftwareFoundation/MaterialX/tree/v1.39.5/resources/Materials/Examples, unmodified; Apache-2.0, licence text beside them in LICENSE.txt; Git blob and SHA-256 of each file in NOTICE.md. Standard sample data only, no MaterialX source read or copied; never shipped.',
  ],
  [
    'packages/loaders/tests/fixtures/materialx-reference/NOTICE.md',
    'MaterialX reference bakes (KB3108): our own test documents and images, each baked to a texture by the MaterialX 1.39.5 baker from PyPI (Academy Software Foundation, Apache-2.0) run as a black box by packages/loaders/tests/oracle/materialx-bake.py; the baked documents and PNGs are MaterialX output on Margo data. Never shipped.',
  ],
  [
    'examples/assets/sciviz/stream/source.json',
    'Batch 177 live data: unmodified USGS Earthquake Hazards Program all_day GeoJSON snapshot, US government public domain, credit USGS. Official feed https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson and format https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php. Original generated time, count, SHA-256 and preparation are recorded in source.json and prepare.mjs. Standard data only under the standard-file exception, excluded from package tarballs; no external implementation files copied.',
  ],
  [
    'examples/assets/sciviz/charts-extra/source.json',
    'Batch 177 specialised charts: NOAA ISD-lite JFK January 2023 winds from the NOAA Open Data Dissemination bucket, and US EIA Monthly Energy Review 2023 annual primary energy by source and sector, tables 2.2 through 2.6. US government public-domain data, credit NOAA and US Energy Information Administration. Original source URLs, SHA-256 hashes and reductions are in source.json and prepare.py. Reduced standard data only, excluded from package tarballs; no implementation code copied.',
  ],
  [
    'examples/assets/sciviz/stats/source.json',
    'Batch 177 statistical charts: NOAA GHCN Central Park USW00094728 daily TMIN/TMAX for 2020, US government public domain (https://www.ncei.noaa.gov/pub/data/ghcn/daily/all/USW00094728.dly). NASA Exoplanet Archive public PSCompPars table snapshot 2026-05-30, pinned data-only mirror hannahrvs/Planetary-Composite-Data commit a0d5fee61a002a349ea9d72fa450d5310b7c5947; source and reduction hashes in source.json. NASA TAP returned HTTP 503 on both official hosts, so no live-result claim is made. Credit NASA Exoplanet Archive / NExScI / Caltech, https://exoplanetarchive.ipac.caltech.edu/docs/acknowledge.html. Only reduced standard scientific data are included under the standard-file exception; no notebook or implementation files were read/copied. Excluded from package tarballs.',
  ],
  [
    'examples/assets/sciviz/contour2d/source.json',
    'Batch 177 climate contour demo: reduced NOAA OISST 2024-01-01 (US government public domain, https://www.ncei.noaa.gov/products/optimum-interpolation-sst) and ECMWF ERA5 500 hPa geopotential 2020-01-01 via WeatherBench 2 (https://weatherbench2.readthedocs.io/en/latest/data-guide.html, Copernicus terms https://storage.googleapis.com/weatherbench2/datasets/era5/LICENSE, CC BY 4.0 https://apps.ecmwf.int/datasets/licences/general/). Frozen JSON hashes, units, source URLs, transformations and the required Copernicus attribution are beside the data. No implementation files copied; reduced standard scientific data only, excluded from package tarballs.',
  ],
  [
    'packages/xr/tests/fixtures/hands/LICENSE',
    '`packages/xr/tests/fixtures/hands/{left,right}.glb` are standard WebXR Input Profiles model data, permitted by the standard-file exception. Pinned source: https://cdn.jsdelivr.net/npm/@webxr-input-profiles/assets@1.0.20/dist/profiles/generic-hand/left.glb and https://cdn.jsdelivr.net/npm/@webxr-input-profiles/assets@1.0.20/dist/profiles/generic-hand/right.glb. Licence: MIT, Copyright (c) 2019 Amazon, full text beside the models in LICENSE. Licence declaration: https://github.com/immersive-web/webxr-input-profiles/blob/main/packages/assets/README.md and https://github.com/immersive-web/webxr-input-profiles/blob/main/packages/assets/LICENSE.md. SHA256 left bc67783144944ea1cda54d9247885825ea5fb9d4651469fe7d00be517a5c2b87; right 291790c14f7f88a7f9bd35330c47392ed8e8d395ae6728f4bb7089f1bc1f2b96. Assets are test data only; no external implementation code is included or read.',
  ],
  [
    'packages/mcp/tests/fixtures/index.json',
    'Batch 267 optional asset-proof downloads are not redistributed. packages/mcp/tests/assets-prepare.mjs obtains standard glTF Sample Assets metadata, Triangle.gltf/Triangle.bin (Marco Hutter, 2017, CC0-1.0), Poly Haven WoodenTable_02, venice_sunset, aerial_rocks_04 (CC0-1.0, https://polyhaven.com/license), and an ambientCG bricks material (CC0-1.0, https://docs.ambientcg.com/license/). Original URLs, authors when supplied, licence URLs and SHA-256 hashes are recorded with each ignored test-results/mcp-assets-proof download. No external implementation code or files are included in Margo packages.',
  ],
  [
    'examples/assets/3d-tiles/NOTICE.md',
    'Batch 239 job 5 standard test asset exception: examples/assets/3d-tiles/EXT_structural_metadata/PropertyAttributesPointCloud (tree .gltf, .bin and MetadataSchema.json) and SimplePropertyTexture (.gltf with embedded PNG), CesiumGS 3d-tiles-samples commit a30bfdf2d6cc55f4c3078e8aea3a793af6ebfd56, CC0 1.0. Source links and exact SHA-256 hashes are recorded in examples/assets/3d-tiles/NOTICE.md. Test data only, excluded from package tarballs; no implementation or README files copied.',
  ],
  [
    'packages/mcp/tests/fixtures/index.json',
    'Batch 267 redistributes a 3.9 MB subset of standard CC0 asset-proof data only in packages/mcp/tests/fixtures; test data is excluded by the package files whitelist. packages/mcp/tests/assets-prepare.mjs obtains standard glTF Sample Assets metadata, Triangle.gltf/Triangle.bin (Marco Hutter, 2017, CC0-1.0), Poly Haven WoodenTable_02, venice_sunset, aerial_rocks_04 (CC0-1.0, https://polyhaven.com/license), and an ambientCG bricks material (CC0-1.0, https://docs.ambientcg.com/license/). Original URLs, authors, licence URLs and original download inventories are recorded in packages/mcp/tests/fixtures/index.json; each distributed file has its byte count and SHA-256. Optional network refresh records the complete downloads under ignored test-results/mcp-assets-proof. No external implementation code is included. ## NASA TMR flat-plate solution data (batch 172 pipeline demo)',
  ],
  [
    'packages/sky/test/fixtures/horizons/horizons.json',
    'Orrery accuracy reference: JPL Horizons state vectors (ephemeris DE441) of the eight planets (heliocentric) and the Moon (geocentric) in the ecliptic and equinox of J2000 at 51 dates from 1800 to 2050, retrieved 2026-11-13 from the Horizons API (https://ssd.jpl.nasa.gov/horizons/) by packages/sky/test/fixtures/horizons/fetch-horizons.mjs, which records the query. US Federal Government public-domain data, numbers only, unmodified; used by packages/sky/test/ephemeris.test.js to measure @margoengine/sky/ephemeris, no endorsement. No implementation copied.',
  ],
  [
    'examples/assets/sciviz/tmr-tet.json',
    'NASA TMR CFL3D SA flat-plate eddy-viscosity solution, https://www.nasa.gov/wp-content/uploads/2025/11/mut-contours-cfl3d-dat.zip , reference https://tmbwg.github.io/turbmodels/flatplate_sa.html . US Federal Government public-domain data, modified demo only, no endorsement. scripts/prepare-sciviz-tetvolume.py retains original sampled scalar values, treats original cell centres as reconstruction nodes, exaggerates height 12x and extrudes a span-invariant 2D field into 6048 conforming tetrahedra. Metadata records the original zip and every little-endian binary SHA256. No solver, reader or companion implementation copied.',
  ],
  [
    'examples/assets/sciviz/nexrad-curvilinear.json',
    'NOAA NEXRAD Level II KTLX20130520_201643_V06.gz, US Federal Government public-domain radar observations, https://unidata-nexrad-level2.s3.amazonaws.com/2013/05/20/KTLX/KTLX20130520_201643_V06.gz . Clean-room offline Message 31 preparation in scripts/prepare-sciviz-mapped.py retains actual measured ray geometry, six distinct elevations, 3-degree radial stride and 2-km gate stride from 10 to 110 km. Invalid gates remain NaN. Modified demo data only, no endorsement; original/subset/point SHA256 in the JSON. No decoder or other implementation copied.',
  ],
  [
    'examples/assets/sciviz/woa23-shell.json',
    'NOAA World Ocean Atlas 2023 1991-2020 annual analysed temperature, https://www.ncei.noaa.gov/data/oceans/woa/WOA23/DATA/temperature/csv/decav91C0/1.00/woa23_decav91C0_t00an01.csv.gz , R. A. Locarnini et al., https://doi.org/10.25923/54bh-1613 . US Federal Government public-domain data. Modified five-degree/11-depth demo subset, duplicated longitude seam and unchanged temperature values with NaN land/missing masks. Display shell thickness exaggerated 231.67x; no NOAA endorsement. Source and output SHA256 recorded beside the binary. No implementation copied.',
  ],
  [
    'examples/assets/sciviz/pipeline/source.json',
    'File: examples/assets/sciviz/pipeline/cf-plate.dat. NASA Turbulence Modeling Resource, SA flat plate, CFL3D and FUN3D surface skin-friction solutions. Source: https://tmbwg.github.io/turbmodels/FlatPlate/SA/cf_plate.dat ; description https://tmbwg.github.io/turbmodels/flatplate_sa.html . US government public-domain data under NASA media usage guidance, https://www.nasa.gov/nasa-brand-center/images-and-media/ . Original bytes retained; source.json records SHA-256 and zone counts. Demo selects the 447 FUN3D samples. No NASA endorsement is implied.',
  ],
  [
    'packages/sprites/tests/fixtures/dragonbones/SOURCE.txt',
    'DragonBones sample exports (Dragon, mecha_1406, mecha_1502b, you_xin body, bounding_box_tester `_ske.json` and `_tex.json`) from the DragonBonesJS demo resources, commit 64b6c69ae35777c2404be68c9192e2c56906079e, https://github.com/DragonBones/DragonBonesJS/tree/64b6c69ae35777c2404be68c9192e2c56906079e/Egret/Demos/resource , downloaded unchanged 2026-11-15. MIT, Copyright (c) 2012-2025 The DragonBones team and other contributors; full text in LICENSE beside the fixtures, SHA-256 of each file in SOURCE.txt. JSON test data only under the AGENTS.md standard-file exception: no texture images, runtime or editor code are included or were read. DragonBones is a project of the DragonBones team; no affiliation or endorsement.',
  ],
  [
    'packages/sprites/tests/fixtures/trees/SOURCE.txt',
    'Animated tree JSON/atlas/PNG test assets by Pawel Wojciechowicz (Cat-astrophe Games), uploaded by michalis on 2018-08-29: https://opengameart.org/content/cge-trees-in-spine ; downloaded unchanged from https://opengameart.org/sites/default/files/trees_2.zip . GNU GPL version 2 or later, as the original SOURCE.txt states; full GPL 2 text is COPYING.txt beside the fixtures, from the standard SPDX license-list-data text/GPL-2.0-or-later.txt (https://raw.githubusercontent.com/spdx/license-list-data/main/text/GPL-2.0-or-later.txt). Isolated standard test assets under the AGENTS.md exception, never runtime code or packaged library contents. Spine is a trademark of Esoteric Software LLC; format compatibility implies no affiliation or endorsement. Independent reader, no Spine Runtimes source used; user artwork retains its own rights.',
  ],
  [
    'packages/physics/tests/fixtures/cdip-100-storms.json',
    "Coastal Data Information Program (CDIP), Scripps Institution of Oceanography, station 100 Torrey Pines Outer, deployment 100p1_d17 (Datawell Waverider), https://thredds.cdip.ucsd.edu/thredds/dodsC/cdip/archive/100p1/100p1_d17.nc , retrieved 2026-11-29. Two 3 hour records (from 2021-01-26 06:30 and 2020-11-09 02:30 UTC): 13,824 vertical displacements each at 1.28 Hz in whole centimetres (the archive's 0.01 m resolution), and the mean of the six half-hour band energy densities, bandwidths and a1, b1, a2, b2 moments over each record, with the reported Hs and Tz. CDIP data are freely available; data furnished by the Coastal Data Information Program, funded by the U.S. Army Corps of Engineers and the California Division of Boating and Waterways. Measured data only; test data, never shipped in a package tarball.",
  ],
  [
    'packages/physics/tests/sea-slopes.test.js',
    'C.-A. Guerin, V. Capelle and J.-M. Hartmann, "Revisiting the Cox and Munk wave-slope statistics using IASI observations of the sea surface", 2023, https://arxiv.org/abs/2210.05456 , licence CC BY 4.0, retrieved 2026-11-29. Taken: Table 1\'s mean square slopes up and across the wind (100 mu, 100 mc) at 25 wind speeds from 3 to 15 m/s, and the 16 % to 10 % spread of one observation\'s slopes stated in section 6.3. Measured data only; test data, never shipped in a package tarball.',
  ],
  [
    'packages/water/test/data/README.md',
    'NOAA National Data Buoy Center station 46042 standard meteorological observation, 2023-01-01 00:00 UTC. Two original headers and one row from https://www.ndbc.noaa.gov/view_text_file.php?filename=46042h2023.txt.gz&dir=data/historical/stdmet/; retrieved 2026-11-09. United States government public-domain data (https://www.weather.gov/disclaimer). The FFT correctness demo uses the recorded 17.2 m/s wind from 314 degrees; fetch is authored and missing wave values are not used. Test data only, never shipped in a package tarball.',
  ],
  [
    'packages/biomes/tests/fixtures/erosion-dem.json',
    'Test-only 2048x2048 Mount Rainier elevation from 64 unmodified Mapzen Terrain Tiles Terrarium PNGs, zoom 13, x 1320..1327 and y 2880..2887, https://s3.amazonaws.com/elevation-tiles-prod/terrarium/13/{x}/{y}.png (8,162,734 source bytes, downloaded 2026-11-09). United States 3DEP and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey, public domain; Mapzen attribution https://raw.githubusercontent.com/tilezen/joerd/master/docs/attribution.md. The manifest pins each URL, byte count and SHA-256; erosion-dem-crop.json contains an owned 16x16 integer-millimetre crop. Tiles are joined without resampling and rounded to millimetres by Margo code, not a USGS-endorsed modification. Original tiles stay in ignored development inputs, no data ships in package tarballs, and no terrain service implementation or paper code is copied.',
  ],
  [
    'docs/whitepaper/results/batch-99-parity-gamma-20261109.json',
    'Own numerical observations of external MagicaVoxel 0.99.7.2 win64, by ephtracy, https://ephtracy.github.io/mv_main.html. Free use; distribution in other packages prohibited. Official release archive SHA-256 58320b90be00742cac2984ac6ddcc2cdd773d0b18a4212a1560b52b082e4d873, executable 7657e4c00de35f5272eec5b8d513b36b4e0767bb941668aa37677f3f9a3d4162. Only a black-box tool; executable, shaders and rendered PNGs stay outside Margo. No implementation read or copied. Calibration .vox files are Margo-authored stand-ins.',
  ],
  [
    'packages/procedural/test/fixtures/caves/reference.json',
    'Natural Earth v5.1.2 1:110m land GeoJSON, public domain, Nathaniel Vaughn Kelso and Tom Patterson; https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_110m_land.geojson; SHA-256 9e0729ee253ca7d7a5c4ae9395fb1902264c5377c52e224d13dd85010e2835d9. Original 138160-byte standard geographic test fixture, never shipped in npm. Terms: https://www.naturalearthdata.com/about/terms-of-use/. Own Madagascar rasterization and scalar automaton; no implementation copied.',
  ],
  [
    'packages/procedural/test/fixtures/buildings/facade-reference.json',
    'Own numeric observations of four annotated windows in CMP Facade Database base/cmp_b0001, Radim Tylecek and Radim Sara (2013), https://cmp.felk.cvut.cz/~tylecr1/facade/. Publisher CC BY-SA, no version stated. Original archive, photo and XML downloaded but never redistributed; all SHA-256, observation ordinals and calibration method recorded in the fixture. No external code.',
  ],
  [
    'packages/procedural/test/fixtures/buildings/reference.json',
    'Own envelope measurements from the real Ville de Montreal two-building CityJSON tutorial sample: https://www.cityjson.org/tutorials/files/twobuildings.city.json, SHA-256 a713f41252f1a1430698160f697123e70db81476a83b5ec1921c61cc6a9bd51c. CC-BY-4.0 (Quebec); licence and provenance links in the fixture. The byte-identical 48488-byte standard tutorial sample and our numeric measurements are committed as test-only fixtures, never shipped in npm. No implementation or image redistributed.',
  ],
  [
    'packages/decoders/native/draco/tests/fixtures/NOTICE.md',
    'unshipped batch-133 development fixtures: 305 Draco connectivity extracts, seven full Google standard Draco inputs two ABeautifulGame compressed bufferViews and one CarConcept compressed bufferView (car-concept-body.drc, CC BY 4.0) from pinned Khronos glTF-Sample-Assets, independent Cesium standard glTF assets and Google Draco standard test data, plus Margo-made syntax/seam specimens, 2160 predictive EdgeBreaker cases, 258 historical predictor-3 cases (legacy-uv.bin) and public-API oracle output. Per-file source/grant URLs and SHA-256 in docs/whitepaper/results/batch-133-corpus-manifest.json. CC0, CC-BY-4.0, Apache-2.0 and named per-model grants in the notice; BrainStem (Poser EULA) and VirtualCity (3DRT License for Testing) retain restricted/test-only grants and are not generally redistributable models; their bufferViews are measured only from a maintainer-side copy rebuilt from the manifest URLs and are never committed. Never runtime assets; no codec implementation copied or read',
  ],
  [
    'packages/procedural/test/fixtures/textures/structural-reference.json',
    'Our numerical joint-centre measurements from Lefebvre and Poulin, Analysis and Synthesis of Structural Textures, Graphics Interface 2000, Fig.1(d), https://graphicsinterface.org/wp-content/uploads/gi2000-12.pdf. Source PDF SHA-256, method and uncertainty in the fixture. Original paper/JPEG remain outside shipped files; no image or implementation redistributed. Factual measurements only, with author/title attribution.',
  ],

  [
    'scripts/support/external-test-assets.json',
    'required outside standard test inputs, each with source, size, SHA-256 and licence; never shipped. The complete PotreeConverter lion_takanawa_normals folder is 80 files / 6157310 bytes at potree/potree 5636cd471d9eb464969e758be45c44d7613d3859, BSD-2-Clause (Markus Schütz, repository LICENSE); 341989 points in all 77 nodes. Per-file hashes are in the manifest and provenance in packages/points/tests/fixtures/NOTICE.md; only standard data, no implementation. Includes the 8080-byte BoxTextured Blender 5.1 USDZ conversion hosted by Needle at https://asset-explorer.needle.tools/downloads/BoxTextured.glb.blender.usdz, SHA-256 b63a1ec0d388b5ffe22fc65812ad0e91a28eefb5c4d552fe86417685d356a6ab. Original BoxTextured by Cesium, 2017, CC-BY-4.0 with trademark limitations (https://asset-explorer.needle.tools/BoxTextured). Only the converted standard model is downloaded; no engine code or conversion implementation is read or copied',
  ],
  [
    'packages/procedural/test/fixtures/sdf/NOTICE.md',
    'Dual-contouring reference: unmodified Khronos glTF Sample Assets Box.glb, copyright 2017 Cesium, CC-BY-4.0; source, licence and SHA-256 in the linked notice. Test-only standard asset, never shipped.',
  ],
  [
    'scripts/fetch-readme-assets.mjs',
    'README runner external standard samples, downloaded outside the repository with SHA-256 checks: fifteen families reuse the source/author/licence records in packages/loaders/tests/real-files/manifest.json (NASA public domain; dolphin MD2 sample-file grant; AMF MIT; PDB CC0; KMZ CC-BY-4.0; Lottie Apache-2.0; STL BSD-3-Clause; SVG and TMX public domain; 3MF BSD-2-Clause; COLLADA Khronos MIT-style; OBJ/MTL and seven PNG companions Apache-2.0; LAS/WDP BSD-2-Clause; Pillow PCX MIT-CMU). OBJ PNG sources/hashes in scripts/support/readme-companions.json, PyVista vtk-data commit 5a3de12d34c24aa5dd5e5db1cbc2defebc0d4da3. OpenVDB smoke.vdb, OpenVDB website 3d8fd4d3f2d670464f4390e2775cfc87274233dc, CC-BY-4.0, repository LICENSE.txt. Brotli Alice stream from google/brotli d89c4b1c52e25ddafe047bc78bbee5c1e24b1809, MIT test-data grant and public-domain Lewis Carroll text. Optional Windows FFmpeg 8.1.2 GPL-3.0 tool from Gyan; publisher-hash-checked archive stays in the external cache. Innerscene authored room-scan-two-stations.e57, 108,000 points in two scans, CC0-1.0 dedication at https://www.innerscene.com/tools/library/3d-parts/room-scan-two-stations-cfa3398f, SHA-256 5c2d803ad56c83b689d9d9b9801e2f64d5a7ee6c58bad7d5a902337d2d3211fa; this standard E57 sample remains outside Margo. No implementation files or FFmpeg binaries ship in Margo.',
  ],
  [
    'packages/audio/tests/fixtures/NOTICE.md',
    'Ambisonic test audio: first-second, first-four-channel excerpt of RainSceneO7.wav by Stefan Riedel, Ambisonic Stimuli Files and Binaural Renders, Zenodo 10.5281/zenodo.10227483 (CC BY 4.0). Original samples unchanged; WAV header rewritten and higher orders/metadata omitted. rain-foa.json pins source and excerpt hashes. Test-only, never shipped in package tarballs',
  ],
  [
    'packages/text/tests/fixtures/fonts/NOTICE.md',
    'test fonts: Source Sans 3 Regular 3.052R TTF and name-keyed CFF1 OTF, unmodified binary assets from https://github.com/adobe-fonts/source-sans/tree/3.052R (TTF/SourceSans3-Regular.ttf and OTF/SourceSans3-Regular.otf), downloaded 2026-11-08; Copyright 2010-2022 Adobe, Reserved Font Name Source, SIL Open Font License 1.1 (full text in packages/text/tests/fixtures/fonts/OFL.txt, from that release LICENSE.md). The linked notice and outline-reference.json record provenance and SHA-256. Margo README Sans (readme/source-sans.json and source-sans.png) is our printable-ASCII SDF atlas generated from that TTF with Margo code and Chromium rasterization, under the same OFL 1.1 with a distinct face name. Our independent native-outline reference data, its generator and the atlas are repository-only, never shipped in package tarballs',
  ],
  [
    'site/fonts/OFL.txt',
    'site text typeface: Source Sans 3 (Copyright 2010-2024 Adobe, with Reserved Font Name "Source"; SIL Open Font License 1.1, full text in the linked file), self-hosted as site/fonts/SourceSans3-latin.woff2, the Latin subset of the variable font exactly as served by Google Fonts (https://fonts.gstatic.com/s/sourcesans3/v20/nwpStKy2OAdR1K-IwhWudF-R3w8aZQ.woff2, 28,872 bytes, SHA-256 19143dca075972bc84e3fd9eab7416dd40cc565dccb2435a044bdfabe060c7d5, fetched 2026-10-28, not modified); licence text from https://github.com/adobe-fonts/source-sans (LICENSE.md, SHA-256 56af9b9c6715597e458284a474dc118a50a4150e9d547c70f7b4a33c3e6a9328)',
  ],
  [
    'examples/assets/ATTRIBUTION.md',
    'demo models: RobotExpressive (CC0), FlightHelmet (CC0); test mesh: MakeHuman base mesh (CC0)',
  ],
  [
    'examples/assets/vrm/README.md',
    'sample avatars for the VRM tests: Seed-san and VRM1_Constraint_Twist_Sample (VRM Consortium samples, VRM Public License 1.0; Seed-san model by VirtualCast, Inc.; (c) 2022 pixiv Inc.)',
  ],
  [
    'examples/assets/vrm/AliciaSolid_vrm-0.51.vrm',
    'DWANGO Co., Ltd., Alicia Solid; standard VRM 0.51 test asset from VRM Consortium UniVRM (https://github.com/vrm-c/UniVRM/blob/master/Tests/Models/Alicia_vrm-0.51/AliciaSolid_vrm-0.51.vrm), under the author model licence https://3d.nicovideo.jp/alicia/rule.html. Original meta and author permissions remain authoritative. Test data only, no engine code imported.',
  ],
  [
    'packages/xr/tests/fixtures/hands/LICENSE',
    'standard WebXR generic-hand test assets: left.glb and right.glb from https://cdn.jsdelivr.net/npm/@webxr-input-profiles/assets@1.0.20/dist/profiles/generic-hand/; MIT, Copyright (c) 2019 Amazon, full licence beside the models. Upstream licence https://github.com/immersive-web/webxr-input-profiles/blob/main/packages/assets/LICENSE.md. SHA256 left bc67783144944ea1cda54d9247885825ea5fb9d4651469fe7d00be517a5c2b87; right 291790c14f7f88a7f9bd35330c47392ed8e8d395ae6728f4bb7089f1bc1f2b96. Standard test data only, no external implementation code included or read.',
  ],
  [
    'packages/cutscene/tests/fixtures/arctic/NOTICE.md',
    'test speech for @margoengine/cutscene/lipsync: two sentences of the CMU ARCTIC voice cmu_us_slt_arctic with their phoneme labels (Carnegie Mellon University, 2003; free for any purpose under the notice in the fixture COPYING file; never shipped)',
  ],
  [
    'tests/fixtures/cmu-mocap/NOTICE.md',
    'test motion capture for @margoengine/animator: nine takes of subjects 2 and 16 from the CMU Graphics Lab Motion Capture Database (mocap.cs.cmu.edu, funded by NSF EIA-0196217; free for research and commercial use) in the BVH conversion by Bruce Hahne',
  ],
  ['examples/assets/robot-CREDITS.md', 'RobotExpressive upstream credits (Tomás Laulhé, Don McCurdy; CC0)'],
  [
    'packages/sciviz/tests/fixtures/NOTICE.md',
    'test fixtures: pydicom test data CT_small and MR_small in four transfer syntaxes (MIT-licensed project; no restriction on the files stated) and the NIfTI-1 sample zstat1.nii.gz (NIMH, public domain); real Zarr stores: the zarr_implementations v2 astronaut (MIT, Copyright 2021 Zarr Developers; image NASA, public domain), zarrs array_gzip.zarr (MIT OR Apache-2.0) and two GDAL autotest v3 arrays (GDAL MIT-style licence); commits and sha256 there',
  ],
  [
    'examples/assets/sciviz/README.md',
    'real scientific demo data: OpenNeuro ds000030 UCLA CNP sub-10159 T1w MRI (CC0), one million 2MASS All-Sky Point Source Catalog rows from NASA/IPAC IRSA (public domain), and eight January 2024 daily NCEP-NCAR Reanalysis 1 near-surface wind fields from NOAA PSL (public domain), also reused unchanged by the moving-flow, LIC wind-texture and North Atlantic wind-path tube/ribbon and planar wind-derivative and atmospheric-globe examples (the globe labels sigma as a pressure coordinate and its chosen metre drawing heights) (wind.bin SHA-256 e6ab31d5a3816b68f1c22e9c3563230bcb7e574aaaa90bb6513e34280ee93edd; radii and widths are drawing aids, horizontal streamwise curl is zero); exact source URLs, queries, reductions, binary layouts and SHA-256 manifests beside the assets; climate-format demo converts the same NOAA input into wind-classic.nc, wind-offset.nc, wind.vti, wind.vts, wind.vtu and legacy wind.vtk through offline public netCDF4/VTK writer APIs, no foreign implementation files shipped; formats.json pins the six output hashes, exact 200-sample hash and writer versions',
  ],
  [
    'packages/physics/tests/fixtures/thingi10k/NOTICE.md',
    'test points for @margoengine/physics convex hulls: the distinct vertices of Thingi10K meshes 40261 and 41940 (Zhou and Jacobson 2016; Public Domain on Thingiverse; never shipped)',
  ],
  [
    'packages/headless/tests/fixtures/pngsuite/NOTICE.md',
    'test fixtures: PngSuite 2017jul19 by Willem van Schaik (free to use, copy, modify and distribute)',
  ],
  ['examples/assets/khronos/README.md', '32 Khronos glTF sample models, each CC0 1.0 or CC BY 4.0 with its credit'],
  [
    'examples/assets/khronos-samples/README.md',
    'Collada, KHR_animation_pointer and transparency test models: AnimatedColorsCube, GlassVaseFlowers, TransmissionTest (CC0 1.0, Khronos glTF-Sample-Assets), DiffuseTransmissionPlant (CC BY 4.0 and CC0 1.0, same source), Cesium Man `.dae` and texture (CC BY 4.0, Cesium); URLs, pinned commits and sha256 there',
  ],
  [
    'scripts/support/external-test-assets.json',
    'Required outside verify assets, 352 URL/SHA-256/size records: Khronos interactivity f99d9b6 (CC-BY-4.0), Niantic SPZ 11312e4ad836ed06e3da2f3d5b633688d17ebebb (MIT), Cesium tower (Apache-2.0, digest pinned), and glTF_Physics 9dc61cb3474ff9a51f58d3592f79d5c9e572056a (no stated licence; outside-only existing importer tests). MDN flower.mp4 (CC0-1.0, interactive-examples LICENSE), SHA-256 0cd83d944a6ca7822b4a8306cecc60a36e859b041f6702c6a1ad9ead78924451; FFprobe metadata and independent WebCodecs reference drive the real B-frame test. CesiumJS ImplicitHeightSemantics S2 tileset, subtree JSON and metadata.bin (Apache-2.0, Copyright CesiumJS Contributors, LICENSE.md at commit fae001dee63d9fb5bd88eef4162f7e765406ec19), exact URLs/digests/sizes in the manifest; data only, no engine source read. No implementation or asset bytes ship here.',
  ],
  [
    'examples/assets/3d-tiles/NOTICE.md',
    '3D Tiles test tilesets: TilesetWithTreeBillboards (i3dm, CC0 1.0), the city of TilesetWithRequestVolume (b3dm, CC BY 3.0, Cesium) and two EXT_structural_metadata glTF samples (CC0 1.0) from https://github.com/CesiumGS/3d-tiles-samples; commit and sha256 there',
  ],
  [
    'examples/assets/terrain/NOTICE.md',
    'Quantized-mesh terrain tiles and layer manifests (Cesium World Terrain sample tile at Mount Everest, oct normals and water mask samples; Apache-2.0, Cesium GS, Inc.) from CesiumJS test data, https://github.com/CesiumGS/cesium; commit and sha256 there',
  ],
  [
    'examples/assets/3d-tiles/GaussianSplats/NOTICE.md',
    'Gaussian splat 3D Tiles tileset sh_unit_cube (KHR_gaussian_splatting with SPZ, Apache-2.0, Cesium GS, Inc.) from CesiumJS test data, https://github.com/CesiumGS/cesium; commit and sha256 there',
  ],
  [
    'packages/shadows/test/outside/reference.py',
    'Shadow reference pictures in packages/shadows/test/fixtures/outside: rendered by Blender Cycles from the Khronos models above (their licences apply), made by this script',
  ],
  [
    'packages/terrain/test/fixtures/aerial-rocks-02',
    'Terrain material test textures: Aerial Rocks 02 by Rob Tuytel (Poly Haven, CC0 1.0), the 1k JPEG colour, nor_gl, arm and disp maps byte for byte from https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/aerial_rocks_02/ (aerial_rocks_02_diff_1k.jpg 785,923 bytes, SHA-256 708373b2af7fd07ac8de1500556006aaf904c41a99985a849cacc78874f38eac; aerial_rocks_02_nor_gl_1k.jpg 1,177,932 bytes, SHA-256 6df5263ba6c30e9343ee324d87078b926024d710b0b349025083600369df8d25; aerial_rocks_02_arm_1k.jpg 211,113 bytes, SHA-256 de3ffa2b107d3b9144979a1f683028c74ec86823b2b8eefe16bf5bb9a655ad0c; aerial_rocks_02_disp_1k.jpg 111,007 bytes, SHA-256 f8df3ed278b28255935d90ef0927cae075445a3a761890df79d3c70b468210ef; downloaded 2026-11-07)',
  ],
  [
    'packages/terrain/test/fixtures/terrarium-10',
    'Mount Rainier area elevation, the nine Terrarium tiles 10/164..166/359..361 byte for byte from the Terrain Tiles on AWS open data set (Mapzen), https://s3.amazonaws.com/elevation-tiles-prod/terrarium/10/{x}/{y}.png, named x-y.png (10/165/360 is the same file as packages/shadows/test/fixtures/rainier-terrarium.png; 625,026 bytes in all; downloaded 2026-11-07); United States 3DEP and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey',
  ],
  [
    'packages/shadows/test/fixtures/rainier-terrarium.png',
    'Mount Rainier elevation, Terrarium tile 10/165/360 from the Terrain Tiles on AWS open data set (Mapzen); United States 3DEP and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey',
  ],
  ['examples/assets/kaykit/LICENSE-adventurers.txt', 'KayKit Adventurers (Kay Lousberg, CC0)'],
  ['examples/assets/kaykit/LICENSE-character-animations.txt', 'KayKit Character Animations (Kay Lousberg, CC0)'],
  ['examples/assets/kaykit/LICENSE-dungeon.txt', 'KayKit Dungeon (Kay Lousberg, CC0)'],
  [
    'examples/assets/quaternius/NOTICE.md',
    'animator warping example: UAL1_Standard_RM.glb of the Quaternius Universal Animation Library Standard 3.0 (CC0 1.0, Quaternius, https://quaternius.itch.io/universal-animation-library); zip and file sha256 there',
  ],
  [
    'packages/creative/examples/earth/assets/ATTRIBUTION.md',
    'Earth demo: NASA Blue Marble, Solar System Scope textures (CC BY 4.0)',
  ],
  [
    'examples/assets/scifi-helmet-CREDITS.md',
    'SciFiHelmet test and benchmark model (Michael Pavlovic, Norbert Nopper, CC0 1.0)',
  ],
  ['examples/assets/boulder-robot-LICENSE.md', 'Boulder demo climber: Margo-made model and rig, no third-party files'],
  [
    'examples/assets/skinning-ik-LICENSE.md',
    'Workshop scene from the retired Light Keeper demo, kept for the benchmark HDR and the orb test model: Margo-made model and rig, Poly Haven surface textures (CC0 1.0)',
  ],
  ['tools/create-margo/templates/game/public/pete-LICENSE.txt', 'game starter character (Kay Lousberg, KayKit, CC0)'],
  [
    'packages/environment/tests/fixtures/NOTICE.md',
    'test fixtures: OpenEXR test images (BSD-3-Clause), pinned at e38ffb0790f62f05a6f083a6fa4cac150b3b7452 with SHA-256 checks in packages/environment/scripts/fetch-fixtures.mjs; no implementation code fetched',
  ],
  [
    'packages/usdz/tests/fixtures/real/NOTICE.md',
    'test fixtures: USD composition scenes, two subdivision meshes and MaterialX documents of https://github.com/usd-wg/assets, commit 091bb5c6 (Apache-2.0, Alliance for OpenUSD working group; Open Chess Set and Standard Shader Ball documents CC BY 4.0), with what OpenUSD 26.08 reads from them; RiggedSimple, RiggedFigure and BoxAnimated of the same commit (CC-BY-4.0, Cesium); AnimatedTriangle and InterpolationTest of the same commit (CC0)',
  ],
  [
    'packages/fsm/test/outside/traces.json',
    'test fixture: what the Sismic 1.6.14 statechart interpreter (LGPL-3.0, https://github.com/AlexandreDecan/sismic) did with charts this repository generates; output of a tool run outside, no Sismic code is in this repository',
  ],
  [
    'packages/blender/tests/fixtures/README.md',
    'test fixtures: an animated .margo and its deformed vertices, exported for this project by Blender 5.2.3 LTS from tools/blender-addon/tests/blender_anim.py (Apache-2.0, as this repository)',
  ],
  [
    'packages/fbx/test/fixtures/README.md',
    'test fixtures: original FBX scenes exported for this project by Blender 5.3 from the scripts beside them (CC0 1.0)',
  ],
  [
    'packages/fbx/test/fixtures/real/NOTICE.md',
    'test fixtures: Maya and 3ds Max FBX files with OBJ frames from the ufbx test data (MIT or Unlicense, Samuli Raivio); commit and sha256 there',
    'packages/decoders/tests/fixtures/webp/NOTICE.md',
    'test fixtures: WebP files from two CC0 images on Wikimedia Commons, made with libwebp 1.4.0 tools, and 50 BC blocks from the DDS test images of Pillow (HPND)',
  ],
  [
    'packages/gltf/test/fixtures/bump/NOTICE.md',
    'test fixture: BumpMaterial.gltf, the EXT_materials_bump interoperability file from luma.gl (CC0-1.0, vis.gl contributors)',
  ],
  [
    'packages/robot-planning/tests/fixtures/NOTICE.md',
    'test fixtures: Franka Emika Panda description from Gepetto example-robot-data, commit 6249cab1 (Apache-2.0)',
  ],
  [
    'packages/gltf/test/fixtures/uv/NOTICE.md',
    'test fixture: FourUV.glb, exported for this project by Blender 5.3 from fixtures/uv/four-uv.blender.py (Apache-2.0, as this repository)',
  ],
  [
    'packages/gltf/test/fixtures/metadata/NOTICE.md',
    'test fixtures: XmpMetadataRoundedCube.glb of Khronos glTF-Sample-Assets, commit 8f492390 (CC-BY-4.0, Adam Morris); Box.gltf, Box0.bin and the language edge cases of https://github.com/KhronosGroup/glTF-Metadata-CLI, commit e35dbb00 (CC-BY-4.0, The Khronos Group); boom_box.gltf (CC0-1.0, The Khronos Group) and rocket_ship.gltf (CC-BY-3.0, Poly by Google and aaronfranke) of https://github.com/omigroup/gltf-extensions, commit 4f1fe73b, exported by the Godot Engine',
  ],
  [
    'packages/gltf/test/fixtures/scatter/NOTICE.md',
    'test fixture: ScatteringSkull.gltf and its external geometry and thickness map, Khronos glTF-Sample-Assets commit 8f492390 (CC0-1.0, Vladimir Petkovic and Adobe Inc.); required hashes in scripts/support/external-test-assets.json',
  ],
  [
    'packages/gltf/test/fixtures/streaming/NOTICE.md',
    'test fixture: the FlightHelmet glTF-KTX-BasisU texture and all 17 external model inputs, Khronos glTF-Sample-Assets commit 8f492390 (CC0-1.0, Gary Hsu and Microsoft); required hashes in scripts/support/external-test-assets.json',
  ],
  [
    'packages/loaders/tests/fixtures/horse-oracle.json',
    'outside test input: complete unmodified binary-big-endian horse.ply, 2182101 bytes, SHA-256 dfadaea01775943a75f9bf0560e6ad55aab39694af3003d9976a46e58226c4d7, from PyVista vtk-data at 5a3de12d34c24aa5dd5e5db1cbc2defebc0d4da3/Data/horse.ply. VTKData Copyright.txt grants BSD-3-Clause, copyright 1993-2008 Ken Martin, Will Schroeder, Bill Lorensen; the collection also supplies Apache-2.0 in LICENSE. Both original licence files are pinned and downloaded with the model through scripts/support/external-test-assets.json, outside Margo. The fixture here contains only independent python-plyfile 1.1.3/NumPy 2.3.4 output hashes and facts; no parser code or model bytes ship',
  ],
  [
    'packages/clustered/test/fixtures/NOTICE.md',
    'test fixture: TypeB-AsymmetricNarrow.ies, a GE Lighting Solutions Evolve LED Flood report, as Type B - 03.ies of https://github.com/lfaynshteyn/ies_rescale, commit bf2e6a6a (MIT, Lev Faynshteyn)',
  ],
  [
    'packages/gltf/test/fixtures/interactivity/NOTICE.md',
    'test fixtures: conformance files of https://github.com/KhronosGroup/glTF-Test-Assets-Interactivity, commit f99d9b6 (CC-BY-4.0, The Khronos Group)',
  ],
  [
    'packages/physics2d/tests/fixtures/outline/NOTICE.md',
    'test fixture: one PNG of https://github.com/googlefonts/noto-emoji, commit 99701e0 (Apache-2.0, Google)',
  ],
  [
    'packages/gltf/test/fixtures/physics/NOTICE.md',
    'test fixtures: the KHR_physics_rigid_bodies sample files of https://github.com/visgl/luma.gl/tree/master/examples/gltf/physics/assets (MIT, vis.gl contributors); seven more samples of https://github.com/eoineoineoin/glTF_Physics state no licence, so they are named there and never stored here',
  ],
  [
    'packages/gltf/test/fixtures/lights/NOTICE.md',
    'test fixtures: the EXT_lights_ies Example files and LightProfile.ies from https://github.com/BabylonJS/Assets/tree/master/meshes/EXT_lights_ies (CC-BY-4.0, The Babylon.js contributors); external EnvironmentTest glTF-IBL and its three companions, Khronos glTF-Sample-Assets commit 8f492390 (Adobe Stock License, Adobe Dimension sample; external test only), required hashes in scripts/support/external-test-assets.json',
  ],
  [
    'packages/gltf/test/fixtures/splats/NOTICE.md',
    'test fixtures: CesiumJS sh_unit_cube.glb (Apache-2.0, Cesium GS, Inc.) and the godot-gsplat minimal_point sample from luma.gl (MIT, KOGA Mitsuhiro)',
  ],
  [
    'packages/decoders/tests/real-files/manifest.json',
    'real-file test: public texture samples, downloaded by URL, checked by SHA-256 and never in the repository or a tarball. webp: libwebp-test-data (states no licence, not redistributed); dds: Pillow and DirectX samples at the pinned URLs; ktx2 (batch 134 corpus): KTX2-Samples by Don McCurdy (CC BY-SA 4.0), Khronos glTF-Sample-Assets 8f492390 CarConcept (CC BY 4.0, Darmstadt Graphics Group GmbH, Eric Chadwick) and FlightHelmet (CC0 1.0, Gary Hsu), logos and trademarks excluded. Test data only, never run or shipped.',
  ],
  [
    'packages/splats/test/real-files/manifest.json',
    'real-file test: a 14-frame animated Gaussian splat sequence (tiger_0.ply to tiger_13.ply) from https://huggingface.co/datasets/Langelaw/4dgs at 2341b6c7a7e3c6e489d6563e866cd64f431bc7d3 (MIT, as the dataset card states), downloaded by URL, checked by SHA-256 and never in the repository or a tarball. Test data only.',
  ],
  [
    'packages/usdz/tests/real-files/manifest.json',
    "real-file test: resetXformStack.usda from https://github.com/PixarAnimationStudios/OpenUSD at ee47c679abde5b467a7b6a41f3b2285564a4222e (Tomorrow Open Source Technology License 1.0, Pixar and the OpenUSD authors) and the Rizon 4s robot stage from https://github.com/flexivrobotics/isaac_sim_ws at 9378b06fea73e338dc05cc047272b47c74101379 (Apache-2.0, Flexiv Robotics), downloaded by URL, checked by SHA-256 and never in the repository or a tarball. The manifest records OpenUSD's answers for them (world matrices and sampled mesh points). Test data only.",
  ],
  [
    'packages/loaders/tests/real-files/manifest.json',
    "real-file test: 186 public sample files, downloaded by URL and never in the repository or a tarball; each one's source, author and licence is in this manifest (public domain, CC0, CC BY, BSD, MIT, Apache-2.0, OFL and sample-file notices). Added PDAL PTS (BSD-3-Clause), Open Babel chemistry XYZ (GPL-2.0), Slic3r zipped AMF (AGPL-3.0) and Takeshi Takahashi's LDraw MPD (CCAL/CC-BY-2.0), with four CC-BY-4.0 sticker dependencies and the existing CC-BY-2.0 library archive. Licence-source links and pinned hashes are retained per entry; no parser or implementation code is fetched. Added 62 COLLADA 1.5 kinematics conformance files from KhronosGroup/COLLADA-CTS at 61f2a560cbb2a06ee62da8025241f6b08d06bfd9 (Copyright (c) 2012 The Khronos Group Inc., MIT-style permission notice in its LICENSE.md, SHA-256 per file in the manifest); 2Dhatch.dxf is from jscad/sample-files (MIT). Test data only, never run or shipped.",
  ],
  [
    'packages/loaders/tests/fixtures/SOURCES.txt',
    'test fixtures: Point Cloud Library test/bunny.pcd (BSD-3-Clause, github.com/PointCloudLibrary/pcl at 3aac7b68cc8f26428ba9c9192d990c0c21cc5a7d; Stanford bunny scan); PyVista data fran_cut.vtk and polyEx.vtk (Apache-2.0, at 5a3de12d34c24aa5dd5e5db1cbc2defebc0d4da3); fetch-fixtures.js pins source hashes. OFF parser comparisons: John Burkardt Geomview box.off and MC-authored mctri.off, GNU LGPL (off.html explicitly covers data; upstream version unspecified), hashes pinned by fetch-fixtures.js; licence texts in fixtures/OFF-LGPL-3.0.txt and OFF-GPL-3.0.txt. Legacy decimated-knight.off remains only for held physics and the existing workload, libigl/Cosmic Blobs attribution but no verified licence, not re-fetched. OpenVDB website sphere.vdb at 3d8fd4d3f2d670464f4390e2775cfc87274233dc, CC-BY-4.0 (repository LICENSE.txt), source and pinned digest in SOURCES.txt. CMU Graphics Lab Motion Capture Database (mocap.cs.cmu.edu, free for all uses, redistribution allowed, funded by NSF EIA-0196217): subject 35 skeleton and walk 35_01 trimmed to a few KB in cmu/, source hashes in SOURCES.txt',
  ],
  [
    'packages/points/tests/fixtures/NOTICE.md',
    'test fixtures: parts of Potree sample folders (BSD-2-Clause, github.com/potree/potree); Point Cloud Library test/bunny.pcd (BSD-3-Clause, github.com/PointCloudLibrary/pcl; Stanford bunny scan); USGS 3DEP lidar tile USGS_LPC_MT_Statewide_Phase3_2021_B21_568232.laz (public domain, rockyweb.usgs.gov, 609,938 bytes, SHA-256 c2804c3827fd6104acf657803f55ed4e5fa9ba83b4ec481888510385a14e31ae, downloaded 2026-10-27); LAS and LAZ samples from laz-rs tests/data (Apache-2.0, Thomas Montaigu) and laspy tests/data (BSD-2-Clause, Grant Brown, Howard Butler, Thomas Montaigu), with points from them compressed by LASzip, in tests/fixtures/laz',
  ],
  [
    'packages/decoders/src/brotli-data.ts',
    'the static dictionary and word transformations of RFC 7932, Appendices A and B (IETF Trust; the data every Brotli decoder carries), generated from the RFC text and checked against its CRC-32 values',
  ],
  [
    'packages/decoders/tests/fixtures/NOTICE.md',
    'test fixtures: Khronos glTF sample models Box (CC BY 4.0, Cesium) and Avocado (CC0 1.0, Microsoft), Draco-compressed; AnisotropyBarnLamp normal texture (CC BY 4.0, Wayfair, Eric Chadwick). README streams are exact unmodified bufferViews of Avocado (Microsoft CC0) and MeshoptCubeTest (Arseny Kapoulkine CC0), pinned to glTF-Sample-Assets 8f492390ddc7a2ae221a1369ef560589cf8c70fb; extraction script, source/extract SHA-256 and metadata in the fixture notice. No external implementation files copied',
  ],
  [
    'packages/decoders/tests/fixtures/jpeg-dicom/NOTICE.md',
    'test-only DICOM JPEG files, unmodified NM1_JPLL and NM1_JPLY of the NEMA DICOM WG04 compressed sample set (ftp://medical.nema.org/MEDICAL/Dicom/DataSets/WG04/), as the pydicom projects distribute them under MIT; pinned sources and SHA-256 in the notice',
  ],
  [
    'packages/decoders/tests/fixtures/jpeg-libjpeg-turbo/NOTICE.md',
    'Margo generated test images encoded and reference-decoded by the libjpeg-turbo 3.2.1 command-line tools, run as programs; no implementation source read or copied',
  ],
  [
    'packages/decoders/tests/fixtures/KTX2-README.md',
    'test fixtures: Khronos CarConcept textures Dot_C.ktx2 and Rib_N.ktx2 (CC BY 4.0, Darmstadt Graphics Group, Eric Chadwick)',
  ],
  [
    'packages/studio/test/fixtures/NOTICE.md',
    'Small Empty Room 1 photographic HDR by Sergej Majboroda, Poly Haven, CC0-1.0; unmodified 1K Radiance test image, source and SHA-256 in the notice',
  ],
  [
    'packages/decoders/tests/fixtures/basis134/NOTICE.md',
    'test-only licensed replacements for AGI HQ atlas, alpha3, Kodak03 and the Memorial HDR cube after their original image-use grants could not be proved. Three .basis fixtures derive from the pinned FlightHelmet GlassPlasticMat BaseColor PNG (CC0-1.0, copyright 2018 Public, conversion Gary Hsu); the six-face HDR cube and its source arrays are Margo analytic data dedicated CC0-1.0. Same dimensions, mip counts and input/alpha/cube features; hashes, source arrays, generator and 45-pair/250-image old-prebuilt quality baseline in the fixture folder. Encoder executed opaquely outside the repository; no implementation source read or copied',
  ],
  [
    'packages/decoders/tests/fixtures/ktx2-layers/NOTICE.md',
    'test-only KTX2 cube/array standard files and independent ktx-extract image hashes, Apache-2.0, Khronos Group and RasterGrid. The unmodified arraytex_7_mipmap_reference_u.ktx2 is verified against KhronosGroup/KTX-Software-CTS 1815a621e92186114042aa38798b5162b7ed2520, clitests/input/ktx2_sample, SHA-256 fce87d983f3dfa995faf3df1d3dd60b1c8ba12cd52c1a6baccff20e905357fdb, 9928 bytes; root LICENSE. Its seven five-level solid-colour chains prove materials/mips upload conformance, not production image quality. Other cube/array fixtures were made here by KTX-Software from the published suite images as documented in NOTICE.md; they are not outside-authored chains. No implementation code was read or copied',
  ],
  [
    'packages/splats/test/fixtures/NOTICE.md',
    'test fixtures: slices of the Niantic Labs racoonfamily.spz and hornedlizard.spz samples (MIT, github.com/nianticlabs/spz), converted with PlayCanvas splat-transform (MIT) to PLY, SPZ and SOG. Test-only raccoon-v2.splat is serialized here with Margo encodeSplat from the same 8385-point PLY excerpt: 268320 bytes, SHA-256 ec80ad829ffc324798c6bd7680ce53d2dd28819639b593e1393e39b83a8b1e25, source hash and regeneration command in the fixture notice. This is a local real-data derivative, not an outside-authored .splat file or independent encoder-accuracy oracle',
  ],
  [
    'packages/exporters/tests/fixtures/NOTICE.md',
    'test fixtures: Khronos glTF sample models Box and BoxTextured (CC BY 4.0, Cesium)',
  ],
  [
    'packages/lightmap/tests/CORNELL-NOTICE.md',
    'test-only numerical Cornell box specification: geometry, reflectance measurements and emission knots from Cornell University, https://bowers.cornell.edu/computer-graphics/data (accessed 2026-11-08). Published specifications and resources for public use; no separate SPDX licence stated. Transcribed measurement facts, not renderer code or copied implementation files; excluded from package tarballs',
  ],
  [
    'packages/sky/test/fixtures/bsc5/NOTICE.md',
    'test fixtures: the Yale Bright Star Catalogue, 5th Revised Ed. (Hoffleit D. and Warren Jr W.H., NSSDC/ADC 1991), CDS catalogue V/50 catalog.gz and ReadMe byte for byte from the CDS VizieR mirror https://vizier.cfa.harvard.edu/ftp/cats/V/50/ (catalog.gz 573,921 bytes, SHA-256 3dc44b1e90be8fbe5bcc7656032560f51275f985c7e3f783c9028e1838ec7bed; ReadMe 11,571 bytes, SHA-256 44fd9c73e2eecad0beb47bdfa3f01c60fd43f93d6964198e31fcd48732de5b33; downloaded 2026-11-07), cross-checked against NASA HEASARC table bsc5p (heasarc_bsc5p.tdat.gz, SHA-256 122628cde2d8bedf7e16ddf5f888167ac58c04b5592d6155408ce297f3073931, not kept); CDS terms: free to use with acknowledgement of the CDS and of the catalogue authors',
  ],
  [
    'packages/weather/tests/fixtures/metar/NOTICE.md',
    'test fixtures: 798 METAR and SPECI reports of 50 aerodromes, the 12 hours before 2026-11-07 17:15 UTC, byte for byte from the NOAA Aviation Weather Center data service https://aviationweather.gov/api/data/metar (metar.txt 30,720 bytes, SHA-256 2ab25e4c497e3dec530ab26135ca3fe762ce0b0dae7f36f5db0bc69a5a6fdf79; metar2.txt 30,134 bytes, SHA-256 177e105cf7947f97ea84d344700b1956211f5683aee8da5a66c186b99e59c43d; downloaded 2026-11-07); a United States Government work, public domain in the United States; the observations of the issuing national weather services, exchanged under WMO Resolution 40',
  ],
  [
    'examples/assets/blender-library/kitty-hawk/flyer-1903/LABEL.md',
    'Kitty Hawk film, 1903 Wright Flyer: build_flyer.py reads CC0 4K texture sets that are never committed and live only in the asset library beside the checkout, with the built model: Poly Haven White Maple Veneer (https://polyhaven.com/a/white_maple_veneer), Ash Veneer (https://polyhaven.com/a/ash_veneer) and Terlenka (https://polyhaven.com/a/terlenka), CC0 1.0 (https://polyhaven.com/license); ambientCG Metal050C, Metal052C and Metal038 (https://ambientcg.com/a/Metal050C and the same path for the others), CC0 1.0 (https://docs.ambientcg.com/license/). The label names the maps each became. The model is Margo-made in Blender by script, from Smithsonian, Library of Congress and National Park Service descriptions and photographs cited in the label',
  ],
  [
    'examples/assets/blender-library/kitty-hawk/camp/LABEL.md',
    'Kitty Hawk film, the Wright camp (1903 hangar, 1901 shed, launching rail, props): build_camp.py reads CC0 4K texture sets that are never committed and live only in the asset library beside the checkout, with the built models: Poly Haven Hinoki Planks (https://polyhaven.com/a/hinoki_planks), Wood Planks Grey (https://polyhaven.com/a/wood_planks_grey) and Bitumen (https://polyhaven.com/a/bitumen), CC0 1.0 (https://polyhaven.com/license). The models are Margo-made in Blender by script, from National Park Service, Library of Congress and published diary descriptions and photographs cited in the label',
  ],
  [
    'docs/physics-solver-audit.md',
    'LIFE-07 validation research only: Permanent Magnet Direct Current Worm Geared Motor Data: Voltage, Current, and Speed, v2, Wallace dos Reis, Giselle Couto and Orides Morandin Junior, 2021, https://data.mendeley.com/datasets/2rkpsss6fd/2, CC BY 4.0. The independent workbook was inspected for suitability and is excluded from the repository and packages. It measures a different mechanism with no film tension, and provides no projector validation or calibration.',
  ],
  [
    'scripts/reference-rendering/NOTICE.md',
    'batch 160 outside reference data, never shipped: Khronos MetalRoughSpheresNoTextures (CC0-1.0, Krill Gavrilov, 2019) and the IORTestGrid determinism fixture (CC0-1.0, Eric Chadwick, 2023), pinned source/scene/picture hashes and hosted Sample Viewer PNG provenance; original assets, legal notices and pictures stay in engine-bench/batch-160. Also records outside standard assets for the existing gltf/pbr GPU checks',
  ],
];

/** Every published package: packages/* with a package.json, plus the two npm tools. */
export function publishedPackages() {
  const dirs = readdirSync(join(root, 'packages'))
    .map((dir) => `packages/${dir}`)
    .concat(['tools/create-margo', 'tools/margo-convert', 'tools/margo-convert-cad'])
    .filter((dir) => existsSync(join(root, dir, 'package.json')))
    .sort();
  return dirs.map((dir) => ({ dir, manifest: json(`${dir}/package.json`) }));
}

const internal = (name) => name === 'margoengine' || name.startsWith('@margoengine/');

/** The lock entry key a dependency of `from` resolves to (nested node_modules first, as npm does). */
function lockKey(lock, from, name) {
  for (let base = from; ; ) {
    const key = `${base ? `${base}/` : ''}node_modules/${name}`;
    if (lock.packages[key]) return key;
    if (!base) return undefined;
    const cut = base.lastIndexOf('/node_modules/');
    base = cut < 0 ? '' : base.slice(0, cut);
  }
}

/** Source files whose imports count as "used at runtime". */
function codeOf(dir, manifest) {
  if (dir.startsWith('tools/')) return manifest.files.filter((f) => f.endsWith('.js')).map((f) => `${dir}/${f}`);
  const walk = (d) =>
    readdirSync(join(root, d), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(`${d}/${e.name}`) : /\.(ts|js|mjs)$/.test(e.name) ? [`${d}/${e.name}`] : [],
    );
  return existsSync(join(root, dir, 'src')) ? walk(`${dir}/src`) : [];
}

/** Collect the record and every rule violation. Pure apart from reading the repo. */
export function collect() {
  const lock = json('package-lock.json'),
    problems = [],
    deps = new Map(), // lock key -> {name, version, licence, users:Set, kinds:Set, via:Set}
    rows = [];
  const workspaces = new Set(json('package.json').workspaces);
  for (const { dir, manifest } of publishedPackages()) {
    const name = manifest.name,
      bin = manifest.bin && !manifest.exports;
    const need = ['license', 'files', 'version', ...(bin ? [] : ['exports', 'sideEffects'])];
    for (const field of need) if (manifest[field] === undefined) problems.push(`${name}: no "${field}"`);
    if (manifest.private) problems.push(`${name}: "private": true on a published package`);
    const expectedLicense = 'Apache-2.0';
    if (manifest.license !== expectedLicense)
      problems.push(`${name}: license ${manifest.license}, expected ${expectedLicense}`);
    if (!manifest.files?.includes('NOTICE')) problems.push(`${name}: "files" does not ship NOTICE`);
    if (manifest.publishConfig?.access !== 'public') problems.push(`${name}: publishConfig.access is not "public"`);
    for (const f of manifest.files ?? [])
      if (/^(src|tests?|fixtures|scripts)\b/.test(f)) problems.push(`${name}: "files" ships ${f}`);
    const code = codeOf(dir, manifest)
      .map((f) => read(f))
      .join('\n');
    const from = workspaces.has(dir) ? dir : '';
    const external = [];
    for (const [field, kind] of [
      ['dependencies', 'dependency'],
      ['peerDependencies', 'peer'],
      ['optionalDependencies', 'optional'],
    ])
      for (const [dep, range] of Object.entries(manifest[field] ?? {})) {
        if (internal(dep)) continue;
        const optional = manifest.peerDependenciesMeta?.[dep]?.optional ? 'optional peer' : kind;
        external.push(`${dep} ${range} (${optional})`);
        if (kind === 'dependency' && !new RegExp(`['"]${dep.replace(/[/@.-]/g, '\\$&')}['"/]`).test(code))
          problems.push(`${name}: runtime dependency ${dep} is never imported (build-time only? move it)`);
        const walk = (key, via) => {
          const entry = lock.packages[key],
            pkg = key.slice(key.lastIndexOf('node_modules/') + 13);
          const record = deps.get(key) ?? {
            name: pkg,
            version: entry.version,
            licence: entry.license ?? '(none)',
            users: new Set(),
            kinds: new Set(),
            via: new Set(),
          };
          const fresh = !deps.has(key);
          deps.set(key, record);
          record.users.add(name);
          record.kinds.add(via ? 'transitive' : optional);
          if (via) record.via.add(via);
          if (!fresh) return;
          if (!WHY[pkg]) problems.push(`${pkg}: no reason in WHY (scripts/supply-chain.mjs)`);
          if (!ALLOWED.has(record.licence) && EXCEPTIONS[pkg] !== record.licence)
            problems.push(`${pkg}@${entry.version}: licence ${record.licence} needs review`);
          if (entry.hasInstallScript) problems.push(`${pkg}@${entry.version}: has an install script`);
          if (entry.deprecated) problems.push(`${pkg}@${entry.version}: deprecated (${entry.deprecated})`);
          if (!entry.integrity || !entry.resolved?.startsWith('https://registry.npmjs.org/'))
            problems.push(`${pkg}@${entry.version}: not a registry.npmjs.org tarball with an integrity hash`);
          for (const child of Object.keys({ ...entry.dependencies, ...entry.optionalDependencies })) {
            const childKey = lockKey(lock, key, child);
            if (childKey) walk(childKey, pkg);
            else problems.push(`${pkg}: dependency ${child} missing from package-lock.json`);
          }
        };
        const key = lockKey(lock, from, dep);
        if (key) walk(key, '');
        else problems.push(`${name}: ${dep} is not in package-lock.json (run npm install --package-lock-only)`);
      }
    const bundled = BUNDLED.filter((b) => b.package.split(', ').includes(name));
    for (const b of bundled)
      for (const notice of b.notices)
        if (!notice.startsWith('dist/') && !manifest.files?.includes(notice) && !existsSync(join(root, dir, notice)))
          problems.push(`${name}: notice ${notice} is neither in "files" nor in the package folder`);
    rows.push({
      name,
      external,
      bundled: bundled.map((b) => `${b.component.split(' (')[0]} (${b.licence.split(' ')[0]})`),
      notices: ['LICENSE', 'NOTICE', ...new Set(bundled.flatMap((b) => b.notices))],
    });
  }
  for (const [path] of ASSETS) if (!existsSync(join(root, path))) problems.push(`asset credit file missing: ${path}`);
  // Whole lockfile, dev and workspace tooling included: install scripts, deprecations, licence tally.
  const all = Object.entries(lock.packages).filter(([key, e]) => key.includes('node_modules/') && !e.link);
  const scripts = all.filter(([, e]) => e.hasInstallScript).map(([k, e]) => `${k.slice(13)}@${e.version}`);
  const deprecated = all.filter(([, e]) => e.deprecated).map(([k, e]) => `${k.slice(13)}@${e.version}`);
  const tally = {};
  for (const [, e] of all) tally[e.license ?? '(none)'] = (tally[e.license ?? '(none)'] ?? 0) + 1;
  for (const [key, e] of all)
    if (!e.integrity || !e.resolved?.startsWith('https://registry.npmjs.org/'))
      problems.push(`${key}: lockfile entry without a registry URL and integrity hash`);
  return { rows, deps: [...deps.values()], problems, scripts, deprecated, tally, total: all.length };
}

const cell = (s) => String(s).replaceAll('|', '\\|');

/** THIRD-PARTY-NOTICES.md for a collected record. Deterministic: no dates, sorted lists. */
export function render({ rows, deps, scripts, deprecated, tally, total }, addenda = '') {
  const table = (head, body) =>
    [
      `| ${head.join(' | ')} |`,
      `| ${head.map(() => '---').join(' | ')} |`,
      ...body.map((r) => `| ${r.map(cell).join(' | ')} |`),
    ].join('\n');
  const withDeps = rows.filter((r) => r.external.length || r.bundled.length);
  return `<!-- Generated by scripts/supply-chain.mjs; do not edit. Re-run before every release (docs/releasing.md). -->
# Third-party notices

Margo Engine's own code is licensed under the Apache License 2.0 (\`LICENSE\` and \`NOTICE\`; every tarball ships both). This file lists everything else that
reaches users: npm packages our published packages depend on, third-party code shipped inside our tarballs, and the
assets the site and examples use. It covers all ${rows.length} published packages (${rows.length - 3} in \`packages/\`
plus \`create-margo\`, \`margo-convert\` and \`margo-convert-cad\`). \`node scripts/supply-chain.mjs --check\` (in \`npm run verify\`, through
\`tests/supply-chain.test.js\`) fails when this file is stale, a dependency has no stated reason, a licence is outside
the allowed list, or a runtime dependency has an install script, a deprecation or a non-registry source.

## Runtime npm dependencies of published packages (direct and transitive)

${rows.length - withDeps.length} of ${rows.length} packages have no third-party runtime dependency at all (internal \`@margoengine/*\` ranges only).
Versions are the ones in \`package-lock.json\`; users get whatever their own lockfile resolves inside our ranges.

${table(
  ['Package', 'Version (lock)', 'Licence', 'Kind', 'Used by', 'Why'],
  deps
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((d) => [
      `\`${d.name}\``,
      d.version,
      d.licence,
      [...d.kinds].sort().join(', ') + (d.via.size ? ` (via ${[...d.via].sort().join(', ')})` : ''),
      [...d.users].sort().join(', '),
      WHY[d.name] ?? '(missing)',
    ]),
)}

None of them has an install script (\`preinstall\`/\`install\`/\`postinstall\`), a deprecation notice or a source other
than registry.npmjs.org with an integrity hash. Peers are installed by the app, not by us.

## Third-party code inside our tarballs

${table(
  ['Package', 'Component', 'Licence', 'Shipped files', 'Modified', 'Notices in the tarball'],
  BUNDLED.map((b) => [b.package, b.component, b.licence, b.files, b.modified, b.notices.join(', ')]),
)}

### Licence obligations and how they are met

- **Apache-2.0 (Draco, Basis, jxl-oxide under its Apache-2.0 option; no peers).** Redistribution must carry the licence text, keep the upstream
  notices and mark modified files. \`@margoengine/decoders\` ships \`dist/LICENSE-Apache-2.0.txt\` and
  \`dist/THIRD-PARTY-NOTICE.md\` (projects, sources, what changed); the modified \`basis_transcoder.js\` states the change
  in its first line. Neither upstream build ships a NOTICE file to carry forward. Rapier 3D (@dimforge/rapier3d-compat, Apache-2.0) is a root devDependency that comparison tests load; it is not redistributed.
  The vendored files are byte-identical to the official releases (checked 2026-10-24; \`.gitattributes\` keeps them
  binary so checkouts do not change line endings):
  - Draco 1.5.6 glTF decoder from https://www.gstatic.com/draco/versioned/decoders/1.5.6/:
    \`draco_decoder_gltf.wasm\` (sha256 \`a680d927bed9cb864ddbd63521868891af2bfbe755092761b4837487618df8ac\`) as
    \`draco_decoder.wasm\`, \`draco_wasm_wrapper_gltf.js\`
    (\`8bb2952d2ba7d67e1414f8df819410cb0434a666be53f671fff75f68843d76f6\`) as \`draco_wasm_wrapper.js\`.
  - Draco 1.5.6 full decoder, for point clouds, from the same folder (checked 2026-11-06): \`draco_decoder.wasm\` (sha256
    \`c55a594e8ffd18426d36b27fea9618af3df5e173640a3e56d46f09d76f0574f2\`) and \`draco_wasm_wrapper.js\`
    (\`e8049906ef3f8f75d3456c22a3f31bfdfe5b5b5bd09ccdec613b9e9a49d554d8\`).
  - Basis Universal v1_50_0_2 WebGL transcoder from
    https://github.com/BinomialLLC/basis_universal/tree/v1_50_0_2/webgl/transcoder/build: \`basis_transcoder.wasm\`
    (\`6cf17dc889352c42e9acf8897107978d127005fe3386c36a0e3845e27967630a\`) and \`basis_transcoder.js\`
    (\`8478b5b6d6b74e7d3082b89f6417321d8d1dc0307f2b30d4484bb11b441696a1\`, before the build's static-embind step).
  - jxl-oxide-wasm 0.12.6 from npm, https://www.npmjs.com/package/jxl-oxide-wasm/v/0.12.6 (checked 2026-11-06):
    \`jxl_oxide_wasm_bg.wasm\` (sha256 \`3336f3abd4a04fccc437e7a84f12d4b63c12f302044110867f99be14c4c75a69\`) and
    \`jxl_oxide_wasm.js\` (\`d9a314abc55d167e94e2d995ce6ab5276f86ef9de41f06df11fef3acf55ff6b7\`). The crates inside it are named in
    \`dist/THIRD-PARTY-NOTICE.md\`.
- **Siemens JT notice (\`@margoengine/brep\`, \`@margoengine/cad\`).** The JT reader in \`packages/brep/src/jt\` reads the
  format as described in the Siemens JT File Format Reference and ISO 14306 (\`docs/jt-licensing.md\`). Both packages'
  tracked \`NOTICE\` files ship in their tarballs with the reference licence terms, the royalty-free patent notice and the
  trademark note, and every JT reader source file carries the same notice in its header.
- **MPL-2.0 (web-ifc, peer of \`@margoengine/ifc\`).** Not redistributed in any tarball: the app installs it. A site or
  app that serves \`web-ifc.wasm\` must say where its source is (https://github.com/ThatOpen/engine_web-ifc).
- **Optional local tool, never shipped (sharp and libvips).** sharp (Apache-2.0) and its prebuilt libvips binaries
  (LGPL-3.0) are installed as an optional dependency of Next.js for \`examples/next\`, and
  \`scripts/optimize-demo-assets.js\` and \`scripts/build-scifi-helmet.mjs\` use sharp to resize textures. \`margo-convert
  build\` also uses a sharp that is already installed in the project it runs in (WebP, AVIF and JPEG encoding, resizing);
  it is not a dependency or peer of any package, nothing is downloaded, and without it \`margo-convert\` falls back to
  its own PNG writer. Neither sharp nor libvips is in any tarball or served by the site.
- **MIT (React).** Keep the copyright and permission notice: npm dependencies carry their own
  LICENSE files.
- **Site and demos.** The site build copies this file to \`/THIRD-PARTY-NOTICES.md\`, so the demos that bundle Draco,
  Basis carry these notices next to the asset credits below.

## Published packages

${table(
  ['Package', 'Third-party runtime dependencies and peers', 'Third-party code inside', 'Licence files in the tarball'],
  rows.map((r) => [
    `\`${r.name}\``,
    r.external.length ? r.external.join('; ') : 'none',
    r.bundled.length ? r.bundled.join('; ') : 'none',
    r.notices.join(', '),
  ]),
)}

## Assets used by the site, demos and examples (not in any npm tarball)

${table(
  ['Credits file', 'Covers'],
  ASSETS.map(([path, what]) => [`[\`${path}\`](${path})`, what]),
)}

## Development and workspace tooling (never shipped)

\`package-lock.json\` holds ${total} third-party entries (build tools, test tools, the examples' and apps' own
dependencies, platform-optional binaries). Licences: ${Object.entries(tally)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([l, n]) => `${l} ${n}`)
    .join(', ')}.
Install scripts anywhere in the lock: ${scripts.length ? scripts.join(', ') : 'none'}. Deprecated: ${
    deprecated.length ? deprecated.join(', ') : 'none'
  }. \`webgpu\` (Google's Dawn WebGPU bindings for Node, https://github.com/dawn-gpu/node-webgpu, MIT; the Dawn and Tint binaries it carries are BSD-3-Clause, Copyright The Dawn & Tint Authors) is a development dependency only, for the Node proof of \`@margoengine/headless\` and the render tool's native renders (\`tools/shot/native.mjs\`, Scott's Dawn exception in AGENTS.md), and is never shipped nor a dependency of any \`@margoengine\` package; its
install script only clears the macOS quarantine flag on its binary. \`rhino3dm\` and \`laz-perf\` are not in the lock: the opt-in
\`test:real-files:runtimes\` tool of \`@margoengine/loaders\` fetches them at pinned versions into an ignored folder, for real-file tests only. CI and releases install with \`npm ci\`, which refuses a lockfile that does not match \`package.json\` and checks
every tarball against its integrity hash.
\`aioquic\` (BSD-3-Clause) is not in the lock: \`packages/netcode/tests/webtransport-proof/server.py\` uses it through a Python virtual environment of your own, for the by-hand WebTransport proof only. It is never shipped.
${addenda ? `\n${ADDENDA_MARKER}\n${addenda}` : ''}`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const current = existsSync(join(root, OUTPUT)) ? read(OUTPUT).replaceAll('\r\n', '\n') : '';
  const record = collect(),
    text = render(record, noticeAddenda(current));
  if (process.argv.includes('--check')) {
    if (current !== text) record.problems.push(`${OUTPUT} is stale: run node scripts/supply-chain.mjs`);
    for (const p of record.problems) console.error(`supply-chain: ${p}`);
  } else {
    writeFileSync(join(root, OUTPUT), text);
    for (const p of record.problems) console.error(`supply-chain: ${p}`);
    console.log(`${OUTPUT}: ${record.rows.length} packages, ${record.deps.length} runtime npm dependencies`);
  }
  process.exitCode = record.problems.length ? 1 : 0;
}
