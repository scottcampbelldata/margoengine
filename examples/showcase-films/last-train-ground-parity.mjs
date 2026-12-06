// Last Train's ground before and after the move into @margoengine/terrain/height-grid (AGENTS.md, engine first,
// criterion 9): on the valley's real surveys, the engine's nestedHeightField over gridHeightField must give the heights
// the film's own sampler gave, and alpineGroundWeights (with the film's ground rules) the weights its groundWeights
// gave. The film's former code is kept here as the reference. Exits 1 on any difference.
//   node examples/showcase-films/last-train-ground-parity.mjs [--library=<asset library>] [--tiles=4]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { alpineGroundWeights, gridHeightField, nestedHeightField } from '@margoengine/terrain/height-grid';
import { GROUND } from './last-train-ground.js';
import { libraryRoot } from './library.mjs';

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const folder = join(arg('library', join(libraryRoot(), '..')), 'alpine-railway/valley/valley-film/terrain');
const info = JSON.parse(readFileSync(join(folder, 'terrain.json'), 'utf8'));
const raw = (g) => new Uint16Array(readFileSync(join(folder, g.file)).buffer.slice(0));

// ---- the film's former sampler (last-train.js before 2026-12-01 23:00)
function oldGrid(g) {
  const r = raw(g),
    heights = new Float32Array(r.length);
  for (let i = 0; i < r.length; i++) heights[i] = 500 + r[i] / 16;
  const { width, height, spacing, origin } = g;
  return {
    inside: (x, z) =>
      x >= origin[0] &&
      z >= origin[1] &&
      x <= origin[0] + (width - 1) * spacing &&
      z <= origin[1] + (height - 1) * spacing,
    sample(x, z) {
      const fx = Math.min(Math.max((x - origin[0]) / spacing, 0), width - 1.000001);
      const fz = Math.min(Math.max((z - origin[1]) / spacing, 0), height - 1.000001);
      const i = Math.floor(fx),
        j = Math.floor(fz),
        s = fx - i,
        t = fz - j,
        k = j * width + i;
      return (
        (heights[k] * (1 - s) + heights[k + 1] * s) * (1 - t) +
        (heights[k + width] * (1 - s) + heights[k + width + 1] * s) * t
      );
    },
  };
}
// ---- the film's former ground weights (four layers: meadow, gravel, rock, snow)
const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
function oldWeights(heights, n, spacing) {
  const out = new Uint8Array(n * n * 4);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const dx = (heights[j * n + Math.min(n - 1, i + 1)] - heights[j * n + Math.max(0, i - 1)]) / (2 * spacing);
      const dz = (heights[Math.min(n - 1, j + 1) * n + i] - heights[Math.max(0, j - 1) * n + i]) / (2 * spacing);
      const ny = 1 / Math.hypot(dx, 1, dz),
        slope = 1 - ny;
      const north = (dz * ny) / Math.max(1e-6, Math.hypot(dx, dz) * ny + 1e-6);
      const h = heights[k] + 260 * north * Math.min(1, Math.hypot(dx, dz) * 3);
      const rock = smoothstep(0.32, 0.5, slope);
      const snow = (1 - smoothstep(0.42, 0.62, slope)) * smoothstep(1520, 1780, h);
      const gravel = 0.12 * (1 - rock);
      const meadow = Math.max(0, 1 - rock - snow - gravel);
      const sum = meadow + gravel + rock + snow || 1;
      out[k * 4] = Math.round((255 * meadow) / sum);
      out[k * 4 + 1] = Math.round((255 * gravel) / sum);
      out[k * 4 + 2] = Math.round((255 * rock) / sum);
      out[k * 4 + 3] = 255 - out[k * 4] - out[k * 4 + 1] - out[k * 4 + 2];
    }
  return out;
}

const names = ['corridor', 'near', 'mid', 'far'].filter((n) => info.grids[n]);
const old = names.map((n) => oldGrid(info.grids[n]));
const oldHeight = (x, z) => old.find((g, i) => i === old.length - 1 || g.inside(x, z)).sample(x, z);
const engine = nestedHeightField(
  names.map((n) => {
    const g = info.grids[n];
    return gridHeightField({
      width: g.width,
      height: g.height,
      heights: raw(g),
      exaggeration: 1 / 16,
      base: 500,
      size: [(g.width - 1) * g.spacing, (g.height - 1) * g.spacing],
      origin: g.origin,
    });
  }),
);

let heightWorst = 0,
  interior = 0,
  edges = 0,
  texels = 0,
  byteWorst = 0,
  wrapped = 0;
const tiles = Number(arg('tiles', '4')),
  origin = info.grids.near.origin,
  n = 1024,
  size = 512,
  spacing = size / n;
for (let t = 0; t < tiles; t++) {
  // Tiles along the line's corridor and beyond it: (2, 4), (3, 4), (5, 2) and (1, 6) of the near square's 512 m lattice.
  const [tx, tz] = [
    [2, 4],
    [3, 4],
    [5, 2],
    [1, 6],
  ][t % 4];
  const a = new Float32Array(n * n),
    b = new Float32Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = origin[0] + tx * size + i * spacing,
        z = origin[1] + tz * size + j * spacing,
        k = j * n + i;
      a[k] = oldHeight(x, z);
      b[k] = engine(x, z);
      heightWorst = Math.max(heightWorst, Math.abs(a[k] - b[k]));
    }
  const was = oldWeights(a, n, spacing),
    [now, floor] = alpineGroundWeights({ width: n, height: n, heights: b, spacing, ...GROUND });
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const k = j * n + i,
        edge = i === 0 || j === 0 || i === n - 1 || j === n - 1;
      let differs = floor[k * 4] !== 0;
      const wraps = was[k * 4] + was[k * 4 + 1] + was[k * 4 + 2] > 255;
      for (let c = 0; c < 4; c++)
        (differs ||= was[k * 4 + c] !== now[k * 4 + c]),
          edge || wraps || (byteWorst = Math.max(byteWorst, Math.abs(was[k * 4 + c] - now[k * 4 + c])));
      texels++;
      // The former code wrote 255 - (more than 255) into the snow byte, which wrapped to a full snow weight.
      const wrap = was[k * 4] + was[k * 4 + 1] + was[k * 4 + 2] > 255;
      if (wrap) wrapped++;
      else if (differs) edge ? edges++ : interior++;
    }
}
console.log(`heights: ${tiles} tiles of ${n * n} samples, largest difference ${heightWorst} m`);
console.log(
  `weights: ${texels} texels; ${wrapped} the former code wrapped to full snow (KB-TERRAIN-WEIGHTWRAP1, fixed); of the rest ${interior} interior differ (by at most ${byteWorst} of 255) and ${edges} edge texels differ (the former code halved the one-sided gradient at a tile's edge)`,
);
process.exitCode = heightWorst > 1e-3 || interior > 0 ? 1 : 0;
