// Real-GPU check that create3MFMesh draws 3MF multiproperties stacks as the 3MF Materials and Properties Extension
// 1.2.1, chapter 5, blends them, in linear light: mix is rgb = new.rgb * new.a + acc.rgb * (1 - new.a) and
// a = new.a + acc.a * (1 - new.a); multiply is rgb = new.rgb * acc.rgb and a = new.a * acc.a.
//   - multiprop-opaque.3mf: a #0090FF colour group under Star.png and Smiley.png, both mixed. Its first layer is opaque.
//   - multiprop-metallic.3mf: the same textures over a #C0C0C0 base material. A material first layer is skipped with
//     its blend method ("the consumer SHOULD skip the first layer"), the second layer's RGBA starts the stack, and the
//     result goes over the material by the accumulated alpha.
//   - the metallic sample with the smiley taken out and an opaque green colour layer over the material, the star
//     multiplied over it: the star's alpha multiplies the stack's, so where the star is see-through the material shows.
//     The reader before this check blended the material in as an opaque first layer and drew the green times the
//     star's texels there instead.
// The front face fills the canvas, unlit. Where both images are flat over the area one pixel samples, so filtering
// cannot move the value, the pixel must be the layers blended on the CPU from the images' own texels, within 3 of 255.
// Every kind of overlap must be met. WebGPU must report no validation error. Run from the repository root after
// building packages, natively and with MARGO_COMPAT=1 (both pass, 2026-11-30):
//   node packages/loaders/tests/threemf-layers-gpu-check.mjs
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';
import { compatRun } from '../../../scripts/support/compat-shim.js';
import { decodePNG } from '../../../tests/support/png.js';
process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));

const compat = compatRun(),
  size = 128;
const context = await openBrowser({ startPath: '/packages/loaders/tests/threemf-layers-gpu.html', port: 5294 }),
  { page } = context,
  pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('console', (m) => m.type() === 'error' && pageErrors.push(m.text()));
const decode = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4),
  encode = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055),
  mix = (acc, rgb, a) => [...acc.slice(0, 3).map((below, c) => rgb[c] * a + below * (1 - a)), a + acc[3] * (1 - a)],
  /** Linear colour and alpha of an 8-bit texel. */
  linear = (t) => [...[0, 1, 2].map((c) => decode(t[c] / 255)), t[3] / 255],
  over = (surface, acc) => surface.map((s, c) => s * (1 - acc[3]) + acc[c] * acc[3]);
const stacks = {
  opaque: {
    layers: [
      ['color', 'mix', undefined, undefined],
      ['texture', 'mix', 0, undefined],
      ['texture', 'mix', 1, undefined],
    ],
    // The first layer is opaque; each texture mixes over it.
    blend: (star, smiley) => mix(mix([...[0, 0x90 / 255, 1].map(decode), 1], star, star[3]), smiley, smiley[3]),
    kinds: ['color', 'star', 'both'],
  },
  metallic: {
    layers: [
      ['color', 'mix', undefined, true],
      ['texture', 'mix', 0, undefined],
      ['texture', 'mix', 1, undefined],
    ],
    blend: (star, smiley) => over(Array(3).fill(decode(0xc0 / 255)), mix(star, smiley, smiley[3])),
    kinds: ['color', 'star', 'both'],
  },
  multiply: {
    layers: [
      ['color', 'mix', undefined, true],
      ['color', 'mix', undefined, undefined],
      ['texture', 'multiply', 0, undefined],
    ],
    blend: (star) =>
      over(
        Array(3).fill(decode(0xc0 / 255)),
        [0, 1, 2, 3].map((c) => star[c] * (c === 1 || c === 3 ? 1 : 0)),
      ),
    kinds: ['color', 'star'],
  },
};
try {
  await page.waitForFunction(() => window.ready, null, { timeout: 30000 });
  for (const [name, stack] of Object.entries(stacks)) {
    const { layers, materials, textures, images } = await page.evaluate((s) => window.check.draw(s), name);
    assert.deepEqual(
      layers.map((l) => [l.kind, l.blend, l.texture, l.material]),
      stack.layers,
    );
    assert.equal(materials, 2);
    assert.equal(textures, name === 'multiply' ? 1 : 2);
    const png = await page.locator('#a').screenshot();
    if (process.env.MARGO_SHOT) (await import('node:fs')).writeFileSync(`${process.env.MARGO_SHOT}-${name}.png`, png);
    const shot = await decodePNG(png);
    assert.equal(shot.width, size);
    const met = { color: 0, star: 0, smiley: 0, both: 0 };
    let checked = 0;
    for (let py = 2; py < size - 2; py += 3)
      for (let px = 2; px < size - 2; px += 3) {
        // The texel under the pixel's centre in each image, if the image is flat over the pixel's whole footprint.
        const texel = ({ width, height, data }) => {
          const x = Math.floor(((px + 0.5) / size) * width),
            y = Math.floor(((py + 0.5) / size) * height),
            r = Math.ceil((2 * width) / size) + 1,
            at = (i, j) => data.slice((j * width + i) * 4, (j * width + i) * 4 + 4).join();
          for (let j = y - r; j <= y + r; j++)
            for (let i = x - r; i <= x + r; i++)
              if (i < 0 || j < 0 || i >= width || j >= height || at(i, j) !== at(x, y)) return undefined;
          return data.slice((y * width + x) * 4, (y * width + x) * 4 + 4);
        };
        const star = texel(images[0]),
          smiley = texel(images[1]);
        if (!star || !smiley) continue;
        const want = stack
            .blend(linear(star), linear(smiley))
            .slice(0, 3)
            .map((v) => Math.round(encode(v) * 255)),
          got = [...shot.data.slice((py * size + px) * 4, (py * size + px) * 4 + 3)];
        assert.ok(
          got.every((v, c) => Math.abs(v - want[c]) <= 3),
          `${name} pixel ${px},${py}${compat ? ' (compat)' : ''}: ${got} should be ${want} (star ${star}, smiley ${smiley})`,
        );
        checked++;
        const s = star[3] > 0,
          m = smiley[3] > 0 && name !== 'multiply';
        met[s && m ? 'both' : m ? 'smiley' : s ? 'star' : 'color']++;
      }
    console.log(`3MF layered textures, ${name}${compat ? ' (compat)' : ''}: ${checked} pixels`, JSON.stringify(met));
    for (const kind of stack.kinds) assert.ok(met[kind] >= 3, `${name}: too few ${kind} pixels: ${met[kind]}`);
  }
  assert.deepEqual(await page.evaluate(() => window.check.errors), []);
  assert.deepEqual(pageErrors, []);
} finally {
  // fixed-wait: a bounded close, so a browser that hangs while closing cannot hang past 15 s
  await Promise.race([context.close(), new Promise((resolve) => setTimeout(resolve, 15000).unref())]);
}
console.log('3MF layered textures draw check passed');
