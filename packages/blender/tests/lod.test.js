// Level-of-detail export: tests/fixtures/lod.margo (made by tools/blender-addon/tests/blender_lod.py in Blender 5.3 beta) holds
// Pine_LOD0, _LOD1 and _LOD2 with MSFT_lod on the first and `margo:lod_coverage` 0.5, 0.2, 0.01 as MSFT_screencoverage. It loads
// as a model whose `lods` the LOD system drives: the finest level shows, the coarser ones start hidden, and the levels switch
// at the coverage thresholds (no timing; the system is driven by hand).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { headless, headlessModels } from '../../../tests/support/pbr-snapshot.js';
import { decodeMargo, parseMargo } from '../dist/index.js';
import { LOD } from '../../lod/dist/index.js';

const bytes = await readFile(new URL('./fixtures/lod.margo', import.meta.url));

test('the file holds MSFT_lod on the finest level only, with the coverage and the levels out of the scene roots', () => {
  const { document } = decodeMargo(bytes),
    names = (ids) => ids.map((i) => document.nodes[i].name),
    fine = document.nodes.find((n) => n.name === 'Pine_LOD0');
  assert.deepEqual(names(fine.extensions.MSFT_lod.ids), ['Pine_LOD1', 'Pine_LOD2']);
  assert.deepEqual(fine.extras.MSFT_screencoverage, [0.5, 0.2, 0.01]);
  assert.deepEqual(names(document.scenes[0].nodes).sort(), ['Pine_LOD0', 'Rock']);
  assert.deepEqual(document.extensionsUsed, ['MSFT_lod']);
  assert.equal(document.nodes.find((n) => n.name === 'Rock').extensions, undefined);
});

test('the loaded model lists the object, hides the coarse levels and the LOD system switches them by coverage', async () => {
  await headlessModels(async () => {
    const engine = await headless();
    try {
      const model = await parseMargo(engine, bytes);
      assert.equal(model.lods.length, 1);
      const [lod] = model.lods;
      assert.deepEqual(
        lod.levels.map((n) => n.name),
        ['Pine_LOD0', 'Pine_LOD1', 'Pine_LOD2'],
      );
      assert.deepEqual(lod.screenCoverage, [0.5, 0.2, 0.01]);
      assert.deepEqual(
        lod.levels.map((n) => n.visible),
        [true, false, false],
      );
      // Drive the LOD system's own level table by hand: the object at each level is what shows at that coverage.
      const added = [];
      LOD.fromModel({ add: (anchor, levels) => added.push({ anchor, levels }) }, model);
      const { levels } = added[0];
      assert.deepEqual(
        levels.map((l) => [l.object?.name ?? null, l.screen]),
        [
          ['Pine_LOD0', undefined],
          ['Pine_LOD1', 0.5],
          ['Pine_LOD2', 0.2],
          [null, 0.01],
        ],
      );
    } finally {
      engine.dispose();
    }
  });
});
