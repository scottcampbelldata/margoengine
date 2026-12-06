// A human iris, baked into an `irisMap` for `eye()`. The iris's colour comes from two things: how much melanin its
// anterior stroma holds, and the scattering of the stroma's collagen, which turns light blue where melanin is scarce
// (the iris has no blue or green pigment; a blue iris is a thin, melanin-poor stroma over the dark pigment epithelium,
// and green and hazel add a little yellow-brown pheomelanin, lipochrome, on top: Imesch, Wallow and Albert, "The color
// of the human eye: a review of morphologic correlates and of some conditions that affect iridial pigmentation", Survey
// of Ophthalmology 41, 1997; Sturm and Larsson, "Genetics of human iris colour and patterns", Pigment Cell and Melanoma
// Research 22, 2009). Its pattern is the stroma's anatomy (Sturm and Larsson 2009; Lefohn, Budge, Shirley, Caruso and
// Reinhard, "An Ocularist's Approach to Human Iris Synthesis", IEEE Computer Graphics and Applications 23(6), 2003, who
// build an iris as an ocularist paints one, layer over layer, and whose layer list this follows):
// - radial trabeculae, wavy bundles of collagen running from the pupil to the root, finer and coarser;
// - the collarette, a raised, zigzag ring about a third of the way out, splitting the pupillary zone (often another
//   colour: central heterochromia) from the ciliary zone;
// - Fuchs' crypts, dark lens-shaped openings through the stroma, mostly beside the collarette;
// - contraction furrows, broken rings in the outer ciliary zone;
// - the pupillary ruff, the pigment epithelium's dark, crinkled edge showing at the pupil;
// - a darker band at the root and occasional pigment spots.
// Lengths in the map are shares of the iris's radius. The map is the picture `eye()` reads with `irisMapPupil` and
// `irisMapRadius`; spread {@link irisTexture}'s result into `eye()`.
import { mipTexture } from './mips.js';
import { boxChainRows, toSrgb } from './bake.js';
import type { Texture } from './built-material.js';
import { Texture as TextureClass } from './texture.js';

/** Named irises: their stromal melanin, lipochrome and the pupillary zone's own colour. */
export type IrisPreset = 'blue' | 'grey' | 'green' | 'hazel' | 'amber' | 'lightBrown' | 'brown' | 'darkBrown';

/** Options of {@link irisTexture}. */
export interface IrisOptions {
  /** A named iris, the defaults of the numbers below. Default 'blue'. */
  preset?: IrisPreset;
  /** Eumelanin in the anterior stroma, 0 (blue) to 1 (near black). */
  melanin?: number;
  /** Yellow-brown pheomelanin (lipochrome) over the stroma, 0 to 1 (green and hazel). */
  lipochrome?: number;
  /** Extra melanin and lipochrome in the pupillary zone (central heterochromia), 0 to 1. */
  centre?: number;
  /** Fuchs' crypts, 0 (smooth, dense stroma) to 1 (many). Default 0.5. */
  crypts?: number;
  /** Contraction furrows, 0 to 1. Default 0.5. */
  furrows?: number;
  /** Pigment spots (iris freckles), how many. Default 3. */
  spots?: number;
  /** Where the collarette sits, as a share of the way from the pupil's edge to the root. Default 0.32. */
  collarette?: number;
  /** Pupil radius the picture is drawn for, a share of the iris's radius (eye's `irisMapPupil`). Default 0.3. */
  pupil?: number;
  /** Texels across, a power of two from 128 to 4096. Default 1024. */
  resolution?: number;
  /** Seed of the pattern, an integer. Default 1. */
  seed?: number;
}

/** What {@link irisTexture} returns: spread it into `eye()`. */
export interface IrisTexture {
  irisMap: Texture;
  irisMapPupil: number;
  irisMapRadius: number;
  /** White: the map carries the colour. */
  irisColor: [number, number, number];
  /** The linear colours, for tests: resolution x resolution x 3. */
  readonly pixels: Float32Array;
  dispose(): void;
}

const PRESETS: Record<IrisPreset, { melanin: number; lipochrome: number; centre: number }> = {
  blue: { melanin: 0.04, lipochrome: 0.02, centre: 0.15 },
  grey: { melanin: 0.1, lipochrome: 0.03, centre: 0.1 },
  green: { melanin: 0.16, lipochrome: 0.42, centre: 0.35 },
  hazel: { melanin: 0.3, lipochrome: 0.5, centre: 0.6 },
  amber: { melanin: 0.25, lipochrome: 0.95, centre: 0.2 },
  lightBrown: { melanin: 0.55, lipochrome: 0.45, centre: 0.3 },
  brown: { melanin: 0.78, lipochrome: 0.35, centre: 0.25 },
  darkBrown: { melanin: 0.95, lipochrome: 0.2, centre: 0.15 },
};

