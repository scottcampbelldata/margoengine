// The drawn-sea guard of a ship's waterline (docs/shots.md, Stills; tools/shot/README.md, "Drawn sea at a ship's
// waterline"): in a still of a ship on open water, the sea the picture draws against her hull must stand where the
// physics sea (`shot.page.sea`, for Water `water.sample`) is. A hull lifted clear of the sea by her ride is real (the
// Fitzgerald's stern on a following sea, KB-WATER-WAKECRAB1), so the guard never asks whether the hull is out of the
// water. It asks whether the water drawn at the hull's waterline stands below the physics sea there, which is a fault of
// the drawn sea and nothing else.
//
// Method, per still, from two depth images the page draws anyway: `opaque`, the scene's depth before the water (the
// PostStack's resolved scene depth), and `surface`, the same depth with the water surface drawn in (Water's
// `depthTexture`). Each pixel is unprojected through the frame's view-projection to a world point (the inverse of the
// projection a rasteriser applies; Segal and Akeley, The OpenGL Graphics System 4.6, 2017, section 13.8; W3C WebGPU,
// "Coordinate Systems"). A pixel whose surface point is nearer than its opaque point shows water; one whose opaque point
// shows and lies in a ship's hull box (`shot.page.ships`, the Floater's or ride's hull and pose) shows her hull. Each
// hull pixel next to a water pixel (four-neighbours) is a waterline pair, and both points are checked:
// - the hull point H: if it stands below the physics sea at its own place, the drawn water there is below the physics
//   sea, or it would hide H (a ray to a point under the sea crosses the sea before it);
// - the water point W: the drawn surface is checked against the physics sea at W directly.
// A point fails when it stands below the physics sea by more than the tolerance at that point, which is stated and
// measured from the frame, never a hand-set figure:
//   tolerance = f (1 + |grad eta|) + (h^2 / 4) M
// - f, the world size of one pixel at the point (the next pixel's unprojection at the same depth): a depth sample may
//   stand anywhere in its pixel (MSAA sample positions, TAA's sub-pixel jitter), so a point is placed to one pixel, and
//   on a sea of slope |grad eta| that moves its height by f |grad eta| (the pixel footprint of a ray, Igehy, "Tracing
//   Ray Differentials", SIGGRAPH 1999, https://doi.org/10.1145/311535.311555);
// - (h^2 / 4) M, the most a surface drawn as a triangle grid of spacing h (`spacing`, the drawn sea's vertex spacing)
//   can stand off the sea it samples, linear interpolation on a right triangle of legs h, circumradius R = h / sqrt 2:
//   |f - I f| <= R^2 / 2 max |D^2 f| (Waldron, "The Error in Linear Interpolation at the Vertices of a Simplex",
//   SIAM J. Numer. Anal. 35(3), 1998, https://doi.org/10.1137/S0036142996298127), with M the largest second difference
//   of the physics sea over h along x, z and both diagonals at the point.
// The 0.000 m agreement of the drawn sea, water.sample and the ride's sea (c78ee25d7, measured on fz001 frame 0) is
// what this holds on every still. Depth precision (float32 reversed depth) is far under a pixel at these distances and
// is not added.
//
// Results: PASS (waterline pairs checked, none failed), FAIL (at least one failed: `worst` names it) or NOT RUN with
// its `reason` (no scene depth, no ship on the page, no ship in the frame, no waterline in view). NOT RUN never
// satisfies a gate: a still with no evidence is not a pass (AGENTS.md, "Every mandatory gate fails closed").
//
// One self-contained function: tools/shot/render.mjs installs its source in the page (globalThis.__margoSeaWaterline),
// where the sea is sampled at the frame's own wave time, and tests/shot-sea-waterline.test.js runs it in Node.

/**
 * Checks the water drawn at each ship's waterline in one frame against the physics sea.
 * @param {{ width: number, height: number, opaque?: ArrayLike<number> | null, surface?: ArrayLike<number> | null,
 *   matrix: ArrayLike<number>, ships: { name: string, length: number, beam: number, draft: number,
 *   position: number[], heading: number, pitch: number, roll: number }[], sea: (x: number, z: number) => number,
 *   spacing: number, margin?: number, limit?: number }} input
 *   `opaque` and `surface` are the two depth images, row 0 at the top, `width` by `height`, in the NDC depth the
 *   frame was drawn with; `matrix` is the column-major view-projection they were drawn with. Each ship's `position` is
 *   her waterline amidships, `heading` in degrees (0 toward +Z, 90 toward +X), `pitch` (bow up) and `roll` in radians,
 *   as `@margoengine/water/ships` Floater has them. `spacing` is the drawn sea's vertex spacing in metres near the
 *   ships. `margin` (default 2 m) widens each hull box, for a model a little larger than its Floater hull. `limit`
 *   (default 20) caps the failed points listed.
 * @returns {{ result: 'PASS' | 'FAIL' | 'NOT RUN', reason?: string, hull: number, pairs: number, checked: number,
 *   failed: number, worst: object | null, points: object[] }}
 */
