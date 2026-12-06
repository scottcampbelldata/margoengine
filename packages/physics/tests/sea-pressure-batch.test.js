// The sea's pressure in batches (2026-11-30, the cost of the Fitzgerald theory runs): `wettedLoads` and the hull
// girder's `addSea` ask the sea for the height at all their corners in one call (`SeaQuery.elevations`), then for each
// secant step of all their waterline cuts in one call, cut every piece and ask for the pressure at all their quadrature
// points in one call (`SeaQuery.pressures`), which a native sea sums in one batch, split among its helpers, two waves to a SIMD lane pair
// with each wave's depth-factor denominator staged once. Checked:
// - `wettedLoads` gives the bits of the one-point-at-a-time sum it replaced (kept below as the reference), with and
//   without `pressures`, form drag and an air cavity;
// - `addSea` asks `pressures` once a call, for exactly the points the per-point sum asked, and `elevations` at most three
//   times a call, each place once, with the same bits;
// - `SpectralSea.elevations` gives `elevation`'s bits and `SpectralSea.pressures` gives `pressure`'s bits at every point (and the native height the TypeScript one's), in TypeScript and natively on 1, 2 and 4 participants,
//   over more than one native batch, in deep and finite water (the bottom row staged, and not over a varying current), at
//   order 1 and 2, choppy, riding a current,
//   from above the surface to past the exp range's plain path and below the bottom; and refuses bad batches.
import assert from 'node:assert/strict';
import test from 'node:test';
import { addSea, hullStrips, StationLoads, stationEdges } from '../dist/hull-girder.js';
import { wettedLoads, GRAVITY } from '../dist/seakeeping.js';
import { SpectralSea } from '../dist/sea.js';
import { jonswap } from '../dist/waves.js';

const G = 9.81;
const coded = { name: 'MargoError', message: /errors#physics-sea/ };

/** A curved hull: an ellipsoid of half-axes (a, b, c) centred at `centre`, wound outward. */
function ellipsoid([a, b, c], centre, rings = 20, segments = 28) {
  const vertices = [],
    indices = [];
  for (let i = 0; i <= rings; i++) {
    const u = Math.PI * (i / rings - 0.5);
    for (let j = 0; j < segments; j++) {
      const v = (2 * Math.PI * j) / segments;
      vertices.push(
        centre[0] + a * Math.sin(u),
        centre[1] + b * Math.cos(u) * Math.cos(v),
        centre[2] + c * Math.cos(u) * Math.sin(v),
      );
    }
  }
  for (let i = 0; i < rings; i++)
    for (let j = 0; j < segments; j++) {
      const a0 = i * segments + j,
        a1 = i * segments + ((j + 1) % segments),
        b0 = a0 + segments,
        b1 = a1 + segments;
      indices.push(a0, b0, a1, a1, b0, b1);
    }
  return { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) };
}

// The reference: wettedLoads as it was before the batch (origin/main 42ca9b7751), one pressure asked a point, inline.
const A1 = 0.445948490915965,
  B1 = 0.10810301816807,
  W1 = 0.223381589678011,
  A2 = 0.091576213509771,
  B2 = 0.816847572980459,
  W2 = 0.109951743655322;
const RULE = [
  [B1, A1, A1, W1],
  [A1, B1, A1, W1],
  [A1, A1, B1, W1],
  [B2, A2, A2, W2],
  [A2, B2, A2, W2],
  [A2, A2, B2, W2],
];
function rotate(q, v) {
  const [x, y, z, w] = q,
    tx = 2 * (y * v[2] - z * v[1]),
    ty = 2 * (z * v[0] - x * v[2]),
    tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}
