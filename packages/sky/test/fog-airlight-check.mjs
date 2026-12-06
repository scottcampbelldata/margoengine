// KB-FILMS-TREELINESTILLS1 and KB-COMPAT-FOGDEPTH1 on a real GPU (run from the repository root after building packages; MARGO_COMPAT=1 for the
// WebGL2 layer):
//   node scripts/run-with-timeout.mjs -- node packages/sky/test/fog-airlight-check.mjs
// The Above the Treeline credit's plain: a black ground 300 m under an eye 3,870 m up, 3 to 30 km out away from the
// film's 21 degree sun, under its 6e-5 per m haze. Until 2026-11-30 every ground pixel's haze took the horizon sky's
// light (fog.airlight 'horizon', drawn here first), about 1.2 times the clear sky 2 degrees above the horizon in the same
// column, so the plain 8 km out drew as bright as the sky behind its ridge. The aerosol's own light (the default) is
// checked against the CPU mirror fogHazeLight pixel by pixel, and against the sky above the ridge.
import assert from 'node:assert/strict';
import { BLANK, openBrowser } from '../../../scripts/browser.js';
import { fogAirLight, fogHazeLight, FOG_RAYLEIGH } from '../dist/index.js';
const port = 5237,
  context = await openBrowser({ startPath: '/packages/sky/test/fog-airlight-check.html', openPath: BLANK, port }),
  { page, hardware } = context,
  pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') pageErrors.push(m.text());
});
// Half of a half-float's step at v (11 bits of significand).
const halfStep = (v) => 2 ** (Math.floor(Math.log2(Math.abs(v))) - 11),
  sub = (a, b) => a.map((v, i) => v - b[i]),
  norm = (a) => a.map((v) => v / Math.hypot(...a)),
  cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
