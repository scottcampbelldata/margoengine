// Rectangle, tube and emissive-triangle lights in the triangle-mesh bakes (./mesh, ./directional, ./probes), against
// exact irradiance: Lambert's contour formula for a polygon of uniform radiance L, E = L/2 |sum theta_k n . c_k|
// (Baum, Rushmeier and Winget, SIGGRAPH 1989), and a fine quadrature over a tube's glowing cylinder.
import assert from 'node:assert/strict';
import test from 'node:test';
import { bakeDirectionalLightmap } from '../dist/directional.js';
import { bakeMeshLightmap } from '../dist/mesh.js';
import { bakeLightProbes, probeIrradiance } from '../dist/probes.js';

const floor = {
    positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, -4, 0, 0, -4]),
    uv1: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  },
  quad = new Uint32Array([0, 1, 2, 0, 2, 3]),
  W = 8,
  // A 1.2 x 0.6 panel 1.2 above the floor, facing down: x 1.4 to 2.6, z -2.3 to -1.7.
  panel = { position: [2, 1.2, -2], direction: [0, -1, 0], width: 1.2, height: 0.6, intensity: 3 },
  corners = [
    [1.4, 1.2, -2.3],
    [2.6, 1.2, -2.3],
    [2.6, 1.2, -1.7],
    [1.4, 1.2, -1.7],
  ],
  // The same panel as two emitting triangles, wound so their front faces down.
  panelMesh = { positions: new Float32Array(corners.flat()), indices: quad, albedo: [0, 0, 0] },
  texel = (x, y) => [((x + 0.5) * 4) / W, 0, (-(y + 0.5) * 4) / W];

/** Irradiance at p (normal up) from a convex polygon of radiance L, all above p's horizon. */
function polygon(p, poly, L) {
  let sum = 0;
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k].map((v, i) => v - p[i]),
      b = poly[(k + 1) % poly.length].map((v, i) => v - p[i]),
      c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
      cos = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b));
    sum += (Math.acos(Math.max(-1, Math.min(1, cos))) * c[1]) / Math.hypot(...c);
  }
  return (L / 2) * Math.abs(sum);
}

/** Irradiance at p (normal up) from a Lambertian cylinder side of radiance L, by midpoint quadrature. */
function cylinder(p, start, end, r, L) {
  const t = end.map((v, i) => v - start[i]),
    length = Math.hypot(...t),
    e = t.map((v) => v / length),
    u = [0, 1, 0],
    v = [e[1] * u[2] - e[2] * u[1], e[2] * u[0] - e[0] * u[2], e[0] * u[1] - e[1] * u[0]],
    ns = 600,
    nf = 256;
  let sum = 0;
  for (let i = 0; i < ns; i++)
    for (let j = 0; j < nf; j++) {
      const s = ((i + 0.5) * length) / ns,
        f = ((j + 0.5) * 2 * Math.PI) / nf,
        m = [0, 1, 2].map((a) => Math.cos(f) * u[a] + Math.sin(f) * v[a]),
        y = [0, 1, 2].map((a) => start[a] + s * e[a] + r * m[a]),
        d = y.map((c, a) => c - p[a]),
        dist = Math.hypot(...d),
        cx = d[1] / dist,
        cy = -(m[0] * d[0] + m[1] * d[1] + m[2] * d[2]) / dist;
      if (cx > 0 && cy > 0) sum += (cx * cy) / (dist * dist);
    }
  return L * sum * r * (length / ns) * ((2 * Math.PI) / nf);
}

/** Worst and mean relative error of a bake's red channel against `exact(p)` over every texel. */
function compare(baked, exact) {
  let worst = 0,
    mean = 0;
  for (let y = 0; y < W; y++)
    for (let x = 0; x < W; x++) {
      const want = exact(texel(x, y)),
        got = baked.irradiance[(y * W + x) * 3],
        rel = (got - want) / want;
      worst = Math.max(worst, Math.abs(rel));
      mean += rel / (W * W);
    }
  return { worst, mean };
}

const base = { width: W, radiometry: 'physical', dilate: 0 };