const planeDistance = (p, o, n) => (p[0] - o[0]) * n[0] + (p[1] - o[1]) * n[1] + (p[2] - o[2]) * n[2];
function referenceLoads(hull, pose, sea, t, about, drag, cavityNormal) {
  const loads = { force: [0, 0, 0], torque: [0, 0, 0], area: 0 },
    { vertices, indices } = hull,
    rho = sea.density ?? 1025,
    count = vertices.length / 3,
    world = new Float64Array(vertices.length),
    height = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const p = rotate(pose.rotation, [vertices[3 * i], vertices[3 * i + 1], vertices[3 * i + 2]]);
    for (let c = 0; c < 3; c++) world[3 * i + c] = p[c] + pose.position[c];
    height[i] = world[3 * i + 1] - sea.elevation(world[3 * i], world[3 * i + 2], t);
  }
  const pressure = sea.pressure
    ? (x, y, z) => sea.pressure(x, y, z, t)
    : (x, y, z) => {
        const below = sea.elevation(x, z, t) - y;
        return below > 0 ? rho * GRAVITY * below : 0;
      };
  const at = (i) => [world[3 * i], world[3 * i + 1], world[3 * i + 2]],
    moving = [0, 0, 0];
  const cut = (a, ha, b, hb) => {
    let lo = 0,
      flo = ha,
      hi = 1,
      fhi = hb,
      s = ha / (ha - hb);
    for (let step = 0; step < 2; step++) {
      const x = a[0] + s * (b[0] - a[0]),
        y = a[1] + s * (b[1] - a[1]),
        z = a[2] + s * (b[2] - a[2]),
        f = y - sea.elevation(x, z, t);
      if (f < 0) (lo = s), (flo = f);
      else (hi = s), (fhi = f);
      if (!(fhi - flo > 0)) break;
      s = lo - (flo * (hi - lo)) / (fhi - flo);
    }
    return [a[0] + s * (b[0] - a[0]), a[1] + s * (b[1] - a[1]), a[2] + s * (b[2] - a[2])];
  };
  const integrate = (p0, p1, p2) => {
    const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]],
      e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]],
      nx = e1[1] * e2[2] - e1[2] * e2[1],
      ny = e1[2] * e2[0] - e1[0] * e2[2],
      nz = e1[0] * e2[1] - e1[1] * e2[0],
      length = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (!(length > 0)) return;
    loads.area += length / 2;
    for (const [u, v, w, weight] of RULE) {
      const x = u * p0[0] + v * p1[0] + w * p2[0],
        y = u * p0[1] + v * p1[1] + w * p2[1],
        z = u * p0[2] + v * p1[2] + w * p2[2];
      let p = pressure(x, y, z);
      if (drag) {
        drag.velocity(x, y, z, moving);
        const vn = (moving[0] * nx + moving[1] * ny + moving[2] * nz) / length;
        if (vn > 0) p += 0.5 * rho * drag.coefficient * vn * vn;
      }
      const k = (-weight * p) / 2,
        fx = k * nx,
        fy = k * ny,
        fz = k * nz,
        rx = x - about[0],
        ry = y - about[1],
        rz = z - about[2];
      loads.force[0] += fx;
      loads.force[1] += fy;
      loads.force[2] += fz;
      loads.torque[0] += ry * fz - rz * fy;
      loads.torque[1] += rz * fx - rx * fz;
      loads.torque[2] += rx * fy - ry * fx;
    }
  };
  const piece = cavityNormal
    ? (a, b, c) => {
        const polygon = [];
        let previous = c,
          before = planeDistance(c, about, cavityNormal);
        for (const vertex of [a, b, c]) {
          const after = planeDistance(vertex, about, cavityNormal);
          if (before < 0 !== after < 0) {
            const f = before / (before - after);
            polygon.push([0, 1, 2].map((i) => previous[i] + f * (vertex[i] - previous[i])));
          }
          if (after >= 0) polygon.push(vertex);
          previous = vertex;
          before = after;
        }
        for (let i = 2; i < polygon.length; i++) integrate(polygon[0], polygon[i - 1], polygon[i]);
      }
    : integrate;
  for (let k = 0; k + 2 < indices.length; k += 3) {
    const i = [indices[k], indices[k + 1], indices[k + 2]],
      h = i.map((j) => height[j]),
      wet = h.filter((v) => v < 0).length;
    if (wet === 0) continue;
    const p = i.map(at);
    if (wet === 3) {
      piece(p[0], p[1], p[2]);
      continue;
    }
    let first = 0;
    for (let c = 0; c < 3; c++) if (h[c] < 0 === (wet === 1)) first = c;
    const a = p[first],
      b = p[(first + 1) % 3],
      c = p[(first + 2) % 3],
      ha = h[first],
      hb = h[(first + 1) % 3],
      hc = h[(first + 2) % 3];
    if (wet === 1) piece(a, cut(a, ha, b, hb), cut(a, ha, c, hc));
    else {
      const ab = cut(b, hb, a, ha),
        ca = cut(c, hc, a, ha);
      piece(ab, b, c);
      piece(ab, c, ca);
    }
  }
  return loads;
}

