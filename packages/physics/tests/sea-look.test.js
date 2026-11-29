// The sea's look for film (SEA-02, P10 point 7): `look.steepness` and `look.swell` reshape the spectrum the sea sums and
// keep it a sea that can be. Checked against closed forms:
// - steepness multiplies every wave's amplitude and nothing else (lengths, directions and phases stay bit for bit);
// - a swell moves its share of the variance and keeps the rest, so m0 = Hs^2 / 16 is kept to rounding (a sum of about a
//   thousand terms: 1e-12 relative);
// - the swell's spread cos^(2s)(dtheta / 2) has a mean cosine of s / (s + 1) (Longuet-Higgins et al. 1963). On 72
//   directions the sum of the grid is exact for it: ((1 + cos d) / 2)^s cos d is a trigonometric polynomial of degree s + 1
//   = 26, and the equal-weight sum of N points integrates a periodic one of degree below N exactly, so only rounding is
//   left (1e-12);
// - a look steeper than DNV-RP-C205's limiting average steepness (2 pi Hs / (g Tp^2): 1/15 at 8 s or less, 1/25 at 15 s
//   or more, linear between; times tanh(k_p D) over a bottom, Miche 1944) is refused, the message naming the largest
//   steepness that passes, and a refused setLook leaves the sea as it was.
import assert from "node:assert/strict";
import test from "node:test";
import { SpectralSea } from "../dist/sea.js";
import { jonswap, peakFrequency, wavenumber } from "../dist/waves.js";

const G = 9.81;
const coded = {
  name: "MargoError",
  code: "state",
  message: /errors#physics-sea/,
};

function sea(height = 2, period = 10, depth = Infinity, nd = 24) {
  const nf = 34,
    s = {
      frequencies: Float64Array.from(
        { length: nf },
        (_, i) => 0.04 * (1 / 0.04) ** (i / (nf - 1)),
      ),
      directions: Float64Array.from(
        { length: nd },
        (_, j) => (2 * Math.PI * j) / nd,
      ),
      energy: new Float64Array(nf * nd),
      depth,
      density: 1025,
    };
  return jonswap({ height, period, direction: 0 }, s, G);
}

function waves(s) {
  const out = new Float32Array(4 * s.waveCount);
  s.waveComponents(0, out);
  return out;
}

const variance = (s) => {
  const w = waves(s);
  let m0 = 0;
  for (let n = 0; n < s.waveCount; n++) m0 += (w[4 * n + 2] * w[4 * n + 2]) / 2;
  return m0;
};

// DNV-RP-C205's limit as a significant height at a peak period, m, over water `depth` deep.
function steepestHeight(tp, depth) {
  const limit =
      tp <= 8
        ? 1 / 15
        : tp >= 15
          ? 1 / 25
          : 1 / 15 + ((tp - 8) / 7) * (1 / 25 - 1 / 15),
    k = wavenumber(1 / tp, depth, G);
  return (
    (limit * Math.tanh(depth < Infinity ? k * depth : Infinity) * 2 * Math.PI) /
    k
  );
}

test("look steepness multiplies every wave's height and keeps its length, direction and phase", () => {
  const plain = new SpectralSea({ waves: sea(), gravity: G }),
    steep = new SpectralSea({
      waves: sea(),
      gravity: G,
      look: { steepness: 1.3 },
    }),
    a = waves(plain),
    b = waves(steep);
  assert.equal(steep.waveCount, plain.waveCount);
  for (let n = 0; n < plain.waveCount; n++) {
    assert.equal(b[4 * n], a[4 * n]);
    assert.equal(b[4 * n + 1], a[4 * n + 1]);
    assert.equal(b[4 * n + 3], a[4 * n + 3]);
    // f32 output: the factor holds to the rounding of one f32 (6e-8) of each amplitude.
    assert.ok(
      Math.abs(b[4 * n + 2] - 1.3 * a[4 * n + 2]) <= 1.2e-7 * b[4 * n + 2],
    );
  }
  const x = 7.5,
    t = 3.25;
  assert.ok(
    Math.abs(steep.elevation(x, 2, t) - 1.3 * plain.elevation(x, 2, t)) < 1e-12,
  );
  assert.equal(
    new SpectralSea({ waves: sea(), look: { steepness: 0 } }).waveCount,
    0,
  );
});