const mulberry = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const unit = (v: unknown, label: string) => {
  if (typeof v !== 'number' || !(v >= 0 && v <= 1)) throw new RangeError(`irisTexture ${label} must be from 0 to 1`);
  return v;
};

// Noise periodic in angle (period 2 pi) and smooth in radius: value noise on a lattice of `around` x `out` cells.
// `at(angle)` gives the same noise along one angle as a function of radius, its rows across the angle blended once.
function polarNoise(around: number, out: number, random: () => number) {
  const lattice = Float64Array.from({ length: around * (out + 2) }, random),
    fade = (t: number) => t * t * (3 - 2 * t),
    across = (angle: number) => {
      const fx = ((((angle / (2 * Math.PI)) % 1) + 1) % 1) * around,
        x0 = Math.floor(fx),
        x1 = (x0 + 1) % around,
        tx = fade(fx - x0),
        rows = new Float64Array(out + 2);
      for (let y = 0; y < out + 2; y++) {
        const a = lattice[y * around + (x0 % around)];
        rows[y] = a + (lattice[y * around + x1] - a) * tx;
      }
      return rows;
    },
    along = (rows: Float64Array, r: number) => {
      const fy = Math.min(out, Math.max(0, r * out)),
        y0 = Math.floor(fy),
        ty = fade(fy - y0),
        a = rows[Math.min(out + 1, y0)];
      return a + (rows[Math.min(out + 1, y0 + 1)] - a) * ty;
    };
  const noise = (angle: number, r: number) => {
    const fx = ((((angle / (2 * Math.PI)) % 1) + 1) % 1) * around,
      fy = Math.min(out, Math.max(0, r * out)),
      x0 = Math.floor(fx),
      y0 = Math.floor(fy),
      x1 = (x0 + 1) % around,
      tx = fade(fx - x0),
      ty = fade(fy - y0),
      r0 = Math.min(out + 1, y0) * around,
      r1 = Math.min(out + 1, y0 + 1) * around,
      a0 = lattice[r0 + (x0 % around)],
      b0 = lattice[r1 + (x0 % around)],
      a = a0 + (lattice[r0 + x1] - a0) * tx,
      b = b0 + (lattice[r1 + x1] - b0) * tx;
    return a + (b - a) * ty;
  };
  return Object.assign(noise, {
    at: (angle: number) => {
      const rows = across(angle);
      return (r: number) => along(rows, r);
    },
  });
}

// Constants of irisTexture's texel loop, made once rather than per texel.
const LIGHT = [0.12, 0.13, 0.14],
  CRYPT = [0.04, 0.025, 0.016],
  SPOT = [0.12, 0.05, 0.015],
  FURROWS = [0.62, 0.74, 0.86];

/** The stroma's linear colour for a melanin and lipochrome load, under white light. */
export function irisStromaColor(melanin: number, lipochrome: number): [number, number, number] {
  unit(melanin, 'melanin');
  unit(lipochrome, 'lipochrome');
  // Scattering of the bare stroma: short wavelengths most (the colour of a melanin-free iris over its dark back).
  const scatter = [0.2, 0.36, 0.55],
    // Eumelanin absorbs more toward the blue (its absorption falls with wavelength); pheomelanin absorbs blue and
    // green strongly and red little, so it adds yellow-brown.
    eu = [1.1, 1.7, 2.6],
    pheo = [0.15, 0.6, 2.2],
    // Melanin also back-scatters: a dense stroma reads brown, not black.
    brown = [0.24, 0.12, 0.05];
  return [0, 1, 2].map((c) => {
    const through = Math.exp(-(eu[c] * 2.2 * melanin + pheo[c] * 1.3 * lipochrome));
    return scatter[c] * through + brown[c] * melanin * (1 - 0.55 * melanin) + 0.12 * lipochrome * [0.55, 0.36, 0.05][c];
  }) as [number, number, number];
}

