// A masonry arch of loose voussoirs (`masonryArch`, @margoengine/physics/structure) against limit analysis. Heyman (1966,
// 1995): masonry with no tension that does not slide stands while a line of thrust fits inside it. The least thickness of a
// semicircular arch under its own weight is t / R = 0.1075 with radial joints (Milankovitch 1907; Ochsendorf 2002; Makris
// and Alexakis 2013; Heyman 1969's approximation gives 0.106). The oracle here is that bound computed exactly for the
// solver's own blocks (their polygons, a finite count of joints), checked to reach Milankovitch's value as the count grows;
// the rigid world must stand above it and fail below it, as hinges opening at joints.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { masonryArch } from '../dist/structure.js';

await Physics.load();

/** Area and centroid x of a polygon [[x, y], ...]. */
function areaX(poly) {
  let a = 0,
    mx = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i],
      [x1, y1] = poly[(i + 1) % poly.length],
      c = x0 * y1 - x1 * y0;
    a += c;
    mx += (x0 + x1) * c;
  }
  return [a / 2, mx / (3 * a)];
}
/** The part of a polygon with x <= 0 (Sutherland-Hodgman against one line). */
function clipLeft(poly) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i],
      q = poly[(i + 1) % poly.length];
    if (p[0] <= 0) out.push(p);
    if (p[0] < 0 !== q[0] < 0 && p[0] !== 0 && q[0] !== 0) {
      const s = p[0] / (p[0] - q[0]);
      out.push([0, p[1] + s * (q[1] - p[1])]);
    }
  }
  return out;
}
/** The voussoir polygons of `masonryArch` (intrados chord, extrados sampled at 4 arcs), left to right, centre-line radius 1. */
function polygons(n, tr) {
  const ri = 1 - tr / 2,
    ro = 1 + tr / 2,
    out = [];
  for (let i = 0; i < n; i++) {
    const a0 = Math.PI - (i * Math.PI) / n,
      a1 = Math.PI - ((i + 1) * Math.PI) / n,
      poly = [[ri * Math.cos(a0), ri * Math.sin(a0)]];
    for (let k = 0; k <= 4; k++)
      poly.push([ro * Math.cos(a0 + ((a1 - a0) * k) / 4), ro * Math.sin(a0 + ((a1 - a0) * k) / 4)]);
    poly.push([ri * Math.cos(a1), ri * Math.sin(a1)]);
    out.push(poly.reverse()); // counter-clockwise
  }
  return out;
}
/**
 * Whether a symmetric line of thrust fits the joints of the left half: crown thrust H (horizontal, at height y_c; free inside a
 * keystone, on the crown joint's face for an even count), and at each joint at angle th, carrying weight W with centroid x_g
 * from the crown, the thrust crosses the joint at radius r = (W x_g - H y_c) / (W cos th - H sin th), within [ri, ro].
 */
function standsLimit(n, tr) {
  const ri = 1 - tr / 2,
    ro = 1 + tr / 2,
    polys = polygons(n, tr),
    joints = [];
  let W = 0,
    M = 0;
  for (let i = (n - 1) >> 1; i >= 0; i--) {
    const [a, x] = areaX(i === (n - 1) / 2 ? clipLeft(polys[i]) : polys[i]);
    W += a;
    M += a * x;
    joints.push([Math.PI - (i * Math.PI) / n, W, M / W]);
  }
  for (let k = 1; k <= 20000; k++) {
    const H = (k / 20000) * 2 * W;
    let lo = n % 2 ? -Infinity : H * ri,
      hi = n % 2 ? Infinity : H * ro;
    for (const [th, w, xg] of joints) {
      const D = w * Math.cos(th) - H * Math.sin(th); // below 0 on the left half
      lo = Math.max(lo, w * xg - ri * D);
      hi = Math.min(hi, w * xg - ro * D);
    }
    if (lo <= hi) return true;
  }
  return false;
}
function leastThickness(n) {
  let a = 0.02,
    b = 0.3;
  for (let i = 0; i < 30; i++) {
    const c = (a + b) / 2;
    if (standsLimit(n, c)) b = c;
    else a = c;
  }
  return b;
}