test("a swell takes its share of the variance, keeps m0, and spreads with mean cosine s / (s + 1)", () => {
  const nd = 72,
    direction = (2 * Math.PI * 9) / nd,
    share = 0.3,
    spread = 25,
    base = new SpectralSea({ waves: sea(2, 8, Infinity, nd), gravity: G }),
    mixed = new SpectralSea({
      waves: sea(2, 8, Infinity, nd),
      gravity: G,
      look: { swell: { share, period: 14, direction, spread } },
    });
  // Variance by direction (each wave's direction from its wavevector, exact to rounding).
  const byDirection = (s) => {
    const w = new Float64Array(4 * s.waveCount);
    const f = new Float32Array(4 * s.waveCount);
    s.waveComponents(0, f);
    w.set(f);
    const v = new Float64Array(nd);
    for (let n = 0; n < s.waveCount; n++) {
      const j = Math.round(
        Math.atan2(w[4 * n + 1], w[4 * n]) / ((2 * Math.PI) / nd),
      );
      v[(j + nd) % nd] += (w[4 * n + 2] * w[4 * n + 2]) / 2;
    }
    return v;
  };
  const m0 = variance(base),
    vb = byDirection(base),
    vm = byDirection(mixed);
  // f32 amplitudes: each term within 2.4e-7 relative, so the sums within that too.
  assert.ok(Math.abs(variance(mixed) - m0) <= 3e-7 * m0);
  let swell = 0,
    cosine = 0;
  for (let j = 0; j < nd; j++) {
    const part = vm[j] - (1 - share) * vb[j];
    swell += part;
    cosine += part * Math.cos((2 * Math.PI * j) / nd - direction);
  }
  assert.ok(Math.abs(swell - share * m0) <= 3e-7 * m0);
  // The f32 amplitudes square to within 1.2e-7 each, so the swell's part (0.3 of m0, a difference of the two seas) is
  // within 2.4e-7 m0 / 0.3 = 8e-7 of itself, and the ratio within twice that.
  assert.ok(Math.abs(cosine / swell - spread / (spread + 1)) <= 1.6e-6);
});

test("a look steeper than a real sea breaks at is refused, naming the largest that passes", () => {
  const s = sea(2, 10),
    tp = 1 / peakFrequency(s),
    allowed = steepestHeight(tp, Infinity) / 2;
  assert.ok(allowed > 4 && allowed < 6);
  new SpectralSea({
    waves: s,
    gravity: G,
    look: { steepness: allowed * 0.999 },
  });
  assert.throws(
    () =>
      new SpectralSea({
        waves: s,
        gravity: G,
        look: { steepness: allowed * 1.001 },
      }),
    (e) =>
      e.code === "state" &&
      /errors#physics-sea/.test(e.message) &&
      e.message.includes(`${Math.floor(allowed * 1000) / 1000}`),
  );
  // Over a 10 m bottom the limit falls by tanh(k_p D) at the shorter wavelength.
  const shallow = sea(2, 10, 10),
    near = steepestHeight(1 / peakFrequency(shallow), 10) / 2;
  assert.ok(near < allowed);
  new SpectralSea({
    waves: shallow,
    gravity: G,
    look: { steepness: near * 0.999 },
  });
  assert.throws(
    () =>
      new SpectralSea({
        waves: shallow,
        gravity: G,
        look: { steepness: near * 1.001 },
      }),
    coded,
  );
  // A short swell holding the whole sea is refused at its own period: 4 m at 5 s passes 1/15.
  const swellAllowed = steepestHeight(5, Infinity) / 4;
  assert.throws(
    () =>
      new SpectralSea({
        waves: sea(4, 10),
        gravity: G,
        look: { swell: { share: 1, period: 5, direction: 0 } },
      }),
    (e) =>
      e.code === "state" &&
      e.message.includes(`${Math.floor(swellAllowed * 1000) / 1000}`),
  );
  // A calmer look than the spectrum is never refused, whatever the spectrum.
  new SpectralSea({ waves: sea(30, 6), gravity: G, look: { steepness: 0.5 } });
});

test("setLook steers live, keeps phases, and a refused look changes nothing", () => {
  const s = new SpectralSea({ waves: sea(), gravity: G }),
    before = waves(s);
  s.setLook({ steepness: 0.5 });
  assert.equal(s.look.steepness, 0.5);
  const half = waves(s);
  for (let n = 0; n < s.waveCount; n++)
    assert.equal(half[4 * n + 3], before[4 * n + 3]);
  assert.throws(() => s.setLook({ steepness: 100 }), coded);
  assert.deepEqual(waves(s), half);
  assert.equal(s.look.steepness, 0.5);
  s.setLook(undefined);
  assert.deepEqual(waves(s), before);
});

test("look numbers out of range are refused with a coded error", () => {
  const w = sea();
  for (const look of [
    { steepness: -1 },
    { steepness: Number.NaN },
    { steepness: Infinity },
    { swell: { share: 1.5, period: 14, direction: 0 } },
    { swell: { share: 0.3, period: 0, direction: 0 } },
    { swell: { share: 0.3, period: 14, direction: Number.NaN } },
    { swell: { share: 0.3, period: 14, direction: 0, spread: 0 } },
    { swell: { share: 0.3, period: 14, direction: 0, peakedness: -1 } },
    // Longer than the grid's 25 s longest wave.
    { swell: { share: 0.3, period: 40, direction: 0 } },
    5,
  ])
    assert.throws(
      () => new SpectralSea({ waves: w, gravity: G, look }),
      coded,
      JSON.stringify(look),
    );
});
