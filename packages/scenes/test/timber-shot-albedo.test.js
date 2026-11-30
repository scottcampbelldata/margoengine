// KB-LOOK-TV-HAZEBOUNCE1: the timber-valley shot page coded its albedo masks with a 1/2.2 power, while T6
// (@margoengine/headless/look albedoOf and bounce) decodes them with the sRGB curve, so dark ground read up to 7 percent
// bright. Each mask must code its channel with targetSrgb of @margoengine/post/mrt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('timber-valley shot: the albedo masks are sRGB coded with targetSrgb', () => {
  const page = readFileSync(new URL('./timber-valley-shot.html', import.meta.url), 'utf8');
  for (const c of ['R', 'G', 'B'])
    assert.ok(
      page.includes(`albedo${c}:{wgsl:'vec4f(targetSrgb(t.albedo.rgb).${c.toLowerCase()}, 0, 0, 1)',format:'r8unorm'}`),
      `albedo${c} codes its channel with targetSrgb`,
    );
  assert.doesNotMatch(page, /pow\([^)]*t\.albedo[^;]*2\.2/, 'no power-law coding of the albedo');
});
