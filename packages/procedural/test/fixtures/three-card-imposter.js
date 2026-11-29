// A copy of the broadleaf far ring before KB-PROCEDURAL-OAKIMPOSTER1 was fixed (packages/procedural/src/broadleaves.ts,
// generateBroadleafImposter at f8b076fc95): three vertical cards through the trunk axis, 60 degrees apart, each with
// its own orthographic view of the near mesh baked from 15 degrees above the horizon, albedo darkened with depth into
// the crown. test/broadleaf-lod.test.js keeps it as a known defect that the far ring's measure must still fail.
// `shade: false` bakes albedo only, so the failure is shown to come from the three cards, not their baked shade.
import { BROADLEAF_SPECIES } from '../../dist/broadleaf-species.js';

const TILT = Math.tan(Math.PI / 12),
  clamp = (x, a, b) => Math.min(b, Math.max(a, x)),
  toSrgb = (c) => {
    const v = clamp(c, 0, 1);
    return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
  },
  toLinear = (b) => {
    const v = b / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };

/** The three-card imposter of `mesh` ({ trunk, canopy, form, atlas }): { geometry, image, coverage }. */
export function threeCardImposter(mesh, { shade = true } = {}) {
  const cards = 3,
    S = mesh.atlas.width,
    sp = mesh.form ? BROADLEAF_SPECIES[mesh.form.species] : BROADLEAF_SPECIES['english-oak'],
    bark = sp.bark;
  let R = 0,
    top = 0;
  for (const g of [mesh.trunk, mesh.canopy])
    for (let k = 0; k < g.positions.length; k += 3) {
      R = Math.max(R, Math.hypot(g.positions[k], g.positions[k + 2]));
      top = Math.max(top, g.positions[k + 1]);
    }
  const T = S / 2,
    data = new Uint8Array(mesh.atlas.data),
    atlas = mesh.atlas;
  let covered = 0;
  for (let c = 0; c < cards; c++) {
    const a = (c / cards) * Math.PI,
      ux = Math.cos(a),
      uz = Math.sin(a),
      nx = -Math.sin(a),
      nz = Math.cos(a),
      depth = new Float32Array(T * T).fill(-Infinity),
      color = new Float32Array(T * T * 3);
    for (const [g, leaf] of [
      [mesh.trunk, false],
      [mesh.canopy, true],
    ]) {
      const P = g.positions,
        I = g.indices,
        UV = g.uvs,
        X = (i) => ((P[i * 3] * ux + P[i * 3 + 2] * uz + R) / (2 * R)) * T,
        Z = (i) => P[i * 3] * nx + P[i * 3 + 2] * nz,
        Y = (i) => (1 - (P[i * 3 + 1] - Z(i) * TILT) / top) * T;
      for (let t = 0; t < I.length; t += 3) {
        const [i0, i1, i2] = [I[t], I[t + 1], I[t + 2]],
          ax = X(i0),
          ay = Y(i0),
          bx = X(i1),
          by = Y(i1),
          cx = X(i2),
          cy = Y(i2),
          area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        if (Math.abs(area) < 1e-12) continue;
        const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))),
          x1 = Math.min(T - 1, Math.ceil(Math.max(ax, bx, cx))),
          y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))),
          y1 = Math.min(T - 1, Math.ceil(Math.max(ay, by, cy)));
        for (let y = y0; y <= y1; y++)
          for (let x = x0; x <= x1; x++) {
            const px = x + 0.5,
              py = y + 0.5,
              w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area,
              w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area,
              w2 = 1 - w0 - w1;
            if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
            const z = w0 * Z(i0) + w1 * Z(i1) + w2 * Z(i2),
              o = y * T + x;
            if (z <= depth[o]) continue;
            let r, gg, b;
            if (leaf) {
              const u = w0 * UV[i0 * 2] + w1 * UV[i1 * 2] + w2 * UV[i2 * 2],
                v = w0 * UV[i0 * 2 + 1] + w1 * UV[i1 * 2 + 1] + w2 * UV[i2 * 2 + 1],
                tx = Math.min(atlas.width - 1, Math.floor(u * atlas.width)),
                ty = Math.min(atlas.height - 1, Math.floor(v * atlas.height)),
                q = (ty * atlas.width + tx) * 4;
              if (atlas.data[q + 3] < 128) continue;
              r = toLinear(atlas.data[q]);
              gg = toLinear(atlas.data[q + 1]);
              b = toLinear(atlas.data[q + 2]);
            } else [r, gg, b] = bark;
            depth[o] = z;
            const s = shade ? 0.45 + 0.55 * Math.min(1, Math.max(0, (z + R) / (2 * R)) * 1.3) : 1;
            color[o * 3] = r * s;
            color[o * 3 + 1] = gg * s;
            color[o * 3 + 2] = b * s;
          }
      }
    }
    const ox = (c % 2) * T,
      oy = S + (c >> 1) * T;
    let mr = 0,
      mg = 0,
      mb = 0,
      n = 0;
    for (let k = 0; k < T * T; k++)
      if (depth[k] > -Infinity) {
        mr += color[k * 3];
        mg += color[k * 3 + 1];
        mb += color[k * 3 + 2];
        n++;
      }
    covered += n;
    const fill = n
      ? [(mr / n) * 0.7, (mg / n) * 0.7, (mb / n) * 0.7]
      : [sp.leaves[0] * 0.7, sp.leaves[1] * 0.7, sp.leaves[2] * 0.7];
    for (let y = 0; y < T; y++)
      for (let x = 0; x < T; x++) {
        const k = y * T + x,
          o = ((oy + y) * S + ox + x) * 4,
          has = depth[k] > -Infinity;
        data[o] = toSrgb(has ? color[k * 3] : fill[0]);
        data[o + 1] = toSrgb(has ? color[k * 3 + 1] : fill[1]);
        data[o + 2] = toSrgb(has ? color[k * 3 + 2] : fill[2]);
        data[o + 3] = has ? 255 : 0;
      }
  }
  const p = [],
    uv = [],
    idx = [],
    rows = 6,
    inset = 0.5 / S;
  for (let c = 0; c < cards; c++) {
    const a = (c / cards) * Math.PI,
      ux = Math.cos(a),
      uz = Math.sin(a),
      first = p.length / 3,
      u0 = (c % 2) * 0.5 + inset,
      u1 = (c % 2) * 0.5 + 0.5 - inset,
      vTop = 0.5 + (c >> 1) * 0.25,
      v0 = vTop + inset,
      v1 = vTop + 0.25 - inset;
    for (let r = 0; r <= rows; r++)
      for (const side of [-1, 1]) {
        p.push(ux * R * side, (top * r) / rows, uz * R * side);
        uv.push(side < 0 ? u0 : u1, v1 - (v1 - v0) * (r / rows));
      }
    for (let r = 0; r < rows; r++) {
      const a0 = first + r * 2,
        b0 = a0 + 1,
        a1 = a0 + 2,
        b1 = a0 + 3;
      idx.push(a0, b0, a1, a1, b0, b1, a0, a1, b0, a1, b1, b0);
    }
  }
  const geometry = { positions: Float32Array.from(p), uvs: Float32Array.from(uv), indices: Uint32Array.from(idx) };
  return { geometry, image: { width: S, height: atlas.height, data }, coverage: covered / (cards * T * T) };
}

/** The far ring's wood before the fix: one degenerate triangle (the stem was baked into the cards). */
export const NO_STEM = {
  positions: Float32Array.from([0, 0, 0, 0, 0.001, 0, 0.001, 0, 0]),
  uvs: Float32Array.from([0, 0, 0, 0, 0, 0]),
  indices: Uint32Array.from([0, 1, 2]),
};
