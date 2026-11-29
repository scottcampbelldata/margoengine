// The bars the biomes shadows check's frames must meet (shadows-check.mjs), apart so Node can show without a GPU that
// each real defect still fails one (shadows-compare.test.js).
import assert from 'node:assert/strict';

/** `r` is compareShadows's result for the check's view. */
export function assertShadowFrame(r) {
  // As framed the ground and trees hold 0.821 of the frame and the sky above the horizon the rest. Sky is not counted as
  // lit ground, so a hole in the terrain, a tile that never streamed or a view turned to the sky has to fail here.
  assert.ok(r.ground > 0.81, `ground and trees fill the frame below the horizon: ${r.ground}`);
  assert.ok(r.lit > 0.9, `lit share of the ground and tree pixels: ${r.lit}`);
  assert.ok(r.darker >= 0.05, `share of ground pixels at least 20 percent darker with shadows: ${r.darker}`);
  // The same bound as a share of the whole frame, as the check held it before it read ground pixels only.
  assert.ok(r.darker * r.ground >= 0.05, `share of the frame at least 20 percent darker: ${r.darker * r.ground}`);
}
