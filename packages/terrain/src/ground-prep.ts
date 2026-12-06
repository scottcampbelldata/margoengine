// Ground preparation for a surveyed terrain (exported by `@margoengine/terrain/height-grid`): measured layer albedos,
// alpine ground weights by slope, height, aspect and forest cover, and the clearance of structure footings over the
// drawn ground. CPU only, no GPU.
//
// Albedos are linear RGB, each the mean of measured visible reflectance spectra through the CIE 1931 observer under a
// 6504 K illuminant (the path of @margoengine/materials SURFACE_DATA and @margoengine/biomes MATERIALS), from the
// ECOSTRESS Spectral Library 1.0 (S. K. Meerdink, S. J. Hook, D. A. Roberts and E. A. Abbott, Remote Sensing of
// Environment 230, 111196, 2019, https://doi.org/10.1016/j.rse.2019.05.015): grass (JHU grass, UCSB VH350 and VH352),
// dry grass (JHU drygrass, VH354, VH357), conifer needle litter (UCSB VH325 to VH327), granite (JHU Granite_H2, H3, H5)
// and dark soil (JHU 85P4663, 86P4561, 85P5339). Snow: late-season snow reflects about 0.8 of visible light, fresh snow
// about 0.9 and old wet firn 0.5 to 0.7 (B. W. Brock, I. C. Willis and M. J. Sharp, "Measurement and parameterization of
// albedo variations at Haut Glacier d'Arolla, Switzerland", Journal of Glaciology 46(155), 2000,
// https://doi.org/10.3189/172756500781832675; the visible stays high as grains grow, W. J. Wiscombe and S. G. Warren,
// "A model for the spectral albedo of snow. I: Pure snow", J. Atmos. Sci. 37(12), 1980).
// Weights: height and slope splat rules as in `gridLayerWeights`; snow lower on shaded north faces and off slopes too
// steep to hold it (avalanche release starts near 30 degrees and snow rarely stays past about 55 to 60: D. M. McClung
// and P. A. Schaerer, "The Avalanche Handbook", 3rd ed., The Mountaineers 2006, ch. 3); the summer snowline of the Alps
// near the glaciers' equilibrium line, 2,700 to 3,000 m (A. Ohmura, P. Kasser and M. Funk, "Climate at the equilibrium
// line of glaciers", Journal of Glaciology 38(130), 1992); needle litter where the canopy stands.
// sRGB transfer: IEC 61966-2-1. Our own code from those descriptions.

/** A linear RGB albedo, each channel 0 to 1. */
export type Albedo = readonly [number, number, number];

/** Measured ground albedos (linear RGB) for terrain layers; see the sources above. */
export const GROUND_ALBEDO = Object.freeze({
  grass: [0.1323, 0.1655, 0.07299] as Albedo,
  dryGrass: [0.3567, 0.2525, 0.135] as Albedo,
  needleLitter: [0.2025, 0.1356, 0.0805] as Albedo,
  granite: [0.2709, 0.224, 0.1869] as Albedo,
  darkSoil: [0.1021, 0.06289, 0.0204] as Albedo,
  snow: [0.79, 0.8, 0.82] as Albedo,
});

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4); // float division
const toSRGB = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055); // float division

/**
 * A layer photograph's RGBA8 sRGB pixels with its mean colour, in linear light, brought to `albedo` channel by
 * channel; the pattern stays. A CC0 scan's exposure is arbitrary (withered grass and gravel photographs read twice
 * their measured brightness, or half), so a layer drawn from it is lit as the wrong material. Alpha is kept. Channels
 * that would pass 1 clip there.
 * @example
 * import { GROUND_ALBEDO, matchAlbedo } from '@margoengine/terrain/height-grid';
 * const rock = matchAlbedo(new Uint8Array([200, 200, 200, 255, 100, 100, 100, 255]), GROUND_ALBEDO.granite);
 * @throws RangeError when `rgba` is not whole RGBA pixels or `albedo` is not three numbers in 0..1.
 */