// The bake, a row at a time: irisTexture runs it through, irisTextureAsync in slices.
function* irisBake(options: IrisOptions): Generator<void, IrisTexture, void> {
  const preset = options.preset ?? 'blue';
  if (!(preset in PRESETS)) throw new TypeError(`irisTexture preset must be one of ${Object.keys(PRESETS).join(', ')}`);
  const base = PRESETS[preset],
    melanin = unit(options.melanin ?? base.melanin, 'melanin'),
    lipochrome = unit(options.lipochrome ?? base.lipochrome, 'lipochrome'),
    centre = unit(options.centre ?? base.centre, 'centre'),
    crypts = unit(options.crypts ?? 0.5, 'crypts'),
    furrows = unit(options.furrows ?? 0.5, 'furrows'),
    collarette = options.collarette ?? 0.32,
    pupil = options.pupil ?? 0.3,
    spots = options.spots ?? 3,
    n = options.resolution ?? 1024,
    seed = options.seed ?? 1;
  if (!(collarette >= 0.15 && collarette <= 0.6))
    throw new RangeError('irisTexture collarette must be from 0.15 to 0.6');
  if (!(pupil > 0.05 && pupil < 0.9)) throw new RangeError('irisTexture pupil must be above 0.05 and below 0.9');
  if (!Number.isInteger(spots) || spots < 0 || spots > 50)
    throw new RangeError('irisTexture spots must be an integer from 0 to 50');
  if (!Number.isInteger(n) || n < 128 || n > 4096 || n & (n - 1))
    throw new RangeError('irisTexture resolution must be a power of two from 128 to 4096');
  if (!Number.isInteger(seed)) throw new TypeError('irisTexture seed must be an integer');
  const random = mulberry(seed * 2654435761 + 97);
  // Trabeculae: two families of radial bundles, each bundle's angle wandering with radius.
  type Strand = {
    angle: number;
    width: number;
    bright: number;
    bend: number;
    wave: number;
    start: number;
    end: number;
  };
  const strands = (count: number): Strand[] =>
    Array.from({ length: count }, () => ({
      angle: random() * 2 * Math.PI,
      width: 0.4 + random() * 0.9,
      bright: 0.3 + random() * 0.45,
      bend: (random() - 0.5) * 0.25,
      wave: random() * 6.28,
      start: random() * 0.25,
      end: 0.75 + random() * 0.25,
    }));
  const fine = strands(900),
    coarse = strands(70);
  const wobbleNoise = polarNoise(48, 6, random),
    wobbleAt = wobbleNoise.at,
    patch = polarNoise(24, 4, random),
    grain = polarNoise(360, 40, random),
    zig = polarNoise(40, 1, random),
    furrowNoise = polarNoise(30, 6, random);
  // Bin the strands by angle for speed: each texel looks at the bins near its angle.
  const bins = 720,
    binned: (Strand & { wobble: (r: number) => number })[][] = Array.from({ length: bins }, () => []),
    put = (list: typeof fine, tag: number) =>
      list.forEach((s) => {
        const b = Math.floor((s.angle / (2 * Math.PI)) * bins) % bins;
        binned[b].push({ ...s, width: s.width * (tag ? 3.2 : 1), wobble: wobbleAt(s.angle) });
      });
  put(fine, 0);
  put(coarse, 1);
  const cryptList = Array.from({ length: Math.round(14 + 52 * crypts) }, () => {
    const side = random() < 0.65 ? 1 : -1;
    return {
      angle: random() * 2 * Math.PI,
      r: Math.min(0.95, Math.max(0.05, collarette + side * (0.04 + 0.22 * random() ** 1.5))),
      size: 0.02 + 0.05 * random(),
      long: 1.6 + 1.6 * random(),
      depth: 0.5 + 0.5 * random(),
    };
  });
  const spotList = Array.from({ length: spots }, () => ({
    angle: random() * 2 * Math.PI,
    r: 0.3 + 0.6 * random(),
    size: 0.015 + 0.03 * random(),
  }));
  const stroma = irisStromaColor(melanin, lipochrome),
    inner = irisStromaColor(Math.min(1, melanin + 0.45 * centre), Math.min(1, lipochrome + 0.7 * centre)),
    rootColor = stroma.map((c) => c * 0.22) as [number, number, number],
    ruff = [0.035, 0.018, 0.01],
    out = [0, 0, 0],
    pixels = new Float32Array(n * n * 3);
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      // The map's centre is the pupil's; radius 0.5 in UV is the iris's rim.
      const x = ((col + 0.5) / n - 0.5) * 2,
        y = ((row + 0.5) / n - 0.5) * 2,
        rho = Math.hypot(x, y),
        angle = Math.atan2(y, x) + Math.PI,
        k = (row * n + col) * 3;
      if (rho < pupil * 0.985) {
        pixels[k] = pixels[k + 1] = pixels[k + 2] = 0.004;
        continue;
      }
      // r: 0 at the pupil's edge, 1 at the root.
      const r = Math.min(1.2, (rho - pupil) / (1 - pupil));
      // Well past the root the limbus covers all (the blend below reaches 1 by 1.06): its colour alone, as there.
      if (r >= 1.06) {
        for (let i = 0; i < 3; i++) pixels[k + i] = Math.max(0, rootColor[i] * 0.5);
        continue;
      }
      const // The collarette's zigzag radius.
        z = zig(angle, 0),
        cr = collarette + 0.045 * (z - 0.5) * 2 + 0.012 * Math.sin(angle * 23 + z * 4),
        pupillary = 1 - smooth(cr - 0.03, cr + 0.02, r);
      // Trabeculae: the brightness of the strands passing near this angle.
      let fibre = 0;
      const b0 = Math.floor((angle / (2 * Math.PI)) * bins);
      for (let db = -3; db <= 3; db++) {
        for (const s of binned[(((b0 + db) % bins) + bins) % bins]) {
          if (r < s.start || r > s.end) continue;
          let da = angle - (s.angle + s.bend * r + 0.035 * Math.sin(r * 9 + s.wave) + 0.06 * (s.wobble(r) - 0.5));
          da = ((da + Math.PI) % (2 * Math.PI)) - Math.PI;
          if (da < -Math.PI) da += 2 * Math.PI;
          // Width in radians grows a little outward (the bundles fan as the circumference grows).
          const w = (s.width * 0.008) / Math.max(0.35, rho);
          const g =
            Math.exp(-((da / w) ** 2)) *
            s.bright *
            smooth(s.start, s.start + 0.08, r) *
            (1 - smooth(s.end - 0.1, s.end, r));
          fibre = Math.max(fibre, g);
        }
      }
      // Between the bundles the stroma is darker and finer grained.
      const g1 = grain(angle, r);
      let value = 0.5 + 0.38 * fibre + 0.12 * (g1 - 0.5) + 0.15 * (patch(angle, r) - 0.5);
      // The collarette: a raised, lighter ridge; the pupillary zone's fine radial pleats.
      value += 0.35 * Math.exp(-(((r - cr) / 0.025) ** 2));
      value *= 1 - 0.12 * pupillary * (0.5 + 0.5 * Math.sin(angle * 140 + g1 * 3));
      // Contraction furrows: broken dark rings in the outer zone.
      for (const fr of FURROWS) {
        const ring = Math.exp(-(((r - fr - 0.02 * (furrowNoise(angle, fr) - 0.5)) / 0.012) ** 2));
        value *= 1 - 0.45 * furrows * ring * smooth(0.45, 0.65, furrowNoise(angle * 1.7, fr + 0.3));
      }
      // Crypts: dark lenses, long along the radius.
      let open = 0;
      for (const c of cryptList) {
        let da = angle - c.angle;
        da = ((da + Math.PI) % (2 * Math.PI)) - Math.PI;
        if (da < -Math.PI) da += 2 * Math.PI;
        const ax = (da * Math.max(0.3, pupil + (1 - pupil) * c.r)) / c.size,
          ay = (r - c.r) / (c.size * c.long);
        // Ragged edges: the opening's reach wanders with the fine grain.
        const q = (ax * ax + ay * ay) * (0.75 + 0.5 * g1);
        if (q < 1.6) open = Math.max(open, c.depth * (1 - smooth(0.4, 1.4, q)));
      }
      // Colour: the pupillary zone's own, the ciliary zone's, a darker root; light strands are less pigmented.
      const rootShade = smooth(0.7, 0.97, r),
        light = Math.max(0, value - 0.5) * (1 - 0.6 * melanin);
      for (let i = 0; i < 3; i++) {
        const zone = inner[i] * pupillary + stroma[i] * (1 - pupillary),
          body = zone * value + light * LIGHT[i] * (1 - melanin);
        out[i] = body * (1 - rootShade) + rootColor[i] * rootShade;
      }
      // Crypts show the dark pigment epithelium behind, a little brown.
      open *= 1 - 0.6 * fibre;
      for (let i = 0; i < 3; i++) out[i] = out[i] * (1 - 0.8 * open) + CRYPT[i] * 0.4 * open;
      // Pigment spots.
      for (const s of spotList) {
        let da = angle - s.angle;
        da = ((da + Math.PI) % (2 * Math.PI)) - Math.PI;
        const d2 = (da * rho) ** 2 + ((r - s.r) * (1 - pupil)) ** 2;
        const w = Math.exp(-d2 / (s.size * s.size));
        for (let i = 0; i < 3; i++) out[i] = out[i] * (1 - 0.8 * w) + SPOT[i] * 0.8 * w;
      }
      // The pupillary ruff: a crinkled dark rim at the pupil's edge.
      const ruffEdge = 0.035 + 0.015 * Math.sin(angle * 90 + g1 * 5),
        ruffW = 1 - smooth(ruffEdge * 0.6, ruffEdge, r);
      for (let i = 0; i < 3; i++) out[i] = out[i] * (1 - ruffW) + ruff[i] * ruffW;
      // Past the root: the limbus.
      const past = smooth(1.0, 1.06, r);
      for (let i = 0; i < 3; i++) pixels[k + i] = Math.max(0, out[i] * (1 - past) + rootColor[i] * 0.5 * past);
    }
    // A sliced bake (irisTextureAsync) hands the page back its thread between rows.
    yield;
  }
  const levels = yield* boxChainRows(n, 3, pixels, (v) => [
      toSrgb(Math.min(1, v[0])),
      toSrgb(Math.min(1, v[1])),
      toSrgb(Math.min(1, v[2])),
      1,
    ]),
    irisMap = mipTexture(levels, { colorSpace: 'srgb', minFilter: 'linear', magFilter: 'linear', anisotropy: 8 });
  return {
    irisMap,
    irisMapPupil: pupil,
    irisMapRadius: 0.5,
    irisColor: [1, 1, 1],
    pixels,
    dispose: () => irisMap.dispose(),
  };
}