/** A 2 m arch of 15 voussoirs on a centring struck from 1 s at 1 cm/s down 0.3 m, run `seconds` at the high tier. */
function arch(tr, { seconds = 20, seed = 1, omit, centring = true } = {}) {
  const physics = new Physics(null, { fidelity: 'high' }),
    R = 2,
    built = masonryArch(physics, {
      radius: R,
      thickness: tr * R,
      width: 0.6,
      voussoirs: 15,
      seed,
      omit,
      centring: centring && { lowering: (time) => Math.min(0.3, Math.max(0, time - 1) * 0.01) },
    }),
    k = (built.voussoirs.length - 1) >> 1,
    start = built.voussoirs.map((v) => v && [...v.position]),
    away = (from) => built.voussoirs.map((v, i) => (v ? Math.hypot(...v.position.map((x, j) => x - from[i][j])) : 0));
  let hinges = [],
    struck = null;
  for (let s = 0; s < seconds * 60; s++) {
    physics.step();
    // The mechanism as it forms: the joints open once the crown has dropped 2 percent of the radius.
    if (!hinges.length && built.voussoirs[k] && start[k][1] - built.voussoirs[k].position[1] > 0.02 * R)
      hinges = built.hinges();
    if (s === 35 * 60) struck = built.voussoirs.map((v) => v && [...v.position]);
  }
  return { physics, built, moved: away(start), since: struck && away(struck), hinges };
}

const N = 15;
const least = leastThickness(N);

test('the oracle reaches Milankovitch’s least thickness, t / R = 0.1075, as the joints grow many', () => {
  assert.ok(Math.abs(leastThickness(201) - 0.1075) < 0.0007, `${leastThickness(201)}`);
  assert.ok(least > 0.1 && least < 0.1075, `${least}`); // 15 blocks, a keystone at the crown: a little thinner may stand
});

test('a closed arch 5 percent over its least thickness stands once its centring is struck, and keeps standing', () => {
  const { moved, since, built, physics } = arch(1.05 * least, { seconds: 60 });
  assert.ok(Math.max(...moved) < 0.01, `settled ${Math.max(...moved)} m`); // its 2 mm building tolerance and the joints closing
  assert.ok(Math.max(...since) < 2e-4, `crept ${Math.max(...since)} m from 35 to 60 s`); // the centring went at 31 s
  assert.equal(built.hinges(0.01).length, 0);
  assert.ok(built.centring.position[1] < -0.29);
  for (const v of built.voussoirs) assert.ok(Math.hypot(...v.linearVelocity) < 1e-3);
  physics.dispose?.();
});

test('5 percent under its least thickness it fails as Heyman’s mechanism of hinges at its joints', () => {
  const { moved, hinges } = arch(0.95 * least);
  assert.ok(moved[(N - 1) >> 1] > 0.1, `crown moved ${moved[(N - 1) >> 1]} m`);
  assert.ok(hinges.length >= 4, JSON.stringify(hinges));
  const at = (joint) => hinges.find((h) => h.joint === joint)?.side,
    fromCrown = (h) => Math.abs(90 - (180 * h.joint) / N); // degrees
  // Heyman's mechanism: the springings turn on the extrados, the haunches on the intrados near 54.5 degrees from the crown
  // (Milankovitch 1907), the crown on the extrados.
  assert.equal(at(0), 'extrados', JSON.stringify(hinges));
  assert.equal(at(N), 'extrados', JSON.stringify(hinges));
  for (const side of [-1, 1]) {
    const haunch = hinges.filter((h) => h.side === 'intrados' && Math.sign(h.joint - N / 2) === side);
    assert.ok(
      haunch.some((h) => Math.abs(fromCrown(h) - 54.5) <= 180 / N),
      JSON.stringify(hinges),
    );
  }
  assert.ok(
    hinges.some((h) => h.side === 'extrados' && fromCrown(h) <= 180 / N),
    JSON.stringify(hinges),
  );
});

test('without its keystone, and with no centring, the two halves fall into the gap', () => {
  const k = (N - 1) >> 1,
    { moved } = arch(0.2, { omit: [k], centring: false, seconds: 3 });
  assert.equal(moved[k], 0);
  assert.ok(moved[k - 1] > 1 && moved[k + 1] > 1, `${moved[k - 1]} ${moved[k + 1]}`);
});

test('one seed is one arch: the same seed replays exactly, another builds it differently', () => {
  const pose = (seed) =>
    arch(0.95 * least, { seconds: 2, seed }).built.voussoirs.flatMap((v) => [...v.position, ...v.rotation]);
  assert.deepEqual(pose(3), pose(3));
  assert.notDeepEqual(pose(3), pose(4));
});