export function matchAlbedo(rgba: ArrayLike<number>, albedo: Albedo): Uint8ClampedArray {
  if (!rgba || rgba.length === 0 || rgba.length % 4 !== 0)
    throw new RangeError('Invalid matchAlbedo pixels; give RGBA bytes, 4 a pixel.');
  if (albedo?.length !== 3 || !albedo.every((v) => v >= 0 && v <= 1))
    throw new RangeError('Invalid matchAlbedo albedo; give linear [r, g, b], each 0 to 1.');
  const lut = new Float64Array(256),
    sum = [0, 0, 0],
    pixels = rgba.length / 4, // float division: whole pixels checked above
    out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < 256; i++) lut[i] = toLinear(i / 255); // float division
  for (let i = 0; i < rgba.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += lut[rgba[i + c] & 255];
  const k = sum.map((v, c) => (albedo[c] * pixels) / Math.max(v, 1e-9)); // float division
  for (let i = 0; i < rgba.length; i += 4) {
    for (let c = 0; c < 3; c++) out[i + c] = Math.round(255 * toSRGB(Math.min(1, lut[rgba[i + c] & 255] * k[c])));
    out[i + 3] = rgba[i + 3];
  }
  return out;
}

/** Options of {@link alpineGroundWeights}. */
export interface AlpineGroundOptions {
  /** Texels across (x), an integer 2 to 65,536. */
  width: number;
  /** Texels down (z), an integer 2 to 65,536. */
  height: number;
  /** Row-major world heights in metres, `width * height` finite numbers, row 0 at the minimum z (north). */
  heights: ArrayLike<number>;
  /** Metres between texels, above 0. */
  spacing: number;
  /** Canopy cover 0 to 1 a texel (a forest mask), the same layout; where it stands the ground is needle litter. Default none. */
  forest?: ArrayLike<number>;
  /** Slope in degrees over which meadow gives way to bare rock, [start, full] (blended on 1 - normal.y). Default [47, 60]. */
  rockSlope?: readonly [number, number];
  /** Heights in metres over which snow comes in on level ground facing neither way, [start, full]. Default [2700, 3000], the Alps' summer snowline. */
  snowline?: readonly [number, number];
  /** Metres the snowline falls on a north face (the -z fall line) and rises on a south face. Default 260. */
  aspect?: number;
  /** Slope in degrees over which snow sloughs off steep rock, [start, gone]. Default [54, 68]. */
  snowSlope?: readonly [number, number];
  /** Share of the ground off the rock that is scree and bare soil, 0 to 1. Default 0.12. */
  scree?: number;
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a))); // float division
  return t * t * (3 - 2 * t);
};
const pair = (
  v: readonly [number, number] | undefined,
  fallback: [number, number],
  lo: number,
  hi: number,
  name: string,
) => {
  const p = v ?? fallback;
  if (p?.length !== 2 || !(p[0] >= lo && p[0] < p[1] && p[1] <= hi))
    throw new RangeError(`Invalid alpine ground ${name}; give [start, full] rising within ${lo} to ${hi}.`);
  return p;
};

/**
 * Layer weights for an alpine terrain from its heights, in the order meadow 0, scree and soil 1, rock 2, snow 3, forest
 * floor 4: rock on slopes over `rockSlope`; snow above the `snowline`, lower on north faces by `aspect` metres
 * (northness times the slope, capped at 1/3 rise), never on rock steep enough to shed it (`snowSlope`); needle litter
 * under `forest`; `scree` of the rest; meadow elsewhere. Returns two row-major RGBA8 planes of `width * height * 4`
 * bytes summing to 255 a texel (layers 0 to 3, then layer 4 in R): `TerrainTextures.weights` for five layers, or a
 * `TerrainStream` tile's `weights` with `weights: 2`.
 * @example
 * import { alpineGroundWeights } from '@margoengine/terrain/height-grid';
 * const heights = new Float32Array(64 * 64).map((_, k) => 2000 + (k % 64) * 2); // a 63 degree ramp along x
 * const [w] = alpineGroundWeights({ width: 64, height: 64, heights, spacing: 1 });
 * w[4 * 2080 + 2]; // 255: the ramp is bare rock
 * @throws RangeError for a grid size, a heights or forest array of another length, a spacing or a range out of range.
 */