const same = (a, b, what) => {
  for (let i = 0; i < 3; i++) {
    assert.ok(Object.is(a.force[i], b.force[i]), `${what}: force ${i} ${a.force[i]} vs ${b.force[i]}`);
    assert.ok(Object.is(a.torque[i], b.torque[i]), `${what}: moment ${i} ${a.torque[i]} vs ${b.torque[i]}`);
  }
  assert.ok(Object.is(a.area, b.area), `${what}: area`);
};

function spectrum({ nf = 18, nd = 12, depth = Infinity, height = 3, period = 9 } = {}) {
  const s = {
    frequencies: Float64Array.from({ length: nf }, (_, i) => 0.05 * (0.6 / 0.05) ** (i / (nf - 1))),
    directions: Float64Array.from({ length: nd }, (_, j) => (2 * Math.PI * j) / nd),
    energy: new Float64Array(nf * nd),
    depth,
    density: 1000,
  };
  return jonswap({ height, period, direction: 0.4 }, s, G);
}

/** A steady current of water, fn(x, z) = [ux, uz] m/s. */
const flowing = (fn) => ({
  medium: 'water',
  cell: [0, 0, 0],
  sample: (x, y, z, t, out = { velocity: [0, 0, 0], density: 1000, temperature: 0 }) => {
    const [ux, uz] = fn(x, z);
    out.velocity[0] = ux;
    out.velocity[1] = 0;
    out.velocity[2] = uz;
    out.temperature = 288.15;
    return out;
  },
});

const seas = {
  'order 1, deep': { waves: spectrum(), gravity: G },
  'order 1, 160 m (the storm runs)': { waves: spectrum({ nf: 24, depth: 160, height: 7.62, period: 10 }), gravity: G },
  'order 1, 40 m, an odd count of waves': { waves: spectrum({ nf: 9, nd: 3, depth: 40 }), gravity: G },
  'order 1, 12 m, choppy': { waves: spectrum({ depth: 12, height: 1.5, period: 7 }), gravity: G, choppiness: 0.8 },
  'order 2, 30 m': { waves: spectrum({ depth: 30, height: 2, period: 8 }), gravity: G, order: 2 },
  'riding a uniform current, 40 m': {
    waves: spectrum({ depth: 40 }),
    gravity: G,
    current: flowing(() => [0.8, -0.3]),
    ride: true,
  },
  'riding a varying current, 40 m (each place its own wavenumbers)': {
    waves: spectrum({ nf: 9, depth: 40 }),
    gravity: G,
    current: flowing((x) => [0.5 + 0.0005 * x, 0.1]),
    ride: { direction: [1, 2], stations: [-1500, -300, 0, 200, 900, 1600] },
  },
};

/** `n` points over a patch of sea, from above the surface to far under it (and under a finite sea's bottom). */
function points(n) {
  const p = new Float64Array(3 * n);
  for (let i = 0; i < n; i++) {
    p[3 * i] = -70 + ((i * 37) % 140) + 0.125 * i;
    p[3 * i + 1] = i % 11 === 0 ? 2 - 0.5 * (i % 5) : i % 13 === 0 ? -5000 - i : 0.5 - ((i * 29) % 200) * 0.25;
    p[3 * i + 2] = 45 - ((i * 53) % 90);
  }
  return p;
}

