import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { generate as generateLlms } from './build-llms.mjs';
import { PACKAGE_LISTS, withPackageList } from './package-lists.js';
import { packageCountFiles, restatePackageCount } from './support/public-truth.mjs';

const existingText = await readFile('docs/catalog.json', 'utf8'),
  existing = JSON.parse(existingText);
// Packages whose catalog example is a live site demo rather than a file under docs/examples/.
const siteExamples = {
  dof: {
    example: '../demos/dof/',
    exampleTitle: 'Circular bokeh',
    exampleNote:
      'Run the optional depth-of-field package with the current Core 0.1 engine. Focus, focal length, aperture and an effect toggle remain interactive.',
    exampleSource: false,
  },
  tonemap: {
    example: '../demos/tonemap/',
    exampleTitle: 'Highlights and color',
    exampleNote:
      'Run the optional tonemapping package with the current Core 0.1 engine. Compare AgX, ACES fitted and Neutral, exposure, contrast and a local 33-cube LUT.',
    exampleSource: false,
  },
  voxel: {
    example: '../voxel/',
    exampleTitle: 'Voxel sandbox',
    exampleNote:
      'A small block-building game: streamed terrain with caves, trees and plants, sky and torch light, walking, swimming and flying, breaking and placing blocks, saved in the browser.',
    exampleSource: false,
  },
};
// Package layers: the catalog and the sizes page list packages in this order.
const layers = {
  'Start here': ['stage', 'core', 'game', 'kit-web', 'kit-viz', 'kit-react', 'margoengine'],
  'Setup and diagnostics': ['math', 'quality', 'webgl2-compat', 'worker', 'stats', 'inspector'],
  'Loading and formats': [
    'gltf',
    'loaders',
    'decoders',
    'fbx',
    'usdz',
    'exporters',
    'cad',
    'brep',
    'ifc',
    'blender',
    'cache',
    'splats',
    'tiles',
  ],
  'Rendering and lighting': [
    'materials',
    'shader',
    'environment',
    'clustered',
    'shadows',
    'lightmap',
    'sky',
    'weather',
    'toon',
    'oit',
    'lod',
    'culling',
    'points',
    'sprites',
    'lines',
    'text',
    'pixel',
    'lighting2d',
    'labels',
    'html',
    'video',
    'xr',
    'headless',
    'studio',
  ],
  'Post-processing': ['post', 'tonemap', 'dof', 'taa', 'transitions'],
  'World and effects': [
    'terrain',
    'biomes',
    'voxel',
    'voxel-pathtracer',
    'voxel-edit',
    'water',
    'scatter',
    'scenes',
    'road',
    'tilemap',
    'vfx',
    'creative',
    'procedural',
    'vehicles',
    'wfc',
    'splines',
  ],
  'Animation and interaction': [
    'animation',
    'animator',
    'kinematics-constraints',
    'robot-planning',
    'rigging',
    'humans',
    'horses',
    'armies',
    'tween',
    'cinematic',
    'cutscene',
    'controls',
    'cameras',
    'input',
    'ui',
    'viewcube',
    'selection',
    'audio',
    'mixer',
  ],
  'Simulation and games': [
    'physics',
    'physics2d',
    'ragdoll',
    'navmesh',
    'ecs',
    'fsm',
    'behavior',
    'save',
    'netcode',
    'voxel-net',
  ],
  'Geometry and spatial': ['machinery', 'bvh', 'geometry', 'mesh-edit', 'scene'],
  'Data and science': ['compute', 'sciviz', 'optics'],
  'AI tools': ['mcp'],
  'Frameworks': ['react'],
};
const order = Object.values(layers).flat(),
  categoryOf = (id) => Object.keys(layers).find((name) => layers[name].includes(id));