export function alpineGroundWeights(o: AlpineGroundOptions): Uint8Array[] {
  const { width: w, height: h, heights, spacing, forest } = o;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 2 || h < 2 || w > 65536 || h > 65536)
    throw new RangeError('Invalid alpine ground; width and height are integers from 2 to 65536.');
  if (heights?.length !== w * h || (forest !== undefined && forest.length !== w * h))
    throw new RangeError(`Invalid alpine ground; heights (and forest) need ${w * h} numbers.`);
  if (!(spacing > 0 && Number.isFinite(spacing)))
    throw new RangeError('Invalid alpine ground spacing; give metres above 0.');
  const rock = pair(o.rockSlope, [47, 60], 0, 90, 'rockSlope'),
    line = pair(o.snowline, [2700, 3000], -1e4, 1e5, 'snowline'),
    shed = pair(o.snowSlope, [54, 68], 0, 90, 'snowSlope'),
    aspect = o.aspect ?? 260,
    scree = o.scree ?? 0.12;
  if (!Number.isFinite(aspect) || !(scree >= 0 && scree <= 1))
    throw new RangeError('Invalid alpine ground; aspect is finite metres and scree 0 to 1.');
  // Thresholds on 1 - normal.y, the slope measure of the terrain's own layer rules and gridLayerWeights.
  const lean = (d: number) => 1 - Math.cos((d * Math.PI) / 180), // float division: degrees to radians
    r0 = lean(rock[0]),
    r1 = lean(rock[1]),
    s0 = lean(shed[0]),
    s1 = lean(shed[1]),
    a = new Uint8Array(w * h * 4),
    b = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const k = j * w + i,
        i0 = Math.max(0, i - 1),
        i1 = Math.min(w - 1, i + 1),
        j0 = Math.max(0, j - 1),
        j1 = Math.min(h - 1, j + 1),
        gx = (heights[j * w + i1] - heights[j * w + i0]) / ((i1 - i0) * spacing), // float division: gradient
        gz = (heights[j1 * w + i] - heights[j0 * w + i]) / ((j1 - j0) * spacing), // float division
        g = Math.hypot(gx, gz),
        ny = 1 / Math.hypot(gx, 1, gz), // float division: the normal's y
        slope = 1 - ny,
        // Northness: the fall line toward -z (north) holds snow lower down; south faces thaw first.
        north = (gz * ny) / Math.max(1e-6, g * ny + 1e-6), // float division
        y = heights[k] + aspect * north * Math.min(1, g * 3),
        r = smooth(r0, r1, slope),
        s = (1 - smooth(s0, s1, slope)) * smooth(line[0], line[1], y),
        f = forest ? Math.max(0, Math.min(1 - r - s, forest[k])) : 0,
        sc = scree * (1 - r),
        m = Math.max(0, 1 - r - s - sc - f),
        total = m + sc + r + s + f || 1;
      a[k * 4] = Math.round((255 * m) / total); // float division
      a[k * 4 + 1] = Math.round((255 * sc) / total); // float division
      a[k * 4 + 2] = Math.round((255 * r) / total); // float division
      b[k * 4] = f > 0 ? Math.round((255 * f) / total) : 0; // float division
      // Snow takes the rounding, so the five weights sum to 255. When the other four already round past 255 the
      // excess comes off the largest of them: written into a byte, 255 less more than 255 wrapped to a full snow
      // weight, a white speck in grass (KB-TERRAIN-WEIGHTWRAP1, Last Train's former weights).
      const rest = 255 - a[k * 4] - a[k * 4 + 1] - a[k * 4 + 2] - b[k * 4];
      if (rest >= 0) a[k * 4 + 3] = rest;
      else {
        const top = [k * 4, k * 4 + 1, k * 4 + 2].reduce((p, q) => (a[q] > a[p] ? q : p));
        if (a[top] >= b[k * 4]) a[top] += rest;
        else b[k * 4] += rest;
      }
    }
  return [a, b];
}

