import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hardwarePaths } from './subgroups-paths.js';

// Regressions: under MARGO_COMPAT=1 (amd-gpu-hunt row 32, 2026-11-11) and on native Firefox 161 (KB-FF-RERUN1,
// 2026-11-29) subgroups-check asserted that the adapter offers subgroups and shader-f16, so it failed there and the
// steps after it never ran. A browser without a feature runs and verifies the fallback, and the hardware path is
// reported as not run, never as passed.
const both = { supported: true, half: true },
  neither = { supported: false, half: false };

test('an adapter without the features leaves both hardware paths not run, with the reason', () => {
  assert.deepEqual(hardwarePaths({ offers: neither, fast: neither, engine: 'firefox', compat: false }), [
    { feature: 'subgroups', reason: "this firefox adapter does not offer 'subgroups'" },
    { feature: 'shader-f16', reason: "this firefox adapter does not offer 'shader-f16'" },
  ]);
  assert.deepEqual(
    hardwarePaths({ offers: neither, fast: neither, engine: 'chromium', compat: true }).map((x) => x.reason),
    ["the WebGL2 layer does not offer 'subgroups'", "the WebGL2 layer does not offer 'shader-f16'"],
  );
});

test('one feature alone runs its own hardware path', () => {
  const half = { supported: false, half: true };
  assert.deepEqual(
    hardwarePaths({ offers: half, fast: half, engine: 'firefox', compat: false }).map((x) => x.feature),
    ['subgroups'],
  );
  assert.deepEqual(hardwarePaths({ offers: both, fast: both, engine: 'chromium', compat: false }), []);
});

test('an engine that misses an offered feature, or Chromium without one, fails', () => {
  assert.throws(
    () => hardwarePaths({ offers: both, fast: neither, engine: 'firefox', compat: false }),
    /is not the adapter's/,
  );
  assert.throws(
    () => hardwarePaths({ offers: neither, fast: both, engine: 'firefox', compat: false }),
    /is not the adapter's/,
  );
  assert.throws(
    () => hardwarePaths({ offers: neither, fast: neither, engine: 'chromium', compat: false }),
    /Chromium's adapter offers no 'subgroups'/,
  );
  assert.throws(
    () => hardwarePaths({ offers: both, fast: both, engine: 'chromium', compat: true }),
    /WebGL2 layer offers no/,
  );
});

test('subgroups-check judges its paths by the adapter and verifies every run', () => {
  const text = readFileSync(new URL('./subgroups-check.mjs', import.meta.url), 'utf8');
  assert.match(text, /window\.check\.offers\(\)/, "the adapter's own features are read");
  assert.match(text, /hardwarePaths\(\{ offers, fast, engine: hardware\.browserName, compat \}\)/);
  assert.match(text, /const a = verify\(fast, inputs\)/, 'every lane is verified with or without the features');
  assert.match(text, /assert\.equal\(a\.lanes, 1/, 'without subgroups: one lane');
  assert.match(text, /NOT RUN \$\{feature\} hardware path \(\$\{reason\}\)/);
  assert.match(text, /const plain = await run\(\[\]\)/, 'the featureless run follows everywhere');
});
