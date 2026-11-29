// Skin's per-colour scatter radii (Burley's normalized diffusion, Christensen and Burley 2015) and the eye's layers
// (limbal ring, veins, tear meniscus, layered iris, live lid margins), checked against closed forms: the profile and
// its marginal integrate to 1, the pre-integrated table keeps the light it spreads, the slab transmittance is the
// profile's own integral, and refraction at the cornea follows Snell's law.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  besselK0,
  burleyScale,
  skin,
  skinColor,
  skinMeanFreePath,
  skinProfile,
  skinTable,
  skinTransmittance,
} from '../dist/skin.js';
import { eye } from '../dist/eye.js';

globalThis.GPUBufferUsage ??= { UNIFORM: 64, COPY_DST: 8 };
const burley = { radius: skinMeanFreePath };
// Integral of f over (0, far) on a log grid, which resolves both the 1/r peak and the long tail.
function logIntegral(f, near = 1e-7, far = 200, n = 20000) {
  let sum = 0;
  const step = Math.log(far / near) / n;
  for (let k = 0; k < n; k++) {
    const x = near * Math.exp((k + 0.5) * step);
    sum += f(x) * x * step;
  }
  return sum;
}

test("Burley's profile integrates to 1 over the plane in every colour", () => {
  for (let c = 0; c < 3; c++) {
    const total = logIntegral((r) => 2 * Math.PI * r * skinProfile(r, burley)[c]);
    assert.ok(Math.abs(total - 1) < 1e-3, `colour ${c}: ${total}`);
  }
});

test('K0 follows its integral form, and the 1-D marginal of the profile integrates to 1', () => {
  // K0(x) = int_0^inf e^(-x cosh t) dt (Abramowitz and Stegun 9.6.24).
  for (const x of [0.05, 0.5, 1, 2, 3, 8]) {
    let sum = 0;
    for (let k = 0; k < 40000; k++) sum += Math.exp(-x * Math.cosh((k + 0.5) * 5e-4)) * 5e-4;
    assert.ok(Math.abs(besselK0(x) - sum) < 2e-6 * Math.max(1, sum), `x ${x}: ${besselK0(x)} against ${sum}`);
  }
  assert.throws(() => besselK0(0), RangeError);
  // The marginal (K0(x/d) + K0(x/3d)) / (4 pi d), over the whole line.
  for (const d of [0.3, 1, 2.5]) {
    const total = 2 * logIntegral((x) => (besselK0(x / d) + besselK0(x / (3 * d))) / (4 * Math.PI * d), 1e-9, 60 * d);
    assert.ok(Math.abs(total - 1) < 1e-3, `d ${d}: ${total}`);
  }
});

test('light through a slab is the profile integrated over the back plane, 1 at no depth', () => {
  assert.deepEqual(skinTransmittance(0, burley), [1, 1, 1]);
  for (const depth of [0.2, 1, 3]) {
    const closed = skinTransmittance(depth, burley);
    for (let c = 0; c < 3; c++) {
      const plane = logIntegral((r) => 2 * Math.PI * r * skinProfile(Math.hypot(r, depth), burley)[c]);
      assert.ok(Math.abs(plane - closed[c]) < 1e-3, `depth ${depth} colour ${c}: ${plane} against ${closed[c]}`);
    }
    assert.ok(closed[0] > closed[1] && closed[1] > closed[2], 'red passes furthest');
  }
});

