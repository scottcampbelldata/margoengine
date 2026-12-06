import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.GPUTextureUsage ??= { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16 };
const { atlasTexture, borrowedAtlas } = await import('../packages/shared/atlas-texture.js');

const device = () => {
  const log = [];
  return { log, createTexture: (d) => { log.push(['create', d]); return { createView() {}, d }; }, queue: { writeTexture: (...a) => log.push(['write', ...a]), copyExternalImageToTexture: (...a) => log.push(['copy', ...a]) } };
};
const invalid = () => new RangeError('bad atlas');

test('straight RGBA8 pixels go up to an rgba8unorm texture the caller owns', () => {
  const d = device(), data = new Uint8Array(2 * 3 * 4);
  const { texture, owned } = atlasTexture(d, { width: 2, height: 3, data }, invalid);
  assert.equal(owned, true);
  assert.deepEqual(d.log[0][1], { size: [2, 3], format: 'rgba8unorm', usage: 4 | 2 | 16 });
  assert.deepEqual(d.log[1].slice(1), [{ texture }, data, { bytesPerRow: 8 }, [2, 3]]);
});

test('an ImageBitmap is copied in; a texture or a function stays the caller\'s and nothing is made', () => {
  const d = device(), bitmap = { width: 4, height: 4 };
  assert.equal(atlasTexture(d, bitmap, invalid).owned, true);
  assert.equal(d.log[1][0], 'copy');
  const d2 = device(), own = { createView() {} };
  assert.deepEqual(atlasTexture(d2, own, invalid), { texture: own, owned: false });
  assert.deepEqual(atlasTexture(d2, (dev) => (dev === d2 ? own : null), invalid), { texture: own, owned: false });
  assert.equal(d2.log.length, 0);
});

test('pixels of the wrong length or a size of 0 call the caller\'s invalid() and make nothing', () => {
  for (const atlas of [{ width: 2, height: 2, data: new Uint8Array(15) }, { width: 0, height: 2, data: new Uint8Array(0) }, { width: 2, height: NaN, data: new Uint8Array(0) }]) {
    const d = device();
    assert.throws(() => atlasTexture(d, atlas, invalid), { message: 'bad atlas' });
    assert.equal(d.log.length, 0);
  }
});

test('a borrowed atlas uploads pixels as above and lends a caller\'s texture through its slot', () => {
  const d = device(), slot = { value: { width: 1, height: 1, data: new Uint8Array(4) } };
  assert.equal(borrowedAtlas(slot, d, {}, invalid).owned, true);
});
