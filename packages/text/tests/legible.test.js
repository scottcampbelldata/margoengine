import test from 'node:test';
import assert from 'node:assert/strict';
import { contrastRatio, legibleStyle, scrimOpacity } from '../src/legible.ts';

// House label colours (linear) and backgrounds a diagram label meets: snow, plaster, mid rock, shadow, black.
const srgb = (h) => [16, 8, 0].map((s) => (((parseInt(h.slice(1), 16) >> s) & 255) / 255) ** 2.2);
const FILLS = ['#f3eee3', '#efb45a', '#8fb3cc', '#a9b2b7', '#c9432b'].map(srgb);
const BACKGROUNDS = [[1, 1, 1], srgb('#f7f4ee'), srgb('#ebe4d5'), srgb('#7d858a'), srgb('#141a1f'), [0, 0, 0]];

test('contrastRatio matches WCAG: black on white is 21, equal colours 1', () => {
  assert.ok(Math.abs(contrastRatio([0, 0, 0], [1, 1, 1]) - 21) < 1e-9);
  assert.equal(contrastRatio([0.3, 0.3, 0.3], [0.3, 0.3, 0.3]), 1);
});

test('the halo of a house label holds 4.5:1 on every background, snow and plaster included', () => {
  for (const fill of FILLS) {
    for (const background of BACKGROUNDS) {
      const s = legibleStyle(fill, { background });
      // Measured on the pixel the glyph edge sits on: the halo laid over this background.
      const edge = background.map((b, i) => b + (s.outlineColor[i] - b) * s.outlineOpacity);
      assert.ok(contrastRatio(fill, edge) >= 4.5, `fill ${fill} on ${background}: ${contrastRatio(fill, edge)}`);
      assert.ok(s.contrast >= 4.5);
    }
    // With no background given the worst case holds, so the default is safe over any picture.
    assert.ok(legibleStyle(fill).contrast >= 4.5);
  }
});

test('scrimOpacity lifts paper text over bright footage to 4.5:1 and is 0 over a dark picture', () => {
  const paper = srgb('#f3eee3');
  for (const bg of [[1, 1, 1], srgb('#d8d0c0'), srgb('#7d858a')]) {
    const a = scrimOpacity(paper, bg);
    const lifted = bg.map((b) => b * (1 - a) + 0.005 * a);
    assert.ok(a > 0);
    assert.ok(contrastRatio(paper, lifted) >= 4.5 - 1e-3);
  }
  assert.equal(scrimOpacity(paper, srgb('#141a1f')), 0);
});