/** One footing {@link footingClearance} found: its lowest corner's world XZ and how far it stands clear of the ground. */
export interface Footing {
  /** World X and Z of the corner that stands highest over the ground. */
  x: number;
  z: number;
  /** The footing's lowest world Y. */
  base: number;
  /** Metres that corner stands above the ground; negative where every corner is sunk into it. */
  clearance: number;
}

/**
 * The footings of a structure and how far each stands clear of the ground: `positions` (world XYZ, 3 a vertex) are cut
 * into connected pieces (shared `indices`, or vertices within a centimetre), pieces whose plan boxes overlap are one
 * footing (a pier's shaft, plinth and cornices), and each footing's corners within 5 cm of its lowest point are read
 * against `ground(x, z)`. With `cell` the ground is read as a terrain's finest clipmap ring draws it, linear between
 * heights every `cell` metres on the world lattice (a `TerrainStream`'s cells are its tile spacing). Sorted by
 * clearance, highest first: a positive clearance is a structure standing in mid air.
 * @example
 * import { footingClearance } from '@margoengine/terrain/height-grid';
 * const slab = [0, 1, 0, 2, 1, 0, 2, 1, 2, 0, 1, 2, 0, 5, 0]; // a slab 1 m up and a post on it
 * footingClearance(slab, [0, 1, 2, 0, 2, 3, 0, 3, 4], () => 0)[0].clearance; // 1: it floats 1 m over flat ground
 * @throws RangeError when `positions` is not whole XYZ vertices or `cell` is not above 0.
 */
export function footingClearance(
  positions: ArrayLike<number>,
  indices: ArrayLike<number> | undefined,
  ground: (x: number, z: number) => number,
  options: { cell?: number } = {},
): Footing[] {
  if (!positions || positions.length === 0 || positions.length % 3 !== 0)
    throw new RangeError('Invalid footing positions; give world XYZ, 3 numbers a vertex.');
  const cell = options.cell;
  if (cell !== undefined && !(cell > 0 && Number.isFinite(cell)))
    throw new RangeError('Invalid footing cell; give metres above 0.');
  const read = cell
    ? (x: number, z: number) => {
        const x0 = Math.floor(x / cell) * cell, // float division: lattice
          z0 = Math.floor(z / cell) * cell, // float division
          u = (x - x0) / cell, // float division
          v = (z - z0) / cell; // float division
        return (
          (ground(x0, z0) * (1 - u) + ground(x0 + cell, z0) * u) * (1 - v) +
          (ground(x0, z0 + cell) * (1 - u) + ground(x0 + cell, z0 + cell) * u) * v
        );
      }
    : ground;
  const n = positions.length / 3, // float division: whole vertices checked above
    parent = Int32Array.from({ length: n }, (_, i) => i),
    find = (q: number): number => {
      while (parent[q] !== q) q = parent[q] = parent[parent[q]];
      return q;
    },
    join = (p: number, q: number) => {
      parent[find(p)] = find(q);
    },
    seen = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const key = `${Math.round(positions[i * 3] * 100)},${Math.round(positions[i * 3 + 1] * 100)},${Math.round(positions[i * 3 + 2] * 100)}`,
      at = seen.get(key);
    if (at === undefined) seen.set(key, i);
    else join(i, at);
  }
  if (indices)
    for (let t = 0; t + 2 < indices.length; t += 3) join(indices[t + 1], indices[t]), join(indices[t + 2], indices[t]);
  // Pieces, then pieces whose plan boxes overlap (within 10 cm) merged into footings.
  const pieces = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let list = pieces.get(r);
    if (!list) pieces.set(r, (list = []));
    list.push(i);
  }
  const groups = [...pieces.values()].map((ids) => {
    let x0 = Infinity,
      z0 = Infinity,
      x1 = -Infinity,
      z1 = -Infinity;
    for (const i of ids) {
      x0 = Math.min(x0, positions[i * 3]);
      x1 = Math.max(x1, positions[i * 3]);
      z0 = Math.min(z0, positions[i * 3 + 2]);
      z1 = Math.max(z1, positions[i * 3 + 2]);
    }
    return { ids, box: [x0, z0, x1, z1] };
  });
  for (let merged = true; merged; ) {
    merged = false;
    for (let i = 0; i < groups.length && !merged; i++)
      for (let j = i + 1; j < groups.length; j++) {
        const p = groups[i].box,
          q = groups[j].box;
        if (p[0] <= q[2] + 0.1 && q[0] <= p[2] + 0.1 && p[1] <= q[3] + 0.1 && q[1] <= p[3] + 0.1) {
          groups[i] = {
            ids: groups[i].ids.concat(groups[j].ids),
            box: [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[2], q[2]), Math.max(p[3], q[3])],
          };
          groups.splice(j, 1);
          merged = true;
          break;
        }
      }
  }
  const out: Footing[] = [];
  for (const { ids } of groups) {
    let base = Infinity;
    for (const i of ids) base = Math.min(base, positions[i * 3 + 1]);
    let best: Footing | undefined;
    for (const i of ids) {
      if (positions[i * 3 + 1] >= base + 0.05) continue;
      const x = positions[i * 3],
        z = positions[i * 3 + 2],
        clearance = positions[i * 3 + 1] - read(x, z);
      if (!best || clearance > best.clearance) best = { x, z, base, clearance };
    }
    if (best) out.push(best);
  }
  return out.sort((p, q) => q.clearance - p.clearance);
}