test('the pre-integrated table spreads the light around the ring without adding or losing any', () => {
  // Convolving cos+ around a circle with a kernel of integral 1 keeps its integral: int_0^pi D(theta) dtheta = 1.
  const size = 128,
    table = skinTable(size, burley);
  for (const row of [0, 20, 64, 127]) {
    const theta = [],
      value = [[], [], []];
    for (let column = size - 1; column >= 0; column--) {
      theta.push(Math.acos(((column + 0.5) / size) * 2 - 1));
      for (let c = 0; c < 3; c++) value[c].push(table[(row * size + column) * 4 + c]);
    }
    for (let c = 0; c < 3; c++) {
      // The trapezoid between the first and last columns, and the ends by the profile's value at the nearest column.
      let sum = value[c][0] * theta[0] + value[c].at(-1) * (Math.PI - theta.at(-1));
      for (let k = 1; k < theta.length; k++) sum += ((value[c][k] + value[c][k - 1]) / 2) * (theta[k] - theta[k - 1]);
      assert.ok(Math.abs(sum - 1) < 0.02, `row ${row} colour ${c}: ${sum}`);
    }
  }
  // A curved surface carries red furthest past the terminator: at n.l = 0 red is lit most.
  const at = (64 * size + size / 2) * 4;
  assert.ok(table[at] > table[at + 1] && table[at + 1] > table[at + 2]);
});

test("Christensen and Burley's scale, and skin({radius}) in scene units", () => {
  assert.ok(Math.abs(burleyScale(0.8) - 1.05) < 1e-12);
  assert.ok(Math.abs(burleyScale(0.2) - (1.65 + 7 * 0.216)) < 1e-12);
  assert.throws(() => burleyScale(0), RangeError);
  assert.throws(() => burleyScale(1.2), RangeError);
  assert.deepEqual(
    skinMeanFreePath.map((v) => +v.toFixed(3)),
    [1.295, 0.952, 0.671],
  );
  const metres = skinMeanFreePath.map((v) => v / 1000),
    feature = skin({ radius: metres });
  assert.deepEqual(feature.serialization(), { unitsPerMeter: 1, thickness: 0.004, radius: metres });
  assert.throws(() => skin({ radius: [1, 0, 1] }), RangeError);
  assert.throws(() => skin({ radius: [1, 1] }), TypeError);
  assert.throws(() => skin({ radius: metres, albedo: [0.5, 0.5, 1.5] }), RangeError);
  assert.throws(() => skin({ albedo: [0.5, 0.5, 0.5] }), TypeError);
  // The default albedo is skinColor(): passing it changes nothing.
  assert.deepEqual(skinProfile(0.5, burley), skinProfile(0.5, { radius: skinMeanFreePath, albedo: skinColor() }));
});

// WGSL's refract(I, N, eta): k = 1 - eta^2 (1 - (N.I)^2), R = eta I - (eta N.I + sqrt k) N.
function refract(i, n, eta) {
  const ni = i[0] * n[0] + i[1] * n[1] + i[2] * n[2],
    k = 1 - eta * eta * (1 - ni * ni);
  return i.map((v, c) => eta * v - (eta * ni + Math.sqrt(k)) * n[c]);
}
test("the view ray bends into the aqueous humour by Snell's law at the cornea", () => {
  // The eye refracts -v on the cornea's normal with eta 1 / chamberIor (default 1.336, Gullstrand).
  const n = [0, 0, 1];
  for (const degrees of [5, 20, 40, 60, 80]) {
    const a = (degrees * Math.PI) / 180,
      r = refract([Math.sin(a), 0, -Math.cos(a)], n, 1 / 1.336),
      bent = Math.asin(Math.hypot(r[0], r[1]) / Math.hypot(...r));
    assert.ok(Math.abs(Math.sin(a) - 1.336 * Math.sin(bent)) < 1e-12, `${degrees} degrees`);
  }
  // Seen along the axis from 30 degrees, the iris 3.6 mm behind the apex appears where tan of the bent ray puts it.
  const a = Math.PI / 6,
    r = refract([Math.sin(a), 0, -Math.cos(a)], n, 1 / 1.336),
    shift = (3.6 * r[0]) / -r[2];
  assert.ok(Math.abs(shift - 3.6 * Math.tan(Math.asin(0.5 / 1.336))) < 1e-9);
  assert.ok(shift < 3.6 * Math.tan(a), 'refraction keeps the iris nearer the axis than a painted one would be');
});

