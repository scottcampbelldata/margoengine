// The reference for `ridingDepth` (physics seakeeping/deck.ts, J1 SEA-11): the water that rides with a deck moving along
// its normal under a sheet h deep, the top of the sheet held at the air's pressure (phi = 0, the impulsive
// infinite-frequency condition, Newman, *Marine Hydrodynamics*, 1977, sec. 6.17). Two dimensions, one side: a strip of
// half-width a = 1 on y = 0 moving up at speed 1, the fluid 0 < y < h, phi = 0 on y = h and on y = 0 beyond the strip
// (the plane of antisymmetry of a plate in unbounded fluid), phi = 0 far along x. The riding depth per area is
// -(1 / a) int phi dx over the strip; it tends to h for a thin sheet and to pi a / 4 deep (one side of the strip's
// rho pi a^2, Newman 1977, table 4.2). Finite volumes on a grid of spacing d, solved by conjugate gradients.
//
// Run: node packages/physics/scripts/deck-riding-reference.mjs [h ...]   (D=<spacing> to refine; the table in deck.ts is
// the d = 0.025 and 0.0125 runs extrapolated linearly in d, and f = riding / (pi / 4) at s = h / (pi / 4)).
function solve(h, d, X) {
  const nx = Math.round(X / d),
    ny = Math.max(2, Math.round(h / d)),
    dy = h / ny,
    n = nx * ny,
    id = (i, j) => j * nx + i,
    plate = (i) => i * d < 1 - 1e-9,
    fixed = new Uint8Array(n);
  for (let i = 0; i < nx; i++) if (!plate(i)) fixed[id(i, 0)] = 1;
  const cx = 1 / (d * d),
    cy = 1 / (dy * dy),
    val = (p, i, j) => (i < 0 || i >= nx || j >= ny ? 0 : fixed[id(i, j)] ? 0 : p[id(i, j)]);
  function apply(p, out) {
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const k = id(i, j);
        if (fixed[k]) {
          out[k] = p[k];
          continue;
        }
        const wx = i === 0 ? 0.5 : 1,
          wy = j === 0 ? 0.5 : 1,
          c = p[k];
        let v = wy * cx * (c - val(p, i + 1, j));
        if (i > 0) v += wy * cx * (c - val(p, i - 1, j));
        v += wx * cy * (c - val(p, i, j + 1));
        if (j > 0) v += wx * cy * (c - val(p, i, j - 1));
        out[k] = v;
      }
  }
  const b = new Float64Array(n);
  for (let i = 0; i < nx; i++) if (plate(i)) b[id(i, 0)] = -(i === 0 ? 0.5 : 1) / dy;
  const x = new Float64Array(n),
    r = b.slice(),
    p = b.slice(),
    ap = new Float64Array(n);
  let rr = r.reduce((s, v) => s + v * v, 0);
  const r0 = rr;
  for (let it = 0; it < 40000 && rr > 1e-20 * r0; it++) {
    apply(p, ap);
    let pap = 0;
    for (let k = 0; k < n; k++) pap += p[k] * ap[k];
    const alpha = rr / pap;
    let next = 0;
    for (let k = 0; k < n; k++) {
      x[k] += alpha * p[k];
      r[k] -= alpha * ap[k];
      next += r[k] * r[k];
    }
    const beta = next / rr;
    rr = next;
    for (let k = 0; k < n; k++) p[k] = r[k] + beta * p[k];
  }
  let s = 0;
  for (let i = 0; i < nx; i++) if (plate(i)) s += (i === 0 ? 0.5 : 1) * x[id(i, 0)] * d;
  return -s;
}

const deep = Math.PI / 4,
  depths = process.argv.slice(2).map(Number);
for (const h of depths.length ? depths : [0.25, 0.5, 0.785, 1.5, 2, 3, 5]) {
  const riding = solve(h, Number(process.env.D ?? 0.025), h > 1.5 ? 20 : 12);
  console.log(`h ${h}: riding ${riding.toFixed(4)}, s ${(h / deep).toFixed(3)}, f ${(riding / deep).toFixed(4)}`);
}