const entries = [];
// Registry answers stay keyed by package id. entries are sorted into layer order afterwards, so a parallel array
// would name the wrong package.
const registryOf = new Map();
for (const id of await readdir('packages')) {
  let manifest;
  try {
    manifest = JSON.parse(await readFile(`packages/${id}/package.json`, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') continue;
    throw error;
  }
  if (manifest.private) continue;
  const previous = existing.find((entry) => entry.id === id);
  const exports = Object.keys(await import(pathToFileURL(resolve(`packages/${id}/dist/index.js`)))).sort();
  assert.ok(exports.length, `${manifest.name} has no runtime exports`);
  // Offline builds keep the last known registry state instead of failing the package build.
  const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(manifest.name)}`).catch(() => null);
  assert.ok(
    !response || response.ok || response.status === 404,
    `${manifest.name}: registry returned ${response?.status}`,
  );
  let published = previous?.published ?? false;
  let registry = 'offline';
  if (response?.ok) {
    const body = await response.json();
    published = !!body.versions?.[manifest.version];
    registry = Object.keys(body.versions ?? {}).length ? 'found' : 'missing';
  } else if (response) registry = 'missing';
  registryOf.set(id, registry);
  const core = manifest.peerDependencies?.['@margoengine/core'],
    category = categoryOf(id);
  assert.ok(category, `${manifest.name} has no layer: add it to the layers in scripts/build-catalog.js`);
  entries.push({
    ...previous,
    ...siteExamples[id],
    id,
    title:
      previous?.title ??
      (id === 'margoengine' ? 'One install' : id === 'stage' ? 'Stage facade' : id[0].toUpperCase() + id.slice(1)),
    category,
    package: manifest.name,
    version: manifest.version,
    published,
    description: manifest.description,
    requirements: core
      ? `Core ${core} · see the package guide for browser and backend requirements`
      : 'See the package guide for requirements',
    keywords: previous?.keywords ?? id.replaceAll('-', ' '),
    install: `npm install ${core ? `@margoengine/core@${manifest.version} ` : ''}${manifest.name}@${manifest.version}${id === 'react' ? ' react@^19 react-dom@^19' : ''}`,
    imports: previous?.imports ?? `import { ${exports[0]} } from '${manifest.name}';`,
    exports,
  });
}
const missing = order.filter((id) => !entries.some((entry) => entry.id === id));
assert.deepEqual(missing, [], `layers name packages that are not in packages/: ${missing.join(', ')}`);
entries.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
// Keep the checkout's line endings (CRLF under core.autocrlf) and skip unchanged writes, so a clean tree stays clean.
const text = (JSON.stringify(entries, null, 2) + '\n').replaceAll('\n', existingText.includes('\r\n') ? '\r\n' : '\n');
if (text !== existingText) await writeFile('docs/catalog.json', text);
// README.md and docs/README.md list the packages by the same layers, generated from the catalog so they cannot drift.
for (const [file, packagesPath] of Object.entries(PACKAGE_LISTS)) {
  const markdown = await readFile(file, 'utf8'),
    updated = withPackageList(markdown, entries, packagesPath);
  if (updated !== markdown) await writeFile(file, updated);
}
// Every other public statement of the package count follows the catalog too (tests/public-truth.test.js checks them),
// so adding a package restates them instead of leaving them a package behind.
for (const file of packageCountFiles(resolve('.'))) {
  const before = await readFile(file, 'utf8'),
    after = restatePackageCount(before, entries.length);
  if (after !== before) await writeFile(file, after);
}
// The llms files copy README.md and docs/, so they are regenerated from the restated sources, never restated alone.
for (const [file, text] of Object.entries(generateLlms())) await writeFile(file, text);
const atThisVersion = entries.filter((entry) => entry.published).length;
const namesOnNpm = entries.filter((entry) => registryOf.get(entry.id) === 'found').length;
const notOnNpm = entries.filter((entry) => registryOf.get(entry.id) === 'missing').map((entry) => entry.package);
const offline = entries.filter((entry) => registryOf.get(entry.id) === 'offline').length;
console.log(
  offline === entries.length
    ? `Catalog: ${entries.length} packages, ${atThisVersion} at this version on npm (registry unreachable, kept the saved flags).`
    : `Catalog: ${entries.length} packages, ${namesOnNpm} published on npm, ${atThisVersion} at this version${notOnNpm.length ? ` (${notOnNpm.join(', ')} not on npm)` : ''}.`,
);
