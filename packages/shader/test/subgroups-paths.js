// Which paths a subgroups run covered, judged from what the adapter itself offers (asked of navigator.gpu, never of the
// engine). A feature the browser lacks leaves its hardware path "not run", with the reason, and the same lanes are then
// held to the documented fallback: a subgroup of one lane, and f32 (docs/limits.md "Subgroups and half floats").
import assert from 'node:assert/strict';

const FEATURES = [
  { feature: 'subgroups', flag: 'supported' },
  { feature: 'shader-f16', flag: 'half' },
];

/**
 * `offers` and `fast` are `{ supported, half }`: the adapter's features, and what the engine gave a stage that asked for
 * both. `engine` is the browser engine of the run; `compat` is a run on the WebGL2 layer. Returns the hardware paths
 * that did not run, each `{ feature, reason }`.
 */
export function hardwarePaths({ offers, fast, engine, compat }) {
  for (const { feature, flag } of FEATURES) {
    // The engine has to give a feature the adapter offers, and cannot give one it does not.
    assert.equal(fast[flag], offers[flag], `the engine's '${feature}' support is not the adapter's`);
    if (compat) assert.ok(!offers[flag], `the WebGL2 layer offers no '${feature}'`);
    // Chromium has both on every GPU this project tests on, so losing one there is a failure, never a "not run".
    else if (engine === 'chromium') assert.ok(offers[flag], `Chromium's adapter offers no '${feature}'`);
  }
  const where = compat ? 'the WebGL2 layer' : `this ${engine} adapter`;
  return FEATURES.filter(({ flag }) => !offers[flag]).map(({ feature }) => ({
    feature,
    reason: `${where} does not offer '${feature}'`,
  }));
}