/**
 * Bakes an iris for `eye()`: `eye({...irisTexture({preset: 'hazel'}), lid})`. The picture carries the colour, so
 * `irisColor` is white; change the stroma with `melanin`, `lipochrome` and `centre`, the pattern with `seed`.
 * @example
 * const iris = irisTexture({ preset: 'green', seed: 7 });
 * const feature = eye({ ...iris, pupil: 0.32 });
 */
export function irisTexture(options: IrisOptions = {}): IrisTexture {
  const bake = irisBake(options);
  let step = bake.next();
  while (!step.done) step = bake.next();
  return step.value;
}

/** Options of {@link irisTextureAsync}: {@link IrisOptions} and how the bake shares the page's thread. */
export interface IrisBakeOptions extends IrisOptions {
  /** Milliseconds of baking before the page gets its thread back for a turn, above 0. Default 8 (half a 60 Hz frame). */
  slice?: number;
  /** Stops the bake: the promise rejects with `signal.reason`. */
  signal?: AbortSignal;
}

/**
 * {@link irisTexture} without stopping the page: the same picture, to the bit, baked a few rows at a time with a turn
 * for the page between, so an animation keeps running while a new iris bakes (a 1024 map blocked the page for about
 * a second in one go). Swap the result in with `feature.irisMap` on an eye made with a picture.
 * @example
 * const next = await irisTextureAsync({ preset: 'brown', seed: 5 });
 * feature.irisMap = next.irisMap;
 */
