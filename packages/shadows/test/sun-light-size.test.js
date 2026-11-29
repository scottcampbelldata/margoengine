// KB-TREELINE-TREESEP1: a shadow's penumbra comes from the light's size. Unset, it was 0.02, a light four times the sun's
// width, and a scene that hand-set 0.48 (a light about 50 degrees across) spread every tree's shadow over its whole stand
// as an even grey: the Above the Treeline meadow took 0.63 of its sunlight under a sun at the camera's back, and no tree
// threw a shadow on it under a side sun. Unset, the penumbra is now the sun's own, from the disc the sky package draws.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { SUN_ANGULAR_RADIUS } from '@margoengine/sky';
import { SUN_LIGHT_SIZE } from '../dist/index.js';

test("the default light size is the tangent of the sky's sun radius, 0.2666 degrees", () => {
  assert.equal(SUN_LIGHT_SIZE, Math.tan(SUN_ANGULAR_RADIUS));
  assert.ok(Math.abs((SUN_ANGULAR_RADIUS * 180) / Math.PI - 0.2666) < 1e-4);
  // A tree 18 m tall: the edge of its shadow on the ground blurs over 8 to 9 cm each side, not 36 cm (0.02) or 8.6 m (0.48).
  assert.ok(Math.abs(SUN_LIGHT_SIZE * 18 - 0.0838) < 1e-3);
});

test('Shadows and VirtualShadows fall back to the sun when no lightSize is given, and to nothing else', async () => {
  for (const file of ['index.ts', 'virtual.ts']) {
    const source = await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8'),
      fallbacks = [...source.matchAll(/lightSize \?\? ([\w.]+)/g)].map((m) => m[1]);
    assert.ok(fallbacks.length >= 1, file);
    assert.deepEqual(new Set(fallbacks), new Set(['SUN_LIGHT_SIZE']), `${file}: ${fallbacks}`);
  }
});