test('wettedLoads gives the bits of the one-point-at-a-time sum, with and without a batch, drag and a cavity', async () => {
  using sea = await SpectralSea.load(seas['order 1, 160 m (the storm runs)'], { threads: 2 });
  const hull = ellipsoid([40, 5, 6], [0, -1, 0]),
    rotation = [0.04, 0.02, 0.03, 1],
    n = Math.hypot(...rotation),
    pose = { position: [1.5, 0.4, -0.7], rotation: rotation.map((q) => q / n) },
    single = {
      density: sea.density,
      elevation: (x, z, t) => sea.elevation(x, z, t),
      pressure: (x, y, z, t) => sea.pressure(x, y, z, t),
    },
    drag = {
      coefficient: 1.05,
      velocity: (x, y, z, out) => ((out[0] = 0.3 + 0.01 * y), (out[1] = -0.2), (out[2] = 0.05 * x)),
    },
    about = [0.5, -0.5, 0.25];
  let batches = 0,
    heightBatches = 0,
    oneHeight = 0;
  const counted = {
    ...single,
    elevation: (x, z, t) => (oneHeight++, sea.elevation(x, z, t)),
    elevations: (p, count, t, out) => (heightBatches++, sea.elevations(p, count, t, out)),
    pressures: (p, count, t, out) => (batches++, sea.pressures(p, count, t, out)),
  };
  for (const t of [0, 7.25, 211.5]) {
    const expected = referenceLoads(hull, pose, single, t, about);
    same(wettedLoads(hull, pose, single, t, about), expected, `per point at ${t}`);
    same(wettedLoads(hull, pose, counted, t, about), expected, `batched at ${t}`);
    same(wettedLoads(hull, pose, sea, t, about), expected, `the native sea's own batch at ${t}`);
    same(
      wettedLoads(hull, pose, counted, t, about, undefined, drag),
      referenceLoads(hull, pose, single, t, about, drag),
      `drag at ${t}`,
    );
    const cavity = [0.2, 1, 0.1];
    same(
      wettedLoads(hull, pose, counted, t, about, undefined, undefined, cavity),
      referenceLoads(hull, pose, single, t, about, undefined, cavity),
      `cavity at ${t}`,
    );
    // Still water to the local surface when the sea gives no pressure.
    same(
      wettedLoads(hull, pose, { elevation: single.elevation }, t, about),
      referenceLoads(hull, pose, { elevation: single.elevation }, t, about),
      `no pressure at ${t}`,
    );
  }
  assert.equal(batches, 9, 'one batch a call');
  assert.equal(oneHeight, 0, 'no height asked a place at a time');
  assert.ok(
    heightBatches >= 9 && heightBatches <= 27,
    `${heightBatches} height batches: the corners, then each secant step`,
  );
});

test("addSea asks the sea's batch once a call, for every quadrature point, and keeps the per-strip sum's bits", async () => {
  using sea = await SpectralSea.load(seas['order 1, 160 m (the storm runs)'], { threads: 4 });
  const hull = ellipsoid([40, 5, 6], [0, -1, 0]),
    edges = stationEdges(-42, 42, 60),
    strips = hullStrips(hull, edges),
    pose = { position: [1, 0.3, -0.5], rotation: [0.03, 0.01, 0.02, Math.sqrt(1 - 0.0014)] },
    t = 31.75;
  let calls = 0,
    asked = 0,
    single = 0,
    heightCalls = 0,
    heightsAsked = 0,
    heightsSingle = 0;
  const batched = {
      density: sea.density,
      elevation: (x, z, time) => sea.elevation(x, z, time),
      elevations: (p, count, time, out) => (
        heightCalls++, (heightsAsked += count), sea.elevations(p, count, time, out)
      ),
      pressure: (x, y, z, time) => sea.pressure(x, y, z, time),
      pressures: (p, count, time, out) => (calls++, (asked += count), sea.pressures(p, count, time, out)),
    },
    perPoint = {
      ...batched,
      elevation: (x, z, time) => (heightsSingle++, sea.elevation(x, z, time)),
      elevations: undefined,
      pressure: (x, y, z, time) => (single++, sea.pressure(x, y, z, time)),
      pressures: undefined,
    },
    a = new StationLoads(edges),
    b = new StationLoads(edges);
  addSea(a, strips, pose, batched, t);
  addSea(b, strips, pose, perPoint, t);
  assert.equal(calls, 1, 'one batch for all the strips');
  assert.equal(asked, single, 'the batch holds every point the per-point sum asked');
  assert.ok(asked > 1000, `${asked} points`);
  assert.ok(heightCalls >= 1 && heightCalls <= 3, `${heightCalls} height batches: the corners, then each secant step`);
  assert.equal(heightsAsked, heightsSingle, 'each place asked once, as the per-place table asked it');
  for (let i = 0; i < a.force.length; i++) {
    assert.ok(Object.is(a.force[i], b.force[i]), `force word ${i}`);
    assert.ok(Object.is(a.torque[i], b.torque[i]), `moment word ${i}`);
  }
});

