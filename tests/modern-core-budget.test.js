import test from 'node:test';
import assert from 'node:assert/strict';
import { CORE_STAGE_GZIP_LIMIT, checkCoreBudget } from '../scripts/core-budget.js';
import { gzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import { bundleBytes, external, measureCoreStage } from '../scripts/measure-size.js';
test('core + stage gate rejects the ceiling and any excess', async () => {
  checkCoreBudget(19_999);
  checkCoreBudget(CORE_STAGE_GZIP_LIMIT - 1);
  // Never above the 30,000 B cap (AGENTS.md, Scott 2026-11-15).
  assert.ok(CORE_STAGE_GZIP_LIMIT <= 30_000);
  for (const value of [CORE_STAGE_GZIP_LIMIT, CORE_STAGE_GZIP_LIMIT + 1])
    assert.throws(() => checkCoreBudget(value), /below/);
  for (const value of [NaN, -1, 19_999.5]) assert.throws(() => checkCoreBudget(value), /Invalid/);
  const { raw, gzip, modules } = await measureCoreStage();
  assert.ok(raw > gzip && gzip < CORE_STAGE_GZIP_LIMIT);
  assert.ok(modules.some((path) => path.includes('/packages/stage/')));
  assert.ok(modules.some((path) => path.includes('/packages/core/')));
  assert.ok(
    modules.every((path) => !path.replaceAll('\\', '/').includes('/packages/kinematics-constraints/')),
    'Kinematics constraints entered core + stage',
  );
  for (const name of ['decoders', 'gltf'])
    assert.ok(
      modules.every((path) => !path.replaceAll('\\', '/').includes(`/packages/${name}/`)),
      name + ' entered core + stage',
    );
});

// build-modern's size records stop a full build when Core + glTF reaches 30,776 B gzip (30 KiB until 2026-11-30, raised
// by Scott for KB-FF-DEVICEKEEP1; 30,747 B for the core bug fix KB-LASTTRAIN-TEXTURES16; 30,776 B for the glTF root fix 74ecc3803b, 30,746 to 30,775 B). A full build is the only other place it ran, so core growth (snapshot and
// multi-draw, +156 B) passed every test and stopped the build.
test('core + the glTF root stay below the 30,776 B gzip gate of build-modern', async () => {
  const gzip = async (name) =>
    gzipSync(await bundleBytes(resolve(import.meta.dirname, '..', 'packages', name, 'dist', 'index.js'), external))
      .length;
  const core = await gzip('core'),
    gltf = await gzip('gltf');
  assert.ok(core + gltf < 30_776, `core ${core} B + glTF ${gltf} B gzip is not below 30,776 B`);
});
