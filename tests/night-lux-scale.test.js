// KB-SKY-NIGHTGAIN1: the sky's own moon (`lighting.moon` with no `intensity`) gives its measured lux in the sky's units,
// lux x Sky.luxScale, and the night's colours draw at luxScale too. A page that derives the moon at the default
// intensity of 1 (or 5) draws its moonlit land and its night sky at 1/108,437 (or 1/21,687) of their light: black. The
// Aurora demo did, after step 3. Every page, demo and kit that derives the moon lights its sky in lux.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const roots = ['demos', 'examples', 'packages/sky/src', 'packages/scenes/src'];
const skip = new Set(['node_modules', 'dist', 'assets', 'downloads', 'test', 'tests']);
const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!skip.has(name)) walk(path);
    } else if (/\.(m?js|ts|html)$/.test(name) && !/\.d\.ts$/.test(name)) files.push(path);
  }
};
for (const root of roots) walk(root);

// A derived moon: `moon: {}` or `moon: { ... }` without an `intensity` of its own, in a lighting object.
const derived = (text) =>
  [...text.matchAll(/\bmoon\s*:\s*\{([^{}]*)\}/g)].some((m) => !/\bintensity\s*:/.test(m[1]) && /lighting/.test(text));

test("every page that lights with the sky's own moon lights its sky in lux (KB-SKY-NIGHTGAIN1)", () => {
  const offScale = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    if (!derived(text)) continue;
    if (!/intensity\s*:\s*SUN_ILLUMINANCE/.test(text)) offScale.push(file);
  }
  // base.ts documents the option; day-presets.ts derives the moon only for a sun below the horizon, where sunScene
  // lights in lux (packages/sky/test/scenes.test.js holds that).
  const documented = new Set([
    join('packages', 'sky', 'src', 'base.ts'),
    join('packages', 'sky', 'src', 'day-presets.ts'),
  ]);
  assert.deepEqual(
    offScale.filter((f) => !documented.has(f)),
    [],
    'these derive the moon at an intensity other than SUN_ILLUMINANCE',
  );
});

test('the guard sees a derived moon off the lux scale', () => {
  assert.equal(derived('lighting: { moon: {} }'), true);
  assert.equal(derived('lighting: { moon: { cloudCover: 1 } }'), true);
  assert.equal(derived('lighting: { moon: { intensity: 0.05 } }'), false);
});