export async function irisTextureAsync(options: IrisBakeOptions = {}): Promise<IrisTexture> {
  const { slice = 8, signal, ...iris } = options;
  if (typeof slice !== 'number' || !(slice > 0))
    throw new RangeError('irisTextureAsync slice must be above 0 milliseconds');
  signal?.throwIfAborted();
  const bake = irisBake(iris);
  let step = bake.next();
  for (;;) {
    const end = performance.now() + slice;
    while (!step.done && performance.now() < end) step = bake.next();
    if (step.done) return step.value;
    await new Promise((turn) => setTimeout(turn, 0));
    signal?.throwIfAborted();
  }
}

/** Options of {@link scleraTexture}. */
export interface ScleraOptions {
  /** Texels round the eye (u); half as many from front to back (v). A power of two from 128 to 4096. Default 1024. */
  resolution?: number;
  /** Which eye: the nasal corner, a little pinker, is toward -x for 'left' and +x for 'right'. Default 'left'. */
  side?: 'left' | 'right';
  /** Conjunctival vessels, how many trunks from all round the eye (densest at the corners), 0 to 160. Default 32. */
  vessels?: number;
  /** Seed of the vessels, an integer. Default 1. */
  seed?: number;
}
/** The maps {@link scleraTexture} bakes, for an eyeball whose UVs run u round the eye and v from the cornea's pole (0) back. */
export interface ScleraTexture {
  /** Colour (sRGB): the sclera's warm white, greyer at the limbus, pinker at the corners and red toward the back, veined. */
  map: Texture;
  /** Tangent-space normals (linear): the conjunctiva's soft unevenness and the vessels standing a little proud. */
  normalMap: Texture;
  dispose(): void;
}

