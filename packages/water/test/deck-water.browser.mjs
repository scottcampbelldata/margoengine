// Green water on a deck (@margoengine/water/deck-water, SEA-11 J1 for the Fitzgerald film), drawn from the physics' own
// sheet: a 20 by 6 m deck with the sea standing 1 m over its +x edge, its water stepped by the physics' `stepDeck`
// (shallow water after Zhang and Reed 2024, the sea coming aboard as a dam breaks). Wet-deck pixels must appear only
// while and where the solver's depth is above 0: none on the dry deck before the sea comes aboard, none over the half of
// the deck the front has not reached (Ritter's front, 2 sqrt(g h0) = 6.3 m/s, is 3 m in at 0.5 s), both halves once it
// has flooded, none again once the deck has drained, and none for a film thinner than the sheet's 1 mm edge.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';
import { closeAll } from '../../../scripts/support/shutdown.mjs';
import { decodePNG } from '../../../tests/support/png.js';

process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
await mkdir('test-results', { recursive: true });
const { stepDeck } = await import('../../physics/dist/seakeeping.js');

const WIDTH = 640,
  HEIGHT = 360,
  nx = 40,
  nz = 12,
  deck = { nx, nz, x0: -10, z0: -3, dx: 0.5, dz: 0.5, height: new Float64Array(nx * nz) },
  water = new Float64Array(3 * nx * nz),
  // The sea 1 m over the +x edge, coming in at 1 m/s; a bulwark (a wall) along the other edges.
  outside = (x) => (x > 9.9 ? [1, -1, 0] : [Number.NaN, 0, 0]),
  surface = () => ({ ...deck, height: Array.from(deck.height), depth: Array.from(water.subarray(0, nx * nz)) });
const frames = { dry: surface() };
for (let f = 1; f <= 180; f++) {
  stepDeck(deck, water, [0, -9.81, 0], outside, 1 / 60);
  if (f === 30) frames.front = surface();
}
frames.flooded = surface();
// The front at 0.5 s: the solver's own depths, dry over the -x half.
const reach = Math.min(...frames.front.depth.flatMap((h, c) => (h > 0 ? [deck.x0 + ((c % nx) + 0.5) * deck.dx] : [])));
assert.ok(reach > 0, `the front reached x = ${reach} m at 0.5 s; the test needs the -x half dry`);
assert.ok(
  frames.flooded.depth.every((h) => h > 0.001),
  'the deck floods in 3 s',
);
frames.drained = { ...frames.flooded, depth: frames.flooded.depth.map(() => 0) };
frames.film = { ...frames.flooded, depth: frames.flooded.depth.map(() => 0.0005) };

const browser = await openBrowser({ startPath: '/tests/modern-game.html', port: 'free' }),
  { page, hardware } = browser,
  errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
const shot = async (name) =>
  decodePNG(
    await page
      .locator('canvas')
      .screenshot({ path: `test-results/water-deck-water-${hardware.webgpu.vendor}-${name}.png` }),
  );
try {
  await page.evaluate(
    async ({ WIDTH, HEIGHT }) => {
      const { EngineKernel } = await import('/packages/core/dist/index.js');
      const { DeckWater } = await import('/packages/water/dist/deck-water.js');
      const canvas = document.createElement('canvas');
      canvas.style.cssText = `width:${WIDTH}px;height:${HEIGHT}px`;
      document.body.append(canvas);
      // Looking down the deck from over its -z side, x across the frame: x = 0 is the frame's middle column.
      const engine = await EngineKernel.create(canvas, {
        backend: 'webgpu',
        capacity: 16,
        background: '#5a6066',
        camera: { position: [0, 14, 9], target: [0, 0, 0], near: 0.3, far: 500 },
      });
      engine.stop?.();
      engine.gpu.pushErrorScope('validation');
      window.deck = { engine, water: DeckWater.attach(engine) };
    },
    { WIDTH, HEIGHT },
  );
  const draw = async (surface) =>
    page.evaluate(async (surface) => {
      const { engine, water } = window.deck;
      const sheet = water.update(surface, { position: [0, 0, 0], rotation: [0, 0, 0, 1] });
      engine.render({ delta: 0 });
      await engine.gpu.queue.onSubmittedWorkDone();
      for (let i = 0; i < 2; i++) await new Promise((done) => requestAnimationFrame(done));
      return sheet ? sheet.indices.length / 3 : 0;
    }, surface);
  const triangles = {},
    png = {};
  for (const name of ['dry', 'front', 'flooded', 'drained', 'film']) {
    triangles[name] = await draw(frames[name]);
    png[name] = await shot(name);
  }
  // Pixels that differ from the dry deck's frame (a screenshot repeats a frame only to a few pixels, KB-TEST-SHOTREPEAT1).
  const wet = (image, from = 0, to = WIDTH) => {
    let n = 0;
    for (let y = 0; y < HEIGHT; y++)
      for (let x = from; x < to; x++) {
        const i = 4 * (y * WIDTH + x);
        let d = 0;
        for (let k = 0; k < 3; k++) d += Math.abs(image.data[i + k] - png.dry.data[i + k]);
        if (d > 24) n++;
      }
    return n;
  };
  const half = WIDTH / 2,
    counts = {
      front: [wet(png.front, 0, half - 8), wet(png.front, half + 8)],
      flooded: [wet(png.flooded, 0, half - 8), wet(png.flooded, half + 8)],
      drained: wet(png.drained),
      film: wet(png.film),
    };
  console.log('deck water triangles', JSON.stringify(triangles), 'wet pixels', JSON.stringify(counts));
  assert.equal(triangles.dry, 0, 'A dry deck draws no sheet.');
  assert.equal(triangles.drained, 0, 'A drained deck draws no sheet.');
  assert.equal(triangles.film, 0, 'A film under the 1 mm edge draws no sheet.');
  assert.ok(counts.drained < 50 && counts.film < 50, `wet pixels on a dry deck: ${counts.drained}, ${counts.film}`);
  // The front: water over the +x half only. Which side of the frame +x is on is read from the flooded deck.
  const [left, right] = counts.flooded;
  assert.ok(left > 2000 && right > 2000, `the flooded deck draws both halves: ${left}, ${right}`);
  const [frontLeft, frontRight] = counts.front,
    wetSide = Math.max(frontLeft, frontRight),
    drySide = Math.min(frontLeft, frontRight);
  assert.ok(wetSide > 500, `the front draws too little water: ${wetSide} pixels`);
  assert.ok(drySide < 50, `water drawn where the solver's deck is dry: ${drySide} pixels`);
  const error = await page.evaluate(async () => (await window.deck.engine.gpu.popErrorScope())?.message ?? null);
  assert.equal(error, null);
  assert.deepEqual(errors, []);
  console.log(`water deck-water browser check passed (${hardware.webgpu.vendor})`);
} finally {
  await page.evaluate(() => window.deck?.engine.dispose());
  await closeAll({ browser });
}
