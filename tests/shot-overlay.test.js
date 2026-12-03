// KB-SHOT-RESOLVE3: captions and end cards are laid over the shot's frame after its supersampled resolve, not drawn
// into the big canvas under it. A caption's dark box beside a white letter, drawn into the canvas, went through the
// resolve's cubic, whose negative lobes took the box below 0, and the encode clipped those values to black: near-black
// pixels (0, 0, about 12) inside the box that lifted the treeline stills' speckle (opening 1.5 to 7.7 ppm). Laid over
// after the resolve (tools/shot/pixels.js resolveFrame `overlay`, Porter and Duff's over in sRGB-coded values, as the
// UI pass blends over an 8-bit canvas), the caption is exactly what a canvas at the output size shows. Plain data and
// a stand-in page: no browser and no GPU.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { blueNoise, linearToSrgb, overlayBytes, resolveFrame, srgbToLinear } from '../tools/shot/pixels.js';
import { pageHooks, shotStep } from '../tools/shot/render.mjs';
import { validateShot } from '../tools/shot/shot-file.mjs';

const root = resolve(import.meta.dirname, '..');
const noise = blueNoise(64);
const W = 96,
  H = 32;
// The film's caption box (film.js: '#111a23cf') and its letters ('#faf4e7'), premultiplied and sRGB coded, 0 to 1.
const BOX = [0x11, 0x1a, 0x23].map((v) => v / 255),
  BOX_ALPHA = 0xcf / 255,
  INK = [0xfa, 0xf4, 0xe7].map((v) => v / 255);
const GROUND = 0.002;

/** The caption at a point in output pixels: a box with white strokes 1.5 pixels wide every 5, coded RGBA premultiplied. */
function caption(x, y) {
  if (x < 8 || x >= W - 8 || y < 6 || y >= H - 6) return [0, 0, 0, 0];
  if (y >= 10 && y < H - 10 && (x - 12) % 5 >= 0 && (x - 12) % 5 < 1.5) return [...INK, 1];
  return [...BOX.map((v) => v * BOX_ALPHA), BOX_ALPHA];
}

/** The caption as an 8-bit layer at the output size: each pixel's coverage from 8 x 8 samples, as SDF text is cut. */
function layer() {
  const rgba = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const sum = [0, 0, 0, 0];
      for (let j = 0; j < 8; j++)
        for (let i = 0; i < 8; i++) {
          const c = caption(x + (i + 0.5) / 8, y + (j + 0.5) / 8);
          for (let k = 0; k < 4; k++) sum[k] += c[k] / 64;
        }
      for (let k = 0; k < 4; k++) rgba[(y * W + x) * 4 + k] = Math.round(sum[k] * 255);
    }
  return rgba;
}

/** A canvas `step` times the output, near-black ground, with the caption drawn into it (or not), summed linear RGB. */
function canvas(step, withCaption) {
  const cw = Math.round(W * step),
    ch = Math.round(H * step),
    sum = new Float32Array(cw * ch * 3),
    ground = linearToSrgb(GROUND);
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      const c = withCaption ? caption((x + 0.5) / step, (y + 0.5) / step) : [0, 0, 0, 0];
      for (let k = 0; k < 3; k++) sum[(y * cw + x) * 3 + k] = srgbToLinear(c[k] + (1 - c[3]) * ground);
    }
  return { sum, width: cw, height: ch };
}

const resolveAt = (step, options) => {
  const { sum, width, height } = canvas(step, options.inCanvas);
  return resolveFrame({
    sum,
    width,
    height,
    count: 1,
    outWidth: W,
    outHeight: H,
    noise,
    noiseSize: 64,
    ...options.more,
  });
};

/** Channel values at 0 inside the caption's box. */
function blackInBox(rgba) {
  let n = 0;
  for (let y = 6; y < H - 6; y++)
    for (let x = 8; x < W - 8; x++) for (let c = 0; c < 3; c++) if (rgba[(y * W + x) * 4 + c] === 0) n++;
  return n;
}

test('a caption drawn into the supersampled canvas rings its box to black (the control, KB-SHOT-RESOLVE3)', () => {
  for (const step of [1.5, 2])
    assert.ok(
      blackInBox(resolveAt(step, { inCanvas: true })) > 0,
      `at ${step}x the cubic takes the box beside a white stroke below 0`,
    );
});