/** A height field with the ground box it covers, as `gridHeightField` returns. */
export interface CoveringField {
  (x: number, z: number): number;
  readonly origin: readonly [number, number];
  readonly size: readonly [number, number];
}

/**
 * Nested surveys as one height field: at each point the first of `fields` whose box covers it (list the finest
 * first: a 0.5 m corridor, a 2 m square, an 8 m region, a 30 m country), else the last. A surveyed valley built on its
 * finest grid near the line keeps that grid wherever it exists, so the ground under a structure is the survey the
 * structure was placed on.
 * @example
 * import { gridHeightField, nestedHeightField } from '@margoengine/terrain/height-grid';
 * const fine = gridHeightField({ width: 3, height: 3, heights: [5, 5, 5, 5, 6, 5, 5, 5, 5], size: [2, 2], origin: [0, 0] });
 * const coarse = gridHeightField({ width: 2, height: 2, heights: [0, 0, 0, 0], size: [100, 100], origin: [-50, -50] });
 * const ground = nestedHeightField([fine, coarse]);
 * ground(1, 1); // 6 (the fine grid); ground(20, 20) is 0
 * @throws RangeError for an empty list or a field without its box.
 */
export function nestedHeightField(fields: readonly CoveringField[]): (x: number, z: number) => number {
  if (
    !fields?.length ||
    !fields.every((f) => typeof f === 'function' && f.origin?.length === 2 && f.size?.length === 2)
  )
    throw new RangeError('Invalid nested height fields; give gridHeightField results, finest first.');
  const last = fields[fields.length - 1];
  return (x, z) => {
    for (const f of fields)
      if (x >= f.origin[0] && z >= f.origin[1] && x <= f.origin[0] + f.size[0] && z <= f.origin[1] + f.size[1])
        return f(x, z);
    return last(x, z);
  };
}

/** An image laid over the ground: RGBA8 pixels, row 0 at the minimum z, pixel (0, 0) centred at `origin`. */
export interface GroundImage {
  readonly width: number;
  readonly height: number;
  readonly data: ArrayLike<number>;
  /** World x and z of pixel (0, 0)'s centre. */
  readonly origin: readonly [number, number];
  /** Metres between pixel centres, above 0. */
  readonly spacing: number;
}

/**
 * Reads an image laid over the ground (an orthophoto, a forest or land-cover mask): `read(x, z, out)` writes the
 * bilinear RGBA at world (x, z) into `out` (4 numbers, 0 to 255) and returns true, or returns false outside the image.
 * @example
 * import { groundImage } from '@margoengine/terrain/height-grid';
 * const read = groundImage({ width: 2, height: 1, data: [0, 0, 0, 255, 200, 100, 0, 255], origin: [0, 0], spacing: 2 });
 * const out = [0, 0, 0, 0];
 * read(1, 0, out); // true; out is [100, 50, 0, 255]
 * @throws RangeError for a size, a data length or a spacing out of range.
 */
