import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { encodePNG } from '@margoengine/headless';
import { checkShot } from '@margoengine/headless/look';
import { parseShot } from '../shot-file.mjs';
import { lookStills } from '../stills.mjs';

const size = [96, 64];
const scene = parseShot({
  format: 'margo-cutscene',
  version: 1,
  duration: 1,
  tracks: [],
  shot: {
    format: 'margo-shot',
    version: 1,
    id: 'stills-look-test',
    size,
    seconds: 1,
    page: { path: 'tools/shot/test/scene.html', engine: 'showcase.engine' },
    probes: { opening: 0, closing: 0.5 },
    probeLookBounds: { closing: { grain: [0, 1.25] } },
  },
});

function image(value) {
  const [width, height] = size;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const v = value(x, y);
      data.set([v, v, v, 255], 4 * (y * width + x));
    }
  return encodePNG({ width, height, data });
}

test('stills look catches the same failed grain probe as the production image check', async (t) => {
  const out = await mkdtemp(join(tmpdir(), 'margo-stills-look-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  const captured = [
    { index: 0, file: 'opening.png', aovs: { 'sky-coverage': { file: 'sky.png' } } },
    { index: scene.shot.fps / 2, file: 'closing.png', aovs: { 'sky-coverage': { file: 'sky.png' } } },
  ];
  await Promise.all([
    image((x, y) => 50 + x + y).then((png) => writeFile(join(out, 'opening.png'), png)),
    image((x, y) => 90 + 25 * ((x + y) % 2)).then((png) => writeFile(join(out, 'closing.png'), png)),
    image((x, y) => (y < 12 ? 255 : 0)).then((png) => writeFile(join(out, 'sky.png'), png)),
  ]);
  const normal = await checkShot({
    manifest: {
      id: scene.shot.id,
      header: scene.shot,
      probes: {
        opening: { file: 'opening.png', aovs: { 'sky-coverage': 'sky.png' } },
        closing: { file: 'closing.png', aovs: { 'sky-coverage': 'sky.png' }, lookBounds: { grain: [0, 1.25] } },
      },
    },
    read: (file) => readFile(join(out, file)),
  });
  const report = await lookStills(out, out, scene, captured);
  assert.deepEqual(report.json, normal.json);
  const checks = report.json.probes.map(({ results }) => results.find(({ check }) => check === 'grain'));
  assert.equal(checks[0].pass, true);
  assert.equal(checks[1].pass, false);
  assert.deepEqual(checks[1].bound, [0, 1.25]);
  assert.equal(report.pass, false);
  assert.deepEqual(JSON.parse(await readFile(join(out, 'look.json'), 'utf8')), report.json);
  await assert.rejects(lookStills(out, out, scene, [captured[0]]), /no captured frame/);
  await assert.rejects(
    lookStills(out, out, { ...scene, shot: { ...scene.shot, moving: true } }, captured),
    /full shot/,
  );
});