for (const [name, options] of Object.entries(seas))
  test(`SpectralSea.pressures gives pressure's bits at every point: ${name}`, async () => {
    const scalar = new SpectralSea(options),
      n = 4099,
      p = points(n),
      expected = Array.from({ length: n }, (_, i) => scalar.pressure(p[3 * i], p[3 * i + 1], p[3 * i + 2], 17.5)),
      out = new Float64Array(n),
      places = Float64Array.from({ length: 2 * n }, (_, j) => p[3 * (j >> 1) + 2 * (j & 1)]),
      level = Array.from({ length: n }, (_, i) => scalar.elevation(places[2 * i], places[2 * i + 1], 17.5)),
      heights = new Float64Array(n);
    scalar.elevations(places, n, 17.5, heights);
    assert.deepEqual(Array.from(heights), level, 'TypeScript heights batch');
    if (name.includes('odd'))
      assert.equal(scalar.waveCount % 2, 1, 'an odd count of waves leaves a last one to the scalar loop');
    scalar.pressures(p, n, 17.5, out);
    assert.deepEqual(Array.from(out), expected);
    for (const threads of [1, 2, 4]) {
      using sea = await SpectralSea.load(options, { threads });
      out.fill(NaN);
      sea.pressures(p, n, 17.5, out);
      assert.deepEqual(Array.from(out), expected, `${threads} participants, batch`);
      assert.deepEqual(
        Array.from({ length: n }, (_, i) => sea.pressure(p[3 * i], p[3 * i + 1], p[3 * i + 2], 17.5)),
        expected,
        `${threads} participants, a point at a time`,
      );
      // The height alone takes the same two-wave lanes, a place at a time and in a batch.
      heights.fill(NaN);
      sea.elevations(places, n, 17.5, heights);
      assert.deepEqual(Array.from(heights), level, `${threads} participants, heights batch`);
      for (let i = 0; i < n; i += 7)
        assert.ok(
          Object.is(sea.elevation(p[3 * i], p[3 * i + 2], 17.5), scalar.elevation(p[3 * i], p[3 * i + 2], 17.5)),
          `height ${i}`,
        );
      assert.equal(sea.readNativeWork().points, 1);
      sea.pressures(p, n, 17.5, out);
      assert.equal(sea.readNativeWork().points, n, 'the whole batch is counted');
    }
  });

test('SpectralSea.pressures and elevations refuse bad batches before answering any point', async () => {
  using sea = await SpectralSea.load(seas['order 1, deep']);
  const out = new Float64Array(4);
  assert.throws(() => sea.pressures([0, 0, 0], 1, 0, out), { ...coded, code: 'state' });
  assert.throws(() => sea.pressures(new Float64Array(5), 2, 0, out), { ...coded, code: 'state' });
  assert.throws(() => sea.pressures(new Float64Array(6), 2, 0, new Float64Array(1)), { ...coded, code: 'state' });
  out.fill(7);
  assert.throws(() => sea.pressures(Float64Array.of(0, -1, 0, 2e9, -1, 0), 2, 0, out), { ...coded, code: 'state' });
  assert.deepEqual(Array.from(out), [7, 7, 7, 7]);
  sea.pressures(new Float64Array(0), 0, 0, out);
  assert.throws(() => sea.elevations([0, 0], 1, 0, out), { ...coded, code: 'state' });
  assert.throws(() => sea.elevations(new Float64Array(3), 2, 0, out), { ...coded, code: 'state' });
  assert.throws(() => sea.elevations(new Float64Array(4), 2, 0, new Float64Array(1)), { ...coded, code: 'state' });
  assert.throws(() => sea.elevations(Float64Array.of(0, 0, 2e9, 0), 2, 0, out), { ...coded, code: 'state' });
  assert.deepEqual(Array.from(out), [7, 7, 7, 7]);
  sea.elevations(new Float64Array(0), 0, 0, out);
});
