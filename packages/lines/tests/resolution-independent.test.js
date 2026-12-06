import test from 'node:test';
import assert from 'node:assert/strict';
import { Lines, linePixelScale } from '../dist/index.js';

test('a reference height makes a line the same fraction of the frame at 1080p and 4K', () => {
  // A 4K canvas laid out at its own size (CSS 3840 wide): CSS-pixel widths keep their pixel size, half the fraction of the picture.
  const css1080 = linePixelScale(1920, 1080, 1920),
    css4k = linePixelScale(3840, 2160, 3840);
  assert.equal(css1080 / 1080, (css4k / 2160) * 2);
  const ref1080 = 4 * linePixelScale(1920, 1080, 1920, 1080),
    ref4k = 4 * linePixelScale(3840, 2160, 3840, 1080);
  assert.equal(ref1080 / 1080, ref4k / 2160);
  assert.equal(ref4k, 8);
});

test('referenceHeight is validated and optional', () => {
  assert.doesNotThrow(() => new Lines());
  assert.doesNotThrow(() => new Lines({ referenceHeight: 1080 }));
  assert.throws(() => new Lines({ referenceHeight: 0 }), TypeError);
  assert.throws(() => new Lines({ referenceHeight: NaN }), TypeError);
});