try {
  console.log('adapter', JSON.stringify(hardware.webgpu), hardware.compat ? '(WebGL2 compatibility)' : '');
  await page.goto(`http://127.0.0.1:${port}/packages/sky/test/fog-airlight-check.html`);
  await page.waitForFunction(() => window.ready, null, { timeout: 120000 });
  const r = await page.evaluate(() => window.check.run());
  assert.equal(r.error, null);
  assert.deepEqual(r.errors, []);
  const { width, height, horizon, haze, ground, white, black, camera } = r,
    fog = { density: 6e-5, start: 145, falloff: 'exp' },
    forward = norm(sub(camera.target, camera.eye)),
    right = norm(cross(forward, [0, 1, 0])),
    up = cross(right, forward),
    t = Math.tan((camera.fov * Math.PI) / 360),
    sun = r.sunlight.map((s) => s * r.zenithSun * 2 ** r.exposure),
    rayAt = (x, y) =>
      norm(
        [0, 1, 2].map(
          (i) =>
            forward[i] +
            right[i] * (((x + 0.5) / width) * 2 - 1) * t * camera.aspect +
            up[i] * (1 - ((y + 0.5) / height) * 2) * t,
        ),
      );
  let n = 0,
    worst = 0,
    extinction = 0,
    plain = [0, 0, 0],
    old = [0, 0, 0],
    above = [0, 0, 0],
    columns = 0;
  for (let x = 0; x < width; x++) {
    // The clear sky 2 degrees above the horizon in this column.
    let skyRow = -1;
    for (let y = 0; y < height; y++) if (rayAt(x, y)[1] >= Math.sin((2 * Math.PI) / 180)) skyRow = y;
    for (let y = 0; y < height; y++) {
      const ray = rayAt(x, y);
      if (!(ray[1] < -0.01)) continue;
      const s = 300 / -ray[1];
      if (s < 3000 || s > 30000) continue;
      const p = (y * width + x) * 4,
        g = ground[p + 1],
        W = white[p + 1],
        B = black[p + 1],
        // The shader's own opacity, as it drew it, from two frames: a white fog over the ground's light (white =
        // opacity + ground (1 - opacity)) and a black one (black = ground (1 - opacity)). Each is a half-float, so a
        // half step of rounding moves the white frame's optical depth by about half(W) / (1 - W), five times its
        // share at 80 percent opacity, and the black frame's by its relative half steps, which do not grow with it.
        // The two are weighed by those variances (KB-COMPAT-FOGDEPTH1: at 27 km a step of the white frame alone was
        // half the 3e-3 bound below).
        xWhite = -Math.log(1 - (W - g) / (1 - g)),
        xBlack = -Math.log(B / g),
        eWhite = halfStep(W) / (1 - W),
        eBlack = Math.hypot(halfStep(B) / B, halfStep(g) / g),
        xx = (xWhite / eWhite ** 2 + xBlack / eBlack ** 2) / (1 / eWhite ** 2 + 1 / eBlack ** 2),
        opacity = 1 - Math.exp(-xx),
        analytic = fog.density * (s - fog.start),
        tint = fogAirLight(FOG_RAYLEIGH, fog.density, camera.eye[1], xx),
        nu = ray[0] * r.sun[0] + ray[1] * r.sun[1] + ray[2] * r.sun[2];
      // The ground's own light through the haze, then the horizon law's pixel less it: the horizon's light times the
      // tint and opacity. The aerosol's term scales per channel.
      const sheen = [0, 1, 2].map((c) => ground[p + c] * (1 - opacity)),
        want = fogHazeLight(
          fog,
          [0, 1, 2].map((c) => horizon[p + c] - sheen[c]),
          sun.map((v, c) => v * tint[c] * opacity),
          nu,
          camera.eye[1],
          xx,
          r.sun[1],
        );
      for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(haze[p + c] - sheen[c] - want[c]) / want[c]);
      // The plain 7 to 8.4 km out, as the credit's: its haze light (the pixel over its opacity) against the sky above.
      if (s >= 7000 && s <= 8400 && skyRow >= 0) {
        const q = (skyRow * width + x) * 4;
        for (let c = 0; c < 3; c++) {
          plain[c] += (haze[p + c] - sheen[c]) / opacity;
          old[c] += (horizon[p + c] - sheen[c]) / opacity;
          above[c] += haze[q + c];
        }
        columns++;
      }
      extinction = Math.max(extinction, Math.abs(xx / analytic - 1));
      n++;
    }
  }
  const ratio = plain.map((v, c) => v / above[c]),
    before = old.map((v, c) => v / above[c]);
  console.log(
    `${n} ground pixels, worst off fogHazeLight ${worst.toExponential(2)}, optical depth off ${extinction.toExponential(2)}; the plain's haze over the sky 2 degrees up:` +
      ` ${ratio.map((v) => v.toFixed(3)).join(' ')} (the horizon law ${before.map((v) => v.toFixed(3)).join(' ')}), ${columns} pixels`,
  );
  assert.ok(n > width * height * 0.1, `too little hazed ground: ${n}`);
  assert.ok(columns > 50, `too few plain pixels: ${columns}`);
  // The half-float capture carries about 1e-3 of each of the three frames.
  assert.ok(worst < 4e-3, `the haze off its CPU mirror by ${worst}`);
  // The extinction (so the 65 km visual range) is the fog's own: the airlight leaves it alone. On the WebGL2 layer, which
  // shades once a pixel on its 4x depth's sample 0, the fog's distance ran long, 0.75 percent at 3 km to 7.8 percent at
  // 27 km, until it took the depth at the pixel's centre (KB-COMPAT-FOGDEPTH1).
  assert.ok(
    extinction < 3e-3,
    `the fog's optical depth off density times distance by ${extinction} (KB-COMPAT-FOGDEPTH1)`,
  );
  assert.ok(before[1] > 0.85, `the horizon law no longer reaches the sky above the ridge: ${before[1]}`);
  for (let c = 0; c < 3; c++) assert.ok(ratio[c] <= 0.85, `channel ${c}: the plain's haze is ${ratio[c]} of the sky`);
  assert.deepEqual(pageErrors, []);
  console.log('sky fog airlight check passed');
} finally {
  await context.close();
}