const hash3 = (i: number, j: number, k = 0) => {
  let h = (Math.imul(i | 0, 374761393) + Math.imul(j | 0, 668265263) + Math.imul(k | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const cubic = (t: number) => t * t * (3 - 2 * t);
const valueNoise = (x: number, y: number, seed: number) => {
  const x0 = Math.floor(x),
    y0 = Math.floor(y),
    tx = cubic(x - x0),
    ty = cubic(y - y0),
    a = hash3(x0, y0, seed),
    b = hash3(x0 + 1, y0, seed),
    c = hash3(x0, y0 + 1, seed),
    d = hash3(x0 + 1, y0 + 1, seed);
  return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
};
const fractalNoise = (x: number, y: number, octaves: number, seed: number) => {
  let sum = 0,
    amplitude = 0.5,
    frequency = 1,
    total = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amplitude * valueNoise(x * frequency, y * frequency, seed + o * 37);
    total += amplitude;
    amplitude *= 0.5;
    frequency *= 2.03;
  }
  return sum / total;
};

/**
 * The white of the eye, baked for an eyeball whose UVs run u round the eye and v from the cornea's pole (0) to the back
 * (1), as `@margoengine/humans/eye-region`'s `eyeballGeometry` makes it. The sclera is a warm, slightly uneven white,
 * greying in a ring just outside the limbus; the exposed sclera reddens toward the corners, more on the nasal side,
 * where the conjunctiva is thicker and its vessels show; toward the back, never seen past the lids, it turns red.
 * Conjunctival vessels run from the corners toward the cornea, narrowing and branching (daughter vessels about 0.7 of
 * the parent's width, near Murray's law's 0.79 for two equal daughters: Murray, "The physiological principle of minimum
 * work", PNAS 12, 1926), and fade out short of the limbus, as slit-lamp photographs of a healthy eye show (Efron,
 * Morgan and Katsara, "Validation of grading scales for contact lens complications", Ophthalmic and Physiological
 * Optics 21, 2001, whose bulbar redness grade 1 is this).
 * Use it with `eye()` on a PbrMaterial of colour 1 and a low roughness.
 * @example
 * const sclera = scleraTexture({ side: 'left' });
 * const ball = new PbrMaterial({ map: sclera.map, normalMap: sclera.normalMap, normalScale: 0.24, roughness: 0.11, features: [eye()] });
 */
export function scleraTexture(options: ScleraOptions = {}): ScleraTexture {
  const { resolution = 1024, side = 'left', vessels = 32, seed = 1 } = options;
  if (!Number.isInteger(resolution) || resolution < 128 || resolution > 4096 || resolution & (resolution - 1))
    throw new RangeError('scleraTexture resolution must be a power of two from 128 to 4096');
  if (side !== 'left' && side !== 'right') throw new TypeError("scleraTexture side must be 'left' or 'right'");
  if (!Number.isInteger(vessels) || vessels < 0 || vessels > 160)
    throw new RangeError('scleraTexture vessels must be an integer from 0 to 160');
  if (!Number.isInteger(seed)) throw new TypeError('scleraTexture seed must be an integer');
  const w = resolution,
    h = resolution / 2,
    texel = resolution / 1024,
    nasal = side === 'left' ? -1 : 1,
    linear = new Float32Array(w * h * 3),
    height = new Float32Array(w * h),
    blood = new Float32Array(w * h),
    clamp01 = (v: number) => Math.min(1, Math.max(0, v)),
    mix = (a: number, b: number, t: number) => a + (b - a) * t;
  for (let row = 0; row < h; row++) {
    const polar = ((row + 0.5) / h) * Math.PI;
    for (let column = 0; column < w; column++) {
      const around = ((column + 0.5) / w) * Math.PI * 2,
        sx = Math.cos(around) * Math.sin(polar),
        sy = Math.sin(around) * Math.sin(polar),
        broad = fractalNoise(sx * 7.5 + 3.1, sy * 7.5 - 1.7, 4, 307 + seed),
        fine = fractalNoise(sx * 24 - 2, sy * 24 + 5, 3, 409 + seed);
      let r = 0.81 + (broad - 0.5) * 0.07,
        g = 0.76 + (broad - 0.5) * 0.07,
        b = 0.71 + (broad - 0.5) * 0.06;
      // The limbal ring: grey-blue where the cornea's edge meets the sclera, then a lighter band.
      const ring = Math.exp(-(((polar - 0.505) / 0.055) ** 2)),
        band = Math.exp(-(((polar - 0.555) / 0.105) ** 2));
      r = mix(mix(r, 0.48, ring * 0.4), 0.65, band * 0.2);
      g = mix(mix(g, 0.52, ring * 0.33), 0.65, band * 0.17);
      b = mix(mix(b, 0.56, ring * 0.24), 0.67, band * 0.12);
      // Pinker away from the cornea, most toward the corners and more on the nasal side; above and below too, where a
      // turned eye shows it (the conjunctiva is vascular all round, its vessels densest in the corners).
      const corner = clamp01(
        (0.3 + 0.7 * Math.abs(Math.cos(around)) ** 2.1) *
          cubic(clamp01((polar - 0.6) / 0.56)) *
          0.48 *
          // Nasal 1.22 to temporal 0.88, blended round the ball: a switch where the halves met (straight above and below
          // the cornea) drew a hard line across the white once the eye turned it into view.
          (0.88 + 0.34 * cubic(0.5 + 0.5 * Math.cos(around) * nasal)),
      );
      r = mix(r, 0.74, corner);
      g = mix(g, 0.44, corner);
      b = mix(b, 0.41, corner);
      // Red toward the back, past about 110 degrees from the cornea: an eye turned 35 degrees shows sclera to about 100
      // degrees at the corner it turns from, so the red began in view at 60 and the vessels ended there.
      const back = cubic(clamp01((polar - 1.92) / 0.55)) * 0.5;
      r = mix(r, 0.52, back);
      g = mix(g, 0.22, back);
      b = mix(b, 0.2, back);
      const k = row * w + column;
      linear[k * 3] = r;
      linear[k * 3 + 1] = g;
      linear[k * 3 + 2] = b;
      height[k] = broad * 0.5 + fine * 0.5;
    }
  }
  // Vessels: random walks from the corners toward the cornea, stamping discs that narrow and fade, branching twice.
  const grow = (
    u: number,
    v: number,
    du: number,
    dv: number,
    width: number,
    steps: number,
    key: number,
    depth: number,
  ) => {
    for (let n = 0; n < steps; n++) {
      const f = n / steps;
      if (v < 0.178) break;
      // A vessel thinner than a texel is drawn a texel wide at its share of the strength (the same blood over the
      // texel): drawn at its own width, its peak rose and fell as the walk crossed texel centres, so a faint tip broke
      // into specks.
      const thin = width * (1 - 0.68 * f),
        radius = Math.max(thin, texel),
        share = thin / radius,
        reach = Math.ceil(radius) + 1,
        // Discs a step apart left a thin vessel as a row of dots (a step is about 2.5 texels, a thin vessel's disc
        // under one): the step is stamped at spacings of at most half the radius, a third of a texel at the least.
        stamps = Math.max(1, Math.ceil(Math.hypot(du * w, dv * h) / Math.max(1 / 3, radius / 2)));
      for (let m = 0; m < stamps; m++) {
        const su = u + (du * m) / stamps,
          sv = v + (dv * m) / stamps;
        if (sv < 0.178) break;
        // A healthy eye's vessels fade out well short of the cornea, leaving a clear white ring round it (grade 0 to 1 of
        // the Efron scale): faded only over the last 0.05 they ran to the limbus and the white read as bloodshot.
        const strength = share * (1 - 0.62 * f) * cubic(clamp01((sv - 0.19) / 0.13)),
          fx = (((su % 1) + 1) % 1) * w,
          fy = sv * h,
          cx = Math.floor(fx),
          cy = Math.min(h - 1, Math.max(0, Math.floor(fy)));
        // The vessel ends where it grows too faint to see, as a real one dives under the conjunctiva: drawn on below
        // that, its peak (which dips about a fifth between texel centres) wavered across visibility and a faint
        // branch showed as a trail of specks.
        if (strength < 0.3) return;
        for (let j = -reach; j <= reach; j++) {
          const yy = cy + j;
          if (yy < 0 || yy >= h) continue;
          for (let i = -reach; i <= reach; i++) {
            // Distance from the stamp's own point to the texel's centre, so stamps between texels draw a smooth line.
            const d = Math.hypot(cx + i + 0.5 - fx, yy + 0.5 - fy);
            if (d >= radius + 1) continue;
            const t = cubic(clamp01(1 - d / (radius + 0.7))) * strength,
              at = yy * w + ((cx + i + w) % w);
            if (t > blood[at]) blood[at] = t;
          }
        }
      }
      const heading = Math.atan2(dv, du) + (hash3(n, depth * 31, key) - 0.5) * 0.22,
        speed = Math.hypot(du, dv);
      du = Math.cos(heading) * speed;
      dv = Math.sin(heading) * speed;
      u += du;
      v += dv;
      if (depth < 2 && n > 12 && n % 22 === 0 && hash3(n, key, 555) > 0.35) {
        const turn = (hash3(n, key, 777) > 0.5 ? 1 : -1) * (0.42 + hash3(n, key, 888) * 0.35),
          a = Math.atan2(dv, du) + turn;
        grow(
          u,
          v,
          Math.cos(a) * speed,
          Math.sin(a) * speed,
          thin * 0.72,
          Math.floor(steps * 0.55),
          key + n * 13,
          depth + 1,
        );
      }
    }
  };
  // Trunks start all round, from behind the farthest sclera a turned eye shows (v 0.56 to 0.66, about 100 to 120
  // degrees from the cornea), four times as dense at the corners (u 0 and 0.5) as above and below: started only in the
  // corners and only to 90 degrees, the sclera above, below and behind them showed bare white as the eye turned.
  for (let e = 0; e < vessels; e++) {
    const t = (e + hash3(e, 6, 601 + seed)) / Math.max(1, vessels),
      u = t - (0.6 * Math.sin(4 * Math.PI * t)) / (4 * Math.PI),
      v = 0.56 + hash3(e, 2, 601 + seed) * 0.1,
      a = Math.atan2(-0.4, (hash3(e, 3, 601 + seed) - 0.5) * 0.16);
    grow(
      u,
      v,
      Math.cos(a) * 0.0024,
      Math.sin(a) * 0.0024,
      (1.0 + hash3(e, 4, 601 + seed) * 0.9) * texel,
      150 + Math.floor(hash3(e, 5, 601 + seed) * 60),
      900 + e * 17,
      0,
    );
  }
  const rgba = new Uint8Array(w * h * 4),
    normals = new Uint8Array(w * h * 4),
    srgb = (v: number) => Math.round(toSrgb(clamp01(v)) * 255);
  for (let k = 0; k < w * h; k++) {
    const t = clamp01(blood[k] * 0.32);
    rgba[k * 4] = srgb(mix(linear[k * 3], 0.62, t));
    rgba[k * 4 + 1] = srgb(mix(linear[k * 3 + 1], 0.22, t));
    rgba[k * 4 + 2] = srgb(mix(linear[k * 3 + 2], 0.2, t));
    rgba[k * 4 + 3] = 255;
    height[k] += blood[k] * 0.16;
  }
  // Slopes over two texels: a factor of 1.4 at 1024 round, finer maps scaled up to keep the same relief.
  const strength = 1.4 * texel;
  for (let row = 0; row < h; row++)
    for (let column = 0; column < w; column++) {
      const left = (column - 1 + w) % w,
        right = (column + 1) % w,
        up = Math.max(0, row - 1),
        down = Math.min(h - 1, row + 1),
        dx = (height[row * w + right] - height[row * w + left]) * strength,
        dy = (height[down * w + column] - height[up * w + column]) * strength,
        len = Math.hypot(dx, dy, 1),
        o = (row * w + column) * 4;
      normals[o] = Math.round((-dx / len) * 127.5 + 127.5);
      normals[o + 1] = Math.round((-dy / len) * 127.5 + 127.5);
      normals[o + 2] = Math.round((1 / len) * 127.5 + 127.5);
      normals[o + 3] = 255;
    }
  const wrap = { wrapS: 'repeat', wrapT: 'clamp', mipmaps: true } as const,
    map = new TextureClass({ data: rgba, width: w, height: h }, { colorSpace: 'srgb', ...wrap }),
    normalMap = new TextureClass({ data: normals, width: w, height: h }, { colorSpace: 'linear', ...wrap });
  return {
    map,
    normalMap,
    dispose() {
      map.dispose();
      normalMap.dispose();
    },
  };
}
