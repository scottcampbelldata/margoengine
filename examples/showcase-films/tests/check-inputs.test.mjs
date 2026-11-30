import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { filmInputs, libraryPaths, missingInputs } from '../check-inputs.mjs';

test('the scan finds whole files, folders and the folder before a computed part', () => {
  const source = [
    "const a = libraryAsset('north-yard/industrial-buildings.glb');",
    "const b = (name) => libraryAsset('four-demos-inputs/chicago/tiles/' + name);",
    'const c = (name) => libraryAsset(`showcase-12-15-inputs/meteorite/${name}`);',
    "const d = libraryAsset('technical-films/wood-floor-' + map + '.jpg');",
    "const e = libraryAsset('north-yard/industrial-buildings.glb');",
  ].join('\n');
  assert.deepEqual(libraryPaths(source), [
    { path: 'four-demos-inputs/chicago/tiles/', folder: true },
    { path: 'north-yard/industrial-buildings.glb', folder: false },
    { path: 'showcase-12-15-inputs/meteorite/', folder: true },
    { path: 'technical-films/', folder: true },
  ]);
});

// The inputs of seven films were copied under an inputs/ folder of the library while the films load them from its
// root, so each failed with a 404 minutes into its render; the check names the path and where it is instead.
test('a missing input is reported with the subfolder that holds it instead', () => {
  const root = mkdtempSync(join(tmpdir(), 'film-inputs-'));
  try {
    mkdirSync(join(root, 'inputs', 'four-demos-inputs', 'solar-v2'), { recursive: true });
    writeFileSync(join(root, 'inputs', 'four-demos-inputs', 'solar-v2', 'antelope.jpg'), '');
    mkdirSync(join(root, 'north-yard'));
    writeFileSync(join(root, 'north-yard', 'yard.glb'), '');
    const paths = [
      { path: 'four-demos-inputs/solar-v2/', folder: true },
      { path: 'four-demos-inputs/solar-v2/antelope.jpg', folder: false },
      { path: 'north-yard/yard.glb', folder: false },
      { path: 'north-yard/', folder: true },
      { path: 'north-yard/yard.glb/', folder: true },
      { path: 'treeline-rocks/', folder: true },
    ];
    assert.deepEqual(missingInputs(root, paths), [
      { path: 'four-demos-inputs/solar-v2/', folder: true, elsewhere: 'inputs' },
      { path: 'four-demos-inputs/solar-v2/antelope.jpg', folder: false, elsewhere: 'inputs' },
      { path: 'north-yard/yard.glb/', folder: true, elsewhere: null },
      { path: 'treeline-rocks/', folder: true, elsewhere: null },
    ]);
    assert.deepEqual(
      missingInputs(join(root, 'none'), paths).map((m) => m.path),
      paths.map((p) => p.path),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('every film input is found by the scan, the inputs of the seven films included', () => {
  const paths = new Map(filmInputs().map((p) => [p.path, p.films]));
  for (const [path, film] of [
    ['four-demos-inputs/chicago/grant-park-naip.jpg', 'city-to-street.js'],
    ['four-demos-inputs/solar-v2/', 'solar-landscape.js'],
    ['four-demos-inputs/studio/', 'the-scanned-workshop.js'],
    ['showcase-12-15-inputs/meteorite/', 'inside-a-meteorite.js'],
    ['showcase-12-15-inputs/ridge-bay-performance.glb', 'horse-at-the-ridge.js'],
    ['showcase-12-15-inputs/projectionist.glb', 'the-projectionist.js'],
    ['showcase-12-15-inputs/', 'opening-night.js'],
  ])
    assert.ok(paths.get(path)?.includes(film), `${path} from ${film}`);
});