export function groundImage(image: GroundImage): (x: number, z: number, out: number[] | Float32Array) => boolean {
  const { width, height, data, origin, spacing } = image;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    data?.length !== width * height * 4
  )
    throw new RangeError('Invalid ground image; give whole width and height and RGBA data of width * height * 4.');
  if (!(spacing > 0 && Number.isFinite(spacing)) || origin?.length !== 2)
    throw new RangeError('Invalid ground image; give an origin [x, z] and a spacing above 0.');
  return (x, z, out) => {
    const fx = (x - origin[0]) / spacing, // float division
      fz = (z - origin[1]) / spacing; // float division
    if (!(fx >= 0 && fz >= 0 && fx <= width - 1 && fz <= height - 1)) return false;
    const i = Math.min(Math.max(0, width - 2), Math.floor(fx)),
      j = Math.min(Math.max(0, height - 2), Math.floor(fz)),
      s = width > 1 ? fx - i : 0,
      t = height > 1 ? fz - j : 0,
      i1 = Math.min(width - 1, i + 1),
      j1 = Math.min(height - 1, j + 1);
    for (let c = 0; c < 4; c++) {
      const a = data[(j * width + i) * 4 + c],
        b = data[(j * width + i1) * 4 + c],
        d = data[(j1 * width + i) * 4 + c],
        e = data[(j1 * width + i1) * 4 + c];
      out[c] = (a * (1 - s) + b * s) * (1 - t) + (d * (1 - s) + e * s) * t;
    }
    return true;
  };
}

/** What {@link layerTextures} draws from: any 2D image source a canvas can draw. */
export type LayerSource = CanvasImageSource & { readonly width: number; readonly height: number };

/**
 * The layer colour array a `Terrain` or `TerrainStream` takes (`TerrainTextures.layers`, `colors`): one
 * `rgba8unorm-srgb` array layer per source, each resampled to `size` texels square with a full mip chain drawn level by
 * level, so far ground reads each layer's mean (the macro tone, `terrainFar` and the hex tiling read the top mip).
 * Bring photographs to their albedos first (`matchAlbedo`). Needs `OffscreenCanvas` (a browser or worker).
 * @example
 * // in a TerrainStream's options: colors: (device) => layerTextures(device, [grass, scree, rock, snow])
 * @throws RangeError for no sources, more than 16, or a size that is not a power of two from 4 to 4,096.
 */
export function layerTextures(
  device: GPUDevice,
  sources: readonly LayerSource[],
  options: { size?: number } = {},
): GPUTexture {
  const size = options.size ?? 1024;
  if (!sources?.length || sources.length > 16) throw new RangeError('Invalid layer textures; give 1 to 16 sources.');
  if (!(Number.isInteger(Math.log2(size)) && size >= 4 && size <= 4096))
    throw new RangeError('Invalid layer texture size; give a power of two from 4 to 4096.');
  const levels = Math.log2(size) + 1,
    texture = device.createTexture({
      size: [size, size, sources.length],
      format: 'rgba8unorm-srgb',
      mipLevelCount: levels,
      usage: 4 | 2 | 16, // TEXTURE_BINDING | COPY_DST | RENDER_ATTACHMENT (copyExternalImageToTexture needs it)
    });
  sources.forEach((source, layer) => {
    for (let level = 0; level < levels; level++) {
      const side = size >> level,
        canvas = new OffscreenCanvas(side, side),
        context = canvas.getContext('2d')!;
      context.imageSmoothingQuality = 'high';
      context.drawImage(source, 0, 0, side, side);
      device.queue.copyExternalImageToTexture({ source: canvas }, { texture, mipLevel: level, origin: [0, 0, layer] }, [
        side,
        side,
      ]);
    }
  });
  return texture;
}