test('a caption laid over after the resolve rings nothing to black, and is exactly the 1x canvas where it covers whole', () => {
  const over = layer();
  // The same caption composited over the ground on an 8-bit canvas at the output size.
  const ground = linearToSrgb(GROUND) * 255;
  for (const step of [1.5, 2]) {
    const rgba = resolveAt(step, { inCanvas: false, more: { overlay: over } });
    assert.equal(blackInBox(rgba), 0, `at ${step}x no value in the box is clipped to black`);
    let opaque = 0;
    for (let p = 0; p < W * H; p++) {
      const a = over[p * 4 + 3];
      if (a !== 255) continue;
      opaque++;
      for (let c = 0; c < 3; c++) assert.equal(rgba[p * 4 + c], over[p * 4 + c], `a stroke pixel is its own level`);
    }
    assert.ok(opaque > 100, 'the strokes cover whole pixels');
    // A box pixel away from the strokes: the box over the ground, within the dither (two levels wide).
    const p = 20 * W + 9,
      want = over[p * 4] + (1 - over[p * 4 + 3] / 255) * ground;
    assert.ok(Math.abs(rgba[p * 4] - want) < 2, `box over ground: ${rgba[p * 4]} against ${want}`);
  }
});

test('the precise frame holds the overlay too, before the dither', () => {
  const over = layer(),
    precise = new Float32Array(W * H * 3);
  resolveAt(2, { inCanvas: false, more: { overlay: over, precise } });
  const p = 20 * W + 12;
  assert.equal(over[p * 4 + 3], 255);
  assert.ok(Math.abs(precise[p * 3] - over[p * 4] / 255) < 1e-6);
  assert.throws(() => resolveAt(2, { inCanvas: false, more: { overlay: new Uint8Array(4) } }), RangeError);
});

test('overlayBytes lays premultiplied coded bytes over a frame at its own size', () => {
  const frame = new Uint8ClampedArray([100, 100, 100, 255, 100, 100, 100, 255, 100, 100, 100, 255]),
    over = new Uint8Array([0, 0, 0, 0, 255, 128, 0, 255, 64, 64, 64, 128]);
  overlayBytes(frame, over);
  assert.deepEqual(Array.from(frame), [100, 100, 100, 255, 255, 128, 0, 255, 114, 114, 114, 255]);
  assert.throws(() => overlayBytes(frame, new Uint8Array(4)), RangeError);
});

test('every kept frame passes the page overlay to the capture (shot.page.overlay)', async () => {
  const asked = [];
  let physicalChecks = 0;
  globalThis.__margoCheckPhysicalFrame = () => ++physicalChecks;
  globalThis.__margoShot = {
    queued: 1,
    get: () => undefined,
    frame: () => true,
    capture: async (_, options) => {
      asked.push(options);
      return { size: [W, H], via: 'gpu', render: [W * 2, H * 2], done: options.sub === options.subs - 1 };
    },
    hash: async () => 'hash',
    samples: 4,
    settle: async () => {},
  };
  try {
    await shotStep({
      subs: [{ time: { ms: 0, seconds: 0 } }, { time: { ms: 1, seconds: 0.001 } }],
      kept: 0,
      ...pageHooks({ page: { engine: 'showcase.engine', overlay: 'showcase.overlay', canvas: 'canvas' } }),
      warmup: false,
    });
  } finally {
    delete globalThis.__margoShot;
    delete globalThis.__margoCheckPhysicalFrame;
  }
  assert.equal(physicalChecks, 2);
  assert.deepEqual(asked, [
    { sub: 0, subs: 2, overlay: 'showcase.overlay', gpu: false, precise: false },
    { sub: 1, subs: 2, overlay: 'showcase.overlay', gpu: false, precise: false },
  ]);
});

test('shot.page.overlay is a dotted page name, and sets the query itself', () => {
  const file = (page) => ({
    format: 'margo-cutscene',
    version: 1,
    duration: 4,
    tracks: [],
    shot: {
      format: 'margo-shot',
      version: 1,
      id: 'overlay',
      seconds: 2,
      page: { path: 'examples/storm-light/index.html', engine: 'stormLight.engine', ...page },
    },
  });
  const paths = (page) => validateShot(file(page)).map((issue) => issue.path);
  assert.deepEqual(paths({ overlay: 'showcase.overlay' }), []);
  assert.ok(paths({ overlay: 'showcase.overlay()' }).includes('shot.page.overlay'));
  assert.ok(paths({ overlay: 'a.b', query: { overlay: 1 } }).includes('shot.page.query.overlay'));
});

test("every showcase film lays its captions and end card over after the resolve (film.js's overlay hook)", () => {
  const dir = resolve(root, 'examples/showcase-films'),
    films = readdirSync(dir).filter((name) => name.endsWith('.shot.json'));
  assert.ok(films.length >= 18);
  for (const name of films) {
    const { shot } = JSON.parse(readFileSync(resolve(dir, name), 'utf8'));
    assert.equal(shot.page.overlay, 'showcase.overlay', `${name} draws its captions through the overlay`);
  }
  const film = readFileSync(resolve(dir, 'film.js'), 'utf8');
  assert.match(film, /UiRenderer\.attach\(engine, ui, \{ layer: params\.has\('overlay'\) \}\)/);
  assert.match(film, /overlay: \(\{ width, height \}\) => uiRenderer\.renderLayer\(width, height\)/);
});
