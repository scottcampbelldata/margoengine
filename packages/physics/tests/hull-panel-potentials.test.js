// The hull panel kernel's per-panel potentials (`hull_panel_potentials`, for far-field and near-field drift loads): the
// same solve as the coefficients, so the added mass they integrate to is the kernel's own, and the waves they radiate
// carry away the energy the kernel's damping takes, through the Kochin function, on a floating hemisphere.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { bakeHullPanels } from '../dist/seakeeping.js';

const kernel = new WebAssembly.Module(
  readFileSync(new URL('../src/seakeeping/hull-panel-kernel.wasm', import.meta.url)),
);

/** The wetted triangles of a hemisphere of radius `a` (no lid), outward-wound, as [x, y, z] triples (y up). */
function hemisphere(a, rings, around) {
  const at = (j, i) => {
    const theta = (j * Math.PI) / (2 * rings),
      phi = (2 * Math.PI * i) / around;
    return [a * Math.sin(theta) * Math.cos(phi), -a * Math.cos(theta), a * Math.sin(theta) * Math.sin(phi)];
  };
  const tris = [];
  for (let i = 0; i < around; i++) {
    tris.push([at(0, 0), at(1, i), at(1, i + 1)]);
    for (let j = 1; j < rings; j++) {
      tris.push([at(j, i), at(j + 1, i + 1), at(j, i + 1)]);
      tris.push([at(j, i), at(j + 1, i), at(j + 1, i + 1)]);
    }
  }
  return tris;
}

/** Per-panel centre, normal, area and potentials (six radiation columns, then one per heading) from the kernel. */
function potentials(tris, centre, k, headings) {
  const n = tris.length,
    H = headings.length,
    stride = 7 + 2 * (6 + H),
    ex = new WebAssembly.Instance(kernel).exports,
    words = 9 * n + H + n * stride,
    p = ex.hull_panel_allocate(words),
    m = new Float64Array(ex.memory.buffer, p, words);
  tris.forEach((t, i) => t.forEach((v, j) => v.forEach((c, l) => (m[9 * i + 3 * j + l] = c))));
  headings.forEach((h, i) => (m[9 * n + i] = h));
  const ok = ex.hull_panel_potentials(p, n, ...centre, k, Infinity, p + 72 * n, H, p + 8 * (9 * n + H));
  const out = new Float64Array(ex.memory.buffer, p, words).slice(9 * n + H);
  ex.hull_panel_free(p, words);
  assert.ok(ok, 'the kernel solved');
  return Array.from({ length: n }, (_, i) => {
    const a = i * stride,
      c = [out[a], out[a + 1], out[a + 2]],
      nn = [out[a + 3], out[a + 4], out[a + 5]],
      r = [c[0] - centre[0], c[1] - centre[1], c[2] - centre[2]];
    return {
      c,
      n: nn,
      area: out[a + 6],
      motion: [
        nn[0],
        nn[1],
        nn[2],
        r[1] * nn[2] - r[2] * nn[1],
        r[2] * nn[0] - r[0] * nn[2],
        r[0] * nn[1] - r[1] * nn[0],
      ],
      phi: Array.from({ length: 6 + H }, (_, col) => [out[a + 7 + 2 * col], out[a + 8 + 2 * col]]),
    };
  });
}

/**
 * The Kochin function of mode `j`'s radiation potential (unit velocity) in deep water, time factor e^(-i w t):
 * H(theta) = sum over panels of (phi dE/dn - E dphi/dn) dS with E = exp(k y - i k (x cos theta + z sin theta)) (J. N.
 * Newman 2026, J. Fluid Mech. 1032, A19, eq. 2.14, with the normal into the fluid), its far field
 * |phi| = (k / 2) sqrt(2 / (pi k R)) |H| e^(k y).
 */
function kochin(ps, k, theta, j) {
  const ct = Math.cos(theta),
    st = Math.sin(theta);
  let re = 0,
    im = 0;
  for (const P of ps) {
    const [x, y, z] = P.c,
      e = Math.exp(k * y),
      ph = -k * (x * ct + z * st),
      E = [e * Math.cos(ph), e * Math.sin(ph)],
      g = [k * P.n[1], -k * (P.n[0] * ct + P.n[2] * st)],
      dE = [E[0] * g[0] - E[1] * g[1], E[0] * g[1] + E[1] * g[0]],
      [ar, ai] = P.phi[j],
      dn = P.motion[j];
    re += P.area * (ar * dE[0] - ai * dE[1] - E[0] * dn);
    im += P.area * (ar * dE[1] + ai * dE[0] - E[1] * dn);
  }
  return re * re + im * im;
}

test('the panel potentials integrate to the kernel added mass, and their far field carries away its damping', async () => {
  const rho = 1025,
    g = 9.81,
    a = 10,
    centre = [0, -3, 0],
    w = 0.9,
    k = (w * w) / g;
  const gaps = [];
  for (const [rings, around] of [
    [6, 20],
    [10, 32],
  ]) {
    const tris = hemisphere(a, rings, around),
      vertices = new Float64Array(tris.flat(2)),
      indices = new Uint32Array(vertices.length / 3).map((_, i) => i),
      ps = potentials(tris, centre, k, [Math.PI]),
      bake = await bakeHullPanels({ vertices, indices }, { frequencies: [w, w + 0.01], headings: 0, centre }),
      s = bake.samples[0];
    // The same solve: the heave added mass, -rho sum phi_heave n_heave dS, is the kernel's to rounding.
    let A33 = 0;
    for (const P of ps) A33 -= P.area * P.phi[1][0] * P.motion[1];
    assert.ok(Math.abs((rho * A33) / s.addedMass[7] - 1) < 1e-9, `${rho * A33} against ${s.addedMass[7]}`);
    assert.ok(s.addedMass[7] > 0, 'outward-wound');
    // Energy: the damping B_jj = rho w k / (4 pi) integral |H_j|^2 d theta, from the waves the potential radiates.
    for (const j of [0, 1]) {
      const N = 360;
      let sum = 0;
      for (let q = 0; q < N; q++) sum += kochin(ps, k, (2 * Math.PI * q) / N, j) * ((2 * Math.PI) / N);
      const far = ((rho * w * k) / (4 * Math.PI)) * sum,
        near = s.damping[7 * j];
      gaps.push(Math.abs(far / near - 1));
    }
  }
  // Both estimates come from the same constant panels, so they agree within the panels' own quadrature error, and closer
  // on the finer mesh (surge and heave).
  assert.ok(gaps[2] < 0.01 && gaps[3] < 0.01, `${gaps}`);
  assert.ok(gaps[2] < gaps[0] && gaps[3] < gaps[1], `${gaps}`);
});