export function seaWaterline(input) {
  const { width, height, opaque, surface, matrix, ships, sea, spacing, margin = 2, limit = 20 } = input ?? {};
  const report = (result, extra) => ({
    result,
    hull: 0,
    pairs: 0,
    checked: 0,
    failed: 0,
    worst: null,
    points: [],
    ...extra,
  });
  if (!(Number.isInteger(width) && width > 1 && Number.isInteger(height) && height > 1))
    throw new TypeError('seaWaterline needs the depth images’ width and height, whole numbers over 1');
  if (!opaque || !surface || opaque.length !== width * height || surface.length !== width * height)
    return report('NOT RUN', { reason: 'no scene depth: the page gave no opaque and surface depth for this frame' });
  if (!matrix || matrix.length !== 16 || !Array.from(matrix).every(Number.isFinite))
    throw new TypeError('seaWaterline needs the frame’s view-projection, 16 finite numbers, column-major');
  if (typeof sea !== 'function') throw new TypeError('seaWaterline needs the physics sea, a function (x, z) => metres');
  if (!(spacing > 0 && Number.isFinite(spacing)))
    throw new TypeError('seaWaterline needs the drawn sea’s vertex spacing in metres, over 0');
  if (!Array.isArray(ships) || !ships.length) return report('NOT RUN', { reason: 'no ship on the page' });

  // The inverse view-projection (cofactors), column-major, as the matrix is.
  const m = Array.from(matrix),
    inv = new Float64Array(16);
  inv[0] =
    m[5] * m[10] * m[15] -
    m[5] * m[11] * m[14] -
    m[9] * m[6] * m[15] +
    m[9] * m[7] * m[14] +
    m[13] * m[6] * m[11] -
    m[13] * m[7] * m[10];
  inv[4] =
    -m[4] * m[10] * m[15] +
    m[4] * m[11] * m[14] +
    m[8] * m[6] * m[15] -
    m[8] * m[7] * m[14] -
    m[12] * m[6] * m[11] +
    m[12] * m[7] * m[10];
  inv[8] =
    m[4] * m[9] * m[15] -
    m[4] * m[11] * m[13] -
    m[8] * m[5] * m[15] +
    m[8] * m[7] * m[13] +
    m[12] * m[5] * m[11] -
    m[12] * m[7] * m[9];
  inv[12] =
    -m[4] * m[9] * m[14] +
    m[4] * m[10] * m[13] +
    m[8] * m[5] * m[14] -
    m[8] * m[6] * m[13] -
    m[12] * m[5] * m[10] +
    m[12] * m[6] * m[9];
  inv[1] =
    -m[1] * m[10] * m[15] +
    m[1] * m[11] * m[14] +
    m[9] * m[2] * m[15] -
    m[9] * m[3] * m[14] -
    m[13] * m[2] * m[11] +
    m[13] * m[3] * m[10];
  inv[5] =
    m[0] * m[10] * m[15] -
    m[0] * m[11] * m[14] -
    m[8] * m[2] * m[15] +
    m[8] * m[3] * m[14] +
    m[12] * m[2] * m[11] -
    m[12] * m[3] * m[10];
  inv[9] =
    -m[0] * m[9] * m[15] +
    m[0] * m[11] * m[13] +
    m[8] * m[1] * m[15] -
    m[8] * m[3] * m[13] -
    m[12] * m[1] * m[11] +
    m[12] * m[3] * m[9];
  inv[13] =
    m[0] * m[9] * m[14] -
    m[0] * m[10] * m[13] -
    m[8] * m[1] * m[14] +
    m[8] * m[2] * m[13] +
    m[12] * m[1] * m[10] -
    m[12] * m[2] * m[9];
  inv[2] =
    m[1] * m[6] * m[15] -
    m[1] * m[7] * m[14] -
    m[5] * m[2] * m[15] +
    m[5] * m[3] * m[14] +
    m[13] * m[2] * m[7] -
    m[13] * m[3] * m[6];
  inv[6] =
    -m[0] * m[6] * m[15] +
    m[0] * m[7] * m[14] +
    m[4] * m[2] * m[15] -
    m[4] * m[3] * m[14] -
    m[12] * m[2] * m[7] +
    m[12] * m[3] * m[6];
  inv[10] =
    m[0] * m[5] * m[15] -
    m[0] * m[7] * m[13] -
    m[4] * m[1] * m[15] +
    m[4] * m[3] * m[13] +
    m[12] * m[1] * m[7] -
    m[12] * m[3] * m[5];
  inv[14] =
    -m[0] * m[5] * m[14] +
    m[0] * m[6] * m[13] +
    m[4] * m[1] * m[14] -
    m[4] * m[2] * m[13] -
    m[12] * m[1] * m[6] +
    m[12] * m[2] * m[5];
  inv[3] =
    -m[1] * m[6] * m[11] +
    m[1] * m[7] * m[10] +
    m[5] * m[2] * m[11] -
    m[5] * m[3] * m[10] -
    m[9] * m[2] * m[7] +
    m[9] * m[3] * m[6];
  inv[7] =
    m[0] * m[6] * m[11] -
    m[0] * m[7] * m[10] -
    m[4] * m[2] * m[11] +
    m[4] * m[3] * m[10] +
    m[8] * m[2] * m[7] -
    m[8] * m[3] * m[6];
  inv[11] =
    -m[0] * m[5] * m[11] +
    m[0] * m[7] * m[9] +
    m[4] * m[1] * m[11] -
    m[4] * m[3] * m[9] -
    m[8] * m[1] * m[7] +
    m[8] * m[3] * m[5];
  inv[15] =
    m[0] * m[5] * m[10] -
    m[0] * m[6] * m[9] -
    m[4] * m[1] * m[10] +
    m[4] * m[2] * m[9] +
    m[8] * m[1] * m[6] -
    m[8] * m[2] * m[5];
  const det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
  if (!(Math.abs(det) > 0)) throw new TypeError('seaWaterline: the view-projection has no inverse');
  for (let i = 0; i < 16; i++) inv[i] /= det;
  // Pixel (x, y) (its centre) at NDC depth d to a world point; null at infinity (a cleared depth, the sky).
  const unproject = (x, y, d) => {
    const nx = ((x + 0.5) / width) * 2 - 1,
      ny = 1 - ((y + 0.5) / height) * 2,
      w = inv[3] * nx + inv[7] * ny + inv[11] * d + inv[15];
    if (!(Math.abs(w) > 1e-12)) return null;
    const p = [
      (inv[0] * nx + inv[4] * ny + inv[8] * d + inv[12]) / w,
      (inv[1] * nx + inv[5] * ny + inv[9] * d + inv[13]) / w,
      (inv[2] * nx + inv[6] * ny + inv[10] * d + inv[14]) / w,
    ];
    return p.every(Number.isFinite) ? p : null;
  };
  // The eye, where every pixel's ray starts: the view's origin, which a perspective projection sends to clip w = 0 with
  // only its z set, so it is the inverse's third column.
  if (!(Math.abs(inv[11]) > 1e-12)) throw new TypeError('seaWaterline needs a perspective view-projection');
  const eye = [inv[8] / inv[11], inv[9] / inv[11], inv[10] / inv[11]];
  // Two points of one pixel compared by their distance to the eye: the nearer is the one the pixel shows.
  const nearness = (p) => Math.hypot(p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]);

  // Each ship's hull box: waterline amidships, and her bow, up and side axes from heading, pitch and roll.
  const boxes = ships.map((ship, i) => {
    const name = typeof ship?.name === 'string' ? ship.name : `ship ${i}`;
    for (const key of ['length', 'beam', 'draft', 'heading', 'pitch', 'roll'])
      if (!Number.isFinite(ship?.[key])) throw new TypeError(`seaWaterline: ${name}'s ${key} is not a finite number`);
    if (!Array.isArray(ship.position) || ship.position.length !== 3 || !ship.position.every(Number.isFinite))
      throw new TypeError(`seaWaterline: ${name}'s position is not three finite numbers`);
    const a = (ship.heading * Math.PI) / 180,
      f = [Math.sin(a), 0, Math.cos(a)],
      s = [Math.cos(a), 0, -Math.sin(a)],
      cp = Math.cos(ship.pitch),
      sp = Math.sin(ship.pitch),
      cr = Math.cos(ship.roll),
      sr = Math.sin(ship.roll),
      bow = [f[0] * cp, sp, f[2] * cp],
      up0 = [-f[0] * sp, cp, -f[2] * sp],
      up = [0, 1, 2].map((k) => up0[k] * cr + s[k] * sr),
      side = [0, 1, 2].map((k) => s[k] * cr - up0[k] * sr);
    return {
      name,
      origin: ship.position,
      bow,
      up,
      side,
      half: ship.length / 2 + margin,
      halfBeam: ship.beam / 2 + margin,
      below: -ship.draft - margin,
      above: ship.length / 4 + margin,
    };
  });
  const shipAt = (p) => {
    for (const box of boxes) {
      const d = [p[0] - box.origin[0], p[1] - box.origin[1], p[2] - box.origin[2]],
        along = d[0] * box.bow[0] + d[1] * box.bow[1] + d[2] * box.bow[2],
        across = d[0] * box.side[0] + d[1] * box.side[1] + d[2] * box.side[2],
        rise = d[0] * box.up[0] + d[1] * box.up[1] + d[2] * box.up[2];
      if (Math.abs(along) <= box.half && Math.abs(across) <= box.halfBeam && rise >= box.below && rise <= box.above)
        return box;
    }
    return null;
  };

  // Classify every pixel: 1 water (the surface nearer than the opaque scene), 2 a ship's hull, 0 anything else.
  const kind = new Uint8Array(width * height),
    points = new Array(width * height);
  let hull = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x,
        o = unproject(x, y, opaque[i]),
        w = unproject(x, y, surface[i]);
      if (w && (!o || nearness(w) < nearness(o) * (1 - 1e-5))) {
        kind[i] = 1;
        points[i] = w;
      } else if (o && shipAt(o)) {
        kind[i] = 2;
        points[i] = o;
        hull++;
      }
    }
  if (!hull) return report('NOT RUN', { reason: 'no ship in the frame' });

  // The tolerance at a point (see the head of this file): the pixel's world size times one plus the sea's slope, and
  // the grid's interpolation bound from the sea's second differences over the spacing.
  const h = spacing,
    tolerance = (x, y, d, p, level) => {
      const right = unproject(Math.min(x + 1, width - 1) === x ? x - 1 : x + 1, y, d),
        below = unproject(x, Math.min(y + 1, height - 1) === y ? y - 1 : y + 1, d),
        pixel = Math.max(
          right ? Math.hypot(right[0] - p[0], right[1] - p[1], right[2] - p[2]) : 0,
          below ? Math.hypot(below[0] - p[0], below[1] - p[1], below[2] - p[2]) : 0,
        ),
        e = (dx, dz) => sea(p[0] + dx, p[2] + dz),
        ex = e(h, 0),
        wx = e(-h, 0),
        nz = e(0, h),
        sz = e(0, -h),
        slope = Math.hypot((ex - wx) / (2 * h), (nz - sz) / (2 * h)),
        curvature = Math.max(
          Math.abs(ex - 2 * level + wx) / (h * h),
          Math.abs(nz - 2 * level + sz) / (h * h),
          Math.abs(e(h, h) - 2 * level + e(-h, -h)) / (2 * h * h),
          Math.abs(e(h, -h) - 2 * level + e(-h, h)) / (2 * h * h),
        );
      return {
        pixel,
        slope,
        interpolation: (h * h * curvature) / 4,
        total: pixel * (1 + slope) + (h * h * curvature) / 4,
      };
    };

  let pairs = 0,
    checked = 0,
    failed = 0,
    worst = null;
  const listed = [],
    seen = new Uint8Array(width * height);
  const check = (i, what, ship) => {
    if (seen[i]) return;
    seen[i] = 1;
    const x = i % width,
      y = (i - x) / width,
      p = points[i],
      level = sea(p[0], p[2]);
    if (!Number.isFinite(level)) throw new TypeError(`seaWaterline: the sea gave ${level} at (${p[0]}, ${p[2]})`);
    checked++;
    const under = level - p[1];
    // Cheap first: a point at or above the sea, or under it by less than its pixel, needs no more of the sea sampled.
    if (under <= 0) return;
    const d = (what === 'hull' ? opaque : surface)[i],
      tol = tolerance(x, y, d, p, level);
    if (under <= tol.total) return;
    failed++;
    const point = {
      what,
      ship,
      pixel: [x, y],
      point: p.map((v) => +v.toFixed(3)),
      sea: +level.toFixed(3),
      below: +under.toFixed(3),
      tolerance: +tol.total.toFixed(3),
      parts: {
        pixel: +tol.pixel.toFixed(4),
        slope: +tol.slope.toFixed(4),
        interpolation: +tol.interpolation.toFixed(4),
      },
    };
    if (listed.length < limit) listed.push(point);
    if (!worst || under - tol.total > worst.below - worst.tolerance) worst = point;
  };
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (kind[i] !== 2) continue;
      const ship = shipAt(points[i]).name;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const nx = x + dx,
          ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const j = ny * width + nx;
        if (kind[j] !== 1) continue;
        pairs++;
        check(i, 'hull', ship);
        check(j, 'water', ship);
      }
    }
  if (!pairs) return report('NOT RUN', { hull, reason: 'no waterline in view: no hull pixel meets a water pixel' });
  return report(failed ? 'FAIL' : 'PASS', { hull, pairs, checked, failed, worst, points: listed });
}