test("the eye's limbus, veins, meniscus, stroma and crypts reach its buffer, and the lid margins are live", () => {
  const written = [],
    device = {
      createBuffer: () => ({ destroy() {} }),
      queue: { writeBuffer: (_b, _o, data) => written.push(Float32Array.from(data)) },
    };
  const feature = eye();
  feature.bindings(device);
  assert.deepEqual(
    [...written.at(-1).slice(28, 36)],
    [0.6, 0.12, 0.35, 0.25 / 12, 0.45 / 12, 0.4, 0, 0].map(Math.fround),
  );
  feature.limbus = 0.8;
  feature.veins = 0;
  feature.lidHeight = -0.3;
  feature.lowerLidHeight = -0.35;
  feature.bindings(device);
  assert.deepEqual([...written.at(-1).slice(28, 31)], [0.8, 0.12, 0].map(Math.fround));
  assert.equal(written.at(-1)[20], Math.fround(-0.3));
  assert.equal(written.at(-1)[24], Math.fround(-0.35));
  assert.equal(feature.serialization().lid.height, -0.3);
  const before = written.length;
  feature.bindings(device);
  assert.equal(written.length, before, 'a steady eye uploads nothing');
  // A photograph holds its crypts; no lower lid, no meniscus.
  const texture = { bind: () => [{}, {}] };
  eye({ irisMap: texture }).bindings(device);
  assert.equal(written.at(-1)[33], 0);
  eye({ lowerLid: false }).bindings(device);
  assert.equal(written.at(-1)[31], 0);
  eye({ meniscus: false }).bindings(device);
  assert.equal(written.at(-1)[31], 0);
  assert.throws(() => (feature.limbus = 1.5), RangeError);
  assert.throws(() => (feature.veins = -0.1), RangeError);
  assert.throws(() => (feature.lidHeight = 2), RangeError);
  assert.throws(() => (eye({ lid: false }).lidHeight = 0.2), RangeError);
  assert.throws(() => eye({ limbusWidth: 0 }), RangeError);
  assert.throws(() => eye({ meniscus: 0.5 }), RangeError);
  assert.throws(() => eye({ stroma: -0.01 }), RangeError);
  assert.throws(() => eye({ crypts: 2 }), RangeError);
});

test('skin oil mixes a smooth second lobe into the highlight, off by default, and skinRoughness is measured', async () => {
  const { skinRoughness } = await import('../dist/skin.js');
  // Ghosh et al. 2008's Beckmann m per region, as a material roughness whose square is the GGX alpha.
  assert.deepEqual(Object.fromEntries(Object.entries(skinRoughness).map(([k, v]) => [k, +(v * v).toFixed(3)])), {
    nose: 0.2,
    eyes: 0.25,
    forehead: 0.3,
    cheeks: 0.325,
  });
  const source =
    'fn direct_light(s:Surface,v:vec3f,l:vec3f)->vec3f {return vec3f(0);}\nfn fs(){\n  if(!facing&&f.settings.z<0.5){discard;}\n}';
  const plain = skin().shader(source, 2),
    oily = skin({ oil: 0.3, oilRoughness: 0.2 }).shader(source, 2);
  assert.ok(!plain.includes('let film='), 'clean skin keeps one lobe');
  assert.match(oily, /let w2=1\.60*\d*e-3; let film=/);
  assert.match(oily, /mix\(d\*g,film,3e-1\)\*fresnel/);
  assert.deepEqual(skin({ oil: 0.3 }).serialization(), {
    unitsPerMeter: 1,
    thickness: 0.004,
    oil: 0.3,
    oilRoughness: 0.25,
  });
  assert.throws(() => skin({ oil: 1.5 }), RangeError);
  assert.throws(() => skin({ oilRoughness: 0 }), RangeError);
});