test('a rectangle light matches the exact polygon form factor; small and far ones too', async () => {
  const near = await bakeMeshLightmap(floor, { ...base, areaLights: [panel], areaSamples: 256 }),
    exact = compare(near, (p) => polygon(p, corners, 3));
  assert.ok(exact.worst < 0.01, JSON.stringify(exact));
  assert.equal(near.rays, 64 * (32 + 256));
  // Under 1e-3 sr the rectangle is sampled by area instead.
  const tiny = { position: [2, 3, -2], direction: [0, -1, 0], width: 0.02, height: 0.02, intensity: 5000 },
    small = [
      [1.99, 3, -2.01],
      [2.01, 3, -2.01],
      [2.01, 3, -1.99],
      [1.99, 3, -1.99],
    ],
    far = compare(await bakeMeshLightmap(floor, { ...base, areaLights: [tiny], areaSamples: 16 }), (p) =>
      polygon(p, small, 5000),
    );
  assert.ok(far.worst < 0.01, JSON.stringify(far));
  // `power` is radiance times pi times the area; a light facing away gives nothing unless two-sided.
  const byPower = await bakeMeshLightmap(floor, {
    ...base,
    areaLights: [{ ...panel, intensity: undefined, power: 3 * Math.PI * 0.72 }],
    areaSamples: 256,
  });
  assert.ok(compare(byPower, (p) => polygon(p, corners, 3)).worst < 0.01);
  const away = { ...panel, direction: [0, 1, 0] },
    dark = await bakeMeshLightmap(floor, { ...base, areaLights: [away] }),
    both = await bakeMeshLightmap(floor, { ...base, areaLights: [{ ...away, twoSided: true }], areaSamples: 256 });
  assert.equal(Math.max(...dark.irradiance), 0);
  assert.ok(compare(both, (p) => polygon(p, corners, 3)).worst < 0.01);
});

test('a rectangle light is shadowed by geometry between it and the floor', async () => {
  // A blocker right under the panel, larger than it, darkens the texels below it completely.
  const blocker = {
      positions: new Float32Array([1, 0.6, -2.6, 3, 0.6, -2.6, 3, 0.6, -1.4, 1, 0.6, -1.4]),
      indices: quad,
    },
    baked = await bakeMeshLightmap(floor, { ...base, areaLights: [panel], occluders: [blocker] }),
    under = baked.irradiance[(3 * W + 3) * 3],
    open = baked.irradiance[(0 * W + 0) * 3];
  assert.equal(under, 0);
  assert.ok(open > 0);
});

test('a tube light matches the quadrature of its glowing cylinder', async () => {
  const tube = { start: [1, 1, -2], end: [3, 1, -2], radius: 0.04, intensity: 4 },
    baked = await bakeMeshLightmap(floor, { ...base, tubeLights: [tube], areaSamples: 256 }),
    exact = compare(baked, (p) => cylinder(p, tube.start, tube.end, tube.radius, 4));
  assert.ok(exact.worst < 0.02 && Math.abs(exact.mean) < 0.005, JSON.stringify(exact));
  // Power: radiance times pi times the cylinder's area 2 pi r length.
  const byPower = await bakeMeshLightmap(floor, {
    ...base,
    tubeLights: [{ ...tube, intensity: undefined, power: 4 * 2 * Math.PI ** 2 * 0.04 * 2 }],
    areaSamples: 256,
  });
  for (let i = 0; i < W * W * 3; i++) assert.ok(Math.abs(byPower.irradiance[i] - baked.irradiance[i]) < 1e-9);
});

test('an emissive quad lights the floor as the same rectangle light does', async () => {
  const emissive = await bakeMeshLightmap(floor, {
      ...base,
      occluders: [{ ...panelMesh, emissive: [3, 3, 3] }],
      areaSamples: 256,
    }),
    vsExact = compare(emissive, (p) => polygon(p, corners, 3));
  // Area sampling of two triangles, 256 jittered samples a texel: about 2% standard deviation per texel (measured over
  // 30 seeds), so 4 deviations bound the worst of 64 texels; the mean carries none.
  assert.ok(vsExact.worst < 0.08 && Math.abs(vsExact.mean) < 0.01, JSON.stringify(vsExact));
  // Per-triangle emission: a dark second triangle halves nothing but its own share.
  const half = await bakeMeshLightmap(floor, {
      ...base,
      occluders: [{ ...panelMesh, emissive: [3, 3, 3, 0, 0, 0] }],
      areaSamples: 256,
    }),
    tri = compare(half, (p) => polygon(p, [corners[0], corners[1], corners[2]], 3));
  assert.ok(tri.worst < 0.08 && Math.abs(tri.mean) < 0.01, JSON.stringify(tri));
  // The emitter's own texels get no light from themselves: an emissive mesh baked alone stays dark.
  const self = await bakeMeshLightmap(floor, { ...base, emissive: [5, 5, 5] });
  assert.equal(Math.max(...self.irradiance), 0);
});

