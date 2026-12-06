// Real-GPU check of Scatter `textures.alphaCoverage` (KB-PROCEDURAL-OAKIMPOSTER1): a card whose alpha runs 0, 64, 128,
// 192 and 255 in five bands is drawn with its alpha as coverage on 4 samples (alpha to coverage) and on 1 sample (the
// hashed alpha test), and with the plain 0.5 cut. Each band's covered share is its mean colour between the alpha 0 band
// (what is behind) and the alpha 255 band (the card), in display colour, which core's shader writes and the MSAA resolve
// averages. With coverage the share follows the alpha on both sample counts; with the cut the 64 band is empty and the
// 192 band full. Run: node packages/scatter/test/alpha-coverage.browser.mjs (--compat for the WebGL2 layer), through
// scripts/run-with-timeout.mjs.
import assert from 'node:assert/strict';
import { openBrowser } from '../../../scripts/browser.js';
import { compatRun, legDevice } from '../../../scripts/support/compat-shim.js';
import { runSuite, watchExit } from '../../../scripts/support/shutdown.mjs';
import { decodePNG } from '../../../tests/support/png.js';

const browser = await openBrowser({ startPath: '/packages/scatter/test/alpha-coverage.html', port: 'free' });
const errors = [];
browser.page.on('pageerror', (e) => errors.push(e.message));
await runSuite(
  async () => {
    const { page } = browser;
    await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
    const ALPHA = await page.evaluate(() => window.check.ALPHA);
    // What is behind the card (the clear colour), from the alpha 0 band.
    let clear;
    // Each band's mean green over its middle (z within 0.2 m of the band's centre, y 1 to 3 m), then its share; with
    // `partial` also the share of its pixels partly covered (more than a tenth of the way from behind to the card and
    // from the card to behind).
    const shares = async (samples, coverage, magnify = false, partial = undefined, stack = false) => {
      assert.deepEqual(
        await page.evaluate(
          ([s, c, m, k]) => window.check.show(s, c, undefined, false, m, k),
          [samples, coverage, magnify, stack],
        ),
        [],
      );
      bandValues = [];
      const png = await decodePNG(await page.locator('canvas').screenshot()),
        box = async (p) => {
          const [u, v] = await page.evaluate((q) => window.check.pixel(q), p);
          return [Math.round(u * (png.width - 1)), Math.round(v * (png.height - 1))];
        },
        means = [];
      for (let k = 0; k < ALPHA.length; k++) {
        const z = -2 + (k + 0.5) * 0.8,
          [xa, ya] = await box([0, 3, z - 0.2]),
          [xb, yb] = await box([0, 1, z + 0.2]);
        let sum = 0,
          n = 0;
        const values = [];
        for (let y = Math.min(ya, yb); y <= Math.max(ya, yb); y++)
          for (let x = Math.min(xa, xb); x <= Math.max(xa, xb); x++) {
            const g = png.data[(y * png.width + x) * 4 + 1];
            (sum += g), n++, values.push(g);
          }
        assert.ok(n >= 100, `band ${k}: ${n} pixels`);
        means.push(sum / n);
        bandValues.push(values);
      }
      const lo = (clear = means[0]),
        hi = (card = means[ALPHA.length - 1]);
      assert.ok(hi - lo > 100, `${samples} samples: card ${hi} against behind ${lo}`);
      if (partial)
        for (const values of bandValues)
          partial.push(
            values.filter((g) => g > lo + 0.1 * (hi - lo) && g < hi - 0.1 * (hi - lo)).length / values.length,
          );
      return means.map((m) => (m - lo) / (hi - lo));
    };
    let bandValues = [],
      card;
    const fmt = (s) => s.map((x) => x.toFixed(3)).join(' ');
    // Mean green over a world box's screen rectangle on a draw of the all-opaque card seen at `turn`.
    const turned = async (samples, turn, edgeFade) => {
      assert.deepEqual(
        await page.evaluate(([s, t, f]) => window.check.show(s, true, t, f), [samples, turn, edgeFade]),
        [],
      );
      const png = await decodePNG(await page.locator('canvas').screenshot()),
        mean = async (corners) => {
          const at = await Promise.all(corners.map((p) => page.evaluate((q) => window.check.pixel(q), p))),
            xs = at.map(([u]) => Math.round(u * (png.width - 1))),
            ys = at.map(([, v]) => Math.round(v * (png.height - 1)));
          let sum = 0,
            n = 0;
          for (let y = Math.min(...ys); y <= Math.max(...ys); y++)
            for (let x = Math.min(...xs); x <= Math.max(...xs); x++)
              (sum += png.data[(y * png.width + x) * 4 + 1]), n++;
          return { mean: sum / n, n };
        };
      return await mean([
        [0, 1.5, -1],
        [0, 1.5, 1],
        [0, 2.5, -1],
        [0, 2.5, 1],
      ]);
    };
    // Alpha to coverage on 4 samples covers whole samples: a quarter, a half and three quarters. The hashed test on 1
    // sample covers each pixel or not, so a band's share is a mean of about 700 coin flips (0.02 standard deviation).
    for (const [samples, within] of [
      [4, 0.03],
      [1, 0.08],
    ]) {
      const soft = await shares(samples, true);
      for (let k = 1; k < ALPHA.length - 1; k++)
        assert.ok(
          Math.abs(soft[k] - ALPHA[k] / 255) <= within,
          `${samples} samples, coverage: band of alpha ${ALPHA[k]} covers ${soft[k].toFixed(3)} (${fmt(soft)})`,
        );
      const cut = await shares(samples, false);
      assert.ok(cut[1] <= 0.03 && cut[3] >= 0.97, `${samples} samples, cut: ${fmt(cut)}`);
      console.log(`${samples} samples: coverage ${fmt(soft)}, cut ${fmt(cut)}`);
    }
    // Two layers (KB-SCATTER-A2CLAYERS1): hardware alpha to coverage gave every layer at a pixel the same samples, so two
    // cards of alpha 128 covered 0.5, as one does, and a far crown was as open as its least open layer. On WebGPU a
    // coverage ring writes its own mask, a sample covered with chance alpha independently of every other layer's, so
    // two layers cover 1 - (1 - a)^2: 0.44, 0.75 and 0.94. The WebGL2 layer has no written mask (GLSL ES 3.0 has no
    // gl_SampleMask) and keeps the hardware's shared samples, recorded in docs/limits.md.
    {
      const two = await shares(4, true, false, undefined, true);
      for (let k = 1; k < ALPHA.length - 1; k++) {
        const a = ALPHA[k] / 255,
          want = compatRun() ? a : 1 - (1 - a) ** 2;
        assert.ok(
          Math.abs(two[k] - want) <= 0.04,
          `two layers, 4 samples: band of alpha ${ALPHA[k]} covers ${two[k].toFixed(3)}, want ${want.toFixed(3)} (${fmt(two)})`,
        );
      }
      console.log(`two layers, 4 samples: coverage ${fmt(two)}`);
    }
    // Magnified, a soft texel drawn as coverage made every pixel under it partly covered, a fuzz no leaf edge has: on 4
    // samples Scatter draws it binary a pixel with the chance 1 - (ru + rv) / 2 (about 0.9 here, a texel 0.2 and 0.01 a
    // pixel), so about a tenth of a soft band's pixels stay partly covered, against all of them before; the share still
    // follows the alpha, a mean of some 250 binary cells (0.03 standard deviation at 0.5).
    {
      const partial = [],
        soft = await shares(4, true, true, partial);
      for (let k = 1; k < ALPHA.length - 1; k++) {
        assert.ok(
          Math.abs(soft[k] - ALPHA[k] / 255) <= 0.12,
          `magnified, 4 samples: band of alpha ${ALPHA[k]} covers ${soft[k].toFixed(3)} (${fmt(soft)})`,
        );
        assert.ok(partial[k] <= 0.25, `magnified, 4 samples: band of alpha ${ALPHA[k]} ${fmt(partial)} partly covered`);
      }
      console.log(`magnified, 4 samples: coverage ${fmt(soft)}, partly covered ${fmt(partial)}`);
    }
    // Minified (KB-PROCEDURAL-OAKIMPOSTER1), the trilinear alpha is a tent about two pixels wide, so each soft edge drew
    // a partly covered band some 2.3 pixels wide where a leaf's own edge crosses one pixel; `scatterSpan` reads a box a
    // pixel wide on average a axis instead. The card's stripes (an edge every 8 texels, about 1.6 texels a pixel) are
    // counted a row: pixels partly covered (as above) per edge, and the covered share, half on average.
    {
      assert.deepEqual(await page.evaluate(() => window.check.show(4, true, undefined, false, 'minified')), []);
      const png = await decodePNG(await page.locator('canvas').screenshot()),
        at = await Promise.all(
          [
            [0, 2.8, -1.8],
            [0, 1.2, 1.8],
          ].map((q) => page.evaluate((r) => window.check.pixel(r), q)),
        ),
        xs = at.map(([u]) => Math.round(u * (png.width - 1))),
        ys = at.map(([, v]) => Math.round(v * (png.height - 1))),
        // Edge texels (every 8th) between u 0.05 and 0.95: z from -1.8 to 1.8 on the 4 m card.
        edges = (0.9 * 160) / 8;
      let partly = 0,
        sum = 0,
        n = 0,
        rows = 0;
      for (let y = Math.min(...ys); y <= Math.max(...ys); y++, rows++)
        for (let x = Math.min(...xs); x <= Math.max(...xs); x++) {
          const g = png.data[(y * png.width + x) * 4 + 1];
          if (g > clear + 0.1 * (card - clear) && g < card - 0.1 * (card - clear)) partly++;
          (sum += (g - clear) / (card - clear)), n++;
        }
      const band = partly / (rows * edges),
        share = sum / n;
      assert.ok(rows >= 30 && n >= 2000, `minified: ${rows} rows, ${n} pixels`);
      assert.ok(
        band >= 0.4 && band <= 1.5,
        `minified, 4 samples: ${band.toFixed(2)} pixels partly covered an edge a row`,
      );
      assert.ok(Math.abs(share - 0.5) <= 0.06, `minified, 4 samples: covers ${share.toFixed(3)}`);
      console.log(
        `minified, 4 samples: ${band.toFixed(2)} pixels partly covered an edge a row, covers ${share.toFixed(3)}`,
      );
    }
    // textures.edgeFade (KB-PROCEDURAL-OAKIMPOSTER1: edge-on far boards drew light streaks): the card turned to cos 0.25,
    // 0.4 and 0.75 against the eye keeps min(1, sqrt(3) cos) of its coverage, 0.433, 0.693 and 1, the share taken
    // against the same view drawn without the fade. Each texel is kept whole or dropped by its threshold, spread evenly,
    // so the share is the kept share of the 512 texels the box holds, on 4 samples and on 1 alike. Across the card the
    // eye's angle moves by about 6 degrees.
    for (const [samples, within] of [
      [4, 0.07],
      [1, 0.07],
    ])
      for (const turn of [0.25, 0.4, 0.75]) {
        const full = await turned(samples, turn, false),
          faded = await turned(samples, turn, true),
          share = (faded.mean - clear) / (full.mean - clear),
          want = Math.min(1, Math.sqrt(3) * turn);
        assert.ok(full.n >= 200 && full.mean - clear > 60, `turn ${turn}: ${JSON.stringify(full)}`);
        assert.ok(
          Math.abs(share - want) <= within,
          `${samples} samples, edge fade at cos ${turn}: keeps ${share.toFixed(3)}, want ${want.toFixed(3)}`,
        );
        console.log(`${samples} samples, edge fade at cos ${turn}: keeps ${share.toFixed(3)} of ${want.toFixed(3)}`);
      }
    assert.deepEqual(errors, []);
    console.log(
      `scatter alpha coverage (${legDevice(false, browser.hardware)}): each band's share follows its alpha on 4 samples and on 1, and edge-on faces fade`,
    );
  },
  () => browser.close(),
);
watchExit();
