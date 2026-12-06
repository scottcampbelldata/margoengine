// Real-GPU proof of the moonlit sky, day presets, scenes, Milky Way and aurora entries (run from the repository root after building packages, one GPU job at a time):
// node packages/sky/test/night-check.mjs [name...]
// Each page compiles its entry's shaders on the browser's WebGPU and reads back Bloom's HDR scene capture, at 4x and
// 1x sampling; the bounds below are what each preset or effect must do, not a picture match.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { BLANK, openBrowser } from '../../../scripts/browser.js';

const show = (v) => v.map((x) => x.toPrecision(3)).join(', ');
const sum = (v) => v[0] + v[1] + v[2];
const warmth = (v) => v[0] / v[2];
const checks = {
  async 'day-presets'(page, samples) {
    const r = await page.evaluate((c) => window.check.run(c), JSON.parse(process.env.PRESET_CHANGES ?? '{}'));
    assert.equal(r.error, null);
    assert.deepEqual(r.errors, []);
    for (const name of ['noon', 'goldenHour', 'overcast', 'dawn'])
      console.log(
        `  presets ${samples}x ${name}: ground ${show(r[name].ground)}, wall ${show(r[name].wall)}, sky ${show(r[name].sky)}, underside ${show(r[name].under)}`,
      );
    // Noon: the brightest ground, under a blue sky (Rayleigh: blue over green over red).
    for (const name of ['goldenHour', 'overcast', 'dawn'])
      assert.ok(sum(r.noon.ground) > sum(r[name].ground), `noon ground brightest, not ${name}`);
    const [sr, sg, sb] = r.noon.sky;
    assert.ok(sb > sg && sg > sr, `noon sky blue: ${show(r.noon.sky)}`);
    // Golden hour and dawn: the low sun through more air lights a wall facing it warmer than noon's sun does (red
    // over blue at least twice noon's); dawn's lower sun lights it less than golden hour's.
    assert.ok(warmth(r.goldenHour.wall) > 2 * warmth(r.noon.wall), 'golden hour warmer than noon');
    assert.ok(warmth(r.dawn.wall) > 2 * warmth(r.noon.wall), 'dawn warmer than noon');
    assert.ok(sum(r.dawn.wall) < sum(r.goldenHour.wall), 'dawn dimmer than golden hour');
    // Overcast: a grey ground (no channel 25% over another), lit mostly by the sky, with 10% to 35% of noon's light
    // (daylight measurements give about 10 to 25 klux against about 100 klux).
    const spread = (v) => Math.max(...v) / Math.min(...v);
    assert.ok(spread(r.overcast.ground) < 1.25, `overcast ground grey: ${show(r.overcast.ground)}`);
    const share = sum(r.overcast.ground) / sum(r.noon.ground);
    assert.ok(share > 0.1 && share < 0.35, `overcast ground ${share.toFixed(2)} of noon`);
    // A surface facing down gets the light the ground (albedo 0.2) reflects, about a fifth of the level ground's
    // (a uniform Lambertian ground, Liu and Jordan 1961), not the sky's floor on every side (KB-SKY-FLOOR1: overcast
    // read 0.69 and noon 0.04).
    for (const name of ['noon', 'goldenHour', 'overcast', 'dawn']) {
      const under = sum(r[name].under) / sum(r[name].ground);
      assert.ok(under > 0.1 && under < 0.35, `${name} underside ${under.toFixed(2)} of the ground`);
    }
    // Switching a running sky with applyDayPreset gives the picture of a sky built from the preset.
    r.switched.ground.forEach((x, i) =>
      assert.ok(
        Math.abs(x - r.goldenHour.ground[i]) <= 1e-3 * Math.max(1, r.goldenHour.ground[i]),
        `switched ${show(r.switched.ground)}`,
      ),
    );
    console.log(
      `ok presets ${samples}x: noon ground ${sum(r.noon.ground).toFixed(3)}; wall red over blue golden ${warmth(r.goldenHour.wall).toFixed(2)}, dawn ${warmth(r.dawn.wall).toFixed(2)}, noon ${warmth(r.noon.wall).toFixed(2)}; overcast ground ${share.toFixed(2)} of noon`,
    );
    return r;
  },
  async scenes(page, samples) {
    const r = await page.evaluate(() => window.check.run());
    assert.equal(r.error, null);
    assert.deepEqual(r.errors, []);
    const names = ['noon', 'goldenHour', 'overcast', 'dawn'],
      mean = (v) => sum(v) / 3,
      // Visibility 20 km, 10 km, 2 km, 600 m (density 3.912 / visibility); the block's face is 1,403 m along the ray.
      expected = { noon: 3.912 / 20000, goldenHour: 3.912 / 10000, overcast: 3.912 / 2000, dawn: 3.912 / 600 };
    for (const name of names)
      console.log(
        `  scenes ${samples}x ${name}: ground on screen ${r[name].ground}, fog transmittance ${r[name].transmittance.toFixed(4)} (exp(-density x d) ${Math.exp(-expected[name] * 1403).toFixed(4)})`,
      );
    // On screen (8-bit, after bloom and the grade) every scene's lit grey ground is within 10% of noon's, though the
    // presets light it 0.03 to 0.2 times as much in HDR: the metered exposure brings it back (130, 129, 132 and 133
    // measured, 2026-11-29; the white balance, contrast and the 0.04 stop rounding of the stored readings make the rest).
    for (const name of names) {
      const k = mean(r[name].ground) / mean(r.noon.ground);
      assert.ok(k > 0.9 && k < 1.1, `${name} ground ${k.toFixed(2)} of noon on screen`);
    }
    // The fog leaves exp(-density x distance) of the block's own light (Beer-Lambert, the 'exp' falloff from 0 m):
    // within 0.02, the reach of the block's depth across the centre texel and of half-float colour.
    for (const name of names) {
      const want = Math.exp(-expected[name] * 1403);
      assert.ok(
        Math.abs(r[name].transmittance - want) < 0.02,
        `${name} transmittance ${r[name].transmittance}, want ${want}`,
      );
    }
    // Each preset's exposure is the incident reading of its own light (KB-SKY-AGXSAND1): an 18% grey card on level
    // ground lands on AgX's middle grey 0.18, within 0.1 stop (the presets store the reading to 0.01 stop; the rest is
    // the sky's light across GPUs).
    for (const name of names) {
      const { preset, metered } = r[name].exposure;
      console.log(`  scenes ${samples}x ${name}: exposure ${preset} against metered ${metered.toFixed(3)}`);
      assert.ok(Math.abs(preset - metered) < 0.1, `${name} exposure ${preset}, metered ${metered}`);
    }
    // meter: true follows the scene's own sun: under a November sun 14 degrees up the overcast deck passes no beam
    // and the ground gets less sky light than at the preset's 45, so the reading opens up, every frame reads the same,
    // and the grey ground stays on screen where the presets put it (within 10% of the preset's).
    const low = r.lowSun;
    console.log(
      `  scenes ${samples}x low sun: metered ${low.auto.toFixed(3)} (read again ${low.read.toFixed(3)}, stored ${low.stored}), ground on screen ${low.ground}, HDR ${low.hdr.map((v) => v.toFixed(4))}, sky light ${low.light.sky.map((v) => v.toFixed(4))}, sun ${low.light.d[3]}`,
    );
    assert.ok(Math.abs(low.auto - low.read) < 1e-6, 'the per-frame reading is the reading');
    assert.ok(low.auto > low.stored + 0.3, 'a lower sun opens the exposure');
    const level = low.light.sky.map(
        (v, i) =>
          v +
          (low.light.d[3] * Math.max(0, low.light.d[1] / Math.hypot(...low.light.d.slice(0, 3))) * low.light.c[i]) /
            Math.PI,
      ),
      y = 0.2126 * level[0] + 0.7152 * level[1] + 0.0722 * level[2];
    assert.ok(Math.abs(Math.log2(1 / y) - low.auto) < 1e-3, `the reading is the level light ${level}`);
    const k = mean(low.ground) / mean(r.overcast.ground);
    assert.ok(k > 0.9 && k < 1.1, `low-sun ground ${k.toFixed(2)} of the preset's on screen`);
    // A night meters its own light two stops under the reading (KB-SKY-NIGHTGAIN1): lit in lux (one unit a lux, so night
    // vision reads a unit as 1 cd/m2), the reading is the level light's less 2, and set('noon') takes the night away.
    const n = r.night,
      nl = n.light.sky.map(
        (v, i) =>
          v +
          (n.light.d[3] * Math.max(0, n.light.d[1] / Math.hypot(...n.light.d.slice(0, 3))) * n.light.c[i]) / Math.PI,
      ),
      ny = 0.2126 * nl[0] + 0.7152 * nl[1] + 0.0722 * nl[2];
    console.log(
      `  scenes ${samples}x night: metered ${n.auto.toFixed(3)} (read ${n.read.toFixed(3)}, stored ${n.stored.toFixed(3)}), level ${ny.toExponential(3)} lux/pi, ground on screen ${n.ground}`,
    );
    assert.ok(Math.abs(n.auto - n.read) < 1e-6, 'the night reading each frame is the reading');
    assert.ok(Math.abs(Math.log2(1 / ny) - 2 - n.read) < 1e-3, `two stops under the level light ${nl}`);
    assert.ok(n.first && Math.abs(n.luminance - 1) < 1e-9 && n.intensity > 1e5, 'night vision first, on the lux scale');
    assert.ok(n.day.extensions === 0 && n.day.metering, 'set(noon) removes night vision and the meter');
    assert.equal(n.dark, 16, 'a night with no light holds the widest exposure Tonemap takes');
    // set() switches a running scene to the picture of one attached fresh, and dispose removes every plugin it added.
    r.switched.ground.forEach((x, i) =>
      assert.ok(Math.abs(x - r.dawn.ground[i]) <= 2, `switched ${r.switched.ground} against ${r.dawn.ground}`),
    );
    assert.ok(Math.abs(r.switched.transmittance - r.dawn.transmittance) < 1e-3);
    assert.equal(r.plugins.after, r.plugins.before);
    console.log(
      `ok scenes ${samples}x: ground on screen ${names.map((n) => mean(r[n].ground).toFixed(0)).join(', ')}; fog transmittance ${names.map((n) => r[n].transmittance.toFixed(3)).join(', ')}`,
    );
    return r;
  },
  async 'milky-way'(page, samples) {
    const r = await page.evaluate(() => window.check.run());
    assert.equal(r.error, null);
    assert.deepEqual(r.errors, []);
    console.log(
      `  stars ${samples}x: centre elevation ${r.centreElevation.toFixed(1)}, ${r.radiance.measured} pixels within ${(100 * r.radiance.worst).toFixed(2)}% (${r.radiance.faintest.toPrecision(3)} to ${r.radiance.brightest.toPrecision(3)}), clouds mean ${r.clouds.mean.toFixed(3)} spread ${r.clouds.spread.toFixed(2)}, horizon ${r.horizon.above} above ${r.horizon.below} below, behind a mesh ${r.occluded.behind} (open ${r.occluded.open.toPrecision(3)}), by day ${r.day.drawn}`,
    );
    assert.ok(r.centreElevation > 60, 'the galactic centre stands high');
    // Each sampled pixel holds the band's radiance times its solid angle: within 1% (0.32% measured on a Radeon 680M),
    // the reach of half-float colour and of float32 rays.
    assert.ok(r.radiance.measured >= 60, `${r.radiance.measured} pixels measured`);
    assert.ok(r.radiance.worst < 0.01, `worst ${r.radiance.worst}`);
    assert.ok(r.radiance.brightest > 10 * r.radiance.faintest, 'the band stands out of the sky beside it');
    // Star clouds change the field pixel by pixel but keep its light within 15%.
    assert.ok(Math.abs(r.clouds.mean - 1) < 0.15, `clouds mean ${r.clouds.mean}`);
    assert.ok(r.clouds.spread > 0.2, `clouds spread ${r.clouds.spread}`);
    assert.ok(r.horizon.above > 1000 && r.horizon.below === 0, `horizon ${JSON.stringify(r.horizon)}`);
    assert.ok(r.occluded.behind === 0 && r.occluded.open > 0, `occluded ${JSON.stringify(r.occluded)}`);
    assert.deepEqual(r.day, { drawn: 0, night: 0 });
    console.log(
      `ok stars ${samples}x: radiance within ${(100 * r.radiance.worst).toFixed(2)}% over ${r.radiance.measured} pixels; clouds mean ${r.clouds.mean.toFixed(3)}`,
    );
    return r;
  },
  // KB-SKY-AUTOSCALE1: the-night-city's and windy-meadow's skies at the default 'auto' intensity keep the night dome and
  // the moonlit ground above the half-float normal floor (2^-14), where the page's old fixed intensity drew them black.
  async 'auto-night'(page, samples) {
    const r = await page.evaluate(() => window.check.run());
    assert.equal(r.error, null);
    assert.deepEqual(r.errors, []);
    const floor = 2 ** -14;
    for (const name of ['the-night-city', 'windy-meadow']) {
      const p = r[name];
      for (const hours of [18.25, 18.5, 18.55, 18.6, 18.65, 19, 23, 2]) {
        const a = p[`auto ${hours}`];
        console.log(
          `  ${name} ${samples}x ${hours} h: intensity ${a.intensity.toPrecision(4)}, dome ${show(a.dome)}, ground ${show(a.ground)}`,
        );
        assert.ok(a.finite, `${name} ${hours} h finite`);
        assert.ok(sum(a.dome) > 3 * floor, `${name} ${hours} h: the dome ${show(a.dome)} not black`);
        assert.ok(sum(a.ground) > 3 * floor, `${name} ${hours} h: the ground ${show(a.ground)} not black`);
      }
      assert.ok(p['auto 23'].luxScale === 1, `${name}: the night on the lux scale`);
      // KB-SKY-DUSKDOME1: from 6.9 degrees down (18.5 h) the dome drew the dark night alone (the-night-city 0.006 at
      // 7.5 degrees against 0.045 at full night). It now draws the measured twilight sky: no dip while 'auto' holds the
      // level (to 18.65 h, 10 degrees down), and on windy-meadow, whose night is the measured dark sky, far brighter
      // than that night.
      for (const hours of [18.55, 18.6, 18.65])
        assert.ok(
          name !== 'the-night-city' || sum(p[`auto ${hours}`].dome) >= sum(p['auto 18.5'].dome),
          `${name} ${hours} h: the dusk dome dips (${show(p[`auto ${hours}`].dome)})`,
        );
      // KB-SKY-NIGHTFLOOR1: windy-meadow's night floor is the measured dark sky ('measured'), so the moon lights its
      // ground: with the moon the ground reads far over the moonless one (its old floor, about 0.28 lux of blue, stood
      // over the moon).
      console.log(
        `  ${name} ${samples}x moonless 23 h: dome ${show(p.moonless.dome)}, ground ${show(p.moonless.ground)}`,
      );
      assert.ok(
        name !== 'windy-meadow' || sum(p['auto 23'].ground) > 10 * sum(p.moonless.ground),
        `${name}: the moon does not light the ground over the floor (${show(p['auto 23'].ground)} against ${show(p.moonless.ground)})`,
      );
      // KB-SKY-CITYFLOOR1: the-night-city's floor was a blue set by eye, a few tenths of a lux over its moon. On the
      // measured floor with its dome's skyglow (156 times the natural sky, Falchi et al. 2016) the moonless ground is lit
      // by the city sky it draws, and the gibbous moon adds over it: 1.27 times, measured 2026-12-06 (1.155 on the old
      // floor).
      assert.ok(
        name !== 'the-night-city' || sum(p['auto 23'].ground) > 1.2 * sum(p.moonless.ground),
        `${name}: the moon does not light the city's ground over its skyglow (${show(p['auto 23'].ground)} against ${show(p.moonless.ground)})`,
      );
      for (const hours of [18.5, 18.55, 18.6, 18.65])
        assert.ok(
          name !== 'windy-meadow' || sum(p[`auto ${hours}`].dome) > 10 * sum(p['auto 23'].dome),
          `${name} ${hours} h: the dusk dome ${show(p[`auto ${hours}`].dome)} is the dark night's, not the twilight's`,
        );
      console.log(
        `  ${name} ${samples}x fixed: dome ${show(p.fixed.dome)}, ground ${show(p.fixed.ground)}; day largest ${p.day.largest}`,
      );
      assert.ok(
        sum(p.fixed.dome) < sum(p['auto 23'].dome) / 100,
        `${name}: the old fixed intensity drew the dome far darker`,
      );
      assert.ok(p.day.finite && p.day.largest <= 65504, `${name}: the day frame round the sun is finite`);
    }
    console.log(`ok auto-night ${samples}x: both pages' nights hold normal half floats`);
    return r;
  },
  async aurora(page, samples) {
    const r = await page.evaluate(() => window.check.run());
    assert.equal(r.error, null);
    assert.deepEqual(r.errors, []);
    const redShare = (v) => v.red / v.green;
    console.log(
      `  aurora ${samples}x: blocks ${r.blocks.blocks.map((b) => (b.got / b.want).toFixed(3)).join(', ')}; red over green at 20 degrees ${redShare(r.height.low).toFixed(3)}, at 50 ${redShare(r.height.high).toFixed(3)}; same time ${r.time.same}, 20 s on ${r.time.moved.toFixed(2)}; horizon ${r.horizon.above} above ${r.horizon.below} below; behind a mesh ${r.occluded.behind} (open ${r.occluded.open.toPrecision(3)}); by day ${r.day}`,
    );
    // The 64-step march gives each bright 8 x 8 block the light of the 4,000-step column within 5%.
    assert.ok(r.blocks.total > 0 && r.blocks.blocks.length === 6);
    assert.ok(r.blocks.worst < 0.05, `worst block ${r.blocks.worst}`);
    // Green low, red high: the red share of the light at 50 degrees at least three times that at 20.
    assert.ok(
      Number.isFinite(redShare(r.height.high)) && redShare(r.height.high) > 3 * redShare(r.height.low),
      'redder higher up',
    );
    assert.ok(r.height.low.green > r.height.low.red, 'green below');
    // The same picture at the same time; 20 s on, the folds and rays have moved at least a fifth of the light.
    assert.equal(r.time.same, 0);
    assert.ok(r.time.moved > 0.2, `moved ${r.time.moved}`);
    assert.ok(r.horizon.above > 1000 && r.horizon.below === 0, `horizon ${JSON.stringify(r.horizon)}`);
    assert.ok(r.occluded.behind === 0 && r.occluded.open > 0, `occluded ${JSON.stringify(r.occluded)}`);
    assert.equal(r.day, 0);
    console.log(`ok aurora ${samples}x: blocks within ${(100 * r.blocks.worst).toFixed(2)}% of the column`);
    return r;
  },
};
const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(checks);
const context = await openBrowser({
    startPath: `/packages/sky/test/${names[0]}-check.html`,
    openPath: BLANK,
    port: 'free',
  }),
  { page, hardware } = context,
  pageErrors = [],
  report = { hardware, results: {} };
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') pageErrors.push(m.text());
});
try {
  const origin = new URL(page.url()).origin;
  console.log('adapter', JSON.stringify(hardware.webgpu));
  for (const name of names)
    for (const samples of [4, 1]) {
      await page.goto(`${origin}/packages/sky/test/${name}-check.html${samples === 1 ? '?samples=1' : ''}`);
      await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
      assert.equal(await page.evaluate(() => window.check.samples()), samples);
      try {
        report.results[`${name} ${samples}x`] = await checks[name](page, samples);
      } finally {
        await page.evaluate(() => window.check.dispose());
      }
    }
  assert.deepEqual(pageErrors, []);
  await mkdir('test-results', { recursive: true });
  await writeFile('test-results/night-check.json', JSON.stringify(report, null, 1));
  console.log('moonlit sky check passed');
} finally {
  await context.close();
}