test('bounce paths that hit an emitter do not count its light twice (MIS)', async () => {
  // Every surface black: the bounce adds nothing reflected, so the irradiance stays the emitter's direct light. Without
  // the MIS weights the paths that hit the panel would add it a second time (about +100%); without its emission on
  // hits it falls short. 16 light samples against 256 paths give the paths about 85% of the weight, so a missing hit
  // term shows as about -85%; 256 against 64 give the light samples nearly all of it.
  const options = { ...base, albedo: [0, 0, 0], occluders: [{ ...panelMesh, emissive: [3, 3, 3] }], bounces: 2 };
  for (const [areaSamples, bounceRays, tolerance] of [
    [16, 256, 0.05],
    [256, 64, 0.015],
  ]) {
    const baked = await bakeMeshLightmap(floor, { ...options, areaSamples, bounceRays }),
      vsExact = compare(baked, (p) => polygon(p, corners, 3));
    assert.ok(Math.abs(vsExact.mean) < tolerance, JSON.stringify({ areaSamples, ...vsExact }));
  }
  const baked = await bakeMeshLightmap(floor, { ...options, areaSamples: 256, bounceRays: 64 });
  // A white floor and a white panel: light bounces floor -> panel -> floor, so the bake gains light.
  const lit = await bakeMeshLightmap(floor, {
    ...options,
    areaSamples: 256,
    bounceRays: 64,
    albedo: [0.8, 0.8, 0.8],
    occluders: [{ ...panelMesh, albedo: [0.8, 0.8, 0.8], emissive: [3, 3, 3] }],
  });
  let more = 0;
  for (let i = 0; i < W * W; i++) more += lit.irradiance[i * 3] - baked.irradiance[i * 3];
  assert.ok(more > 0);
});

test('area options are checked before any work', async () => {
  await assert.rejects(bakeMeshLightmap(floor, { areaLights: [{ ...panel, width: 0 }] }), /width and height/);
  await assert.rejects(bakeMeshLightmap(floor, { areaLights: [{ ...panel, power: 1 }] }), /intensity or power/);
  await assert.rejects(
    bakeMeshLightmap(floor, { tubeLights: [{ start: [0, 1, 0], end: [0, 1, 0], radius: 0.1 }] }),
    /distinct ends/,
  );
  await assert.rejects(bakeMeshLightmap(floor, { emissive: [1, 1] }), /3 values, or 3 per triangle/);
  await assert.rejects(bakeMeshLightmap(floor, { emissive: [1, -1, 1] }), /0 or more/);
  await assert.rejects(bakeMeshLightmap(floor, { areaLights: [panel], areaSamples: 0 }), RangeError);
  await assert.rejects(bakeMeshLightmap(floor, { areaLights: [panel], maxRays: 100 }), /maxRays/);
});

test('a directional bake points at the rectangle light', async () => {
  const baked = await bakeDirectionalLightmap(floor, { ...base, areaLights: [panel], areaSamples: 64 }),
    at = 3 * W + 3,
    d = baked.direction.subarray(at * 3, at * 3 + 3);
  assert.ok(d[1] > 0.95, `direction ${[...d]}`);
  assert.ok(baked.directionality[at] > 0.95);
  // The flat irradiance is the plain bake's.
  const flat = await bakeMeshLightmap(floor, { ...base, areaLights: [panel], areaSamples: 64 });
  for (let i = 0; i < W * W * 3; i++) assert.ok(Math.abs(flat.irradiance[i] - baked.irradiance[i]) < 1e-6);
});

test('probes see a rectangle light as the same emissive quad seen by their gather rays', async () => {
  const volume = { min: [1.5, 0, -2.5], max: [2.5, 0.4, -1.5], counts: [1, 1, 1] },
    rect = await bakeLightProbes({ volume, areaLights: [panel], areaSamples: 1024, rays: 16 }),
    glow = await bakeLightProbes({ volume, occluders: [{ ...panelMesh, emissive: [3, 3, 3] }], rays: 16384 }),
    p = rect.positions,
    a = probeIrradiance(rect, [...p], [0, 1, 0]),
    b = probeIrradiance(glow, [...p], [0, 1, 0]),
    exact = polygon([...p], corners, 3);
  assert.ok(Math.abs(a[0] - b[0]) / exact < 0.03, `${a[0]} ${b[0]} ${exact}`);
  // Three SH bands blur a light of 0.75 sr only slightly.
  assert.ok(Math.abs(a[0] - exact) / exact < 0.1, `${a[0]} ${exact}`);
});
